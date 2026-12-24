/**
 * Phase 13: the Mac app's key. The app makes it in the Secure Enclave, where
 * each use needs Touch ID or the Mac password, and the person pairs it with a
 * project once. changehop keeps only the public key, twice: in a file outside
 * the project, next to the approval keys, and in the project's database. A
 * signature counts only while the two agree, so an agent that can write only
 * inside the project cannot swap the key.
 *
 * changehop cannot tell a key in the Secure Enclave from one a program made,
 * so the first pairing trusts whoever pairs first. That is why pairing is
 * announced and listed by `changehop doctor`, why another key is refused
 * until the person unpairs in a terminal, and why a passphrase, if set, is
 * needed too. See docs/REFERENCE.md for what this does not protect against.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface AppKey {
  /** SPKI DER, base64: P-256. */
  publicKey: string;
  pairedAt: string;
}

/** The copy outside every project: one key per person and computer. */
export function appKeyFile(env: Env = process.env): string {
  return join(env.CHANGEHOP_KEYS_DIR || join(env.HOME || homedir(), ".config", "changehop"), "app-key.json");
}

export function macKey(env: Env = process.env): AppKey | null {
  const file = appKeyFile(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try {
    const parsed = JSON.parse(text) as Partial<AppKey>;
    if (typeof parsed.publicKey === "string" && typeof parsed.pairedAt === "string") return { publicKey: parsed.publicKey, pairedAt: parsed.pairedAt };
  } catch {
    // Damaged: said below. It must not look as if nothing was paired.
  }
  throw new BridgeError(`changehop could not read the paired app key in ${file}.`, "Run `changehop app unpair` in your terminal, then pair the app again.");
}

export function projectKey(db: Db): AppKey | null {
  const row = db.prepare("SELECT public_key, paired_at FROM app_key WHERE id = 1").get() as { public_key: string; paired_at: string } | undefined;
  return row ? { publicKey: row.public_key, pairedAt: row.paired_at } : null;
}

/** none: no app is paired on this computer. here: paired with this project. elsewhere: paired, but not with this project. mismatch: the two copies differ. */
export type Pairing = "none" | "here" | "elsewhere" | "mismatch";

export function pairingOf(db: Db, env: Env = process.env): Pairing {
  const mac = macKey(env);
  const project = projectKey(db);
  if (mac && project) return mac.publicKey === project.publicKey ? "here" : "mismatch";
  if (mac) return "elsewhere";
  return project ? "mismatch" : "none";
}

/** Read a public key as the app sends it: P-256, SPKI DER in base64. */
export function readPublicKey(value: unknown): { key: KeyObject; text: string } {
  try {
    const key = createPublicKey({ key: Buffer.from(String(value), "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") {
      return { key, text: key.export({ format: "der", type: "spki" }).toString("base64") };
    }
  } catch {
    // Not a key: said below.
  }
  throw new BridgeError("The app sent a key changehop cannot use: it takes a P-256 public key.", "Update the changehop app and changehop to the newest versions, then pair again.");
}

/** Does this signature (DER, base64) over `text` come from that key? */
export function signedBy(publicKey: string, text: string, signature: unknown): boolean {
  if (typeof signature !== "string" || signature.length > 400) return false;
  try {
    return verify("sha256", Buffer.from(text, "utf8"), readPublicKey(publicKey).key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** A short form of a key the person can compare: "3f9a 12c4 77b0 e1d2". */
export function fingerprint(publicKey: string): string {
  return createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
}

/** May this key be paired with this project now? Throws when another key is there. */
export function mayPair(db: Db, publicKey: string, env: Env = process.env): void {
  const mac = macKey(env);
  const project = projectKey(db);
  // The key this computer trusts may also replace an old one in a project; a new one may not replace anything.
  const other = mac ? (mac.publicKey === publicKey ? null : mac) : project && project.publicKey !== publicKey ? project : null;
  if (!other) return;
  throw new BridgeError(
    `changehop is already paired with another app key (${fingerprint(other.publicKey)}, since ${other.pairedAt.slice(0, 10)}), so it did not pair this one.`,
    "If you reinstalled the app or lost its key, run `changehop app unpair` in this project in your terminal, then pair again. If you did not expect this, another program may be trying to pair.",
  );
}

/** Store the key in both places. The caller has checked `mayPair`, a signature made with it, and the passphrase if one is set. */
export function pairApp(db: Db, publicKey: string, env: Env = process.env): AppKey {
  mayPair(db, publicKey, env);
  const at = now();
  const mac = macKey(env);
  if (!mac) {
    const file = appKeyFile(env);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ publicKey, pairedAt: at }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, file);
  }
  db.prepare("INSERT INTO app_key (id, public_key, paired_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET public_key = excluded.public_key, paired_at = excluded.paired_at").run(publicKey, at);
  return { publicKey, pairedAt: at };
}

/** Forget the key in this project. */
export function unpairProject(db: Db): boolean {
  return Number(db.prepare("DELETE FROM app_key").run().changes) > 0;
}

/** Forget the key on this computer. */
export function unpairMac(env: Env = process.env): boolean {
  const file = appKeyFile(env);
  try {
    readFileSync(file);
  } catch {
    return false;
  }
  rmSync(file, { force: true });
  return true;
}
