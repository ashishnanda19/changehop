/**
 * The optional approval passphrase. With it set, an approval counts only if
 * it carries an Ed25519 signature made with a key derived from the
 * passphrase, over the change's id, content and approval time. Editing the
 * database to mark a change approved, or editing a change after it was
 * approved, then reaches no agent.
 *
 * Only the public key and the scrypt salt are stored, never the passphrase
 * or the private key. They are stored twice: in the database, and in a file
 * in the person's own config folder, outside the project
 * (~/.config/changehop/approval-keys.json). Either one keeps the passphrase on,
 * so deleting the database row does not turn it off, and an agent whose
 * sandbox lets it write only inside the project cannot remove the copy.
 * See docs/REFERENCE.md for what this does not protect against.
 */
import { createPrivateKey, createPublicKey, randomBytes, scryptSync, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { formatId } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";

export const MIN_PASSPHRASE = 12;

export interface ApprovalKey {
  publicKey: string;
  salt: string;
  createdAt: string;
}

/** A private key unlocked with the passphrase, held only while approving. */
export interface Signer {
  privateKey: KeyObject;
}

export interface Untrusted {
  seq: number;
  id: string;
  reason: "its approval is not signed with your passphrase" | "its content changed after it was approved";
}

// scrypt with N = 2^15 takes about 0.1 s and 32 MB: slow to guess, quick to use.
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
// PKCS#8 prefix for a raw 32-byte Ed25519 seed.
const ED25519_PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

function derive(passphrase: string, salt: string): { privateKey: KeyObject; publicKey: string } {
  const seed = scryptSync(passphrase.normalize("NFC"), Buffer.from(salt, "base64"), 32, SCRYPT);
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64");
  return { privateKey, publicKey };
}

/** The per-user file that keeps a copy of each database's key. */
export function keyFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CHANGEHOP_KEYS_DIR) return join(env.CHANGEHOP_KEYS_DIR, "approval-keys.json");
  const file = join(homedir(), ".config", "changehop", "approval-keys.json");
  // Keys bridge made before the rename stay where they are, so approvals under them still hold.
  const legacy = join(homedir(), ".config", "bridge", "approval-keys.json");
  return !existsSync(file) && existsSync(legacy) ? legacy : file;
}

function readKeyFile(): Record<string, ApprovalKey> {
  try {
    const parsed = JSON.parse(readFileSync(keyFile(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, ApprovalKey>) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    // A damaged file must not turn the passphrase off quietly.
    throw new BridgeError(`changehop could not read its approval keys in ${keyFile()}: ${(err as Error).message}.`, "Fix or restore that file. Until then changehop cannot tell which approvals hold.");
  }
}

function writeKeyFile(keys: Record<string, ApprovalKey>): void {
  const file = keyFile();
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

function dbName(db: Db): string {
  // Not db.location(): Node 22.13 to 22.15, which changehop supports, do not have it.
  const main = (db.prepare("PRAGMA database_list").all() as Array<{ name: string; file: string }>).find((d) => d.name === "main");
  return main?.file || ":memory:";
}

function keyInDb(db: Db): ApprovalKey | null {
  const row = db.prepare("SELECT public_key, salt, created_at FROM approval_key WHERE id = 1").get() as { public_key: string; salt: string; created_at: string } | undefined;
  return row ? { publicKey: row.public_key, salt: row.salt, createdAt: row.created_at } : null;
}

/** The approval key, or null when no passphrase is set. The copy outside the project wins. */
export function approvalKey(db: Db): ApprovalKey | null {
  return readKeyFile()[dbName(db)] ?? keyInDb(db);
}

/** Check the passphrase against the stored key. Throws if it is wrong. */
export function unlock(db: Db, passphrase: string): Signer {
  const key = approvalKey(db);
  if (!key) throw new BridgeError("No approval passphrase is set.", "Set one with `changehop passphrase set`, or approve without one.");
  const derived = derive(passphrase, key.salt);
  if (derived.publicKey !== key.publicKey) {
    throw new BridgeError("That passphrase is not the approval passphrase. Nothing was approved.", "Try again with the passphrase you chose in `changehop passphrase set`.");
  }
  return { privateKey: derived.privateKey };
}

/** What a signature covers: everything an agent receives from the change, plus when it was approved. */
export function signedContent(db: Db, seq: number): Buffer | null {
  const content = changeContent(db, seq);
  return content?.approvedAt ? Buffer.from(JSON.stringify(content)) : null;
}

/** Everything an agent receives from the change. The order of its keys is part of old signatures. */
export function changeContent(db: Db, seq: number): Record<string, unknown> | null {
  const c = db.prepare("SELECT seq, from_agent, summary, reason, approved_at, draft_of FROM changes WHERE seq = ?").get(seq) as
    | { seq: number; from_agent: string; summary: string; reason: string; approved_at: string | null; draft_of: number | null }
    | undefined;
  if (!c) return null;
  const endpoints = db.prepare("SELECT method, path, request_shape, response_shape, breaking FROM change_endpoints WHERE change_seq = ? ORDER BY position").all(seq);
  const files = (db.prepare("SELECT path FROM change_files WHERE change_seq = ? ORDER BY path").all(seq) as Array<{ path: string }>).map((r) => r.path);
  const reverts = (db.prepare("SELECT reverts_seq FROM change_reverts WHERE change_seq = ? ORDER BY reverts_seq").all(seq) as Array<{ reverts_seq: number }>).map((r) => r.reverts_seq);
  const signed: Record<string, unknown> = { v: 1, seq: c.seq, from: c.from_agent, summary: c.summary, reason: c.reason, approvedAt: c.approved_at, draftOf: c.draft_of, endpoints, files, reverts };
  // Phase 3 additions are covered only when present, so approvals signed before them still hold.
  const items = db.prepare("SELECT kind, name, action, detail, file, version, renamed_from, why, breaking FROM change_items WHERE change_seq = ? ORDER BY position").all(seq);
  if (items.length) signed.items = items;
  const decisions = db.prepare("SELECT decision, why FROM decisions WHERE change_seq = ? ORDER BY seq").all(seq);
  if (decisions.length) signed.decisions = decisions;
  return signed;
}

export function signChange(db: Db, seq: number, signer: Signer): void {
  const content = signedContent(db, seq);
  if (!content) throw new BridgeError(`${formatId(seq)} is not approved, so there is nothing to sign.`, "Approve it first.");
  db.prepare("UPDATE changes SET approval_sig = ? WHERE seq = ?").run(sign(null, content, signer.privateKey).toString("base64"), seq);
}

function everApproved(db: Db): Array<{ seq: number; approval_sig: string | null }> {
  return db.prepare("SELECT seq, approval_sig FROM changes WHERE approved_at IS NOT NULL AND status IN ('approved', 'superseded') ORDER BY seq").all() as Array<{ seq: number; approval_sig: string | null }>;
}

/** Approved changes whose approval does not hold up. Empty when no passphrase is set. */
export function untrustedApprovals(db: Db): Untrusted[] {
  const key = approvalKey(db);
  if (!key) return [];
  const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, "base64"), format: "der", type: "spki" });
  const out: Untrusted[] = [];
  for (const row of everApproved(db)) {
    if (!row.approval_sig) {
      out.push({ seq: row.seq, id: formatId(row.seq), reason: "its approval is not signed with your passphrase" });
      continue;
    }
    const content = signedContent(db, row.seq);
    if (!content || !verify(null, content, publicKey, Buffer.from(row.approval_sig, "base64"))) {
      out.push({ seq: row.seq, id: formatId(row.seq), reason: "its content changed after it was approved" });
    }
  }
  return out;
}

/** Does an approval count? Always true without a passphrase. */
export function trustFilter(db: Db): (seq: number) => boolean {
  const bad = new Set(untrustedApprovals(db).map((u) => u.seq));
  return (seq) => !bad.has(seq);
}

/**
 * Set or change the passphrase. Changing it needs the current one. Every
 * change already approved is signed with the new key, so it keeps reaching
 * agents; approvals that did not hold up under the old key are not.
 */
export function setPassphrase(db: Db, passphrase: string, current: string | null): { key: Signer; signed: number; skipped: Untrusted[] } {
  if (passphrase.length < MIN_PASSPHRASE) {
    throw new BridgeError(`The passphrase must be at least ${MIN_PASSPHRASE} characters long.`, "Choose a longer one, such as a few unrelated words.");
  }
  const existing = approvalKey(db);
  if (existing) {
    if (current === null) throw new BridgeError("An approval passphrase is already set.", "To change it, give the current one first.");
    unlock(db, current);
  }
  const skipped = untrustedApprovals(db);
  const salt = randomBytes(16).toString("base64");
  const derived = derive(passphrase, salt);
  const signer = { privateKey: derived.privateKey };
  const bad = new Set(skipped.map((s) => s.seq));
  let signed = 0;
  const created = now();
  const keys = readKeyFile();
  keys[dbName(db)] = { publicKey: derived.publicKey, salt, createdAt: created };
  writeKeyFile(keys);
  transaction(db, () => {
    db.prepare("INSERT INTO approval_key (id, public_key, salt, created_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET public_key = excluded.public_key, salt = excluded.salt, created_at = excluded.created_at").run(derived.publicKey, salt, created);
    for (const row of everApproved(db)) {
      if (bad.has(row.seq)) continue;
      signChange(db, row.seq, signer);
      signed++;
    }
  });
  return { key: signer, signed, skipped };
}

/**
 * Turn the passphrase off. Needs the current one. Approvals then count
 * without a signature again, so approvals that did not hold up go back to
 * pending first, for the person to review. Returns their ids.
 */
export function removePassphrase(db: Db, current: string): string[] {
  unlock(db, current);
  const bad = untrustedApprovals(db);
  const keys = readKeyFile();
  if (keys[dbName(db)]) {
    delete keys[dbName(db)];
    writeKeyFile(keys);
  }
  transaction(db, () => {
    // A draft keeps its status (superseded by the change it was merged into); it only loses the approval.
    const back = db.prepare("UPDATE changes SET status = CASE status WHEN 'approved' THEN 'pending' ELSE status END, approved_at = NULL, decided_at = CASE status WHEN 'approved' THEN NULL ELSE decided_at END WHERE seq = ?");
    for (const b of bad) back.run(b.seq);
    db.prepare("DELETE FROM approval_key WHERE id = 1").run();
    db.prepare("UPDATE changes SET approval_sig = NULL").run();
  });
  return bad.map((b) => b.id);
}

/** How many approved changes setting a passphrase now would sign. */
export function approvedCount(db: Db): number {
  return everApproved(db).length;
}
