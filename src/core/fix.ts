/**
 * The first agent's own failures (Phase 23): when a command fails after an
 * agent says it is done, the failure goes back to its open session, a few
 * times. Its `wait` hook runs in the background from the moment it stops, and
 * wakes the session with what `receipt-run` left for it. changehop starts no
 * agent here. Off until the person turns it on: it uses their plan.
 */
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter, FileChange } from "../adapters/types.js";
import { listAgents } from "./agents.js";
import { now, type Db } from "./db.js";
import { weakenedTests } from "./oldtests.js";
import { listCommands, type CommandResult } from "./projectcmds.js";
import { defaultLaunch } from "./self.js";
import { failureKey, failures, FIX_LIMIT, fixMessage, STUCK } from "./tries.js";

/** However often the person asks: more than this in an hour in one session is a loop. */
const PER_HOUR = 10;
/** A stop hook that asked the agent for more makes no receipt; its next stop has a waiter of its own. */
const NO_RECEIPT_MS = 20_000;
const REGISTERS_MS = 2_000;
const STARTS_LATE_MS = 10_000;

export function fixOn(db: Db): boolean {
  return (db.prepare("SELECT value FROM settings WHERE key = 'fix'").get() as { value: string } | undefined)?.value === "on";
}

/** This project's agents whose open session a hook can wake. */
export const wakeAgents = (db: Db): AgentAdapter[] => ADAPTERS.filter((a) => a.wake && listAgents(db).some((r) => r.id === a.id));

export function turnFixOn(db: Db, worktree: string): FileChange[] {
  db.prepare("INSERT INTO settings (key, value) VALUES ('fix', 'on') ON CONFLICT (key) DO UPDATE SET value = 'on'").run();
  return wakeAgents(db).flatMap((a) => a.wake!.install({ worktree, launch: defaultLaunch() }));
}

export function turnFixOff(db: Db, worktree: string): FileChange[] {
  db.prepare("DELETE FROM settings WHERE key = 'fix'").run();
  return wakeAgents(db).flatMap((a) => a.wake!.remove(worktree));
}

interface Session {
  agentId: string;
  worktree: string;
  session: string;
}

interface FixRow {
  receipt_seq: number;
  at: string;
  base_tree: string;
  failure: string;
  same: number;
}

/** What was sent since the person last asked this session for something. */
function chain(db: Db, s: Session): FixRow[] {
  const asked = (db.prepare("SELECT max(created_at) AS at FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ?").get(s.agentId, s.worktree, s.session) as { at: string | null }).at ?? "";
  return db.prepare("SELECT * FROM fixes WHERE agent_id = ? AND worktree = ? AND session = ? AND at > ? ORDER BY receipt_seq").all(s.agentId, s.worktree, s.session, asked) as unknown as FixRow[];
}

/** Did this session get a failure back, and has it not ended since? Then its next stop counts, whatever it changed. */
export const fixing = (db: Db, s: Session): boolean => fixOn(db) && chain(db, s).length > 0;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Is its session open, with a hook that waits? The hook starts at the same time as the stop hook, so give it a moment. */
function waits(db: Db, s: Session): boolean {
  const end = Date.now() + REGISTERS_MS;
  for (;;) {
    const rows = db.prepare("SELECT pid FROM fix_waits WHERE agent_id = ? AND worktree = ? AND session = ?").all(s.agentId, s.worktree, s.session) as Array<{ pid: number }>;
    if (rows.some((r) => alive(r.pid))) return true;
    if (Date.now() > end) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

export interface Stopped extends Session {
  receiptSeq: number;
  fromTree: string;
  toTree: string;
  agentName: string;
  results: CommandResult[];
  /** The person went on, or the agent did. */
  wentOn: boolean;
}

/** sent: the session gets it, and nothing else is told. stop: it ends here, and why. null: nothing to do with this. */
export function decideFix(db: Db, s: Stopped): { sent: true } | { stop: string; short: string } | null {
  if (!fixOn(db) || s.wentOn || !ADAPTERS.find((a) => a.id === s.agentId)?.wake) return null;
  const before = chain(db, s);
  const last = before.at(-1);
  const base = before[0]?.base_tree ?? s.fromTree;
  if (last) {
    if (s.fromTree === s.toTree) return { stop: `${s.agentName} got the failure back and changed nothing. See what it says about it.`, short: "it changed nothing after the failure" };
    const weak = weakenedTests({ cwd: s.worktree, packages: s.worktree, from: base, to: s.toTree, results: s.results, timeouts: (r) => listCommands(db).find((c) => c.kind === r.kind && c.folder === r.folder)?.timeoutSec ?? 600 });
    if (weak.length) return { stop: `${s.agentName} was repairing a failure and changed the tests: ${weak.join(" ")}`, short: "a test was weakened" };
  }
  const failed = failures(s.results);
  if (!failed.length) return null;
  const failure = failureKey(failed);
  const same = last?.failure === failure ? last.same + 1 : 0;
  if (same >= STUCK) return { stop: `${s.agentName} got this failure back ${before.length} times and made no progress twice in a row.`, short: "no progress twice in a row" };
  if (before.length >= FIX_LIMIT) return { stop: `${s.agentName} got the failures back ${before.length} times, and it still fails.`, short: `still failing after ${before.length} tries` };
  const hour = (db.prepare("SELECT count(*) AS n FROM fixes WHERE agent_id = ? AND worktree = ? AND session = ? AND at > ?").get(s.agentId, s.worktree, s.session, new Date(Date.now() - 3_600_000).toISOString()) as { n: number }).n;
  if (hour >= PER_HOUR || !waits(db, s)) return null;
  db.prepare("INSERT INTO fixes (receipt_seq, agent_id, worktree, session, at, base_tree, failure, same, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(s.receiptSeq, s.agentId, s.worktree, s.session, now(), base, failure, same, fixMessage(failed));
  return { sent: true };
}

/**
 * The `wait` hook: from the moment the agent stops until its receipt is done.
 * Returns what to wake it with, or null. Each receipt belongs to one waiting
 * hook, so that one of an earlier turn is not taken for this one's.
 */
export async function waitForFix(db: Db, s: Session): Promise<string | null> {
  if (!fixOn(db)) return null;
  const began = now();
  const start = Date.now();
  // Both hooks start at once, so this one may come a little after the receipt.
  const since = new Date(start - STARTS_LATE_MS).toISOString();
  db.prepare("INSERT INTO fix_waits (agent_id, worktree, session, pid, at) VALUES (?, ?, ?, ?, ?)").run(s.agentId, s.worktree, s.session, process.pid, began);
  try {
    let seq: number | undefined;
    for (;;) {
      seq ??= (db.prepare("UPDATE receipts SET waited_at = ? WHERE seq = (SELECT max(seq) FROM receipts WHERE agent_id = ? AND worktree = ? AND session = ? AND created_at > ? AND waited_at IS NULL) RETURNING seq").get(now(), s.agentId, s.worktree, s.session, since) as { seq: number } | undefined)?.seq;
      if (seq !== undefined) {
        // Read the state first: the message is written before the receipt is done.
        const done = (db.prepare("SELECT status FROM receipts WHERE seq = ?").get(seq) as { status: string } | undefined)?.status === "done";
        const row = db.prepare("UPDATE fixes SET sent_at = ? WHERE receipt_seq = ? AND sent_at IS NULL RETURNING message").get(now(), seq) as { message: string } | undefined;
        if (row) return row.message;
        if (done) return null;
      } else if (Date.now() - start > NO_RECEIPT_MS) return null;
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally {
    db.prepare("DELETE FROM fix_waits WHERE agent_id = ? AND worktree = ? AND session = ? AND pid = ? AND at = ?").run(s.agentId, s.worktree, s.session, process.pid, began);
  }
}
