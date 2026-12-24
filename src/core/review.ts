/**
 * Phase 13: a hash of what the person looked at. The Mac app sends it back
 * with an approval, so a change that was edited, merged with another, now
 * contradicts something, or goes to other agents than shown is refused.
 */
import { createHash } from "node:crypto";
import { affected, storedTargets } from "./affects.js";
import { changeContent } from "./approval.js";
import { draftsOf, loadChange } from "./changes.js";
import { contradictions } from "./contradictions.js";
import type { Db } from "./db.js";
import { BridgeError } from "./errors.js";

export function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Everything the app shows about a change that a decision depends on. */
export function reviewHash(db: Db, root: string, seq: number): string {
  const change = loadChange(db, seq);
  if (!change) throw new BridgeError(`There is no change c${seq}.`, "Run `changehop log` to see every change.");
  const pending = change.status === "pending";
  const members = [...draftsOf(db, seq), change];
  return hashOf({
    status: change.status,
    members: members.map((m) => ({ content: changeContent(db, m.seq), warnings: m.warnings })),
    against: pending ? contradictions(db, change).map((x) => [x.other.id, x.other.status, x.thing, x.mine, x.theirs]) : [],
    targets: (pending ? affected(db, root, change) : storedTargets(db, seq)).map((t) => [t.agentId, t.sent]),
  });
}
