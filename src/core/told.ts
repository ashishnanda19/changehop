/**
 * What changehop told an agent it started is not something the person asked.
 * The hook that notes prompts sees both. Here a brief is known by how it
 * begins and by the run it came in, and one line stands for it.
 */
import type { Db } from "./db.js";

/** How the briefs of core/next.ts and core/runs.ts begin. Older ones are in people's databases: add to these, never change them. */
export const STEP_HEAD = "You go on from the work of ";
export const CHANGE_HEAD = "The person approved c";

/** The app shows titles up to this length whole. */
const TITLE = 70;

function title(start: string, about: string): string {
  const text = about.replace(/\s+/g, " ").trim();
  if (!text) return start;
  const room = TITLE - start.length - 2;
  if (text.length <= room) return `${start}: ${text}`;
  const cut = text.slice(0, room);
  const at = cut.lastIndexOf(" ");
  return `${start}: ${(at > room / 2 ? cut.slice(0, at) : cut.slice(0, room - 1)).replace(/[\s.,;:]+$/, "")}…`;
}

export interface Noted {
  agentId: string;
  worktree: string;
  text: string;
  at: string;
}

/** The one line for a brief of changehop's, or null when the person asked this. */
export function toldByChangehop(db: Db, q: Noted): string | null {
  if (!q.text.startsWith(STEP_HEAD) && !q.text.startsWith(CHANGE_HEAD)) return null;
  const run = db
    .prepare("SELECT step_seq, change_seq FROM agent_runs WHERE agent_id = ? AND worktree = ? AND started_at <= ? AND (finished_at IS NULL OR finished_at >= ?) ORDER BY seq DESC LIMIT 1")
    .get(q.agentId, q.worktree, q.at, q.at) as { step_seq: number | null; change_seq: number | null } | undefined;
  if (!run) return null;
  if (run.change_seq !== null) {
    const c = db.prepare("SELECT summary FROM changes WHERE seq = ?").get(run.change_seq) as { summary: string } | undefined;
    return title(`Apply c${run.change_seq}`, c?.summary ?? "");
  }
  const step = db.prepare("SELECT s.task, r.data, a.display_name AS name FROM next_steps s LEFT JOIN receipts r ON r.seq = s.receipt_seq LEFT JOIN agents a ON a.id = r.agent_id WHERE s.seq = ?").get(run.step_seq) as { task: string | null; data: string | null; name: string | null } | undefined;
  if (step?.task) return step.task;
  // Old receipts are deleted; the brief still names the agent.
  const from = step?.name ?? q.text.slice(STEP_HEAD.length).split(",")[0]!;
  const asked = step?.data ? (JSON.parse(step.data) as { asked: Array<{ text: string }> }).asked[0]?.text ?? "" : "";
  return title(`Continue ${from}'s work`, asked);
}

/** What to show and hand on for a prompt that was noted. */
export const askedText = (db: Db, q: Noted): string => toldByChangehop(db, q) ?? q.text;
