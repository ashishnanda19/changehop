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
import type { Db } from "../core/db.js";
import { whyItWaits } from "../core/handover.js";
import type { Warning } from "../core/diffcheck.js";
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
  return listAgents(db).map((agent) => {
    const events: ActivityEvent[] = all
      .filter((c) => c.fromAgent === agent.id)
      .map((c) => ({ at: c.createdAt, text: `published: ${c.summary}`, ids: [c.id] }));
    const acks = db
      .prepare("SELECT change_seq, acked_at, auto_reason FROM acks WHERE agent_id = ? ORDER BY acked_at, change_seq")
      .all(agent.id) as Array<{ change_seq: number; acked_at: string; auto_reason: string | null }>;
    const groups = new Map<string, { at: string; reason: string | null; ids: string[] }>();
    for (const a of acks) {
      const key = `${a.acked_at} ${a.auto_reason ?? ""}`;
      const g = groups.get(key) ?? { at: a.acked_at, reason: a.auto_reason, ids: [] };
      g.ids.push(formatId(a.change_seq));
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      const own = g.ids.every((id) => all.find((c) => c.id === id)?.fromAgent === agent.id);
      const text =
        g.reason === "reverted"
          ? "skipped (undone before it applied it)"
          : g.reason === "replaced"
            ? "skipped (a newer change covered it)"
            : own
              ? "read your refusal"
              : "applied the update";
      events.push({ at: g.at, text, ids: g.ids });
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
 * request, report, decision and handoff. The live strip compares tokens.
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
  return parts.length ? parts.join(" ") : "Something changed.";
}
