/**
 * Phase 11: the size of each brief changehop handed an agent. The size only,
 * never the text, and no claim about what it saved: that needs a benchmark.
 */
import { now, type Db } from "./db.js";

/**
 * session: where the work left off, at session start. updates: approved
 * changes from a hook. project: get_context's brief. handoff: one the person
 * gave. run: what an agent changehop started was told.
 */
export type BriefKind = "session" | "updates" | "project" | "handoff" | "run";

export interface BriefSize {
  at: string;
  agentId: string;
  worktree: string;
  /** Null when changehop cannot tell (MCP tools are not told the session). */
  session: string | null;
  kind: BriefKind;
  chars: number;
}

export function recordBrief(db: Db, b: Omit<BriefSize, "at">): void {
  db.prepare("INSERT INTO briefs (at, agent_id, worktree, session, kind, chars) VALUES (?, ?, ?, ?, ?, ?)").run(now(), b.agentId, b.worktree, b.session, b.kind, b.chars);
}

/** Newest first. */
export function listBriefs(db: Db): BriefSize[] {
  const rows = db.prepare("SELECT * FROM briefs ORDER BY id DESC").all() as Array<{ at: string; agent_id: string; worktree: string; session: string | null; kind: BriefKind; chars: number }>;
  return rows.map((r) => ({ at: r.at, agentId: r.agent_id, worktree: r.worktree, session: r.session, kind: r.kind, chars: r.chars }));
}
