/**
 * Phase 10: two agents describing one thing differently (two shapes for an
 * endpoint, a package at two versions). changehop never picks a side: the
 * change waits, and the person is asked which one is right. Approving one
 * records what it overrules, so no agent is ever handed both.
 */
import { trustFilter } from "./approval.js";
import { endpointKey, hydrateMany, type Change, type ChangeItem, type ChangeRow, type Endpoint } from "./changes.js";
import type { Db } from "./db.js";
import { diffShapes, isEmptyDiff, sameShape } from "./shapes.js";

export interface Contradiction {
  /** What both changes are about, in words: "GET /api/users/:id", "the type User". */
  what: string;
  /** Its key in change_overrules. */
  thing: string;
  /** How each change describes it. */
  mine: string;
  theirs: string;
  /** The same without types, for the person: fields only one of them has. `{mine}` and `{theirs}` stand for the ids. */
  plain: string;
  /** The other change: waiting, or the approved version in force. */
  other: Change;
}

/** One thing a change describes: an endpoint, a type, a package, a variable or a table. */
export interface Thing {
  key: string;
  what: string;
  /** How this thing differs from the same thing in another change; null when it does not. */
  against(other: Thing): { mine: string; theirs: string; plain: string } | null;
  endpoint?: Endpoint;
  item?: ChangeItem;
}

/** Same fields with the same types, in any order. */
function shapesDiffer(a: string, b: string): boolean {
  if (sameShape(a, b)) return false;
  const diff = diffShapes(a, b);
  return !(diff && isEmptyDiff(diff));
}

/** "only c2 has firstName; only c1 has fullName", with {mine} and {theirs} for the ids. */
function plainShapes(mine: string, theirs: string): string {
  const d = diffShapes(theirs, mine);
  if (!d) return "the two shapes are written differently, and changehop could not compare them field by field";
  return [
    ...(d.added.length ? [`only {mine} has ${d.added.map(([n]) => n).join(", ")}`] : []),
    ...(d.removed.length ? [`only {theirs} has ${d.removed.join(", ")}`] : []),
    ...(d.changed.length ? [`they give ${d.changed.map(([n]) => n).join(", ")} different types`] : []),
  ].join("; ");
}

function endpointThing(e: Endpoint): Thing {
  return {
    key: endpointKey(e),
    what: `${e.method} ${e.path}`,
    endpoint: e,
    against: ({ endpoint: o }) => {
      if (!o) return null;
      const request = shapesDiffer(e.requestShape, o.requestShape);
      const response = shapesDiffer(e.responseShape, o.responseShape);
      if (!request && !response) return null;
      const say = (x: Endpoint) => [...(request ? [`request ${x.requestShape}`] : []), ...(response ? [`response ${x.responseShape}`] : [])].join("; ");
      const plain = [...(request ? [`Request: ${plainShapes(e.requestShape, o.requestShape)}`] : []), ...(response ? [`Response: ${plainShapes(e.responseShape, o.responseShape)}`] : [])].join(". ");
      return { mine: say(e), theirs: say(o), plain };
    },
  };
}

const plain = (text: string | null) => (text ?? "").toLowerCase().replace(/\s+/g, " ").trim();

function sayItem(i: ChangeItem): string {
  if (i.kind === "dependency") return `${i.action ?? "changed"}${i.version ? ` ${i.version}` : ""}`;
  if (i.kind === "env") return i.action === "renamed" ? `renamed to ${i.name}` : (i.action ?? "changed");
  return i.detail ?? "";
}

function itemsDiffer(a: ChangeItem, b: ChangeItem): boolean {
  switch (a.kind) {
    case "type":
      return shapesDiffer(a.detail ?? "", b.detail ?? "");
    case "dependency":
      return (a.action === "removed") !== (b.action === "removed") || (a.version !== null && b.version !== null && a.version !== b.version);
    case "env":
      return a.action !== b.action || a.name !== b.name;
    case "schema":
      // Free text: changehop cannot tell two additions from a conflict, so it asks.
      return plain(a.detail) !== plain(b.detail);
  }
}

function itemThing(i: ChangeItem): Thing {
  const about = i.kind === "env" ? (i.renamedFrom ?? i.name) : i.name;
  const what = { type: `the type ${about}`, dependency: `the package ${about}`, env: `the environment variable ${about}`, schema: `the ${about} table` }[i.kind];
  return {
    key: `${i.kind}:${i.kind === "type" ? `${i.file ?? ""}:` : ""}${about}`,
    what,
    item: i,
    against: ({ item: o }) =>
      o && itemsDiffer(i, o)
        ? { mine: sayItem(i), theirs: sayItem(o), plain: i.kind === "type" ? plainShapes(i.detail ?? "", o.detail ?? "") : `{mine} says "${sayItem(i)}"; {theirs} says "${sayItem(o)}"` }
        : null,
  };
}

/** Everything a change describes that another change could describe differently. */
export function thingsOf(change: Pick<Change, "endpoints" | "items">): Thing[] {
  return [...change.endpoints.map(endpointThing), ...change.items.map(itemThing)];
}

/** Changes that touch any of these things: `where` filters on "c". */
function touching(db: Db, change: Change, where: string): Change[] {
  const keys = JSON.stringify(change.endpoints.map(endpointKey));
  const names = JSON.stringify(change.items.flatMap((i) => [i.name, ...(i.renamedFrom ? [i.renamedFrom] : [])]));
  const rows = db
    .prepare(
      `SELECT c.* FROM changes c WHERE c.seq != :seq AND ${where} AND (
         EXISTS (SELECT 1 FROM change_endpoints e WHERE e.change_seq = c.seq AND e.route_key IN (SELECT value FROM json_each(:keys)))
         OR EXISTS (SELECT 1 FROM change_items i WHERE i.change_seq = c.seq AND (i.name IN (SELECT value FROM json_each(:names)) OR i.renamed_from IN (SELECT value FROM json_each(:names)))))
       ORDER BY coalesce(c.approved_at, '') DESC, c.seq DESC`,
    )
    .all({ seq: change.seq, keys, names }) as unknown as ChangeRow[];
  return hydrateMany(db, rows);
}

const EVER_APPROVED = "c.approved_at IS NOT NULL AND c.status IN ('approved', 'superseded')";

/** Every approved change on the same things, newest approval first. */
export function approvedOnSameThings(db: Db, change: Change): Change[] {
  const trusted = trustFilter(db);
  return touching(db, change, EVER_APPROVED).filter((c) => trusted(c.seq));
}

/**
 * What a waiting change says differently from another agent's change: one
 * that also waits, or the approved version in force that this change's
 * agent had not applied when it published. Applied first, then changed, is
 * a follow-up, not a contradiction.
 */
export function contradictions(db: Db, change: Change): Contradiction[] {
  if (change.status !== "pending") return [];
  const mine = thingsOf(change);
  if (!mine.length) return [];
  const waiting = touching(db, change, "c.status = 'pending'").filter((c) => c.fromAgent !== change.fromAgent);
  const approved = approvedOnSameThings(db, change);
  const applied = db.prepare("SELECT 1 FROM acks WHERE agent_id = ? AND change_seq = ? AND auto_reason IS NULL AND acked_at <= ?");
  const out: Contradiction[] = [];
  const compare = (thing: Thing, other: Change) => {
    const theirs = thingsOf(other).find((t) => t.key === thing.key);
    const diff = theirs && thing.against(theirs);
    if (diff) out.push({ what: thing.what, thing: thing.key, ...diff, plain: diff.plain.replaceAll("{mine}", change.id).replaceAll("{theirs}", other.id), other });
  };
  for (const thing of mine) {
    const current = approved.find((c) => thingsOf(c).some((t) => t.key === thing.key));
    if (current && current.fromAgent !== change.fromAgent && !applied.get(change.fromAgent, current.seq, change.createdAt)) compare(thing, current);
    for (const other of [...waiting].reverse()) compare(thing, other);
  }
  return out;
}

/**
 * An approved change is the version in force: what other agents' approved
 * changes said about the same things no longer reaches anyone. Tables are
 * overruled only when the person chose, since schema texts add up.
 */
export function recordOverrules(db: Db, change: Change, against: readonly Contradiction[]): void {
  const insert = db.prepare(
    `INSERT INTO change_overrules (winner_seq, loser_agent, thing, loser_max_seq) VALUES (?, ?, ?, ?)
     ON CONFLICT (winner_seq, loser_agent, thing) DO UPDATE SET loser_max_seq = max(loser_max_seq, excluded.loser_max_seq)`,
  );
  const older = approvedOnSameThings(db, change).filter((c) => c.fromAgent !== change.fromAgent);
  for (const thing of thingsOf(change)) {
    if (thing.item?.kind === "schema" && !against.some((x) => x.thing === thing.key)) continue;
    for (const c of older) if (thingsOf(c).some((t) => t.key === thing.key)) insert.run(change.seq, c.fromAgent, thing.key, c.seq);
  }
}

/** Which approved change overruled what `agent`'s change `seq` said about `thing`; null when none did. */
export type OverruledBy = (c: { fromAgent: string; seq: number }, thing: string) => number | null;

export function overrules(db: Db): OverruledBy {
  const rows = db
    .prepare(`SELECT o.winner_seq, o.loser_agent, o.thing, o.loser_max_seq FROM change_overrules o JOIN changes c ON c.seq = o.winner_seq WHERE ${EVER_APPROVED} ORDER BY c.approved_at DESC, c.seq DESC`)
    .all() as Array<{ winner_seq: number; loser_agent: string; thing: string; loser_max_seq: number }>;
  const trusted = rows.length ? trustFilter(db) : () => true;
  const map = new Map<string, Array<{ winner: number; max: number }>>();
  for (const r of rows) {
    if (!trusted(r.winner_seq)) continue;
    const key = `${r.loser_agent} ${r.thing}`;
    map.set(key, [...(map.get(key) ?? []), { winner: r.winner_seq, max: r.loser_max_seq }]);
  }
  return (c, thing) => map.get(`${c.fromAgent} ${thing}`)?.find((x) => c.seq <= x.max)?.winner ?? null;
}
