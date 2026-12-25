/**
 * Phase 13: while the Mac app is running and may show notifications, changehop
 * hands them to it instead of showing its own. `changehop app serve` says so
 * in a file with its process id, so when the app is gone (quit or crashed)
 * changehop shows them itself again.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { now, type Db } from "./db.js";
import { stateDir } from "./statedir.js";

type Env = Readonly<Record<string, string | undefined>>;

const file = (env: Env) => join(stateDir(env), "app.json");

export interface Notice {
  id: number;
  at: string;
  title: string;
  body: string;
  changeSeq: number | null;
  runSeq: number | null;
  receiptSeq: number | null;
}

interface NoticeRow {
  id: number;
  at: string;
  title: string;
  body: string;
  change_seq: number | null;
  run_seq: number | null;
  receipt_seq: number | null;
}

const toNotice = (r: NoticeRow): Notice => ({ id: r.id, at: r.at, title: r.title, body: r.body, changeSeq: r.change_seq, runSeq: r.run_seq, receiptSeq: r.receipt_seq });

/** The app's core process says it takes notifications from now on. */
export function appShows(env: Env = process.env): void {
  mkdirSync(stateDir(env), { recursive: true, mode: 0o700 });
  writeFileSync(file(env), JSON.stringify({ pid: process.pid, at: now() }) + "\n", { mode: 0o600 });
}

/** It no longer does. Another app process's file is left alone. */
export function appStops(env: Env = process.env): void {
  if (presence(env) === process.pid) rmSync(file(env), { force: true });
}

function presence(env: Env): number | null {
  try {
    const { pid } = JSON.parse(readFileSync(file(env), "utf8")) as { pid?: unknown };
    return typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

/** Is the app there to show a notification? Checks the process, since a crash leaves the file. */
export function appTakesNotices(env: Env = process.env): boolean {
  const pid = presence(env);
  if (pid === null) return false;
  if (pid === process.pid) return true;
  // The system may have given a dead process's id to another program.
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  return r.status === 0 && /changehop/.test(r.stdout) && /\bapp serve\b/.test(r.stdout);
}

export function handOver(db: Db, title: string, body: string, about: { changeSeq?: number; runSeq?: number; receiptSeq?: number } = {}): void {
  db.prepare("INSERT INTO app_notices (at, title, body, change_seq, run_seq, receipt_seq) VALUES (?, ?, ?, ?, ?, ?)").run(now(), title, body, about.changeSeq ?? null, about.runSeq ?? null, about.receiptSeq ?? null);
}

/** Notices the app has not answered for, oldest first. Those older than a day are dropped: they are no longer news. */
export function openNotices(db: Db, after = 0): Notice[] {
  const rows = db.prepare("SELECT id, at, title, body, change_seq, run_seq, receipt_seq FROM app_notices WHERE id > ? ORDER BY id").all(after) as unknown as NoticeRow[];
  if (!rows.length) return [];
  const old = new Date(Date.now() - 86_400_000).toISOString();
  db.prepare("DELETE FROM app_notices WHERE at < ?").run(old);
  return rows.filter((r) => r.at >= old).map(toNotice);
}

/** The app showed it, or could not. Returns it, or null when it was already answered. */
export function takeNotice(db: Db, id: number): Notice | null {
  const row = db.prepare("SELECT id, at, title, body, change_seq, run_seq, receipt_seq FROM app_notices WHERE id = ?").get(id) as NoticeRow | undefined;
  if (!row) return null;
  db.prepare("DELETE FROM app_notices WHERE id = ?").run(id);
  return toNotice(row);
}
