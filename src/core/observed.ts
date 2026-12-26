/**
 * What changehop has of a session besides the agent's notes (Phase 19): what
 * the person asked, what the agent reported, the files that changed, and
 * whether its last turn ended. For the agent that comes next when the one
 * before saved nothing. Always told apart from an agent's own words.
 */
import type { Db } from "./db.js";
import { isContinuation, storedFiles, type SessionRow } from "./memory.js";
import type { StoryLine } from "./projectstory.js";
import { oneLine, saidLines } from "./said.js";
import { formatRequestId } from "./work.js";
import { askedText } from "./told.js";

export interface Asked {
  seq: number;
  id: string;
  text: string;
  at: string;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const LINE_MAX = 300;

/** When something last happened in it: its last turn ended, or a later one began. */
export const activeAt = (s: SessionRow): string => (s.turn_began_at && s.turn_began_at > s.last_at ? s.turn_began_at : s.last_at);

/** A turn began and changehop never heard of its end: it was stopped by something that runs no hook, or it still runs. */
export function turnIsOpen(db: Db, s: SessionRow): boolean {
  if (s.turn_began_at && (s.turns === 0 || s.turn_began_at > s.last_at)) return true;
  // The same from the other hooks, when the one that hands over updates is off.
  return (
    db
      .prepare(
        `SELECT 1 FROM file_claims WHERE agent_id = :agent AND worktree = :worktree AND session = :session AND released_at IS NULL AND at > :at
         UNION ALL SELECT 1 FROM requests WHERE agent_id = :agent AND worktree = :worktree AND conversation = :session AND created_at > :at LIMIT 1`,
      )
      .get({ agent: s.agent_id, worktree: s.worktree, session: s.session, at: s.last_at }) !== undefined
  );
}

/** Files its hook saw it about to edit in its last turn. */
export function editedLast(db: Db, s: SessionRow): string[] {
  const from = s.turn_began_at ?? s.last_at;
  const rows = db.prepare("SELECT path FROM file_claims WHERE agent_id = ? AND worktree = ? AND session = ? AND at >= ? ORDER BY at DESC").all(s.agent_id, s.worktree, s.session, from) as Array<{ path: string }>;
  return rows.map((r) => r.path);
}

/** When this session last saved a note, or null. */
export function lastNote(db: Db, s: SessionRow): string | null {
  return (db.prepare("SELECT max(created_at) AS at FROM memories WHERE agent_id = ? AND worktree = ? AND session = ? AND created_at >= ?").get(s.agent_id, s.worktree, s.session, s.started_at) as { at: string | null }).at;
}

/** Did the code change while it worked, or did it leave notes? True as well when changehop did not see it start. */
export function didWork(db: Db, s: SessionRow): boolean {
  return !s.start_tree || !s.last_tree || s.start_tree !== s.last_tree || s.start_head !== s.last_head || lastNote(db, s) !== null;
}

/** What the person asked in this session, oldest first, without "continue". */
export function askedIn(db: Db, s: SessionRow, after = ""): Asked[] {
  const rows = db
    .prepare("SELECT seq, text, created_at AS at FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ? AND created_at > ? ORDER BY seq")
    .all(s.agent_id, s.worktree, s.session, after) as Array<{ seq: number; text: string; at: string }>;
  return rows.filter((r) => !isContinuation(r.text)).map((r) => ({ ...r, text: askedText(db, { agentId: s.agent_id, worktree: s.worktree, text: r.text, at: r.at }), id: formatRequestId(r.seq) }));
}

interface ReportRow {
  agent_id: string;
  worktree: string;
  did: string;
  files: string;
  at: string;
  conversation: string | null;
  request_seq: number | null;
}

const REPORTS = `SELECT r.agent_id, r.worktree, i.did, i.files, i.request_seq, r.created_at AS at, q.conversation FROM work_items i
  JOIN work_reports r ON r.seq = i.report_seq LEFT JOIN requests q ON q.seq = i.request_seq`;

/** A report belongs to the session its request was made in; without one, to the session that ran then. */
const inSession = (s: SessionRow, r: ReportRow) =>
  r.agent_id === s.agent_id && r.worktree === s.worktree && (r.conversation !== null ? r.conversation === s.session : r.at >= s.started_at && (r.at <= s.last_at || s.turns === 0 || (s.turn_began_at !== null && s.turn_began_at > s.last_at && r.at >= s.turn_began_at)));

/** What the agent said it did in this session, with report_work. */
export function reportedIn(db: Db, s: SessionRow, after = ""): Array<{ did: string; files: string[]; request: string | null; at: string }> {
  const rows = db.prepare(`${REPORTS} WHERE r.agent_id = ? AND r.worktree = ? AND r.created_at > ? ORDER BY i.report_seq, i.position`).all(s.agent_id, s.worktree, after) as unknown as ReportRow[];
  return rows.filter((r) => inSession(s, r)).map((r) => ({ did: r.did, files: JSON.parse(r.files) as string[], request: r.request_seq === null ? null : formatRequestId(r.request_seq), at: r.at }));
}

export interface SeenScope {
  db: Db;
  worktree: string;
  /** Whose sessions: the reading agent's, or undefined for all of them. */
  agents?: string[] | undefined;
  nameOf: (agentId: string) => string;
  /** Lines the person said are right. */
  kept: ReadonlySet<string>;
}

/**
 * Lines for the project's story from sessions that left no notes, newest
 * first: "s4" for what a session changed, "q12" for what the person settled
 * in a request. The session that runs now is left out: it may still save notes.
 */
export function seenLines({ db, worktree, agents, nameOf, kept }: SeenScope): Array<Omit<StoryLine, "pinned">> {
  const all = db.prepare("SELECT rowid AS n, * FROM sessions WHERE worktree = ? ORDER BY last_at DESC").all(worktree) as unknown as Array<SessionRow & { n: number }>;
  const key = (r: { agent_id: string; session: string | null }) => `${r.agent_id}\n${r.session ?? ""}`;
  const noted = new Set((db.prepare("SELECT DISTINCT agent_id, session FROM memories WHERE worktree = ?").all(worktree) as Array<{ agent_id: string; session: string | null }>).map(key));
  const newest = [...all].sort((a, b) => activeAt(b).localeCompare(activeAt(a)))[0];
  const sessions = all.filter((s) => (!agents || agents.includes(s.agent_id)) && !noted.has(key(s)) && !(s === newest && turnIsOpen(db, s)));
  if (!sessions.length) return [];

  const asked = new Map<string, Asked[]>();
  for (const q of db.prepare("SELECT seq, agent_id, conversation AS session, text, created_at AS at FROM requests WHERE worktree = ? AND conversation IS NOT NULL ORDER BY seq").all(worktree) as Array<{ seq: number; agent_id: string; session: string; text: string; at: string }>) {
    if (!isContinuation(q.text)) asked.set(key(q), [...(asked.get(key(q)) ?? []), { ...q, text: askedText(db, { agentId: q.agent_id, worktree, text: q.text, at: q.at }), id: formatRequestId(q.seq) }]);
  }
  const reports = db.prepare(`${REPORTS} WHERE r.worktree = ? ORDER BY i.report_seq, i.position`).all(worktree) as unknown as ReportRow[];

  const lines: Array<Omit<StoryLine, "pinned">> = [];
  const add = (agent: string, l: Pick<StoryLine, "id" | "part" | "text" | "source" | "unsure" | "files" | "at">) =>
    lines.push({ why: null, from: "seen", mark: null, note: null, agent, ...l, ...(kept.has(l.id) ? { unsure: null, source: `${l.source}, checked by you` } : {}) });
  for (const s of sessions) {
    const who = nameOf(s.agent_id);
    const requests = asked.get(key(s)) ?? [];
    const did = reports.filter((r) => inSession(s, r));
    const changed = storedFiles(s);
    const files = [...new Set([...did.flatMap((r) => JSON.parse(r.files) as string[]), ...(changed?.files.map((f) => f.path) ?? [])])];
    const day = s.last_at.slice(0, 10);
    if (did.length) {
      add(s.agent_id, { id: `s${s.n}`, part: "built", text: cut(oneLine(did.map((r) => r.did).join(" ")), LINE_MAX), source: `${who}'s report, on ${day}`, unsure: null, files, at: s.last_at });
    } else if (changed?.total) {
      const list = `${files.slice(0, 4).join(", ")}${changed.total > 4 ? ` and ${changed.total - 4} more` : ""}`;
      // The first says what it was about; of many, the newest say how it ended up.
      const shown = requests.length > 5 ? [requests[0]!, ...requests.slice(-4)] : requests;
      const asked = shown.map((q) => `“${cut(oneLine(q.text), 140)}”`).join(", then ");
      add(s.agent_id, {
        id: `s${s.n}`,
        part: "built",
        text: asked ? `Asked: ${asked}${requests.length > shown.length ? ` (${shown.length} of ${requests.length})` : ""}. Changed ${list}` : `Changed ${list}`,
        source: `what changehop saw of ${who}'s session on ${day}${s.ended === "finished" ? "" : ", which did not finish"}`,
        unsure: `${who} saved no notes, so nobody confirmed the result`,
        files,
        at: s.last_at,
      });
    }
    for (const q of requests) {
      const settled = saidLines(q.text);
      if (settled.length) {
        add(s.agent_id, { id: q.id, part: "decision", text: cut(settled.map((x) => x.text).join(" "), LINE_MAX), source: `what the person typed to ${who}, on ${q.at.slice(0, 10)}`, unsure: "nobody noted whether it was done", files: [], at: q.at });
      }
    }
  }
  return lines;
}
