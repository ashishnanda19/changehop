/**
 * Phase 11: what an agent did in one session, for a person who does not read
 * the code. Always the same parts, and never mixed: what the person asked,
 * what the agent says it did, what git confirms, what nobody asked for, and
 * what is unfinished. Runs changehop started are told the same way.
 */
import { existsSync } from "node:fs";
import { listAgents } from "./agents.js";
import { listBriefs, type BriefSize } from "./briefs.js";
import { formatId } from "./changes.js";
import type { Db } from "./db.js";
import { currentCommit, tryGit, worktreeTree } from "./git.js";
import { filesSeenEdited, isContinuation, listMemories, sessionCommits, sessionFiles, storedFiles, type FileStat, type Memory, type SessionRow } from "./memory.js";
import { listRuns, runAbout, type RunRecord } from "./runs.js";
import { runProblem } from "./status.js";
import { captureEnabled, formatRequestId, quoteRequest } from "./work.js";
import { askedText } from "./told.js";

export interface StoryItem {
  did: string;
  files: string[];
  /** The request it serves, as the agent said. */
  request: string | null;
  /** From report_work, or a "done" note the agent saved. */
  from: "report" | "note";
}

export interface Story {
  /** For links: "s12", or a run's id. */
  key: string;
  kind: "session" | "run";
  agentId: string;
  name: string;
  /** The agent's own session id; null for a run. */
  session: string | null;
  worktree: string;
  startedAt: string;
  lastAt: string;
  /** What it was about, in one line. */
  title: string;
  /** How it ended, in a few words. */
  state: string;
  /** It was cut off or stopped before it finished. */
  stopped: boolean;
  asked: Array<{ id: string; text: string; at: string }>;
  /** Why `asked` is empty. */
  askedNote: string | null;
  says: StoryItem[];
  /** Its last message, only when it reported nothing. */
  lastMessage: string | null;
  saysNote: string | null;
  /** Changes it published. */
  published: Array<{ id: string; summary: string; status: string }>;
  /** What git shows it changed; null when git cannot tell. */
  files: FileStat[] | null;
  /** More files than changehop lists. */
  moreFiles: number;
  filesNote: string | null;
  commits: string[];
  /** Changed while another agent worked in the same folder: whose edit is unknown. */
  unsure: string[];
  /** Files it says it changed, where git shows no change. */
  notChanged: string[];
  /** Files that changed and that its report does not name. */
  notMentioned: string[];
  /** For a run: what the person's commands said. */
  checks: string | null;
  unasked: StoryItem[];
  unfinished: string[];
  /** The size of each brief changehop gave it. */
  given: BriefSize[];
}

export interface StoryFilter {
  agentId?: string | undefined;
  /** Active after this time. */
  since?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  /** The main checkout, to read a run's branch from. */
  root?: string | undefined;
}

type Row = SessionRow & { n: number };
interface RequestRow { seq: number; agent_id: string; worktree: string; text: string; source: string; conversation: string | null; created_at: string }
interface ItemRow { did: string; files: string; request_seq: number | null; agent_id: string; worktree: string; created_at: string }
interface ChangeLine { seq: number; from_agent: string; created_at: string; summary: string; status: string }

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** What belongs to each session, by its row number. */
class Sorted {
  readonly requests = new Map<number, RequestRow[]>();
  readonly items = new Map<number, ItemRow[]>();
  readonly changes = new Map<number, ChangeLine[]>();
  readonly notes = new Map<number, Memory[]>();
  private readonly byAgent = new Map<string, Row[]>();

  constructor(db: Db, readonly rows: Row[]) {
    for (const r of [...rows].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
      const list = this.byAgent.get(r.agent_id);
      if (list) list.push(r);
      else this.byAgent.set(r.agent_id, [r]);
    }
    const put = <T>(map: Map<number, T[]>, row: Row | null, value: T) => {
      if (!row) return;
      const list = map.get(row.n);
      if (list) list.push(value);
      else map.set(row.n, [value]);
    };
    const sessionOfRequest = new Map<number, Row>();
    for (const q of db.prepare("SELECT seq, agent_id, worktree, text, source, conversation, created_at FROM requests ORDER BY seq").all() as unknown as RequestRow[]) {
      const row =
        (q.conversation === null ? undefined : this.of(q.agent_id, q.worktree).find((r) => r.session === q.conversation)) ??
        // A request typed into changehop may be for a session that has not started: only inside one does it count.
        this.at(q.agent_id, q.worktree, q.created_at, q.source === "hook");
      if (row) sessionOfRequest.set(q.seq, row);
      put(this.requests, row, { ...q, text: askedText(db, { agentId: q.agent_id, worktree: q.worktree, text: q.text, at: q.created_at }) });
    }
    const items = db
      .prepare("SELECT i.did, i.files, i.request_seq, r.agent_id, r.worktree, r.created_at FROM work_items i JOIN work_reports r ON r.seq = i.report_seq ORDER BY i.report_seq, i.position")
      .all() as unknown as ItemRow[];
    for (const i of items) put(this.items, (i.request_seq === null ? undefined : sessionOfRequest.get(i.request_seq)) ?? this.at(i.agent_id, i.worktree, i.created_at, true), i);
    for (const c of db.prepare("SELECT seq, from_agent, created_at, summary, status FROM changes ORDER BY seq").all() as unknown as ChangeLine[]) {
      put(this.changes, this.at(c.from_agent, null, c.created_at, true), c);
    }
    for (const m of listMemories(db).reverse()) {
      put(this.notes, this.of(m.agentId, m.worktree).find((r) => r.session === m.session && r.started_at <= m.createdAt) ?? null, m);
    }
  }

  private of(agentId: string, worktree: string | null): Row[] {
    const all = this.byAgent.get(agentId) ?? [];
    return worktree === null ? all : all.filter((r) => r.worktree === worktree);
  }

  /** The session running then; of several, the one started last. `open`: the agent's newest session has not ended yet. */
  private at(agentId: string, worktree: string | null, time: string, open: boolean): Row | null {
    const all = this.of(agentId, worktree);
    const newest = all.at(-1);
    return all.filter((r) => r.started_at <= time && (time <= r.last_at || (open && r === newest))).at(-1) ?? null;
  }

  /** Is anything known about it besides that it began? */
  hasRecords(r: Row): boolean {
    return [this.requests, this.items, this.changes, this.notes].some((m) => m.has(r.n));
  }

  /** Another agent's session at the same time in the same folder, that did something. */
  companions(r: Row): Row[] {
    return this.rows.filter((o) => o.agent_id !== r.agent_id && o.worktree === r.worktree && o.started_at <= r.last_at && r.started_at <= o.last_at && (o.turns > 0 || this.hasRecords(o)));
  }

  /** The next session, of any agent, that began in the same folder. */
  next(r: Row): Row | null {
    return this.rows.filter((o) => o.worktree === r.worktree && o.started_at > r.started_at).sort((a, b) => a.started_at.localeCompare(b.started_at))[0] ?? null;
  }
}

interface Changed {
  files: Array<FileStat & { own: boolean }> | null;
  more: number;
  /** The state it was measured against, when no turn has ended. */
  until: { tree: string | null; head: string | null } | null;
}

function changedIn(db: Db, all: Sorted, r: Row, trees: Map<string, { tree: string | null; head: string | null }>): Changed {
  const stored = storedFiles(r);
  if (stored) return { files: stored.files, more: stored.total - stored.files.length, until: null };
  let row: SessionRow = r;
  let until: Changed["until"] = null;
  if (r.turns === 0) {
    // No turn ended (still working, stopped, or a crash): measure up to the next session here, or the code as it is.
    const next = all.next(r);
    if (next) until = { tree: next.start_tree, head: next.start_head };
    else {
      if (!trees.has(r.worktree)) trees.set(r.worktree, existsSync(r.worktree) ? { tree: worktreeTree(r.worktree), head: currentCommit(r.worktree) } : { tree: null, head: null });
      until = trees.get(r.worktree)!;
    }
    row = { ...r, last_tree: until.tree, last_head: until.head };
  }
  const files = existsSync(r.worktree) ? sessionFiles(r.worktree, row) : null;
  const seen = filesSeenEdited(db, r);
  return { files: files?.map((f) => ({ ...f, own: seen.has(f.path) })) ?? null, more: 0, until };
}

function stateOf(r: Row, asked: RequestRow[]): string {
  const waiting = asked.at(-1);
  if (r.turns === 0 && !r.turn_began_at) return "it was opened, and nothing was asked in it";
  if (r.turns === 0) return "no turn has ended yet: it is working, or it was stopped";
  if (waiting && waiting.created_at > r.last_at) return "it is working on your last request, or it was stopped";
  if (r.turn_began_at && r.turn_began_at > r.last_at) return "its last turn has no recorded end: it is working, or it was stopped";
  if (r.ended === "cut") return `cut off before it finished${r.ended_why ? ` (${r.ended_why.replaceAll("_", " ")})` : ""}`;
  if (r.ended === "cancelled") return "you stopped it before it finished";
  return "finished";
}

function tellSession(db: Db, all: Sorted, r: Row, name: string, changed: Changed, briefs: BriefSize[]): Story {
  const requests = all.requests.get(r.n) ?? [];
  const asked = requests.map((q) => ({ id: formatRequestId(q.seq), text: q.text, at: q.created_at }));
  const reported = (all.items.get(r.n) ?? []).map((i) => ({ did: i.did, files: JSON.parse(i.files) as string[], request: i.request_seq === null ? null : formatRequestId(i.request_seq), from: "report" as const }));
  const notes = all.notes.get(r.n) ?? [];
  const done = notes.filter((m) => m.kind === "done" && !reported.some((i) => i.did === m.text)).map((m) => ({ did: m.text, files: m.files.map((f) => f.path), request: null, from: "note" as const }));
  // Without a recorded request the agent has none to name, so "no request" says nothing.
  const unasked = asked.length ? reported.filter((i) => i.request === null) : [];
  const says: StoryItem[] = [...reported.filter((i) => !unasked.includes(i)), ...done];
  const published = (all.changes.get(r.n) ?? []).map((c) => ({ id: formatId(c.seq), summary: c.summary, status: c.status }));

  const shared = all.companions(r);
  const files = changed.files === null ? null : shared.length ? changed.files.filter((f) => f.own) : changed.files;
  const unsure = changed.files !== null && shared.length ? changed.files.filter((f) => !f.own).map((f) => f.path) : [];
  const named = new Set(reported.flatMap((i) => i.files));
  const all_ = new Set(changed.files?.map((f) => f.path) ?? []);

  // Its own goal, or the one its notes were saved under in an earlier session.
  const goal = notes.find((m) => m.kind === "goal") ?? listMemories(db, { kinds: ["goal"] }).find((g) => notes.some((m) => m.goalSeq === g.seq));
  const first = requests.find((q) => !isContinuation(q.text));
  const title =
    first?.text ?? goal?.text ?? published[0]?.summary ?? says[0]?.did ?? (files?.length ? `Changed ${count(files.length + changed.more, "file")}` : requests[0]?.text ?? (files ? "Changed no files" : "changehop does not know what it was about"));

  const state = stateOf(r, requests);
  const stopped = r.ended === "cut" || r.ended === "cancelled";
  const unfinished: string[] = [];
  if (stopped && !state.startsWith("it is")) unfinished.push(r.ended === "cut" ? `Its last turn was cut off${r.ended_why ? ` (${r.ended_why.replaceAll("_", " ")})` : ""}.` : "You stopped its last turn.");
  for (const m of notes.filter((x) => x.closedAt === null && x.kind === "next")) unfinished.push(`Next: ${sentence(m.text)}`);
  for (const m of notes.filter((x) => x.closedAt === null && x.kind === "question")) unfinished.push(`It asks: ${m.text}`);
  for (const q of requests.filter((x) => !isContinuation(x.text) && !reported.some((i) => i.request === formatRequestId(x.seq)))) {
    unfinished.push(`${formatRequestId(q.seq)} “${quoteRequest(oneLine(q.text))}”: it has not reported what it did.`);
  }
  for (const p of published.filter((x) => x.status === "pending")) unfinished.push(`${p.id} waits for you.`);

  const silent = !says.length && !unasked.length && !published.length;
  return {
    key: `s${r.n}`,
    kind: "session",
    agentId: r.agent_id,
    name,
    session: r.session,
    worktree: r.worktree,
    startedAt: r.started_at,
    lastAt: r.last_at,
    title: cut(oneLine(title), 140),
    state,
    stopped,
    asked,
    askedNote: asked.length ? null : captureEnabled(db) ? "changehop saw no request in this session." : "changehop did not record what you asked: capture is off (changehop capture on).",
    says,
    lastMessage: silent ? r.last_message : null,
    saysNote: silent && !r.last_message ? `${name} did not say what it did.` : null,
    published,
    files,
    moreFiles: changed.more,
    filesNote:
      changed.files !== null
        ? changed.until && !all.next(r)
          ? "Compared with the code as it is now, so it can include your own edits."
          : null
        : !existsSync(r.worktree)
          ? "Its folder is gone, so changehop cannot tell what it changed."
          : r.start_tree
            ? "git no longer has the code as it was then, so changehop cannot tell what it changed."
            : "changehop did not see this session start, so it cannot tell what it changed.",
    commits: existsSync(r.worktree) ? sessionCommits(r.worktree, changed.until ? { ...r, last_head: changed.until.head } : r) : [],
    unsure,
    notChanged: changed.files !== null && !changed.more ? [...named].filter((f) => !all_.has(f)) : [],
    notMentioned: reported.length && files ? files.map((f) => f.path).filter((f) => !named.has(f)) : [],
    checks: null,
    unasked,
    unfinished,
    given: briefs.filter((b) => b.agentId === r.agent_id && b.worktree === r.worktree && (b.session === null ? b.at >= r.started_at && b.at <= r.last_at : b.session === r.session)).reverse(),
  };
}

function runFiles(root: string | undefined, r: RunRecord): FileStat[] | null {
  if (!root || !r.commitHash) return null;
  const out = tryGit(root, ["diff-tree", "-r", "--numstat", "--no-renames", r.baseCommit, r.commitHash]);
  if (out === null) return null;
  return out.split("\n").filter(Boolean).map((line) => {
    const [a, d, ...rest] = line.split("\t");
    return { path: rest.join("\t"), added: a === "-" ? null : Number(a), removed: d === "-" ? null : Number(d) };
  });
}

function tellRun(db: Db, r: RunRecord, name: string, nameOf: (id: string) => string, root: string | undefined, briefs: BriefSize[]): Story {
  const c = db.prepare("SELECT from_agent, summary, auto_approved FROM changes WHERE seq = ?").get(r.changeSeq) as { from_agent: string; summary: string; auto_approved: number } | undefined;
  const id = runAbout(r);
  const step = r.stepSeq === null ? undefined : (db.prepare("SELECT task FROM next_steps WHERE seq = ?").get(r.stepSeq) as { task: string | null } | undefined);
  const problem = runProblem(r);
  const files = runFiles(root, r);
  const verb = step ? (r.status === "done" ? "Did" : "On") : r.status === "running" ? "Applying" : r.status === "done" ? "Applied" : "Tried to apply";
  return {
    key: r.id,
    kind: "run",
    agentId: r.agentId,
    name,
    session: null,
    worktree: r.worktree,
    startedAt: r.startedAt,
    lastAt: r.finishedAt ?? r.startedAt,
    title: cut(oneLine(`${verb} ${id}${c ? `: ${c.summary}` : step?.task ? `: ${step.task}` : ""}`), 140),
    state: r.status === "running" ? "working now, started by changehop" : `${r.status === "done" ? "finished" : problem}, started by changehop`,
    stopped: r.status === "failed" || r.status === "timeout",
    asked: [],
    askedNote: step ? `You started it with \`changehop next\`, to go on from another agent's work${step.task ? `: "${cut(oneLine(step.task), 200)}"` : ""}.` : `changehop started it to apply ${id}${c ? ` from ${nameOf(c.from_agent)}, approved ${c.auto_approved ? "by automatic mode" : "by you"}` : ""}.`,
    says: r.summary ? [{ did: r.summary, files: [], request: null, from: "report" }] : [],
    lastMessage: null,
    saysNote: r.summary || r.status === "running" ? null : `${name} did not say what it did.`,
    published: [],
    files,
    moreFiles: 0,
    filesNote: files ? `On its own branch, ${r.branch}. Nothing was merged.` : r.commitNote ?? (r.status === "running" ? "It has not finished." : "changehop has no commit to compare."),
    commits: [],
    unsure: [],
    notChanged: [],
    notMentioned: [],
    checks: r.verifyExit === 0 ? "Your commands passed." : r.verifyExit === 1 ? "Your commands failed." : r.verifyExit === 2 ? "Your commands could not verify everything." : null,
    unasked: [],
    unfinished: problem && !r.cleanedAt ? [`${problem.charAt(0).toUpperCase()}${problem.slice(1)}. The branch ${r.branch} is kept for you to look at.`] : [],
    given: briefs.filter((b) => b.kind === "run" && b.session === r.id),
  };
}

/** Newest first. Sessions that began and did nothing are left out. */
export function stories(db: Db, filter: StoryFilter = {}): Story[] {
  const agents = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const nameOf = (id: string) => agents.get(id) ?? id;
  const all = new Sorted(db, db.prepare("SELECT rowid AS n, * FROM sessions").all() as unknown as Row[]);
  const briefs = listBriefs(db);
  const trees = new Map<string, { tree: string | null; head: string | null }>();
  const wanted = (agentId: string, lastAt: string) => (!filter.agentId || filter.agentId === agentId) && (!filter.since || lastAt > filter.since);

  /** A session's newest sign of life: its last turn, or a request after it. */
  const last = (r: Row) => [r.last_at, ...(all.requests.get(r.n) ?? []).map((q) => q.created_at)].sort().at(-1)!;
  const entries = [
    ...all.rows.filter((r) => wanted(r.agent_id, last(r))).map((r) => ({ at: last(r), row: r, run: null })),
    ...listRuns(db, 1000).filter((r) => wanted(r.agentId, r.finishedAt ?? r.startedAt)).map((r) => ({ at: r.finishedAt ?? r.startedAt, row: null, run: r })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const out: Story[] = [];
  let skip = filter.offset ?? 0;
  for (const e of entries) {
    if (filter.limit !== undefined && out.length >= filter.limit) break;
    if (e.run) {
      if (skip-- > 0) continue;
      out.push(tellRun(db, e.run, nameOf(e.run.agentId), nameOf, filter.root, briefs));
      continue;
    }
    const r = e.row!;
    const quiet = r.turns === 0 && !all.hasRecords(r);
    // Began and recorded nothing: it counts only if the code changed since.
    const changed = quiet ? changedIn(db, all, r, trees) : null;
    if (changed && !changed.files?.length) continue;
    if (skip-- > 0) continue;
    out.push(tellSession(db, all, r, nameOf(r.agent_id), changed ?? changedIn(db, all, r, trees), briefs));
  }
  return out;
}
