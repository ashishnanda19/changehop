/**
 * What an agent's stop hook says when it stops: if the backend code in its
 * worktree changed and no published change says so, ask it to publish.
 * Asks once per set of changes, per agent and worktree, so it never loops.
 * The agent's input and output formats are in its adapter.
 */
import { createHash } from "node:crypto";
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { findUnpublished } from "./unpublished.js";

export function stopHookMessage(db: Db, root: string, worktree: string, agentId: string): string | null {
  const found = findUnpublished(db, root, worktree);
  if (found.error) throw new BridgeError(`bridge could not check for unpublished backend changes: ${found.error}`, "Run `bridge check` in a terminal to see the problem.");
  if (!found.items.length) return null;
  const lines = found.items.map((i) => i.message);
  const fingerprint = createHash("sha256").update(lines.join("\n")).digest("hex");
  const asked = db.prepare("INSERT INTO hook_prompts (agent_id, worktree, fingerprint, asked_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(agentId, worktree, fingerprint, now());
  if (asked.changes === 0) return null;
  return [
    "bridge: The backend code changed, but no published change says so:",
    ...lines.map((l) => `- ${l}`),
    `(Compared with ${found.base}.)`,
    "",
    "If you made these changes, publish them now with the bridge publish_change tool: list each endpoint with its new request and response shapes, and the files you changed. The person approves it before other agents get it.",
    "If they need no publishing (nothing another agent uses changed), tell the person so; they can run `bridge accept`.",
    "bridge will not ask again about these same changes.",
  ].join("\n");
}
