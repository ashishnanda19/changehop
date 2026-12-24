/**
 * What one agent (the reader) still has to handle, with the noise taken
 * out. Rules, in order:
 *
 * 1. Only changes that a human approved reach another agent. A publisher
 *    also sees its own rejected changes until it acknowledges them.
 * 2. Reverted: a change and the change that undoes it (declared with
 *    `reverts`, or detected because an endpoint ended up exactly where it
 *    was) cancel out for a reader who never applied the first one.
 * 3. Replaced: a change whose every endpoint has a newer change from the
 *    same publisher that the reader already handled needs nothing more.
 * 4. Merged: the rest, from one publisher, that share an endpoint become
 *    one update ("c1+c3") showing only the final shapes. An endpoint is
 *    breaking if any change in the update broke it, so merging never
 *    hides a breaking change.
 *
 * Steps 2 and 3 are recorded as automatic acknowledgements (acks with an
 * auto_reason), so dropped changes never come back as noise.
 */
import { trustFilter } from "./approval.js";
import { endpointKey, isBreaking, formatId, hydrateMany, loadChange, parseIds, type Change, type ChangeItem, type ChangeRow, type Decision, type Endpoint } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { sameShape } from "./shapes.js";
import { withheldFrom, type Withheld } from "./affects.js";
import { overrules, thingsOf } from "./contradictions.js";

export interface MergedEndpoint extends Endpoint {
  /** Id of the change the final shape comes from. */
  from: string;
  /**
   * The version of this endpoint the reader had before this update (the
   * publisher's newest approved change to it before the update's first
   * change), or null if there was none. Only set in a reader's view.
   */
  before?: { id: string; requestShape: string; responseShape: string } | null;
}

export interface UpdateItem {
  /** "c3", or "c1+c3" when several changes were merged. */
  id: string;
  kind: "update" | "rejected";
  /** Oldest first. */
  members: Change[];
  latest: Change;
  fromAgent: string;
  breaking: boolean;
  endpoints: MergedEndpoint[];
  files: string[];
  /** Database, type, dependency and environment-variable items of every member, oldest first. */
  items: Array<ChangeItem & { from: string }>;
  /** Decisions recorded with the members, oldest first. */
  decisions: Array<Decision & { from: string }>;
  /** Parts of the members that another agent's approved change replaced: left out of the update. */
  overruled?: Array<{ what: string; from: string; by: string }>;
}

export interface Dropped {
  ids: string[];
  reason: "reverted" | "replaced";
  note: string;
}

export interface ReaderView {
  items: UpdateItem[];
  dropped: Dropped[];
  /** Recent approved changes not sent to this reader, because nothing of its uses them (affects.ts). */
  withheld?: Withheld[];
}

/** One endpoint, however its path parameters are spelled (see routeKey). */
const key = endpointKey;

export { sameShape };

/** Combine changes (any order) into one update; the latest shape of each endpoint wins. */
export function merge(changes: Change[], kind: UpdateItem["kind"] = "update"): UpdateItem {
  const members = [...changes].sort((a, b) => a.seq - b.seq);
  const latest = members[members.length - 1]!;
  const endpoints = new Map<string, MergedEndpoint>();
  for (const c of members) {
    for (const e of c.endpoints) {
      const wasBreaking = endpoints.get(key(e))?.breaking ?? false;
      endpoints.set(key(e), { ...e, breaking: e.breaking || wasBreaking, from: c.id });
    }
  }
  const list = [...endpoints.values()];
  return {
    id: members.map((c) => c.id).join("+"),
    kind,
    members,
    latest,
    fromAgent: latest.fromAgent,
    breaking: list.some((e) => e.breaking) || members.some((c) => c.items.some((i) => i.breaking)),
    endpoints: list,
    files: [...new Set(members.flatMap((c) => c.files))].sort(),
    items: members.flatMap((c) => c.items.map((i) => ({ ...i, from: c.id }))),
    decisions: members.flatMap((c) => c.decisions.map((d) => ({ ...d, from: c.id }))),
  };
}

function rows(db: Db, sql: string, params: Record<string, string | number>): Change[] {
  return hydrateMany(db, db.prepare(sql).all(params) as unknown as ChangeRow[]);
}

/** Approved (now or before being superseded), from someone else. */
const EVER_APPROVED = "c.approved_at IS NOT NULL AND c.status IN ('approved', 'superseded')";

/** Sent to the reader, or acknowledged by it anyway (it may ask for a change it was not sent). */
const SENT =
  "(NOT EXISTS (SELECT 1 FROM change_targets t WHERE t.change_seq = c.seq AND t.agent_id = :me AND t.sent = 0) OR EXISTS (SELECT 1 FROM acks k WHERE k.change_seq = c.seq AND k.agent_id = :me))";

function ackState(db: Db, me: string): Map<number, string | null> {
  const list = db.prepare("SELECT change_seq, auto_reason FROM acks WHERE agent_id = ?").all(me) as Array<{
    change_seq: number;
    auto_reason: string | null;
  }>;
  return new Map(list.map((a) => [a.change_seq, a.auto_reason]));
}

/**
 * Build the reader's view. With `record`, dropped changes are acknowledged
 * automatically so they never return; get_updates and ack_update record,
 * get_details only looks.
 */
export function readerView(db: Db, me: string, record: boolean): ReaderView {
  const acks = ackState(db, me);
  // "Applied" = the reader acknowledged it, or changehop marked it replaced by something the reader acknowledged.
  const applied = (seq: number) => acks.has(seq) && acks.get(seq) !== "reverted";

  // With an approval passphrase, an approval counts only if its signature holds (approval.ts).
  const trusted = trustFilter(db);
  let open = rows(
    db,
    `SELECT c.* FROM changes c WHERE c.from_agent != :me AND ${EVER_APPROVED} AND ${SENT}
       AND NOT EXISTS (SELECT 1 FROM acks a WHERE a.agent_id = :me AND a.change_seq = c.seq)
     ORDER BY c.seq`,
    { me },
  ).filter((c) => trusted(c.seq));

  // 1c. What another agent's approved change replaced no longer reaches
  // anyone; the replacement does. Not recorded: undoing the replacement brings it back.
  const overruledBy = overrules(db);
  const overruled = new Map<number, NonNullable<UpdateItem["overruled"]>>();
  /** Things a reader never applied that broke, and which change now carries the break. */
  const inherited = new Set<string>();
  open = open.flatMap((c) => {
    const gone = thingsOf(c).flatMap((t) => {
      const by = overruledBy(c, t.key);
      return by === null ? [] : [{ thing: t, by }];
    });
    if (!gone.length) return [c];
    for (const { thing, by } of gone) if (thing.endpoint?.breaking || thing.item?.breaking) inherited.add(`${by} ${thing.key}`);
    overruled.set(c.seq, gone.map(({ thing, by }) => ({ what: thing.what, from: c.id, by: formatId(by) })));
    const endpoints = c.endpoints.filter((e) => !gone.some((g) => g.thing.endpoint === e));
    const items = c.items.filter((i) => !gone.some((g) => g.thing.item === i));
    return endpoints.length || items.length ? [{ ...c, endpoints, items }] : [];
  });
  if (inherited.size) {
    open = open.map((c) => ({
      ...c,
      endpoints: c.endpoints.map((e) => (inherited.has(`${c.seq} ${key(e)}`) ? { ...e, breaking: true } : e)),
    }));
  }
  const dropped: Dropped[] = [];
  const drop = (changes: Change[], reason: Dropped["reason"], note: string) => {
    if (changes.length === 0) return;
    const seqs = new Set(changes.map((c) => c.seq));
    open = open.filter((c) => !seqs.has(c.seq));
    dropped.push({ ids: changes.map((c) => c.id), reason, note });
    if (record) {
      const insert = db.prepare("INSERT OR IGNORE INTO acks (agent_id, change_seq, acked_at, auto_reason) VALUES (?, ?, ?, ?)");
      for (const c of changes) {
        insert.run(me, c.seq, now(), reason);
        acks.set(c.seq, reason);
      }
    }
  };

  // 2a. Declared reverts.
  for (const undo of [...open].reverse()) {
    if (!undo.reverts.length || !open.some((c) => c.seq === undo.seq)) continue;
    const undone = open.filter((c) => undo.reverts.includes(c.seq));
    const ids = undo.reverts.map(formatId).join(", ");
    if (undo.reverts.some(applied)) {
      // The reader applied what is being undone, so it needs the undo; the undone changes themselves are moot.
      drop(undone, "reverted", `${undone.map((c) => c.id).join(", ")} ${undone.length === 1 ? "was" : "were"} undone by ${undo.id}, which you still need to apply.`);
      continue;
    }
    const undoneEndpoints = new Set(
      undo.reverts.flatMap((seq) => loadChange(db, seq)?.endpoints.map(key) ?? []),
    );
    const onlyUndoes = undo.items.length === 0 && undo.endpoints.every((e) => undoneEndpoints.has(key(e)));
    drop(
      onlyUndoes ? [...undone, undo] : undone,
      "reverted",
      onlyUndoes
        ? `${undo.id} undid ${ids}, which you never applied, so nothing changed for you.`
        : `${ids} ${undo.reverts.length === 1 ? "was" : "were"} undone by ${undo.id}; only ${undo.id} matters for you.`,
    );
  }

  // 3. Replaced by a newer change the reader already handled. Only changes
  // on the endpoints still open matter, so only those are loaded (and the
  // ones already in `open` are reused), by publisher and endpoint.
  const loaded = new Map(open.map((c) => [c.seq, c]));
  const keys = JSON.stringify([...new Set(open.flatMap((c) => c.endpoints.map(key)))]);
  const related = (
    db
      .prepare(
        `SELECT DISTINCT c.* FROM changes c JOIN change_endpoints ce ON ce.change_seq = c.seq
         WHERE c.from_agent != :me AND ${EVER_APPROVED} AND ${SENT} AND ce.route_key IN (SELECT value FROM json_each(:keys)) ORDER BY c.seq`,
      )
      .all({ me, keys }) as unknown as ChangeRow[]
  ).filter((r) => trusted(r.seq));
  const missing = hydrateMany(db, related.filter((r) => !loaded.has(r.seq)));
  for (const c of missing) loaded.set(c.seq, c);
  const later = related.map((r) => loaded.get(r.seq)!);
  /** Approved changes by publisher and endpoint, oldest first. */
  const history = new Map<string, Change[]>();
  for (const n of later) {
    for (const e of n.endpoints) {
      const k = `${n.fromAgent} ${key(e)}`;
      const list = history.get(k);
      if (list) list.push(n);
      else history.set(k, [n]);
    }
  }
  const on = (agent: string, e: { method: string; path: string }) => history.get(`${agent} ${key(e)}`) ?? [];
  for (const c of [...open]) {
    const covered = c.endpoints.every((e) => on(c.fromAgent, e).some((n) => n.seq > c.seq && applied(n.seq)));
    if (c.endpoints.length && !c.items.length && covered) drop([c], "replaced", `${c.id} was replaced by a newer change you already handled.`);
  }

  // 4. Group by publisher and shared endpoints (union-find).
  const parent = new Map<number, number>(open.map((c) => [c.seq, c.seq]));
  const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!));
  const owner = new Map<string, number>();
  for (const c of open) {
    for (const e of c.endpoints) {
      const k = `${c.fromAgent} ${key(e)}`;
      if (owner.has(k)) parent.set(find(c.seq), find(owner.get(k)!));
      else owner.set(k, c.seq);
    }
  }
  const groups = new Map<number, Change[]>();
  for (const c of open) groups.set(find(c.seq), [...(groups.get(find(c.seq)) ?? []), c]);

  // 2b. Detected reverts: every endpoint ended exactly where it was before the group.
  const items: UpdateItem[] = [];
  for (const members of groups.values()) {
    const item = merge(members);
    const first = item.members[0]!.seq;
    for (const e of item.endpoints) {
      const before = [...on(item.fromAgent, e)].reverse().find((n) => n.seq < first);
      const shape = before?.endpoints.find((x) => key(x) === key(e));
      e.before = before && shape ? { id: before.id, requestShape: shape.requestShape, responseShape: shape.responseShape } : null;
      // Another agent's version this update replaced, when the reader has it: its own, or one it applied.
      const other = replacedVersion(db, me, item.members, key(e));
      if (other) e.before = other;
    }
    const left = item.members.flatMap((m) => overruled.get(m.seq) ?? []);
    if (left.length) item.overruled = left;
    const backToStart = item.endpoints.length > 0 && item.items.length === 0 && item.endpoints.every(
      (e) => e.before && sameShape(e.before.requestShape, e.requestShape) && sameShape(e.before.responseShape, e.responseShape),
    );
    if (backToStart) {
      drop(item.members, "reverted", `${item.id} ended exactly where the API was before, so nothing changed for you.`);
    } else {
      items.push(item);
    }
  }

  // 1b. Own rejected changes, one by one.
  const rejected = rows(
    db,
    `SELECT c.* FROM changes c WHERE c.from_agent = :me AND c.status = 'rejected'
       AND NOT EXISTS (SELECT 1 FROM acks a WHERE a.agent_id = :me AND a.change_seq = c.seq)
     ORDER BY c.seq`,
    { me },
  ).map((c) => merge([c], "rejected"));

  const order = (a: UpdateItem, b: UpdateItem) => Number(b.breaking) - Number(a.breaking) || a.members[0]!.seq - b.members[0]!.seq;
  return { items: [...items.sort(order), ...rejected], dropped };
}

/** The newest version of an endpoint from another agent that these changes replaced and the reader has. */
function replacedVersion(db: Db, me: string, members: Change[], routeKey: string): MergedEndpoint["before"] {
  const row = db
    .prepare(
      `SELECT c.seq, ce.request_shape, ce.response_shape FROM change_overrules o
       JOIN changes c ON c.from_agent = o.loser_agent AND c.seq <= o.loser_max_seq
       JOIN change_endpoints ce ON ce.change_seq = c.seq AND ce.route_key = o.thing
       WHERE o.winner_seq IN (SELECT value FROM json_each(:members)) AND o.thing = :key AND ${EVER_APPROVED}
         AND (c.from_agent = :me OR EXISTS (SELECT 1 FROM acks a WHERE a.agent_id = :me AND a.change_seq = c.seq AND a.auto_reason IS NULL))
       ORDER BY c.approved_at DESC, c.seq DESC LIMIT 1`,
    )
    .get({ me, key: routeKey, members: JSON.stringify(members.map((m) => m.seq)) }) as { seq: number; request_shape: string | null; response_shape: string | null } | undefined;
  return row ? { id: formatId(row.seq), requestShape: row.request_shape ?? "none", responseShape: row.response_shape ?? "" } : null;
}

export interface NotPickedUp {
  agentId: string;
  /** When the agent last called a changehop tool; null if it never has. */
  lastSeenAt: string | null;
  /** Approved updates it has not acknowledged, oldest approval first. */
  items: Array<{ id: string; approvedAt: string; breaking: boolean }>;
  /** When its hook last handed it one of these; null if never. Delivered is not applied. */
  deliveredAt: string | null;
}

/**
 * Per agent, the approved updates waiting for it: exactly what get_updates
 * would hand it now (merged and dropped the same way), without recording
 * anything. Agents with nothing waiting are left out.
 */
export function notPickedUp(db: Db): NotPickedUp[] {
  const agents = db.prepare("SELECT id, last_seen_at FROM agents ORDER BY rowid").all() as Array<{ id: string; last_seen_at: string | null }>;
  const out: NotPickedUp[] = [];
  for (const a of agents) {
    const view = readerView(db, a.id, false).items;
    const items = view
      .filter((i) => i.kind === "update")
      .map((i) => ({ id: i.id, approvedAt: i.members.map((m) => m.approvedAt ?? m.decidedAt ?? m.createdAt).sort()[0]!, breaking: i.breaking }))
      .sort((x, y) => x.approvedAt.localeCompare(y.approvedAt));
    if (!items.length) continue;
    const seqs = JSON.stringify(view.filter((i) => i.kind === "update").flatMap((i) => i.members.map((m) => m.seq)));
    const delivered = db.prepare("SELECT max(delivered_at) AS at FROM deliveries WHERE agent_id = ? AND change_seq IN (SELECT value FROM json_each(?))").get(a.id, seqs) as { at: string | null };
    out.push({ agentId: a.id, lastSeenAt: a.last_seen_at, items, deliveredAt: delivered.at });
  }
  return out;
}

/** get_updates: the reader's view, recording any changes it dropped. */
export function listUpdates(db: Db, me: string): UpdateItem[] {
  return getUpdates(db, me).items;
}

export function getUpdates(db: Db, me: string): ReaderView {
  return transaction(db, () => ({
    ...readerView(db, me, true),
    withheld: withheldFrom(db, me, (seqs) => seqs.flatMap((seq) => loadChange(db, seq) ?? [])),
  }));
}

// ---------------------------------------------------------------------------
// One update in full, and acknowledging it
// ---------------------------------------------------------------------------

/** Can this agent see this change? Nothing unapproved reaches another agent. */
function hiddenReason(change: Change, me: string): string | null {
  if (change.fromAgent === me) return null;
  if (change.approvedAt && (change.status === "approved" || change.status === "superseded")) return null;
  if (change.status === "rejected") return `${change.id} was rejected by the human, so it is not available to you.`;
  if (change.status === "superseded" && change.draftOf !== null) {
    return `${change.id} was merged into c${change.draftOf} before it was approved, so it reaches you only as part of c${change.draftOf}, if that is approved.`;
  }
  if (change.status === "superseded") return `${change.id} was withdrawn before it was approved, so it is not available to you.`;
  return `${change.id} is waiting for human approval, so it is not available to you yet.`;
}

function visibleChanges(db: Db, me: string, rawId: unknown, tool: string): Change[] {
  return parseIds(rawId, tool).map((seq) => {
    const change = loadChange(db, seq);
    const hidden = change ? hiddenReason(change, me) : `There is no change ${formatId(seq)}.`;
    if (!change || hidden) throw new BridgeError(hidden!, "Call get_updates to see the updates you can work on.");
    return change;
  });
}

export function isAcked(db: Db, me: string, seq: number): { ackedAt: string; autoReason: string | null } | null {
  const row = db.prepare("SELECT acked_at, auto_reason FROM acks WHERE agent_id = ? AND change_seq = ?").get(me, seq) as
    | { acked_at: string; auto_reason: string | null }
    | undefined;
  return row ? { ackedAt: row.acked_at, autoReason: row.auto_reason } : null;
}

export interface Details {
  item: UpdateItem;
  /** The id asked for, when the reader's current update for it is larger (merged). */
  askedFor: string | null;
  acked: Array<{ id: string; ackedAt: string; autoReason: string | null }>;
}

/**
 * The update as the reader should apply it. Asking for any change that is
 * part of a merged update returns the whole merged update.
 */
export function getDetails(db: Db, me: string, rawId: unknown): Details {
  const asked = visibleChanges(db, me, rawId, "get_details");
  const askedIds = new Set(asked.map((c) => c.seq));
  const current = readerView(db, me, false).items.find((i) => i.members.some((m) => askedIds.has(m.seq)));
  const own = asked.every((c) => c.fromAgent === me);
  const item = current && !own ? current : merge(asked, asked.every((c) => c.status === "rejected" && c.fromAgent === me) ? "rejected" : "update");
  const askedId = asked.map((c) => c.id).join("+");
  const acked = item.members.flatMap((m) => {
    const a = isAcked(db, me, m.seq);
    return a ? [{ id: m.id, ...a }] : [];
  });
  return { item, askedFor: askedId === item.id ? null : askedId, acked };
}

export interface AckResult {
  ids: string[];
  newlyAcked: string[];
  remaining: number;
  dropped: Dropped[];
}

/** Mark the given change(s) handled ("c3" or "c1+c3"). */
export function ackUpdate(db: Db, me: string, rawId: unknown): AckResult {
  return transaction(db, () => {
    const changes = visibleChanges(db, me, rawId, "ack_update");
    for (const c of changes) {
      if (c.fromAgent === me && c.status !== "rejected") {
        throw new BridgeError(
          `${c.id} is your own change; only the other agents acknowledge it.`,
          "Nothing to do. Call get_updates to see the updates meant for you.",
        );
      }
    }
    const newlyAcked: string[] = [];
    const insert = db.prepare("INSERT INTO acks (agent_id, change_seq, acked_at) VALUES (?, ?, ?)");
    for (const c of changes) {
      if (!isAcked(db, me, c.seq)) {
        insert.run(me, c.seq, now());
        newlyAcked.push(c.id);
      }
    }
    const view = readerView(db, me, true);
    return { ids: changes.map((c) => c.id), newlyAcked, remaining: view.items.length, dropped: view.dropped };
  });
}

export { isBreaking };
