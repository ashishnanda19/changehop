/**
 * What the dashboard shows, as plain data. Everything here comes from the
 * same core functions as the CLI, so the page and `changehop pending` agree.
 */
import { listAgents, type AgentRecord } from "../core/agents.js";
import {
  acksFor,
  draftsOf,
  formatId,
  isBreaking,
  listChanges,
  listPending,
  loadChange,
  netEndpoints,
  wouldSupersede,
  type Change,
  type NetEndpoint,
} from "../core/changes.js";
import { affected, storedTargets, type Target } from "../core/affects.js";
import { contradictions, type Contradiction } from "../core/contradictions.js";
import { approvedShapes, checkContract, scanWorktree, segmentsOf, type Finding, type Scanned, type ShapeVersion } from "../core/contract/check.js";
import type { Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { loadLanes } from "../core/lanes.js";
import { whyItWaits } from "../core/handover.js";
import type { Warning } from "../core/diffcheck.js";
import { ackGroups, ackText } from "../core/timeline.js";
import { listRequirements, requirementsFor, type Requirement } from "../core/requirements.js";

export interface Names {
  (agentId: string): string;
}

export function names(db: Db): Names {
  const map = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  return (id) => map.get(id) ?? id;
}

export function agentIds(db: Db): string[] {
  return listAgents(db).map((a) => a.id);
}

/** One change as the developer reviews it. */
export interface Declaration {
  change: Change;
  /** Earlier pending versions merged into it, oldest first. */
  drafts: Change[];
  /** Compared with what the other agents last received (pending changes only). */
  net: NetEndpoint[] | null;
  breaking: boolean;
  /** Older changes that approving this one replaces (approved) or withdraws (pending). */
  replaces: Change[];
  requirements: Requirement[];
  /** The git check's notes, from this change and its drafts. */
  warnings: Array<Warning & { changeId: string }>;
  /** Files from the change and its drafts. */
  files: string[];
  /** Agent Skills the publisher said it used, from the change and its drafts. */
  skillsUsed: string[];
  /** Agents other than the publisher (who would receive it). */
  receivers: AgentRecord[];
  /** Every other agent: whether it gets the change, and why. Empty when that was never decided: all of them. */
  targets: Target[];
  /** What a pending change contradicts: the person chooses. */
  against: Contradiction[];
  /** Pending only: why it waits, in one sentence. */
  waits: string | null;
  acks: Array<{ agentId: string; ackedAt: string; autoReason: string | null }>;
}

export function declaration(db: Db, change: Change, root: string): Declaration {
  const drafts = draftsOf(db, change.seq);
  const pending = change.status === "pending";
  const net = pending ? netEndpoints(db, change) : null;
  const members = [...drafts, change];
  const against = pending ? contradictions(db, change) : [];
  const targets = pending ? affected(db, root, change) : storedTargets(db, change.seq);
  const warnings = members.flatMap((m) => m.warnings.map((w) => ({ ...w, changeId: m.id })));
  return {
    change,
    drafts,
    net,
    breaking: (net ? net.some((e) => e.breaking) : false) || members.some(isBreaking),
    replaces: pending ? wouldSupersede(db, change) : [],
    requirements: requirementsFor(db, members.map((m) => m.seq)),
    warnings,
    files: [...new Set(members.flatMap((m) => m.files))].sort(),
    skillsUsed: [...new Set(members.flatMap((m) => m.skillsUsed))].sort(),
    receivers: listAgents(db).filter((a) => a.id !== change.fromAgent && targets.find((t) => t.agentId === a.id)?.sent !== false),
    targets,
    against,
    waits: pending ? whyItWaits(db, change, against) : null,
    acks: acksFor(db, change.seq),
  };
}

export function waiting(db: Db, root: string): Declaration[] {
  return listPending(db).map((c) => declaration(db, c, root));
}

export function findDeclaration(db: Db, seq: number, root: string): Declaration | null {
  const change = loadChange(db, seq);
  return change ? declaration(db, change, root) : null;
}

/** What a change's status means, in a few words. Stamps are only for a human's decision. */
export interface StatusLabel {
  text: string;
  stamp: "cleared" | "refused" | null;
  /** Another change this one points to (merged into, replaced by). */
  link: string | null;
}

export function statusLabel(c: Change): StatusLabel {
  if (c.status === "pending") return { text: "Waiting for you", stamp: null, link: null };
  if (c.approvalHolds === false) return { text: "Marked approved, but the approval does not hold", stamp: null, link: null };
  if (c.status === "approved") return { text: "Cleared", stamp: "cleared", link: null };
  if (c.status === "rejected") return { text: "Refused", stamp: "refused", link: null };
  if (c.droppedReason) return { text: "Dropped: no net change", stamp: null, link: null };
  if (c.draftOf !== null) {
    return { text: c.approvedAt ? `Cleared as part of ${formatId(c.draftOf)}` : `Merged into ${formatId(c.draftOf)}`, stamp: null, link: formatId(c.draftOf) };
  }
  if (c.supersededBy !== null) {
    return { text: c.approvedAt ? `Cleared, then replaced by ${formatId(c.supersededBy)}` : `Withdrawn for ${formatId(c.supersededBy)}`, stamp: null, link: formatId(c.supersededBy) };
  }
  return { text: "Superseded", stamp: null, link: null };
}

/** Read the worktree for the contract check; null (with the reason) if it cannot run. */
export function scanned(db: Db, root: string, worktree: string): { scan: Scanned | null; error: string | null } {
  try {
    return { scan: scanWorktree(worktree, { lanes: loadLanes(root, agentIds(db)).config }), error: null };
  } catch (e) {
    return { scan: null, error: e instanceof BridgeError ? `${e.problem} ${e.next}` : (e as Error).message };
  }
}

/** One route, whatever its parameters are called. */
const routeKey = (endpoint: string) => endpoint.replace(/:\w+|\{\w+\}/g, ":");

/**
 * For each pending change: frontend lines that do not fit it. Agents publish
 * after they edit, so the code often breaks them already: those count too
 * when they are about this change's own endpoints. Other old problems do not.
 */
export function breaksFor(db: Db, items: Declaration[], root: string, worktree: string): Map<number, Finding[]> {
  const out = new Map<number, Finding[]>();
  const pending = items.filter((d) => d.change.status === "pending" && d.change.endpoints.length);
  if (pending.length === 0) return out;
  const { scan } = scanned(db, root, worktree);
  if (!scan) return out;
  const approved = approvedShapes(db);
  const key = (f: Finding) => `${f.kind}|${f.file}|${f.line}|${f.field ?? ""}`;
  const before = new Set(checkContract({ ...scan, shapes: approved }).problems.map(key));
  for (const d of pending) {
    const c = d.change;
    const mine: ShapeVersion[] = c.endpoints.map((e) => ({
      id: c.id,
      seq: c.seq,
      method: e.method,
      path: e.path,
      segments: segmentsOf(e.path),
      request: e.requestShape,
      response: e.responseShape,
    }));
    const own = new Set(c.endpoints.map((e) => routeKey(`${e.method} ${e.path}`)));
    const after = checkContract({ ...scan, shapes: [...mine, ...approved] }).problems.filter((f) => !before.has(key(f)) || own.has(routeKey(f.endpoint)));
    if (after.length) out.set(c.seq, after);
  }
  return out;
}

export type HistoryFilter = "all" | "waiting" | "cleared" | "refused" | "other";

export interface HistoryRow {
  change: Change;
  status: StatusLabel;
  breaking: boolean;
  requirements: Requirement[];
}

export function history(db: Db, filter: HistoryFilter = "all", limit = 200): HistoryRow[] {
  const status = { all: undefined, waiting: "pending", cleared: "approved", refused: "rejected", other: "superseded" } as const;
  return listChanges(db, { status: status[filter], limit }).map((c) => ({
    change: c,
    status: statusLabel(c),
    breaking: isBreaking(c),
    requirements: requirementsFor(db, [c.seq]),
  }));
}

export interface ActivityEvent {
  at: string;
  /** Plain English, without the change ids (they are in `ids`). */
  text: string;
  ids: string[];
}

export interface AgentActivity {
  agent: AgentRecord;
  events: ActivityEvent[];
}

/**
 * What each agent did, newest first: the changes it published and the
 * updates it applied. Acknowledgements made together (one merged update)
 * are shown as one event.
 */
export function activity(db: Db, perAgent = 12): AgentActivity[] {
  const all = listChanges(db, { limit: 500 });
  const acks = ackGroups(db);
  return listAgents(db).map((agent) => {
    const events: ActivityEvent[] = all
      .filter((c) => c.fromAgent === agent.id)
      .map((c) => ({ at: c.createdAt, text: `published: ${c.summary}`, ids: [c.id] }));
    for (const g of acks.filter((x) => x.agentId === agent.id)) {
      events.push({ at: g.at, text: ackText(g, g.ids.every((id) => all.find((c) => c.id === id)?.fromAgent === agent.id)), ids: g.ids });
    }
    events.sort((a, b) => b.at.localeCompare(a.at));
    return { agent, events: events.slice(0, perAgent) };
  });
}

export function requirements(db: Db): Array<Requirement & { linked: Change[] }> {
  return listRequirements(db).map((r) => ({ ...r, linked: r.changes.map((seq) => loadChange(db, seq)!).filter(Boolean) }));
}

/**
 * What the dashboard shows, in one short token: the newest change, how many
 * are waiting, how many were decided, acknowledgements, and the newest
 * request, report, decision and handoff, finished turns and runs, notes and
 * automatic decisions. The live strip compares tokens.
 * Code-only differences (unpublished backend changes) are not in it.
 */
export function stateToken(db: Db): string {
  const n = (sql: string) => (db.prepare(sql).get() as { n: number | null }).n ?? 0;
  return [
    n("SELECT max(seq) AS n FROM changes"),
    n("SELECT count(*) AS n FROM changes WHERE status = 'pending'"),
    n("SELECT count(*) AS n FROM changes WHERE decided_at IS NOT NULL"),
    n("SELECT count(*) AS n FROM acks"),
    n("SELECT max(seq) AS n FROM requests"),
    n("SELECT max(seq) AS n FROM work_reports"),
    n("SELECT max(seq) AS n FROM decisions"),
    n("SELECT count(*) AS n FROM handoffs WHERE picked_up_at IS NOT NULL"),
    n("SELECT sum(turns) AS n FROM sessions"),
    n("SELECT count(*) AS n FROM agent_runs WHERE finished_at IS NOT NULL"),
    n("SELECT max(seq) AS n FROM memories"),
    n("SELECT max(rowid) AS n FROM auto_decisions"),
    n("SELECT max(seq) AS n FROM handoffs"),
    n("SELECT count(*) AS n FROM decisions WHERE hidden_at IS NOT NULL OR replaced_by IS NOT NULL"),
    n("SELECT count(*) AS n FROM past_lines WHERE state = 'approved'"),
  ].join(".");
}

/** What is new between two tokens, in words; null when nothing is. */
export function whatChanged(since: string, current: string): string | null {
  if (since === current) return null;
  const was = since.split(".").map(Number);
  const is = current.split(".").map(Number);
  if (was.length !== is.length || was.some((x) => !Number.isFinite(x))) return "the page may be out of date.";
  const parts: string[] = [];
  const more = is[1]! - was[1]!;
  if (more > 0) parts.push(`${more} more change${more === 1 ? "" : "s"} waiting.`);
  if (is[2]! > was[2]!) parts.push(`${is[2]! - was[2]!} decided.`);
  if (is[3]! > was[3]!) parts.push("An agent applied an update.");
  if (is[4]! > was[4]! || is[5]! > was[5]!) parts.push("New requests or work reports.");
  if (is[6]! > was[6]!) parts.push("A new decision.");
  if (is[7]! > was[7]!) parts.push("A handoff was picked up.");
  if (is[8]! > was[8]!) parts.push("An agent finished a turn.");
  if (is[9]! > was[9]!) parts.push("A run finished.");
  if (is[10]! > was[10]!) parts.push("An agent saved a note.");
  if (is[11]! > was[11]!) parts.push("changehop decided something automatically.");
  if (is[12]! > was[12]!) parts.push("A new handoff.");
  if (is[13]! > was[13]!) parts.push("A decision was corrected or deleted.");
  if (is[14] !== was[14]) parts.push("The project's story changed.");
  return parts.length ? parts.join(" ") : "Something changed.";
}
