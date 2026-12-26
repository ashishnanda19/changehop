/**
 * Desktop notifications (Phase 4): tell the person a change is waiting. On
 * this computer only, with the system's own notifier; nothing is sent
 * anywhere. The text goes to the notifier as arguments, never through a
 * shell or pasted into a script.
 */
import { spawnSync } from "node:child_process";
import { listAgents } from "./agents.js";
import { isBreaking, type Change } from "./changes.js";
import { contradictions } from "./contradictions.js";
import { appTakesNotices, handOver } from "./appnotices.js";
import { alertPhone } from "./phone.js";
import { now, type Db } from "./db.js";
import { andList } from "./words.js";

export interface NotifyCommand {
  command: string;
  args: (title: string, body: string) => string[];
  /** How it notifies, in words, for `changehop notify`. */
  how: string;
}

/** How this system shows a notification; null when changehop does not know one. */
export function notifyCommand(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): NotifyCommand | null {
  const custom = env.CHANGEHOP_NOTIFY_COMMAND;
  if (custom) return { command: custom, args: (title, body) => [title, body], how: `${custom} (from CHANGEHOP_NOTIFY_COMMAND)` };
  if (platform === "darwin") {
    // AppleScript's run handler gets the arguments as a list, so the text is never part of the script.
    return {
      command: "osascript",
      args: (title, body) => ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body],
      how: "macOS notifications (osascript)",
    };
  }
  if (platform === "linux") return { command: "notify-send", args: (title, body) => ["--app-name=changehop", title, body], how: "notify-send" };
  return null;
}

/**
 * What the person can turn on or off. `runs` is about a run that went well:
 * automatic mode that stopped, or that needs the person, is always told.
 */
export const NOTIFY_KINDS = {
  /** A change is waiting. The one `changehop notify` turns on and off. */
  waiting: { key: "notify", on: true },
  /** An automatic run finished and the person's commands passed. */
  runs: { key: "notify_runs", on: true },
  /** An approved change nobody has picked up after an hour. Only the Mac app looks for these. */
  late: { key: "notify_late", on: false },
  /** An agent says it is done, and its receipt has something to look at (core/receipt.ts). */
  receipts: { key: "notify_receipts", on: true },
} as const;
export type NotifyKind = keyof typeof NOTIFY_KINDS;

export function notifyEnabled(db: Db, kind: NotifyKind = "waiting"): boolean {
  const { key, on } = NOTIFY_KINDS[kind];
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? row.value === "on" : on;
}

export function setNotify(db: Db, on: boolean, kind: NotifyKind = "waiting"): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(NOTIFY_KINDS[kind].key, on ? "on" : "off");
}

export interface NoticeAbout {
  changeSeq?: number;
  runSeq?: number;
  receiptSeq?: number;
  /** What to type to look at it. The Mac app leaves it out: there, a click opens it. */
  terminal?: string;
}

export interface NotifyResult {
  at: string;
  ok: boolean;
  error: string | null;
  /** Handed to the Mac app, which has not said yet whether it showed it. */
  handed?: boolean;
}

export function lastNotification(db: Db): NotifyResult | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'notify_last'").get() as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as NotifyResult;
  } catch {
    return null;
  }
}

export function recordNotification(db: Db, result: NotifyResult): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('notify_last', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(result));
}

/** Show one notification now (at most 3 s), and record whether the notifier said it worked. While the Mac app shows them, it gets it instead. */
export function sendNotification(db: Db, title: string, body: string, env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env, about: NoticeAbout = {}): NotifyResult {
  if (appTakesNotices(env)) {
    handOver(db, title, body, about);
    const handed: NotifyResult = { at: now(), ok: true, error: null, handed: true };
    recordNotification(db, handed);
    return handed;
  }
  return showNotification(db, title, about.terminal ? `${body} ${about.terminal}` : body, env);
}

/** The same with the system's own notifier, whether the app is there or not. */
export function showNotification(db: Db, title: string, body: string, env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): NotifyResult {
  const cmd = notifyCommand(env);
  let result: NotifyResult;
  if (!cmd) {
    result = { at: now(), ok: false, error: `changehop has no desktop notifier for ${process.platform} yet` };
  } else {
    const run = spawnSync(cmd.command, cmd.args(title, body), { stdio: ["ignore", "ignore", "pipe"], timeout: 3000, encoding: "utf8" });
    const error = run.error
      ? (run.error as NodeJS.ErrnoException).code === "ENOENT"
        ? `${cmd.command} was not found`
        : run.error.message
      : run.status !== 0
        ? `${cmd.command} exited with ${run.status ?? run.signal}${run.stderr?.trim() ? `: ${run.stderr.trim().split("\n")[0]}` : ""}`
        : null;
    result = { at: now(), ok: error === null, error };
  }
  recordNotification(db, result);
  return result;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A change is waiting: tell the person, if notifications are on. Never throws: publishing must not fail because of it. */
export function notifyWaiting(db: Db, change: Change, autoReasons?: string[], env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): void {
  alertPhone(db, "waiting");
  try {
    // In automatic mode the person is always told when a change waits for them.
    if (!notifyEnabled(db) && !autoReasons) return;
    const name = listAgents(db).find((a) => a.id === change.fromAgent)?.displayName ?? change.fromAgent;
    const against = autoReasons ? [] : contradictions(db, change);
    const why = autoReasons?.length
      ? ` Automatic mode did not approve it: it ${autoReasons[0]}.`
      : against.length
        ? ` It contradicts ${andList([...new Set(against.map((x) => x.other.id))])} about ${against[0]!.what}: which one is right?`
        : "";
    const body = `${change.id} from ${name}${isBreaking(change) ? " (breaking)" : ""}: ${cut(change.summary, 120)}${cut(why, 160)}`;
    sendNotification(db, "changehop: a change is waiting", body, env, { changeSeq: change.seq, terminal: "Review it with changehop pending or the dashboard." });
  } catch {
    // The result is recorded when the notifier ran; anything else must not break the publish.
  }
}
