/**
 * A whole job (Phase 24): its records, and what the hooks of an open session
 * do in its folder. core/jobrun.ts runs it. A session gets what it has to do
 * from `job_turns`: its prompt hook or its waiting hook takes it, its stop
 * hook says that the turn ended.
 */
import { uptime } from "node:os";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { startInBackground } from "./background.js";
import type { Allowed } from "./bounds.js";
import type { CommandResult } from "./projectcmds.js";
import type { Finding } from "./contract/check.js";
import { alive } from "./runs.js";
import { redactSecrets } from "./secrets.js";

export const JOB_MINUTES = 120;
export const JOB_MINUTES_MAX = 360;
export const JOB_STARTS_PER_HOUR = 12;
/** The hooks' words are cut at 10,000 characters by the agent (its docs, 2026-12-25). */
export const SESSION_BRIEF_MAX = 9000;
/** What a message to a session begins with, so that a hook knows changehop's own words. */
export const JOB_MARK = /changehop job \d+, step \d+/;
/** What the person types once in the session's window. */
export const SESSION_PROMPT = "Do your steps of the changehop job.";
const NOT_READY = 'This folder belongs to a changehop job, and your step is not ready yet. Change nothing and use no tools: answer only "Ready." and end your turn. changehop wakes you when it is your turn.';
const CUT_OFF = "You were cut off while you worked on this. What you had written is in this folder: look at it first (`git status`, `git diff`), then go on from there.";
/** So long after the yes a job may be without its process. */
const STARTS_WITHIN_MS = 60_000;
const POLL_MS = 400;

/** "paused": not over, and nothing works on it until the person lets it go on. */
export type JobStatus = "running" | "paused" | "done" | "incomplete" | "stopped";
export type StepStatus = "waiting" | "running" | "done" | "question" | "failed" | "skipped" | "stopped";

/** What held before the job, so that only the last step has to repair it. */
export interface JobBefore {
  failed: CommandResult[];
  /** contractKey of each call that did not fit. */
  contract: string[];
}

/** What was checked on the finished branch. */
export interface JobFinal {
  commands: CommandResult[];
  contract: Finding[];
  notAllChecked: boolean;
}

export interface Job {
  seq: number;
  worktree: string;
  task: string;
  branch: string;
  baseCommit: string;
  createdAt: string;
  finishedAt: string | null;
  status: JobStatus;
  why: string | null;
  minutes: number;
  tries: number;
  perHour: number;
  allow: Allowed[];
  before: JobBefore | null;
  final: JobFinal | null;
  /** Time that does not count: the computer slept, or everything waited for a usage limit. */
  pausedMs: number;
}

export interface JobStep {
  jobSeq: number;
  n: number;
  agentId: string;
  task: string;
  folders: string[];
  after: number[];
  status: StepStatus;
  branch: string | null;
  worktree: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  tries: number;
  commitHash: string | null;
  says: string | null;
  questions: string[];
  files: string[];
  look: string[];
  why: string | null;
  /** The commit its branch began at. */
  startCommit: string | null;
  /** Why it waits in the middle, and until when. */
  waitsWhy: string | null;
  waitsUntil: string | null;
  /** The person allowed its work, which the yes to the job did not cover. */
  allowedAt: string | null;
}

export interface JobFolder {
  jobSeq: number;
  agentId: string;
  worktree: string;
  setup: string[];
  session: string | null;
  joinedAt: string | null;
}

type Row = Record<string, unknown>;
const json = <T>(v: unknown): T => JSON.parse(v as string) as T;

const toJob = (r: Row): Job => ({
  seq: r.seq as number, worktree: r.worktree as string, task: r.task as string, branch: r.branch as string, baseCommit: r.base_commit as string,
  createdAt: r.created_at as string, finishedAt: r.finished_at as string | null, status: r.paused_at && r.status === "running" ? "paused" : (r.status as JobStatus), why: r.why as string | null,
  minutes: r.minutes as number, tries: r.tries as number, perHour: r.per_hour as number, allow: json(r.allow), before: r.before ? json(r.before) : null, final: r.final ? json(r.final) : null, pausedMs: r.paused_ms as number,
});

const toStep = (r: Row): JobStep => ({
  jobSeq: r.job_seq as number, n: r.n as number, agentId: r.agent_id as string, task: r.task as string, folders: json(r.folders), after: json(r.after), status: r.status as StepStatus,
  branch: r.branch as string | null, worktree: r.worktree as string | null, startedAt: r.started_at as string | null, finishedAt: r.finished_at as string | null, tries: r.tries as number,
  commitHash: r.commit_hash as string | null, says: r.says as string | null, questions: json(r.questions), files: json(r.files), look: json(r.look), why: r.why as string | null,
  startCommit: r.start_commit as string | null, waitsWhy: r.waits_why as string | null, waitsUntil: r.waits_until as string | null, allowedAt: r.allowed_at as string | null,
});

const toFolder = (r: Row): JobFolder => ({ jobSeq: r.job_seq as number, agentId: r.agent_id as string, worktree: r.worktree as string, setup: json(r.setup), session: r.session as string | null, joinedAt: r.joined_at as string | null });

/** A job whose process is gone (a restart, a crash) is paused: see resumeJob. */
function noticeDeadJobs(db: Db): void {
  const r = db.prepare("SELECT seq, owner_pid, coalesce(beat_at, created_at) AS at FROM jobs WHERE status = 'running' AND paused_at IS NULL").get() as { seq: number; owner_pid: number | null; at: string } | undefined;
  if (!r || (r.owner_pid === null ? Date.now() - Date.parse(r.at) < STARTS_WITHIN_MS : alive(r.owner_pid, `job-run ${r.seq}`))) return;
  pauseJob(db, r.seq, "changehop was closed before the job was done, for example by a restart.", r.owner_pid);
}

/** Nothing works on it from now on; what is there stays as it is. `owner`: only while it has this process. */
export function pauseJob(db: Db, seq: number, why: string, owner: number | null = process.pid): boolean {
  return db.prepare("UPDATE jobs SET paused_at = ?, why = ? WHERE seq = ? AND status = 'running' AND paused_at IS NULL AND owner_pid IS ?").run(now(), why, seq, owner).changes > 0;
}

/** Its process, which outlives the command or hook that starts it. */
export const startJob = (root: string, seq: number, env: Readonly<Record<string, string | undefined>>): void => startInBackground({ args: ["job-run", String(seq)], cwd: root, root, env, log: "jobs.log" });

/** Let a paused job go on: the caller starts its process. The time in between does not count. False when another one was faster. */
export function resumeJob(db: Db, seq: number): boolean {
  const r = db.prepare("SELECT coalesce(beat_at, created_at) AS at FROM jobs WHERE seq = ?").get(seq) as { at: string };
  return db.prepare("UPDATE jobs SET paused_at = NULL, why = NULL, owner_pid = NULL, paused_ms = paused_ms + ?, beat_at = ? WHERE seq = ? AND status = 'running' AND paused_at IS NOT NULL").run(Math.max(0, Date.now() - Date.parse(r.at)), now(), seq).changes > 0;
}

export function loadJob(db: Db, seq?: number): Job | null {
  noticeDeadJobs(db);
  const r = (seq === undefined ? db.prepare("SELECT * FROM jobs ORDER BY seq DESC LIMIT 1").get() : db.prepare("SELECT * FROM jobs WHERE seq = ?").get(seq)) as Row | undefined;
  return r ? toJob(r) : null;
}

/** The job that has not ended: it runs, or is paused. */
export function unfinishedJob(db: Db): Job | null {
  noticeDeadJobs(db);
  const r = db.prepare("SELECT * FROM jobs WHERE status = 'running'").get() as Row | undefined;
  return r ? toJob(r) : null;
}

export const isRunning = (db: Db, seq: number): boolean => db.prepare("SELECT 1 FROM jobs WHERE seq = ? AND status = 'running' AND paused_at IS NULL").get(seq) !== undefined;
const isUnfinished = (db: Db, seq: number): boolean => db.prepare("SELECT 1 FROM jobs WHERE seq = ? AND status = 'running'").get(seq) !== undefined;
export const jobSteps = (db: Db, seq: number): JobStep[] => (db.prepare("SELECT * FROM job_steps WHERE job_seq = ? ORDER BY n").all(seq) as Row[]).map(toStep);
export const jobFolders = (db: Db, seq: number): JobFolder[] => (db.prepare("SELECT * FROM job_folders WHERE job_seq = ?").all(seq) as Row[]).map(toFolder);

const COLUMNS = { status: "status", branch: "branch", worktree: "worktree", startedAt: "started_at", finishedAt: "finished_at", tries: "tries", commitHash: "commit_hash", says: "says", questions: "questions", files: "files", look: "look", why: "why", startCommit: "start_commit", waitsWhy: "waits_why", waitsUntil: "waits_until", allowedAt: "allowed_at" } as const;

export function setJobStep(db: Db, jobSeq: number, n: number, what: Partial<Pick<JobStep, keyof typeof COLUMNS>>): void {
  const keys = Object.keys(what) as Array<keyof typeof COLUMNS>;
  const value = (v: unknown) => (Array.isArray(v) ? JSON.stringify(v) : (v as string | number | null));
  db.prepare(`UPDATE job_steps SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(", ")} WHERE job_seq = ? AND n = ?`).run(...keys.map((k) => value(what[k])), jobSeq, n);
}

/** Write how a job ended, unless it has ended already. Steps that were going are stopped, the others never started. */
export function endJob(db: Db, seq: number, status: Exclude<JobStatus, "running" | "paused">, why: string | null, final: JobFinal | null = null): boolean {
  const done = db.prepare("UPDATE jobs SET status = ?, why = ?, final = ?, finished_at = ?, paused_at = NULL WHERE seq = ? AND status = 'running'").run(status, why, final ? JSON.stringify(final) : null, now(), seq);
  if (!done.changes) return false;
  db.prepare("UPDATE job_steps SET status = 'stopped', finished_at = ?, why = coalesce(why, 'The job was stopped.') WHERE job_seq = ? AND status = 'running'").run(now(), seq);
  db.prepare("UPDATE job_steps SET status = 'skipped', why = coalesce(why, 'The job ended before it.') WHERE job_seq = ? AND status = 'waiting'").run(seq);
  return true;
}

/** Does this step wait only because its work holds what the yes to the job did not cover? */
export const canAllow = (s: JobStep): boolean => s.status === "question" && s.files.length > 0 && s.commitHash !== null && s.branch !== null;

/**
 * The person allows the work of a step that waits. Nothing is on the job's
 * branch by that: the job's process checks it there first. The steps that
 * waited for it are open again, and so is a job that had ended; the time in
 * between does not count. The caller starts the process. True when it has to.
 */
export function allowStep(db: Db, job: Job, n: number): boolean {
  return transaction(db, () => {
    const steps = jobSteps(db, job.seq);
    const step = steps.find((s) => s.n === n);
    if (!step) throw new BridgeError(`Job ${job.seq} has no step ${n}.`, "See its steps with `changehop job`.");
    if (!canAllow(step)) throw new BridgeError(`Step ${n} of job ${job.seq} does not wait for your permission.`, "See what waits with `changehop job`.");
    const now_ = db.prepare("SELECT status, finished_at AS at FROM jobs WHERE seq = ?").get(job.seq) as { status: string; at: string | null };
    if (now_.status === "stopped") throw new BridgeError(`Job ${job.seq} was stopped, and a stopped job does not go on.`, `Its work is on the branch ${step.branch}.`);
    const over = now_.status !== "running";
    if (over && db.prepare("SELECT 1 FROM jobs WHERE seq > ? OR status = 'running'").get(job.seq)) throw new BridgeError(`There is a newer job than ${job.seq}, so this one does not go on.`, `Its work is on the branch ${step.branch}.`);
    const open = new Set([n]);
    for (const s of steps) if (s.status === "skipped" && s.after.some((a) => open.has(a))) open.add(s.n);
    for (const x of open) setJobStep(db, job.seq, x, { status: "waiting", finishedAt: null, ...(x === n ? { allowedAt: now() } : { why: null }) });
    if (over) db.prepare("UPDATE jobs SET status = 'running', finished_at = NULL, final = NULL, why = NULL, owner_pid = NULL, paused_at = NULL, paused_ms = paused_ms + ?, beat_at = ? WHERE seq = ?").run(Math.max(0, Date.now() - Date.parse(now_.at!)), now(), job.seq);
    return over;
  });
}

/** What to say after `allowStep`. A paused job does not go on by a yes to one step. */
export const allowedText = (job: Job, on: "the command line" | "a page"): string =>
  job.status === "paused" ? `Allowed. Job ${job.seq} is still paused: ${on === "a page" ? "Continue" : "`changehop job continue`"} lets it go on.` : `Allowed. Job ${job.seq} goes on.`;

/** `changehop stop`: the process that runs the job sees this and starts nothing more. */
export function stopJob(db: Db, why: string): Job | null {
  const job = unfinishedJob(db);
  return job && endJob(db, job.seq, "stopped", why) ? job : null;
}

// ---------------------------------------------------------------- an open session

/** Is this folder one of a job's: the open session's, or the one of a step that changehop started? */
export function jobPlace(db: Db, worktree: string): { jobSeq: number; session: JobFolder | null } | null {
  const f = db.prepare("SELECT * FROM job_folders WHERE worktree = ?").get(worktree) as Row | undefined;
  if (f) return { jobSeq: f.job_seq as number, session: toFolder(f) };
  const s = db.prepare("SELECT job_seq FROM job_steps WHERE worktree = ? LIMIT 1").get(worktree) as { job_seq: number } | undefined;
  return s ? { jobSeq: s.job_seq, session: null } : null;
}

export interface Turn {
  seq: number;
  takenAt: string | null;
  endedAt: string | null;
  said: string | null;
  /** The session did not finish its turn, and why; it can still go on with it. */
  cut: string | null;
  /** It was cut by a usage limit. */
  limit: boolean;
  try: number;
}

/** An agent is given something to do. With `message` it waits for the session's hooks to take it. */
export function giveTurn(db: Db, t: { jobSeq: number; n: number; agentId: string; message: string | null; try?: number }): number {
  return Number(db.prepare("INSERT INTO job_turns (job_seq, n, agent_id, at, message, taken_at, try) VALUES (?, ?, ?, ?, ?, ?, ?)").run(t.jobSeq, t.n, t.agentId, now(), t.message, t.message === null ? now() : null, t.try ?? 1).lastInsertRowid);
}

export function readTurn(db: Db, seq: number): Turn {
  const r = db.prepare("SELECT seq, taken_at AS takenAt, ended_at AS endedAt, said, cut, cut_limit AS lim, coalesce(try, 1) AS try FROM job_turns WHERE seq = ?").get(seq) as unknown as Turn & { lim: number };
  return { ...r, limit: r.lim === 1 };
}

/** The last thing a session was given for this step. */
export function lastTurn(db: Db, jobSeq: number, n: number): Turn | null {
  const r = db.prepare("SELECT max(seq) AS seq FROM job_turns WHERE job_seq = ? AND n = ? AND (message IS NOT NULL OR ended_at IS NOT NULL)").get(jobSeq, n) as { seq: number | null };
  return r.seq === null ? null : readTurn(db, r.seq);
}

/** The session that began with this is gone: the next one gets it, with a note that there is work in the folder. */
const giveAgain = (db: Db, seq: number): void => void db.prepare("UPDATE job_turns SET taken_at = NULL, cut = NULL, cut_limit = 0, message = CASE WHEN instr(message, ?) THEN message ELSE message || char(10) || char(10) || ? END WHERE seq = ? AND ended_at IS NULL").run(CUT_OFF, CUT_OFF, seq);

/** After a restart no session is open any more. */
export function forgetSessionsBeforeStart(db: Db, jobSeq: number, started = Date.now() - uptime() * 1000): void {
  for (const t of db.prepare("SELECT seq, taken_at AS at FROM job_turns WHERE job_seq = ? AND message IS NOT NULL AND taken_at IS NOT NULL AND ended_at IS NULL").all(jobSeq) as Array<{ seq: number; at: string }>) if (Date.parse(t.at) < started) giveAgain(db, t.seq);
}

/** Nobody is to begin with it any more. */
export const withdrawTurn = (db: Db, seq: number): void => void db.prepare("UPDATE job_turns SET message = NULL WHERE seq = ? AND taken_at IS NULL").run(seq);

export function startsInLastHour(db: Db): number {
  return (db.prepare("SELECT count(*) AS n FROM job_turns WHERE at > ?").get(new Date(Date.now() - 3_600_000).toISOString()) as { n: number }).n;
}

/** Of several hooks of one session, exactly one gets it. */
function takeTurn(db: Db, f: JobFolder): string | null {
  const r = db.prepare("UPDATE job_turns SET taken_at = ? WHERE seq = (SELECT min(seq) FROM job_turns WHERE job_seq = ? AND agent_id = ? AND taken_at IS NULL AND message IS NOT NULL) AND EXISTS (SELECT 1 FROM jobs WHERE seq = job_seq AND status = 'running' AND paused_at IS NULL) RETURNING message").get(now(), f.jobSeq, f.agentId) as { message: string } | undefined;
  return r?.message ?? null;
}

const hasMore = (db: Db, f: JobFolder) => isUnfinished(db, f.jobSeq) && db.prepare("SELECT 1 FROM job_steps WHERE job_seq = ? AND agent_id = ? AND status IN ('waiting', 'running')").get(f.jobSeq, f.agentId) !== undefined;

/** The person typed something in the session: what to add for the agent, or "". */
export function sessionPrompt(db: Db, f: JobFolder, session: string | null, prompt: string): string {
  db.prepare("UPDATE job_folders SET session = ?, joined_at = coalesce(joined_at, ?) WHERE job_seq = ? AND agent_id = ?").run(session, now(), f.jobSeq, f.agentId);
  if (JOB_MARK.test(prompt)) return "";
  const open = db.prepare("SELECT seq FROM job_turns WHERE job_seq = ? AND agent_id = ? AND message IS NOT NULL AND taken_at IS NOT NULL AND ended_at IS NULL").get(f.jobSeq, f.agentId) as { seq: number } | undefined;
  // The line that opens a session, while one has a turn: that one is gone. Anything else: it goes on with its turn.
  if (open && prompt.includes(SESSION_PROMPT)) giveAgain(db, open.seq);
  else if (open) db.prepare("UPDATE job_turns SET cut = NULL, cut_limit = 0 WHERE seq = ?").run(open.seq);
  return takeTurn(db, f) ?? (hasMore(db, f) && prompt.includes(SESSION_PROMPT) ? NOT_READY : "");
}

/** The session did not finish its turn (an error, a usage limit): the turn stays open, since it can go on with it. */
export function sessionCut(db: Db, f: JobFolder, why: string, limit: boolean): void {
  db.prepare("UPDATE job_turns SET cut = ?, cut_limit = ? WHERE job_seq = ? AND agent_id = ? AND message IS NOT NULL AND taken_at IS NOT NULL AND ended_at IS NULL").run(redactSecrets(why).text.slice(0, 300), limit ? 1 : 0, f.jobSeq, f.agentId);
}

/** The session stopped: that ends the turn it was given. */
export function sessionStopped(db: Db, f: JobFolder, said: string | null): void {
  const text = said ? redactSecrets(said).text : null;
  db.prepare("UPDATE job_turns SET ended_at = ?, said = ?, cut = NULL, cut_limit = 0 WHERE seq = (SELECT max(seq) FROM job_turns WHERE job_seq = ? AND agent_id = ? AND taken_at IS NOT NULL) AND ended_at IS NULL").run(now(), text && text.length > 3000 ? `…${text.slice(-2999)}` : text, f.jobSeq, f.agentId);
}

/** Is a hook waiting in this folder, so that its session can be woken? */
export function sessionWaits(db: Db, f: JobFolder): boolean {
  const rows = db.prepare("SELECT pid FROM fix_waits WHERE agent_id = ? AND worktree = ?").all(f.agentId, f.worktree) as Array<{ pid: number }>;
  return rows.some((r) => alive(r.pid, "changehop"));
}

/** The waiting hook in a job's folder: until there is something to do, or never will be. A newer one of the same session takes its place. */
export async function waitForJob(db: Db, f: JobFolder, session: string): Promise<string | null> {
  const mine = Number(db.prepare("INSERT INTO fix_waits (agent_id, worktree, session, pid, at) VALUES (?, ?, ?, ?, ?)").run(f.agentId, f.worktree, session, process.pid, now()).lastInsertRowid);
  try {
    for (;;) {
      if (db.prepare("SELECT 1 FROM fix_waits WHERE agent_id = ? AND worktree = ? AND session = ? AND rowid > ?").get(f.agentId, f.worktree, session, mine)) return null;
      const message = takeTurn(db, f);
      if (message) return message;
      if (!hasMore(db, f)) return null;
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    db.prepare("DELETE FROM fix_waits WHERE rowid = ?").run(mine);
  }
}
