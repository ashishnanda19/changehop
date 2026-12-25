/**
 * Phase 11: one searchable timeline of changes, decisions and handoffs, from
 * the tables they already live in. For the person only: it names changes
 * that are not approved.
 */
import { listAgents } from "./agents.js";
import { listDecisions as automaticLog } from "./auto.js";
import { formatId, isBreaking, listChanges, type Change } from "./changes.js";
import type { Db } from "./db.js";
import { listDecisions } from "./decisions.js";
import { listMemories } from "./memory.js";
import { listRuns, runAbout } from "./runs.js";
import { runProblem } from "./status.js";

export type TimelineKind = "change" | "decision" | "handoff";

export interface TimelineEvent {
  at: string;
  kind: TimelineKind;
  /** One plain sentence. */
  text: string;
  why: string | null;
  /** Changes it is about, for links. */
  changes: string[];
  /** Agents it concerns. */
  agents: string[];
  /** A handoff's brief. */
  brief: string | null;
  /** A change being published: its agent's session shows it too. */
  published: boolean;
  /** More text the search looks in: ids, endpoints, files. */
  also: string;
}

export interface TimelineFilter {
  /** Every word must appear. */
  query?: string | undefined;
  kind?: TimelineKind | undefined;
  agentId?: string | undefined;
  since?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface AckGroup {
  agentId: string;
  at: string;
  reason: string | null;
  ids: string[];
}

/** Acknowledgements made together (one merged update) as one. Oldest first. */
export function ackGroups(db: Db): AckGroup[] {
  const rows = db.prepare("SELECT agent_id, change_seq, acked_at, auto_reason FROM acks ORDER BY acked_at, change_seq").all() as Array<{ agent_id: string; change_seq: number; acked_at: string; auto_reason: string | null }>;
  const groups = new Map<string, AckGroup>();
  for (const a of rows) {
    const key = `${a.agent_id} ${a.acked_at} ${a.auto_reason ?? ""}`;
    const g = groups.get(key) ?? { agentId: a.agent_id, at: a.acked_at, reason: a.auto_reason, ids: [] };
    g.ids.push(formatId(a.change_seq));
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** What an acknowledgement means, following the agent's name. `own`: the publisher read a refusal. */
export function ackText(g: AckGroup, own: boolean): string {
  if (g.reason === "reverted") return "skipped (undone before it applied it)";
  if (g.reason === "replaced") return "skipped (a newer change covered it)";
  return own ? "read your refusal" : "applied the update";
}

const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

function events(db: Db): TimelineEvent[] {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const name = (id: string) => names.get(id) ?? id;
  const changes = listChanges(db);
  const byId = new Map(changes.map((c) => [c.id, c]));
  const auto = automaticLog(db, 5000);
  const automatic = new Set(auto.filter((d) => d.action === "approved").map((d) => d.changeSeq));
  const out: TimelineEvent[] = [];
  const about = (list: Change[]) =>
    list.flatMap((c) => [c.id, c.summary, c.reason, ...c.endpoints.map((e) => `${e.method} ${e.path}`), ...c.items.map((i) => `${i.name} ${i.renamedFrom ?? ""}`), ...c.files]).join(" ");
  const change = (at: string, text: string, list: Change[], agents: string[], extra: Partial<TimelineEvent> = {}) =>
    out.push({ at, kind: "change", text, why: null, changes: list.map((c) => c.id), agents: [...new Set(agents)], brief: null, published: false, also: about(list), ...extra });

  for (const c of changes) {
    const from = name(c.fromAgent);
    change(c.createdAt, `${from} published ${c.id}${isBreaking(c) ? " (breaking)" : ""}: ${sentence(c.summary)}`, [c], [c.fromAgent], { why: c.reason, published: true });
    if (c.approvedAt && c.draftOf === null && !automatic.has(c.seq)) {
      if (c.approvalHolds === false) change(c.approvedAt, `${c.id} was marked approved, but the approval does not hold, so no agent gets it.`, [c], [c.fromAgent]);
      else change(c.approvedAt, `You approved ${c.id}: ${sentence(c.summary)}`, [c], [c.fromAgent]);
    }
    if (c.status === "rejected" && c.decidedAt) {
      change(c.decidedAt, automatic.has(c.seq) ? `You took back ${c.id}, which changehop had approved automatically.` : `You refused ${c.id}: ${sentence(c.summary)}${c.rejectReason ? ` Your note: ${sentence(c.rejectReason)}` : ""}`, [c], [c.fromAgent]);
    }
  }
  for (const g of ackGroups(db)) {
    const list = g.ids.flatMap((id) => byId.get(id) ?? []);
    const own = list.length > 0 && list.every((c) => c.fromAgent === g.agentId);
    const ids = g.ids.join("+");
    change(g.at, g.reason ? `${name(g.agentId)} did not need ${ids}: ${g.reason === "reverted" ? "it was undone first" : "a newer change covered it"}.` : own ? `${name(g.agentId)} read your refusal of ${ids}.` : `${name(g.agentId)} applied ${ids}: ${sentence(list.at(-1)?.summary ?? "")}`, list, [g.agentId, ...list.map((c) => c.fromAgent)]);
  }
  for (const r of listRuns(db, 1000)) {
    if (!r.finishedAt) continue;
    const c = r.changeSeq === null ? undefined : byId.get(formatId(r.changeSeq));
    const problem = runProblem(r);
    change(r.finishedAt, `changehop ran ${name(r.agentId)} on ${runAbout(r)}: ${problem ?? (r.verifyExit === 0 ? "your commands passed" : "it finished")}.`, c ? [c] : [], [r.agentId], { why: r.summary });
  }
  for (const d of auto) {
    const c = d.changeSeq === null ? undefined : byId.get(formatId(d.changeSeq));
    if (d.action === "approved" && c) change(d.at, `changehop approved ${c.id} automatically: ${sentence(c.summary)}`, [c], [c.fromAgent], { why: d.reason });
    else if (d.action === "could-not-run" || d.action === "stopped") change(d.at, sentence(d.reason), c ? [c] : [], d.agentId ? [d.agentId] : []);
    else if (d.action === "mode") out.push({ at: d.at, kind: "decision", text: sentence(d.reason), why: null, changes: [], agents: [], brief: null, published: false, also: "mode automatic manual" });
  }

  for (const d of listDecisions(db)) {
    const c = d.by === "person" ? undefined : byId.get(d.by);
    out.push({
      at: d.createdAt,
      kind: "decision",
      text: c ? `Decided with ${c.id} from ${name(c.fromAgent)}: ${sentence(d.decision)}` : `You decided: ${sentence(d.decision)}`,
      why: d.why,
      changes: c ? [c.id] : [],
      agents: c ? [c.fromAgent] : [],
      brief: null,
      published: false,
      also: [d.id, ...d.files].join(" "),
    });
  }
  for (const m of listMemories(db, { kinds: ["decision"] })) {
    out.push({ at: m.createdAt, kind: "decision", text: `${name(m.agentId)} noted a decision: ${sentence(m.text)}`, why: m.why, changes: [], agents: [m.agentId], brief: null, published: false, also: [m.id, ...m.files.map((f) => f.path)].join(" ") });
  }

  const handoffs = db.prepare("SELECT seq, to_agent, from_agent, task, brief, created_at, picked_up_at FROM handoffs").all() as Array<{ seq: number; to_agent: string; from_agent: string | null; task: string | null; brief: string; created_at: string; picked_up_at: string | null }>;
  for (const h of handoffs) {
    const agents = [h.to_agent, ...(h.from_agent ? [h.from_agent] : [])];
    const task = h.task ? `: ${sentence(h.task)}` : ".";
    out.push({ at: h.created_at, kind: "handoff", text: `You handed work ${h.from_agent ? `from ${name(h.from_agent)} ` : ""}to ${name(h.to_agent)}${task}`, why: null, changes: [], agents, brief: h.brief, published: false, also: "handoff" });
    // "replaced <time>" when a newer handoff took its place before the agent came.
    if (h.picked_up_at && !h.picked_up_at.startsWith("replaced")) out.push({ at: h.picked_up_at, kind: "handoff", text: `${name(h.to_agent)} picked up your handoff${task}`, why: null, changes: [], agents, brief: null, published: false, also: "handoff" });
  }
  return out;
}

/** Newest first. `total` counts every match, not only this page's. */
export function timeline(db: Db, filter: TimelineFilter = {}): { events: TimelineEvent[]; total: number } {
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const matches = events(db)
    .filter((e) => (!filter.kind || e.kind === filter.kind) && (!filter.agentId || e.agents.includes(filter.agentId)) && (!filter.since || e.at > filter.since))
    .filter((e) => {
      if (!words.length) return true;
      const text = `${e.text} ${e.why ?? ""} ${e.also} ${e.agents.map((a) => names.get(a) ?? a).join(" ")}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    // In the same millisecond, what was collected last happened last (published, then approved).
    .reverse()
    .sort((a, b) => b.at.localeCompare(a.at));
  const offset = filter.offset ?? 0;
  return { events: matches.slice(offset, filter.limit === undefined ? undefined : offset + filter.limit), total: matches.length };
}
