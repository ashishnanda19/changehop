/**
 * Phase 9: memory, so a session never starts from zero.
 *
 * Two sources, kept apart:
 * - facts, recorded by the agents' hooks after every turn (the session, how
 *   the turn ended) and read from git (what changed since the session began);
 * - notes, written by the agents themselves with save_progress (goal, steps
 *   done and left, decisions and why, approaches that failed, open questions).
 *
 * The approval rule holds: an agent's brief holds only its own sessions and
 * notes, unless the person turned solo mode on, which is their approval for
 * every agent's to reach every agent's next session.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { listAgents } from "./agents.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { fileHash } from "./filehash.js";
import { changedBetween, currentCommit, numstat, tryGit, worktreeTree } from "./git.js";
import { isDataPath } from "./location.js";
import { activeAt, askedIn, didWork, editedLast, lastNote, reportedIn, turnIsOpen } from "./observed.js";
import { mainLines, projectStory, type StoryLine } from "./projectstory.js";
import { findSecret, isSecretFile, readEnvValues, redactSecrets } from "./secrets.js";
import { captureEnabled, formatRequestId, insideWorktree } from "./work.js";
import { ago, matchesWords, STOP, taskWords } from "./words.js";
import { askedText } from "./told.js";

export const MEMORY_KINDS = ["goal", "done", "next", "decision", "failed", "question"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** Kinds that describe the code, so a change to their files may make them wrong. Progress notes describe the work as it was. */
const AGING: ReadonlySet<MemoryKind> = new Set(["decision", "failed", "question"]);

/** The short brief a new session gets: under 1,000 tokens at 3 to 4 characters a token. */
export const BRIEF_MAX = 3000;
/** The brief for a conversation the person comes back to: it knows the rest. */
const SINCE_MAX = 2000;
const LAST_MESSAGE_MAX = 600;
const NOTE_MAX = 300;

export interface MemoryFile {
  path: string;
  /** The file's git blob hash when the memory was saved, or "missing". */
  hash: string;
}

export interface Memory {
  seq: number;
  id: string;
  kind: MemoryKind;
  text: string;
  why: string | null;
  files: MemoryFile[];
  agentId: string;
  session: string | null;
  worktree: string;
  goalSeq: number | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  edited: boolean;
  /** For a goal: the agent said that it is done (closed goals may also have been replaced). */
  finished: boolean;
  /** Files that changed since it was saved, or null. */
  outdated: string[] | null;
}

interface MemoryRow {
  seq: number;
  kind: MemoryKind;
  text: string;
  why: string | null;
  files: string;
  agent_id: string;
  session: string | null;
  worktree: string;
  goal_seq: number | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  edited: number;
  finished: number;
  outdated: string | null;
}

export const formatMemoryId = (seq: number) => `m${seq}`;

export function parseMemoryId(raw: string): number {
  const m = /^m?(\d+)$/i.exec(raw.trim());
  if (!m) throw new BridgeError(`"${raw}" is not a memory id.`, "Memory ids look like m3. Run `changehop memory` to list them.");
  return Number(m[1]);
}

function toMemory(r: MemoryRow): Memory {
  return {
    seq: r.seq,
    id: formatMemoryId(r.seq),
    kind: r.kind,
    text: r.text,
    why: r.why,
    files: JSON.parse(r.files) as MemoryFile[],
    agentId: r.agent_id,
    session: r.session,
    worktree: r.worktree,
    goalSeq: r.goal_seq,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
    edited: r.edited === 1,
    finished: r.finished === 1,
    outdated: r.outdated === null ? null : (JSON.parse(r.outdated) as string[]),
  };
}

// ---------------------------------------------------------------------------
// Solo mode
// ---------------------------------------------------------------------------

export function soloEnabled(db: Db): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'solo'").get() as { value: string } | undefined;
  return row?.value === "on";
}

/** What sharing means, in plain words, for every place that asks for it or suggests it. */
export const SHARING = {
  what: "what you type to the agents, the files each session changed, and the notes they save",
  who: "every agent set up in this project, and so the companies behind them, as with anything else an agent reads",
  off: "Your agents do not share what they know: one that comes after another starts without it. If you use one at a time, turn sharing on with `changehop solo on`. It asks first.",
} as const;

export function setSolo(db: Db, on: boolean): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('solo', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(on ? "on" : "off");
}

// ---------------------------------------------------------------------------
// Sessions: facts from the hooks and git
// ---------------------------------------------------------------------------

export interface TurnEnd {
  /** The agent's session or conversation id; null when its hook does not say. */
  session: string | null;
  ended: "finished" | "cut" | "cancelled";
  /** Why a turn was cut short, as the agent names it (e.g. "rate_limit"). */
  why?: string | null;
  /** The error as the person sees it. */
  detail?: string | null;
  /** A usage limit of the person's plan cut it. */
  limit?: boolean;
  /** The agent's last message, if its hook sends it. */
  lastMessage?: string | null;
  /** Its own tasks still ran in the background, if its hook says so. */
  background?: boolean;
}

export interface SessionRow {
  agent_id: string;
  session: string;
  worktree: string;
  started_at: string;
  start_head: string | null;
  start_tree: string | null;
  last_at: string;
  last_head: string | null;
  last_tree: string | null;
  turns: number;
  ended: TurnEnd["ended"] | null;
  ended_why: string | null;
  last_message: string | null;
  /** SessionFiles as JSON, written at the end of each turn. */
  files: string | null;
  /** When its last turn began; null for a session that was only opened, or from before changehop recorded it. */
  turn_began_at: string | null;
  /** When it last finished a turn, and the code then (core/receipt.ts). */
  done_at: string | null;
  done_tree: string | null;
}

const sessionKey = (session: string | null) => session ?? "";

/** The tree the last recorded session in this worktree ended on: where a session with no recorded start began. */
function lastKnownTree(db: Db, worktree: string): { head: string | null; tree: string | null } {
  const row = db.prepare("SELECT last_head, last_tree FROM sessions WHERE worktree = ? AND last_tree IS NOT NULL ORDER BY last_at DESC LIMIT 1").get(worktree) as
    | { last_head: string | null; last_tree: string | null }
    | undefined;
  return { head: row?.last_head ?? null, tree: row?.last_tree ?? null };
}

/**
 * Note where a session began, the first time changehop hears of it (its
 * deliver hook, at session start). Returns true for a session not seen before.
 */
export function startSession(db: Db, agentId: string, worktree: string, session: string | null): boolean {
  const key = sessionKey(session);
  if (db.prepare("SELECT 1 FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, key, worktree)) return false;
  const at = now();
  const head = currentCommit(worktree);
  const tree = worktreeTree(worktree);
  const result = db
    .prepare(
      `INSERT INTO sessions (agent_id, session, worktree, started_at, start_head, start_tree, last_at, last_head, last_tree, turns)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT DO NOTHING`,
    )
    .run(agentId, key, worktree, at, head, tree, at, head, tree);
  return result.changes > 0;
}

/** Note that a turn began (its time only), so that one that never ends can be told from one that did. */
export function beginTurn(db: Db, agentId: string, worktree: string, session: string | null): void {
  db.prepare("UPDATE sessions SET turn_began_at = ? WHERE agent_id = ? AND session = ? AND worktree = ?").run(now(), agentId, sessionKey(session), worktree);
}

/** Record one turn of a session: when, how it ended, and the state of the code. Run by the stop and checkpoint hooks. */
export function recordTurn(db: Db, agentId: string, worktree: string, turn: TurnEnd): void {
  const key = sessionKey(turn.session);
  const at = now();
  const head = currentCommit(worktree);
  const tree = worktreeTree(worktree);
  let message: string | null = null;
  if (turn.lastMessage && captureEnabled(db)) {
    message = redactSecrets(turn.lastMessage.trim(), readEnvValues([worktree])).text;
    if (message.length > LAST_MESSAGE_MAX) message = `${message.slice(0, LAST_MESSAGE_MAX - 1)}…`;
  }
  transaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, key, worktree);
    if (!exists) {
      const start = lastKnownTree(db, worktree);
      db.prepare(
        `INSERT INTO sessions (agent_id, session, worktree, started_at, start_head, start_tree, last_at, last_head, last_tree, turns)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      ).run(agentId, key, worktree, at, start.head, start.tree, at, head, tree);
    }
    db.prepare(
      `UPDATE sessions SET last_at = ?, last_head = ?, last_tree = ?, turns = turns + 1, ended = ?, ended_why = ?,
         last_message = coalesce(?, last_message)
       WHERE agent_id = ? AND session = ? AND worktree = ?`,
    ).run(at, head, tree, turn.ended, turn.why ?? null, message, agentId, key, worktree);
  });
  rememberFiles(db, agentId, worktree, key);
}

const FILES_KEPT = 300;

/** What a session changed, kept in the database: git may delete the snapshots it was read from after about two weeks. */
export interface SessionFiles {
  total: number;
  /** At most FILES_KEPT. `own`: a hook saw this session edit it. */
  files: Array<FileStat & { own: boolean }>;
}

/** Files this session's hooks saw it edit: before the edit (guard), or after it while capture is on. */
export function filesSeenEdited(db: Db, s: Pick<SessionRow, "agent_id" | "session" | "worktree">): Set<string> {
  const rows = db
    .prepare(
      `SELECT path FROM file_claims WHERE agent_id = :agent AND worktree = :worktree AND session = :session
       UNION SELECT e.path FROM file_edits e JOIN requests q ON q.seq = e.request_seq
       WHERE q.agent_id = :agent AND q.worktree = :worktree AND q.conversation = :session`,
    )
    .all({ agent: s.agent_id, worktree: s.worktree, session: s.session }) as Array<{ path: string }>;
  return new Set(rows.map((r) => r.path));
}

export function storedFiles(s: Pick<SessionRow, "files">): SessionFiles | null {
  return s.files === null ? null : (JSON.parse(s.files) as SessionFiles);
}

function rememberFiles(db: Db, agentId: string, worktree: string, key: string): void {
  const row = db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, key, worktree) as SessionRow | undefined;
  const files = row ? sessionFiles(worktree, row) : null;
  // Unknown now (no recorded start, or git lost it): keep what an earlier turn stored.
  if (!row || !files) return;
  const seen = filesSeenEdited(db, row);
  for (const f of storedFiles(row)?.files ?? []) if (f.own) seen.add(f.path);
  const kept: SessionFiles = { total: files.length, files: files.slice(0, FILES_KEPT).map((f) => ({ ...f, own: seen.has(f.path) })) };
  db.prepare("UPDATE sessions SET files = ? WHERE agent_id = ? AND session = ? AND worktree = ?").run(JSON.stringify(kept), agentId, key, worktree);
}

function latestSession(db: Db, agentId: string, worktree: string): SessionRow | null {
  return (db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND worktree = ? ORDER BY last_at DESC LIMIT 1").get(agentId, worktree) as SessionRow | undefined) ?? null;
}

export interface FileStat {
  path: string;
  added: number | null;
  removed: number | null;
}

/** Files that differ between a session's start and its last turn, with lines added and removed. */
export function sessionFiles(worktree: string, s: SessionRow): FileStat[] | null {
  if (!s.start_tree || !s.last_tree) return null;
  if (s.start_tree === s.last_tree) return [];
  const out = numstat(worktree, s.start_tree, s.last_tree);
  if (out === null) {
    const names = changedBetween(worktree, s.start_tree, s.last_tree);
    return names === null ? null : names.map((path) => ({ path, added: null, removed: null }));
  }
  return out
    .map((line) => {
      const [a, r, ...rest] = line.split("\t");
      return { path: rest.join("\t"), added: a === "-" ? null : Number(a), removed: r === "-" ? null : Number(r) };
    })
    .filter((f) => f.path && !isDataPath(f.path));
}

export function sessionCommits(worktree: string, s: SessionRow): string[] {
  if (!s.start_head || !s.last_head || s.start_head === s.last_head) return [];
  const out = tryGit(worktree, ["log", "--format=%h %s", "-n", "5", `${s.start_head}..${s.last_head}`]);
  return out ? out.split("\n").filter(Boolean) : [];
}

// ---------------------------------------------------------------------------
// Text search (SQLite FTS5), with a plain fallback
// ---------------------------------------------------------------------------

const searchReady = new WeakMap<Db, boolean>();

/** Is full-text search available? It is created on first use, outside the migrations (see db.ts, migration 20). */
export function memorySearchAvailable(db: Db): boolean {
  const known = searchReady.get(db);
  if (known !== undefined) return known;
  let ok = false;
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS memory_search USING fts5(text, why, files, content='memories', content_rowid='seq', tokenize='porter unicode61');");
    ok = true;
  } catch {
    ok = false;
  }
  searchReady.set(db, ok);
  return ok;
}

/** Search words for FTS: plain words, no stop words; FTS stems them itself. */
function searchTerms(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 20);
}

/** Memory seqs matching the text, best first. Rebuilds the index first: memories are few, and this keeps it right without triggers. */
function searchSeqs(db: Db, text: string): number[] {
  const terms = searchTerms(text);
  if (!terms.length) return [];
  if (memorySearchAvailable(db)) {
    try {
      db.exec("INSERT INTO memory_search(memory_search) VALUES('rebuild');");
      const query = terms.map((t) => `"${t}"`).join(" OR ");
      return (db.prepare("SELECT rowid AS seq FROM memory_search WHERE memory_search MATCH ? ORDER BY bm25(memory_search) LIMIT 200").all(query) as Array<{ seq: number }>).map((r) => r.seq);
    } catch {
      // Fall through to the plain search.
    }
  }
  const words = taskWords(text);
  const rows = db.prepare("SELECT seq, text, why, files FROM memories ORDER BY seq DESC").all() as Array<{ seq: number; text: string; why: string | null; files: string }>;
  return rows.filter((r) => matchesWords(`${r.text} ${r.why ?? ""} ${r.files}`, words)).map((r) => r.seq);
}

// ---------------------------------------------------------------------------
// Reading memories
// ---------------------------------------------------------------------------

export interface MemoryFilter {
  /** Only these agents' memories; undefined for all. */
  agents?: string[] | undefined;
  worktree?: string | undefined;
  kinds?: readonly MemoryKind[] | undefined;
  open?: boolean | undefined;
}

export function listMemories(db: Db, filter: MemoryFilter = {}): Memory[] {
  const rows = db.prepare("SELECT * FROM memories ORDER BY seq DESC").all() as unknown as MemoryRow[];
  return rows
    .map(toMemory)
    .filter((m) => (filter.agents ? filter.agents.includes(m.agentId) : true))
    .filter((m) => (filter.worktree ? m.worktree === filter.worktree : true))
    .filter((m) => (filter.kinds ? filter.kinds.includes(m.kind) : true))
    .filter((m) => (filter.open ? m.closedAt === null : true));
}

export function loadMemory(db: Db, seq: number): Memory | null {
  const row = db.prepare("SELECT * FROM memories WHERE seq = ?").get(seq) as MemoryRow | undefined;
  return row ? toMemory(row) : null;
}

export function searchMemories(db: Db, text: string, filter: MemoryFilter = {}): Memory[] {
  const order = searchSeqs(db, text);
  const rank = new Map(order.map((seq, i) => [seq, i]));
  return listMemories(db, filter)
    .filter((m) => rank.has(m.seq))
    .sort((a, b) => rank.get(a.seq)! - rank.get(b.seq)!);
}

/** Mark decisions, failed approaches and questions whose files changed since they were saved. Returns how many were newly marked. */
export function refreshOutdated(db: Db): number {
  const rows = db.prepare("SELECT seq, kind, files, worktree FROM memories WHERE outdated IS NULL AND closed_at IS NULL AND files != '[]'").all() as Array<{
    seq: number;
    kind: MemoryKind;
    files: string;
    worktree: string;
  }>;
  let marked = 0;
  const mark = db.prepare("UPDATE memories SET outdated = ? WHERE seq = ?");
  for (const r of rows) {
    if (!AGING.has(r.kind) || !existsSync(r.worktree)) continue;
    const changed = (JSON.parse(r.files) as MemoryFile[]).filter((f) => fileHash(r.worktree, f.path) !== f.hash).map((f) => f.path);
    if (changed.length) {
      mark.run(JSON.stringify(changed), r.seq);
      marked++;
    }
  }
  return marked;
}

// ---------------------------------------------------------------------------
// save_progress: the agent's own notes
// ---------------------------------------------------------------------------

const note = z.string().trim().min(1, "must not be empty").max(NOTE_MAX, `must be at most ${NOTE_MAX} characters`);
const fileList = z.array(z.string().trim().min(1).max(500)).max(30, "must list at most 30 files");

export const progressInputSchema = z
  .object({
    goal: note.optional().describe("What the work is for, in one sentence. Give it once per piece of work; later saves can leave it out."),
    done: z.array(note).max(10).optional().describe("Steps finished since your last save, one sentence each."),
    next: z.array(note).max(10).optional().describe("Steps still to do, in order. Replaces the list from your last save."),
    decisions: z
      .array(z.object({ decision: note, why: note.optional(), files: fileList.optional() }).strict())
      .max(10)
      .optional()
      .describe("Choices the next session must keep, each with the reason."),
    failed: z
      .array(z.object({ tried: note, why: note.optional(), files: fileList.optional() }).strict())
      .max(10)
      .optional()
      .describe("Approaches you tried that did not work, and why, so nobody tries them again."),
    questions: z.array(note).max(10).optional().describe("Open questions. Replaces the list from your last save."),
    files: fileList.optional().describe("Files these notes are about, relative to the repository."),
    finished: z.boolean().optional().describe("true when the goal is done: its next steps and questions are closed."),
  })
  .strict();

export type ProgressInput = z.infer<typeof progressInputSchema>;

export interface ProgressContext {
  db: Db;
  agentId: string;
  worktree: string;
}

export interface ProgressResult {
  goal: Memory | null;
  saved: Memory[];
  closed: number;
}

/** Whose memories this agent may see: its own, or every agent's in solo mode. */
export function visibleAgents(db: Db, agentId: string): string[] | undefined {
  return soloEnabled(db) ? undefined : [agentId];
}

/** The open goal in this worktree that the agent continues: its own, or any agent's in solo mode. */
export function openGoal(db: Db, agentId: string, worktree: string): Memory | null {
  return listMemories(db, { agents: visibleAgents(db, agentId), worktree, kinds: ["goal"], open: true })[0] ?? null;
}

export function saveProgress(ctx: ProgressContext, raw: unknown): ProgressResult {
  const parsed = progressInputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new BridgeError(`save_progress was not saved: ${issues}.`, 'Send short notes, e.g. {"goal": "...", "done": ["..."], "next": ["..."]}. Nothing was stored.');
  }
  const input = parsed.data;
  const any = input.goal || input.done?.length || input.next || input.decisions?.length || input.failed?.length || input.questions || input.files?.length || input.finished;
  if (!any) throw new BridgeError("save_progress was not saved: it had nothing in it.", "Give at least one of goal, done, next, decisions, failed, questions or finished.");

  const fields = [
    ...(input.goal ? [{ field: "goal", value: input.goal }] : []),
    ...(input.done ?? []).map((value, i) => ({ field: `done[${i}]`, value })),
    ...(input.next ?? []).map((value, i) => ({ field: `next[${i}]`, value })),
    ...(input.questions ?? []).map((value, i) => ({ field: `questions[${i}]`, value })),
    ...(input.decisions ?? []).flatMap((d, i) => [{ field: `decisions[${i}]`, value: d.decision }, ...(d.why ? [{ field: `decisions[${i}].why`, value: d.why }] : [])]),
    ...(input.failed ?? []).flatMap((f, i) => [{ field: `failed[${i}]`, value: f.tried }, ...(f.why ? [{ field: `failed[${i}].why`, value: f.why }] : [])]),
  ];
  const secret = findSecret(fields, readEnvValues([ctx.worktree]));
  if (secret) {
    throw new BridgeError(`save_progress was not saved: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`, "Say it without the value, then save again. Nothing was stored.");
  }

  const problems: string[] = [];
  const files = (list: string[] | undefined, where: string): MemoryFile[] =>
    (list ?? []).flatMap((f, j) => {
      const rel = insideWorktree(ctx.worktree, f);
      if (rel === null) {
        problems.push(`${where}[${j}] "${f}" is not inside the repository`);
        return [];
      }
      return [{ path: rel, hash: fileHash(ctx.worktree, rel) }];
    });
  const shared = files(input.files, "files");
  const decisions = (input.decisions ?? []).map((d, i) => ({ ...d, files: d.files ? files(d.files, `decisions[${i}].files`) : shared }));
  const failed = (input.failed ?? []).map((f, i) => ({ ...f, files: f.files ? files(f.files, `failed[${i}].files`) : shared }));
  if (problems.length) throw new BridgeError(`save_progress was not saved: ${problems.join("; ")}.`, "Give paths relative to the repository root. Nothing was stored.");

  const { db, agentId, worktree } = ctx;
  return transaction(db, () => {
    const at = now();
    const session = latestSession(db, agentId, worktree)?.session ?? null;
    const insert = db.prepare(
      "INSERT INTO memories (kind, text, why, files, agent_id, session, worktree, goal_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const add = (kind: MemoryKind, text: string, why: string | null, list: MemoryFile[], goalSeq: number | null) =>
      Number(insert.run(kind, text, why, JSON.stringify(list), agentId, session, worktree, goalSeq, at, at).lastInsertRowid);
    const saved: number[] = [];
    let closed = 0;
    const close = (sql: string, ...params: Array<string | number>) => {
      closed += Number(db.prepare(sql).run(at, ...params).changes);
    };

    let goal = openGoal(db, agentId, worktree);
    if (input.goal && (!goal || goal.text !== input.goal)) {
      // A new goal: the open one this agent continued is replaced, with its open steps and questions.
      if (goal) {
        close("UPDATE memories SET closed_at = ? WHERE closed_at IS NULL AND (seq = ? OR (goal_seq = ? AND kind IN ('next', 'question')))", goal.seq, goal.seq);
      }
      const seq = add("goal", input.goal, null, shared, null);
      saved.push(seq);
      goal = loadMemory(db, seq);
    }
    const goalSeq = goal?.seq ?? null;
    const scope = goalSeq === null ? "goal_seq IS NULL AND agent_id = ? AND worktree = ?" : "goal_seq = ?";
    const scopeParams: Array<string | number> = goalSeq === null ? [agentId, worktree] : [goalSeq];
    for (const text of input.done ?? []) saved.push(add("done", text, null, shared, goalSeq));
    if (input.next) {
      close(`UPDATE memories SET closed_at = ? WHERE closed_at IS NULL AND kind = 'next' AND ${scope}`, ...scopeParams);
      for (const text of input.next) saved.push(add("next", text, null, shared, goalSeq));
    }
    if (input.questions) {
      close(`UPDATE memories SET closed_at = ? WHERE closed_at IS NULL AND kind = 'question' AND ${scope}`, ...scopeParams);
      for (const text of input.questions) saved.push(add("question", text, null, shared, goalSeq));
    }
    for (const d of decisions) saved.push(add("decision", d.decision, d.why ?? null, d.files, goalSeq));
    for (const f of failed) saved.push(add("failed", f.tried, f.why ?? null, f.files, goalSeq));
    if (input.finished && goalSeq !== null) {
      db.prepare("UPDATE memories SET finished = 1 WHERE seq = ?").run(goalSeq);
      close("UPDATE memories SET closed_at = ? WHERE closed_at IS NULL AND (seq = ? OR (goal_seq = ? AND kind IN ('next', 'question')))", goalSeq, goalSeq);
    }
    return { goal: goalSeq === null ? null : loadMemory(db, goalSeq), saved: saved.map((s) => loadMemory(db, s)!), closed };
  });
}

/** Has this agent saved notes since its latest session began? (For the stop hook's one reminder.) */
export function notesThisSession(db: Db, agentId: string, worktree: string, session: string | null): boolean {
  const s = db.prepare("SELECT started_at FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, sessionKey(session), worktree) as { started_at: string } | undefined;
  if (!s) return false;
  return db.prepare("SELECT 1 FROM memories WHERE agent_id = ? AND worktree = ? AND created_at >= ?").get(agentId, worktree, s.started_at) !== undefined;
}

/** Did this session change files (from its start to its last turn)? */
export function sessionChangedFiles(db: Db, agentId: string, worktree: string, session: string | null): string[] {
  const s = db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, sessionKey(session), worktree) as SessionRow | undefined;
  return s ? (sessionFiles(worktree, s) ?? []).map((f) => f.path) : [];
}

// ---------------------------------------------------------------------------
// The person's control
// ---------------------------------------------------------------------------

function mustLoad(db: Db, seq: number): Memory {
  const m = loadMemory(db, seq);
  if (!m) throw new BridgeError(`There is no memory ${formatMemoryId(seq)}.`, "Run `changehop memory` to list them.");
  return m;
}

export function editMemory(db: Db, seq: number, text: string, why: string | null | undefined): Memory {
  const m = mustLoad(db, seq);
  const value = note.safeParse(text);
  if (!value.success) throw new BridgeError(`The new text ${value.error.issues[0]!.message}.`, `Give the corrected text in quotes, at most ${NOTE_MAX} characters.`);
  const reason = why === undefined ? m.why : why;
  const secret = findSecret([{ field: "the text", value: value.data }, ...(reason ? [{ field: "the reason", value: reason }] : [])], readEnvValues([m.worktree]));
  if (secret) throw new BridgeError(`Not saved: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`, "Say it without the value.");
  const files = m.files.map((f) => ({ path: f.path, hash: fileHash(m.worktree, f.path) }));
  db.prepare("UPDATE memories SET text = ?, why = ?, files = ?, edited = 1, outdated = NULL, updated_at = ? WHERE seq = ?").run(value.data, reason ?? null, JSON.stringify(files), now(), seq);
  return mustLoad(db, seq);
}

/** The person says it still holds: its files' hashes are refreshed and the outdated mark cleared. */
export function keepMemory(db: Db, seq: number): Memory {
  const m = mustLoad(db, seq);
  const files = m.files.map((f) => ({ path: f.path, hash: fileHash(m.worktree, f.path) }));
  db.prepare("UPDATE memories SET files = ?, outdated = NULL, updated_at = ? WHERE seq = ?").run(JSON.stringify(files), now(), seq);
  return mustLoad(db, seq);
}

export function deleteMemory(db: Db, seq: number): Memory {
  const m = mustLoad(db, seq);
  db.prepare("DELETE FROM memories WHERE seq = ?").run(seq);
  // SQLite gives a deleted last number out again: a new note must not be pinned by it.
  db.prepare("DELETE FROM story_marks WHERE line = ?").run(m.id);
  return m;
}

// ---------------------------------------------------------------------------
// The short brief
// ---------------------------------------------------------------------------

/** "continue", "go on", "keep going", "resume", "carry on", "proceed", "finish it": a prompt that carries on, not a new goal. */
export function isContinuation(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!?…]+$/, "");
  return /^(please )?(continue|go on|keep going|resume|carry on|proceed|next|go ahead|finish( it| up| the task| the job)?|pick up where (you|we) left off)( please)?$/.test(t);
}

export interface InstructionFiles {
  /** Every instruction file any agent reads (paths, or a folder with a wildcard like "rules/*.md"). */
  all: readonly string[];
  /** The ones the receiving agent loads by itself. */
  reads: readonly string[];
}

export interface BriefScope {
  db: Db;
  root: string;
  worktree: string;
  agentId: string;
  /** What the person asked now; a continuation means "the goal". */
  task?: string | null | undefined;
  /** The session being started, left out of "the last session". */
  currentSession?: string | null | undefined;
  instructions?: InstructionFiles | undefined;
  /** What an agent's hooks cannot record, from its adapter: said about the session it ran. */
  limitsFor?: ((agentId: string) => readonly string[]) | undefined;
  /** For a conversation the person comes back to: only what is new since then. */
  since?: string | undefined;
}

export function expand(worktree: string, pattern: string): string[] {
  const star = pattern.indexOf("*");
  if (star === -1) return existsSync(join(worktree, pattern)) ? [pattern] : [];
  const dir = pattern.slice(0, pattern.lastIndexOf("/", star));
  const ext = pattern.slice(star + 1);
  try {
    return readdirSync(join(worktree, dir))
      .filter((f) => f.endsWith(ext))
      .sort()
      .map((f) => `${dir}/${f}`);
  } catch {
    return [];
  }
}

const SECTION_RE = /<!-- (?:changehop|bridge):start[^>]*-->[\s\S]*?<!-- (?:changehop|bridge):end -->/g;

interface RuleLine {
  file: string;
  line: number;
  text: string;
}

/** The project's own instruction lines, without changehop's sections and files. */
function instructionLines(worktree: string, files: string[]): { lines: RuleLine[]; sizes: Map<string, number> } {
  const lines: RuleLine[] = [];
  const sizes = new Map<string, number>();
  for (const file of files) {
    let text: string;
    try {
      if (statSync(join(worktree, file)).size > 512 * 1024) continue;
      text = readFileSync(join(worktree, file), "utf8");
    } catch {
      continue;
    }
    // changehop's own rule files are its guidance, not the project's.
    if (/(^|\/)(changehop|bridge)\.(md|mdc)$/.test(file)) continue;
    const kept = text.replace(SECTION_RE, (m) => "\n".repeat(m.split("\n").length - 1));
    const all = kept.split("\n");
    const own = all.filter((l) => l.trim()).length;
    if (!own) continue;
    sizes.set(file, all.length);
    all.forEach((l, i) => {
      const t = l.trim().replace(/^[-*>#\d.)\s]+/, "").trim();
      if (t.length >= 8 && !/^(---|```)/.test(l.trim())) lines.push({ file, line: i + 1, text: t });
    });
  }
  return { lines, sizes };
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function nameOf(db: Db, id: string): string {
  return listAgents(db).find((a) => a.id === id)?.displayName ?? id;
}

function endedText(s: SessionRow, open: boolean): string {
  if (s.turns === 0) return "none of its turns has a recorded end (it was closed or crashed, or it is still running), so what it changed is measured against the code as it is now";
  if (open) return "its last turn has no recorded end (it was closed or crashed, or it is still running), so what it changed is measured against the code as it is now";
  if (s.ended === "cut") return `cut off before it finished${s.ended_why ? ` (${s.ended_why})` : ""}`;
  if (s.ended === "cancelled") return "stopped before it finished";
  if (s.ended === "finished") return "its last turn finished";
  return "no turn recorded";
}

function fileStat(f: FileStat): string {
  return f.added === null ? f.path : `${f.path} (+${f.added} −${f.removed})`;
}

interface Section {
  /** Lower is dropped first when the brief is too long. */
  priority: number;
  head: string | null;
  lines: string[];
  /** Lines it keeps while another section still has more than its own. */
  floor?: number;
}

function render(sections: Section[]): string {
  return sections
    .filter((s) => s.lines.length || s.head)
    .map((s) => [...(s.head ? [s.head] : []), ...s.lines].join("\n"))
    .join("\n\n");
}

/** Cut lines from the least important sections until the brief fits: first those above each section's floor, then any. */
function fit(sections: Section[], max: number): string {
  let text = render(sections);
  while (text.length > max) {
    const above = sections.filter((s) => s.floor !== undefined && s.lines.length > s.floor);
    const candidates = above.length ? above : sections.filter((s) => s.lines.length > (s.head ? 1 : 0) || (s.lines.length && s.priority < 100));
    if (!candidates.length) break;
    const lowest = candidates.reduce((a, b) => (b.priority < a.priority ? b : a));
    if (lowest.lines.length > 1) lowest.lines.pop();
    else {
      lowest.lines = [];
      lowest.head = null;
    }
    text = render(sections);
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The goal a session continues: the agent's noted goal, else the person's last request that was not "continue". */
function goalOf(db: Db, scope: BriefScope, last: SessionRow | null): { text: string; source: string; request: number | null } | null {
  const goal = openGoal(db, scope.agentId, scope.worktree);
  if (goal) return { text: goal.text, source: `${goal.id}, noted by ${goal.agentId === scope.agentId ? "you" : nameOf(db, goal.agentId)}`, request: null };
  if (!last) return null;
  // Another session of that agent may be newer: its requests are not this one's goal.
  const rows = db
    .prepare("SELECT seq, text, created_at AS at FROM requests WHERE agent_id = ? AND worktree = ? AND (conversation = ? OR conversation IS NULL OR created_at < ?) ORDER BY seq DESC LIMIT 20")
    .all(last.agent_id, scope.worktree, last.session, last.started_at) as Array<{ seq: number; text: string; at: string }>;
  const asked = rows.find((r) => !isContinuation(r.text));
  return asked ? { text: askedText(db, { agentId: last.agent_id, worktree: scope.worktree, text: asked.text, at: asked.at }), source: `the person's request ${formatRequestId(asked.seq)}`, request: asked.seq } : null;
}

/**
 * What has happened since to the changes a note mentions ("c1"): a note is
 * true when it is written, and "waiting for approval" soon is not. Another
 * agent's change is named only once the person approved it.
 */
export function changesNow(db: Db, agentId: string, text: string): string[] {
  const seqs = [...new Set([...text.matchAll(/\bc(\d{1,9})\b/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  const out: string[] = [];
  for (const seq of seqs) {
    const c = db.prepare("SELECT from_agent, status, superseded_by FROM changes WHERE seq = ?").get(seq) as { from_agent: string; status: string; superseded_by: number | null } | undefined;
    if (!c) continue;
    if (c.status === "approved") {
      const by = (db.prepare("SELECT agent_id FROM acks WHERE change_seq = ? AND auto_reason IS NULL ORDER BY acked_at").all(seq) as Array<{ agent_id: string }>).map((a) => (a.agent_id === agentId ? "you" : nameOf(db, a.agent_id)));
      out.push(by.length ? `c${seq} is approved and applied by ${by.join(" and ")}` : `c${seq} is approved; no agent has applied it yet`);
    } else if (c.from_agent !== agentId) continue;
    else if (c.status === "pending") out.push(`c${seq} is waiting for the person's approval`);
    else if (c.status === "rejected") out.push(`c${seq} was rejected by the person`);
    else if (c.superseded_by !== null) out.push(`c${seq} was replaced by c${c.superseded_by}`);
  }
  return out;
}

/** Approved changes this agent still gets as an update. */
function stillToApply(db: Db, agentId: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT seq FROM changes c WHERE status = 'approved' AND from_agent != :agent
       AND NOT EXISTS (SELECT 1 FROM acks a WHERE a.change_seq = c.seq AND a.agent_id = :agent)
       AND NOT EXISTS (SELECT 1 FROM change_targets t WHERE t.change_seq = c.seq AND t.agent_id = :agent AND t.sent = 0)`,
    )
    .all({ agent: agentId }) as Array<{ seq: number }>;
  return new Set(rows.map((r) => `c${r.seq}`));
}

/** One line of the story in a brief: short, with its number, so that the agent can ask for the rest. */
function storyBullet(l: StoryLine, max: number, maxWhy: number): string {
  const flags = [l.id, l.unsure ? "unsure" : null, l.mark ? (l.part === "built" ? "changed since" : "may be outdated") : null].filter(Boolean).join(", ");
  return `- ${cut(oneLine(l.text), max).replace(/\.$/, "")}.${l.why && maxWhy ? ` Why: ${cut(oneLine(l.why), maxWhy)}` : ""} (${flags})`;
}

/**
 * The short brief for an agent's new session: what the project is, where the
 * work left off, and the main lines of the project's story, those about the
 * task first. Null when nothing is known.
 */
export function sessionBrief(scope: BriefScope): string | null {
  const { db, worktree, agentId } = scope;
  const solo = soloEnabled(db);
  refreshOutdated(db);
  const rows = db.prepare("SELECT rowid AS n, * FROM sessions WHERE worktree = ?").all(worktree) as unknown as Array<SessionRow & { n: number }>;
  const since = scope.since ?? "";
  const open = new Set(rows.filter((s) => turnIsOpen(db, s)));
  // A turn with no recorded end is measured up to where the next session began, or against the code as it is now.
  let current: { tree: string | null; head: string | null } | undefined;
  for (const s of open) {
    const next = rows.filter((o) => o !== s && o.started_at > activeAt(s)).sort((a, b) => a.started_at.localeCompare(b.started_at))[0];
    if (!next) current ??= { tree: worktreeTree(worktree), head: currentCommit(worktree) };
    s.last_tree = next ? next.start_tree : current!.tree;
    s.last_head = next ? next.start_head : current!.head;
  }
  // A session in which no turn began was only opened.
  const sessions = rows
    .filter((s) => !(s.agent_id === agentId && s.session === sessionKey(scope.currentSession ?? null) && scope.currentSession !== undefined))
    .filter((s) => (s.turns > 0 || open.has(s)) && activeAt(s) > since)
    .sort((a, b) => activeAt(b).localeCompare(activeAt(a)));
  const seen = sessions.filter((s) => solo || s.agent_id === agentId);
  // The one that did the work, not one after it that only asked something.
  const last = seen.find((s) => didWork(db, s)) ?? seen[0] ?? null;
  const hidden = solo ? null : sessions.find((s) => s.agent_id !== agentId && didWork(db, s) && (!last || activeAt(s) > activeAt(last))) ?? null;
  const goal = goalOf(db, scope, last);
  const asked = scope.task && !isContinuation(scope.task) ? scope.task.trim() : null;
  const task = asked ?? goal?.text ?? "";
  const words = taskWords(task);
  const agents = visibleAgents(db, agentId);

  const sections: Section[] = [];
  const unknown: string[] = [];
  const sessionFilesList = last ? sessionFiles(worktree, last) : null;
  const touched = new Set((sessionFilesList ?? []).map((f) => f.path));
  // What is not in its notes: all of it when there are none, else what came after the last one.
  const noted = last ? lastNote(db, last) : null;
  const askedLast = last ? askedIn(db, last, noted ?? since).filter((q) => q.seq !== goal?.request) : [];
  const reports = last ? reportedIn(db, last, noted ?? since) : [];

  if (last) {
    const who = last.agent_id === agentId ? `you (${nameOf(db, agentId)}), in an earlier session` : nameOf(db, last.agent_id);
    const lines = [`Last session: ${who}, ${ago(activeAt(last))}; ${endedText(last, open.has(last))}${last.turns ? `; ${last.turns} turn${last.turns === 1 ? "" : "s"}` : ""}.`];
    if (goal) lines.push(`Goal (${goal.source}): ${cut(oneLine(goal.text), 300)}`);
    else unknown.push(captureEnabled(db) ? "the goal: no agent noted one and no request was recorded" : "the goal: prompt capture is off (`changehop capture on`) and no agent noted one");
    sections.push({ priority: 100, head: null, lines });
    if (!noted && !reports.length && (askedLast.length || goal?.request || touched.size)) {
      const whose = last.agent_id === agentId ? "You" : nameOf(db, last.agent_id);
      sections.push({ priority: 97, head: null, lines: [`${whose} saved no notes${last.agent_id === agentId ? " then" : ""}: what follows about that session is what changehop's hooks and git saw, not ${last.agent_id === agentId ? "your" : `${whose}'s`} own words.`] });
    }
    if (askedLast.length) {
      const shown = askedLast.length > 5 ? [askedLast[0]!, ...askedLast.slice(-4)] : askedLast;
      sections.push({
        priority: 87,
        floor: 3,
        head: `The person ${noted ? "asked after the last note" : "asked in that session"}${askedLast.length > shown.length ? ` (${shown.length} of ${askedLast.length}, the first and the newest)` : ""}:`,
        // The first says what it is about, so it is cut last.
        lines: shown.map((q) => `- ${q.id}: “${cut(oneLine(q.text), 200)}”`),
      });
    }
  } else if (goal) {
    sections.push({ priority: 100, head: null, lines: [`Goal (${goal.source}): ${cut(oneLine(goal.text), 300)}`] });
  }
  if (hidden) {
    sections.push({
      priority: 95,
      head: null,
      lines: [
        `${nameOf(db, hidden.agent_id)} worked in this folder ${ago(activeAt(hidden))}. Its notes are not shared with you without the person's approval: ask them, or they can run \`changehop solo on\` (one person, one agent at a time) or \`changehop handoff\`.`,
      ],
    });
  }

  const goalSeq = goal ? openGoal(db, agentId, worktree)?.seq ?? null : null;
  const progress = (kind: MemoryKind) =>
    listMemories(db, { agents, worktree, kinds: [kind], open: kind !== "done" }).filter((m) => (goalSeq === null ? m.session === last?.session : m.goalSeq === goalSeq));

  const done = progress("done").filter((m) => m.createdAt > since).slice(0, 6).reverse();
  const doneLines = done.map((m) => `- ${cut(oneLine(m.text), 200)}`);
  for (const r of reports.slice(-5)) doneLines.push(`- Reported: ${cut(oneLine(r.did), 200)}`);
  if (sessionFilesList?.length) {
    const shown = sessionFilesList.slice(0, 8).map(fileStat).join(", ");
    doneLines.push(`- Files changed in that session (git): ${shown}${sessionFilesList.length > 8 ? ` and ${sessionFilesList.length - 8} more` : ""}`);
  } else if (last && sessionFilesList === null) unknown.push("which files the last session changed: its start was not recorded");
  const commits = last ? sessionCommits(worktree, last) : [];
  if (commits.length) doneLines.push(`- Commits: ${commits.join("; ")}`);
  if (doneLines.length) sections.push({ priority: 90, floor: 3, head: "Done:", lines: doneLines });

  const next = progress("next").reverse();
  const nextLines = next.map((m) => `- ${cut(oneLine(m.text), 200)}`);
  if (last && (last.ended === "cut" || last.ended === "cancelled" || open.has(last))) {
    const edited = editedLast(db, last);
    // First, so that a long list of steps cannot push it out.
    nextLines.unshift(`- The last turn did not finish: check its last edits before you build on them${edited.length ? ` (${edited.slice(0, 5).join(", ")}${edited.length > 5 ? ` and ${edited.length - 5} more` : ""})` : ""}.`);
  }
  if (nextLines.length) sections.push({ priority: 85, floor: 3, head: "Left to do:", lines: nextLines });

  // Newer sessions that changed nothing: what the person wanted to know may matter.
  const after = seen.slice(0, last ? seen.indexOf(last) : 0).flatMap((s) => {
    const q = askedIn(db, s, since).at(-1);
    return q ? [`After that, ${s.agent_id === agentId ? "you were" : `${nameOf(db, s.agent_id)} was`} asked “${cut(oneLine(q.text), 160)}” and changed no files.`] : [];
  });
  if (after.length) sections.push({ priority: 83, head: null, lines: after.slice(0, 2) });

  if (last?.last_message && (solo || last.agent_id === agentId)) {
    sections.push({ priority: 60, head: null, lines: [`Its last message: "${cut(oneLine(last.last_message), 400)}"`] });
  }

  // The project's story: what matters to the task first, then the main lines whatever their words.
  const whole = projectStory({ db, worktree, agents });
  const story = whole.filter((l) => l.at > since && !askedLast.some((q) => q.id === l.id && q.text.length <= 200) && !(goal?.request && l.id === `q${goal.request}` && goal.text.length <= 300));
  const found = new Set(task ? searchMemories(db, task, { agents }).map((m) => m.id) : []);
  const hit = (l: StoryLine) =>
    found.has(l.id) ||
    (goalSeq !== null && l.note?.goalSeq === goalSeq) ||
    l.files.some((f) => touched.has(f) || matchesWords(f, words)) ||
    (l.from !== "note" && matchesWords(`${l.text} ${l.why ?? ""}`, words));
  const of = (part: StoryLine["part"]) => story.filter((l) => l.part === part);
  const shown = new Set<StoryLine>();
  const pick = (lines: StoryLine[], most: { hits: number; others: number }) => {
    const picked = mainLines(lines, hit, most);
    for (const l of picked) shown.add(l);
    return picked;
  };
  const about = since ? undefined : of("about")[0];
  if (about) {
    shown.add(about);
    sections.unshift({ priority: 96, head: null, lines: [`This project: ${cut(oneLine(about.text), 240).replace(/([^.!?…])$/, "$1.")}${about.unsure ? " (unsure)" : about.mark ? ` (${about.mark})` : ""}`] });
  }
  // The ones about the task in more words than the others.
  const bullets = (lines: StoryLine[]) => lines.map((l) => (hit(l) || l.pinned ? storyBullet(l, 200, 160) : storyBullet(l, 130, 90)));
  const decisions = pick(of("decision"), { hits: 5, others: last ? 8 : 12 });
  if (decisions.length) sections.push({ priority: 80, floor: 4, head: "Decisions to keep:", lines: bullets(decisions) });
  const failed = pick(of("failed"), { hits: 4, others: 1 });
  if (failed.length) sections.push({ priority: 75, floor: 2, head: "Tried and failed (do not repeat):", lines: bullets(failed) });
  const questions = mainLines(of("left").filter((l) => l.note?.kind === "question" && !l.note.elsewhere), hit, { hits: 4, others: task || touched.size ? 0 : 4 });
  if (questions.length) sections.push({ priority: 70, floor: 1, head: "Open questions:", lines: questions.map((l) => `- ${cut(oneLine(l.text), 200)} (${l.id})`) });

  // The notes above were true when they were written; say what became of the changes they name.
  const changes = changesNow(db, agentId, sections.flatMap((s) => s.lines).join("\n"));
  if (changes.length) sections.push({ priority: 88, head: null, lines: [`Now (newer than the notes above): ${changes.slice(-6).join("; ")}.`] });

  // Built before this job: not its own steps (above), the steps of a finished goal (the goal says it), or an update that is still to come.
  const coming = stillToApply(db, agentId);
  const finished = new Set(of("built").filter((l) => l.note?.finished).map((l) => l.note!.seq));
  const built = pick(
    of("built").filter((l) => !coming.has(l.id) && !done.some((m) => m.id === l.id) && !l.note?.elsewhere && !(l.note?.goalSeq && finished.has(l.note.goalSeq)) && !/ (is|are) gone$/.test(l.mark ?? "") && l.id !== `s${last?.n}`),
    last ? { hits: 2, others: 4 } : { hits: 3, others: 7 },
  );
  if (built.length) sections.push({ priority: 65, floor: 2, head: "Built:", lines: built.map((l) => storyBullet(l, l.from === "seen" ? 360 : hit(l) ? 160 : 110, 0)) });
  // What stands above in the agents' notes is told too.
  const told = new Set([...done, ...next, ...questions, ...(goalSeq === null ? [] : [{ id: formatMemoryId(goalSeq) }])].map((m) => m.id));
  const rest = story.filter((l) => !shown.has(l) && !told.has(l.id) && !coming.has(l.id)).length;
  if (rest > 0 && !since) sections.push({ priority: 86, head: null, lines: [`The whole story of this project, with where each line comes from: get_context with section "story" (${rest} more line${rest === 1 ? "" : "s"}); with task, what matches it.`] });

  // The project's own instructions.
  if (scope.instructions && !since) {
    const all = [...new Set(scope.instructions.all.flatMap((p) => expand(worktree, p)))];
    const reads = new Set(scope.instructions.reads.flatMap((p) => expand(worktree, p)));
    const { lines, sizes } = instructionLines(worktree, all);
    if (words.length) {
      const matching = lines.filter((l) => matchesWords(l.text, words)).slice(0, 4);
      if (matching.length) sections.push({ priority: 50, floor: 2, head: "Project rules on this:", lines: matching.map((l) => `- ${l.file}:${l.line}: ${cut(l.text, 160)}`) });
    }
    const notLoaded = [...sizes.keys()].filter((f) => !reads.has(f));
    if (notLoaded.length) {
      sections.push({ priority: 45, head: null, lines: [`This project's instructions are also in ${notLoaded.map((f) => `${f} (${sizes.get(f)} lines)`).join(", ")}, which you do not load by yourself: read them before you change code.`] });
    }
  }

  const outdated = listMemories(db, { agents, open: true }).filter((m) => m.outdated);
  if (outdated.length && !since) {
    sections.push({
      priority: 40,
      head: null,
      lines: [`May be outdated (their code changed since): ${outdated.slice(0, 6).map((m) => `${m.id} (${m.outdated!.slice(0, 2).join(", ")})`).join(", ")}${outdated.length > 6 ? ` and ${outdated.length - 6} more` : ""}. Check before relying on them.`],
    });
  }

  const known = sections.length > 0;
  if (!known || (since && !last)) return null;
  if (last) for (const l of scope.limitsFor?.(last.agent_id) ?? []) unknown.push(l);
  if (unknown.length) sections.push({ priority: 30, head: null, lines: [`Not known: ${unknown.join("; ")}.`] });
  sections.unshift({
    priority: 1000,
    head: null,
    lines: [
      since
        ? "changehop: since your last turn in this conversation, work was done in this folder that you have not seen. What follows is newer than what you remember: read the changed files again before you edit them."
        : last || goal
        ? "changehop: where the work in this folder left off. Facts come from git and the agents' hooks; notes are the agents' own. Use it instead of asking the person to explain again."
        : "changehop: what is known about this project. Use it instead of asking the person to explain again.",
    ],
  });
  sections.push({ priority: 20, head: null, lines: ['More: get_context with section "memory" (all notes). Save your own progress with save_progress as you go. If these tools are not in your list yet, they may still be loading: look again before you finish.'] });
  return fit(sections, since ? SINCE_MAX : BRIEF_MAX);
}

/**
 * For a conversation the person comes back to: when it was last active, if
 * another session worked in this folder since. Only in solo mode, where one
 * agent works at a time; side by side, every prompt would bring a brief.
 */
export function workedSince(db: Db, agentId: string, worktree: string, session: string | null): { since: string; until: string } | null {
  if (!soloEnabled(db)) return null;
  const rows = db.prepare("SELECT * FROM sessions WHERE worktree = ?").all(worktree) as unknown as SessionRow[];
  const mine = rows.find((s) => s.agent_id === agentId && s.session === sessionKey(session));
  if (!mine) return null;
  const since = activeAt(mine);
  const newer = rows.filter((s) => s !== mine && activeAt(s) > since && (s.turns > 0 || turnIsOpen(db, s)) && (turnIsOpen(db, s) || didWork(db, s)));
  return newer.length ? { since, until: newer.map(activeAt).sort().at(-1)! } : null;
}

/** Every memory this agent may see, for get_context section "memory" (or the ones matching a task). */
export function memoryText(db: Db, agentId: string, task: string | null | undefined): string {
  refreshOutdated(db);
  const agents = visibleAgents(db, agentId);
  const list = task && !isContinuation(task) ? searchMemories(db, task, { agents }) : listMemories(db, { agents });
  if (!list.length) return task ? `No memories match "${task}".` : "Nothing remembered yet. Save progress with save_progress as you work.";
  const lines = [task ? `Memories matching "${cut(task, 100)}", best first.` : "Memories, newest first."];
  for (const m of list.slice(0, 60)) {
    const changes = changesNow(db, agentId, `${m.text} ${m.why ?? ""}`);
    const flags = [m.closedAt ? "closed" : null, m.outdated ? `may be outdated: ${m.outdated.join(", ")} changed` : null, m.edited ? "edited by the person" : null, changes.length ? `now: ${changes.join("; ")}` : null].filter(Boolean);
    lines.push(`- ${m.id} ${m.kind}: ${oneLine(m.text)}${m.why ? ` Why: ${oneLine(m.why)}` : ""}${m.files.length ? ` Files: ${m.files.map((f) => f.path).join(", ")}` : ""}${flags.length ? ` (${flags.join("; ")})` : ""}`);
  }
  if (list.length > 60) lines.push(`… and ${list.length - 60} more.`);
  if (!memorySearchAvailable(db)) lines.push("(This SQLite has no full-text search, so matching is by plain words.)");
  return lines.join("\n");
}
