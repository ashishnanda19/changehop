/**
 * The person's phone (Phase 26). Like the Mac app's key (core/appkey.ts), its
 * public key is kept twice: in a file outside every project, and in the
 * database of each project the phone is on for. A yes counts only while the
 * two agree. The file also has what the alerts need; it is the person's only.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import type { PushTarget, VapidKeys } from "../phone/push.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface Phone {
  /** SPKI DER, base64: P-256. */
  publicKey: string;
  /** Which passkey to ask the phone for, base64url. */
  credential: string;
  pairedAt: string;
  /** The page as the phone opens it: "https://mac.tail1234.ts.net:7443". */
  address: string;
  /** Where it listens on this computer. */
  port: number;
  /** changehop told Tailscale to pass it on; otherwise the person sees to that. */
  tailscale: boolean;
  vapid: VapidKeys;
  /** Where alerts go, once the person turned them on in the page. */
  alerts: PushTarget | null;
  lastAlert: { at: string; ok: boolean; error: string | null } | null;
}

/** waiting: a yes is needed. needs: a job or an agent cannot go on. ended: one is finished. The words are the page's (app/web/public/sw.js). */
export type AlertKind = "waiting" | "needs" | "ended";
export const ALERT_KEEP_MS = 6 * 3_600_000;

export const phoneFile = (env: Env = process.env): string => join(env.CHANGEHOP_KEYS_DIR || join(env.HOME || homedir(), ".config", "changehop"), "phone.json");

export function readPhone(env: Env = process.env): Phone | null {
  const file = phoneFile(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try {
    const p = JSON.parse(text) as Phone;
    if ([p.publicKey, p.credential, p.pairedAt, p.address, p.vapid?.publicKey, p.vapid?.privateKey].every((x) => typeof x === "string") && Number.isInteger(p.port)) return p;
  } catch {
    // Damaged: said below. It must not look as if nothing was paired.
  }
  throw new BridgeError(`changehop could not read the paired phone in ${file}.`, "Run `changehop phone unpair` in your terminal, then pair the phone again.");
}

export function writePhone(phone: Phone, env: Env = process.env): void {
  const file = phoneFile(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(phone, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

/** Change something of the phone that is paired now, unless it is another one by then. */
export function updatePhone(publicKey: string, what: Partial<Pick<Phone, "alerts" | "lastAlert">>, env: Env = process.env): void {
  const p = readPhone(env);
  if (p?.publicKey === publicKey) writePhone({ ...p, ...what }, env);
}

export const forgetPhone = (env: Env = process.env): void => rmSync(phoneFile(env), { force: true });

const keyHere = (db: Db): string | null => (db.prepare("SELECT public_key FROM phone_key WHERE id = 1").get() as { public_key: string } | undefined)?.public_key ?? null;

/** none: no phone is paired. here: this project is on it. elsewhere: paired, but not for this project. mismatch: the two copies differ. */
export type PhoneState = "none" | "here" | "elsewhere" | "mismatch";

export function phoneState(db: Db, env: Env = process.env): PhoneState {
  const phone = readPhone(env);
  const key = keyHere(db);
  if (phone && key) return phone.publicKey === key ? "here" : "mismatch";
  return phone ? "elsewhere" : key ? "mismatch" : "none";
}

/** The caller has made sure that a person is there. */
export function joinPhone(db: Db, phone: Phone): void {
  db.prepare("INSERT INTO phone_key (id, public_key, since) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET public_key = excluded.public_key, since = excluded.since").run(phone.publicKey, now());
}

export function leavePhone(db: Db): boolean {
  db.prepare("DELETE FROM phone_alerts").run();
  return Number(db.prepare("DELETE FROM phone_key").run().changes) > 0;
}

/** Something the person should know on their phone. Only the kind is kept. Never throws: what happened must not fail because of it. */
export function alertPhone(db: Db, kind: AlertKind): void {
  try {
    if (keyHere(db) !== null) db.prepare("INSERT INTO phone_alerts (at, kind) VALUES (?, ?)").run(now(), kind);
  } catch {
    // The page shows it either way.
  }
}

export interface Alert {
  id: number;
  kind: AlertKind;
}

/** What was not sent yet, oldest first. What is old is no news any more. */
export function openAlerts(db: Db): Alert[] {
  db.prepare("DELETE FROM phone_alerts WHERE at < ?").run(new Date(Date.now() - ALERT_KEEP_MS).toISOString());
  return db.prepare("SELECT id, kind FROM phone_alerts ORDER BY id").all() as unknown as Alert[];
}
