/**
 * The next step (Phase 22): the agent that goes on in this folder when
 * another one says it is done. Only the rows; core/next.ts starts the agent.
 */
import { now, transaction, type Db } from "./db.js";
import { turnIsOpen } from "./observed.js";
import type { SessionRow } from "./memory.js";

export interface Step {
  seq: number;
  worktree: string;
  to: string;
  /** What the person wants it to do, or null for "what the other one's work needs". */
  task: string | null;
  createdAt: string;
  status: "waiting" | "ready" | "done" | "off";
  receiptSeq: number | null;
}

const toStep = (r: Record<string, unknown>): Step => ({
  seq: r.seq as number, worktree: r.worktree as string, to: r.to_agent as string, task: r.task as string | null,
  createdAt: r.created_at as string, status: r.status as Step["status"], receiptSeq: r.receipt_seq as number | null,
});

/** The open one for this folder. */
export function openStep(db: Db, worktree: string): Step | null {
  const r = db.prepare("SELECT * FROM next_steps WHERE worktree = ? AND status IN ('waiting', 'ready')").get(worktree) as Record<string, unknown> | undefined;
  return r ? toStep(r) : null;
}

/** Another agent (or conversation) that is in the middle of a turn in this folder now. */
export function workingHere(db: Db, worktree: string): string | null {
  const rows = db.prepare("SELECT * FROM sessions WHERE worktree = ? ORDER BY last_at DESC LIMIT 20").all(worktree) as unknown as SessionRow[];
  return rows.find((s) => turnIsOpen(db, s))?.agent_id ?? null;
}

/** Name the next step. It is ready at once when another agent's finished work here was not handed over yet. */
export function setStep(db: Db, { worktree, to, task }: { worktree: string; to: string; task: string | null }): Step {
  return transaction(db, () => {
    db.prepare("UPDATE next_steps SET status = 'off' WHERE worktree = ? AND status IN ('waiting', 'ready')").run(worktree);
    const given = (db.prepare("SELECT max(receipt_seq) AS n FROM next_steps WHERE worktree = ? AND status = 'done'").get(worktree) as { n: number | null }).n ?? 0;
    const last = workingHere(db, worktree)
      ? undefined
      : (db.prepare("SELECT seq, agent_id FROM receipts WHERE worktree = ? AND status = 'done' AND seq > ? AND from_tree != to_tree ORDER BY seq DESC LIMIT 1").get(worktree, given) as { seq: number; agent_id: string } | undefined);
    const from = last && last.agent_id !== to ? last.seq : null;
    db.prepare("INSERT INTO next_steps (worktree, to_agent, task, created_at, status, receipt_seq, ready_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(worktree, to, task, now(), from ? "ready" : "waiting", from, from ? now() : null);
    return openStep(db, worktree)!;
  });
}

export function dropStep(db: Db, seq: number): void {
  db.prepare("UPDATE next_steps SET status = 'off' WHERE seq = ?").run(seq);
}

export function stepDone(db: Db, seq: number): void {
  db.prepare("UPDATE next_steps SET status = 'done' WHERE seq = ?").run(seq);
}

/** The person said yes to this step away from the terminal: `changehop next-run` may start it once, from the code they saw. */
export function sayYes(db: Db, seq: number, commit: string): void {
  db.prepare("UPDATE next_steps SET yes_at = ?, yes_commit = ? WHERE seq = ? AND status = 'ready'").run(now(), commit, seq);
}

/** Use that yes up. Null when there is none, or it is older than ten minutes: nobody waits for it any more. */
export function takeYes(db: Db, seq: number): { step: Step; commit: string } | null {
  const r = db.prepare("SELECT * FROM next_steps WHERE seq = ? AND status = 'ready' AND yes_at > ?").get(seq, new Date(Date.now() - 600_000).toISOString()) as Record<string, unknown> | undefined;
  if (!r || !db.prepare("UPDATE next_steps SET yes_at = NULL, yes_commit = NULL WHERE seq = ? AND yes_at = ?").run(seq, r.yes_at as string).changes) return null;
  return { step: toStep(r), commit: r.yes_commit as string };
}

/** An agent's receipt is done: the open step of that folder goes on from it, unless it is that agent's own. Returns who can go on. */
export function stepIsReady(db: Db, { worktree, agentId, receiptSeq }: { worktree: string; agentId: string; receiptSeq: number }): string | null {
  const step = openStep(db, worktree);
  if (!step || step.to === agentId) return null;
  db.prepare("UPDATE next_steps SET status = 'ready', receipt_seq = ?, ready_at = ? WHERE seq = ?").run(receiptSeq, now(), step.seq);
  return step.to;
}
