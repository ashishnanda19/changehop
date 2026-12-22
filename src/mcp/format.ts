// Plain text the agents read. Each update must make sense on its own: the
// reader may be on another branch without the publisher's files.
import { isBreaking, type AckResult, type Change, type PublishResult } from "../core/changes.js";
import { AUTO_APPROVE } from "../core/changes.js";

function where(c: Change): string {
  const commit = c.gitCommit ? `commit ${c.gitCommit.slice(0, 7)}` : "no commit yet";
  return `branch ${c.gitBranch}, ${commit}${c.gitDirty ? " (+ uncommitted edits)" : ""}`;
}

function endpointList(c: Change): string {
  return c.endpoints.map((e) => `${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}`).join(", ");
}

export function formatUpdates(changes: Change[], agentId: string): string {
  if (changes.length === 0) return "No new updates. You have handled everything other agents published.";
  const lines = [
    `${changes.length} update${changes.length === 1 ? "" : "s"} to handle (breaking first).`,
    "For each one: call get_details with its id, change your code to match, then call ack_update with its id.",
    "",
  ];
  for (const c of changes) {
    if (c.fromAgent === agentId) {
      lines.push(`${c.id}  YOUR CHANGE WAS REJECTED${c.rejectReason ? `: ${c.rejectReason}` : ""}`);
      lines.push(`    ${endpointList(c)}`);
      lines.push(`    ${c.summary}`);
      lines.push("    Fix or drop it, publish again if needed, then call ack_update with this id.");
    } else {
      lines.push(`${c.id}  ${isBreaking(c) ? "BREAKING  " : ""}from ${c.fromAgent}, ${where(c)}`);
      lines.push(`    ${endpointList(c)}`);
      lines.push(`    ${c.summary}`);
    }
  }
  return lines.join("\n");
}

export function formatDetails(c: Change, agentId: string, ackedAt: string | null): string {
  const lines = [
    `Change ${c.id} from ${c.fromAgent}${c.fromAgent === agentId ? " (you)" : ""}`,
    `Status: ${c.status}${c.status === "superseded" && c.supersededBy ? ` (replaced by c${c.supersededBy}; read that one instead)` : ""}`,
    `Published: ${c.createdAt} on ${where(c)}`,
  ];
  if (c.gitDirty) lines.push("Note: some files were not committed when this was published, so that commit may not contain them yet.");
  if (c.status === "rejected" && c.rejectReason) lines.push(`Rejected because: ${c.rejectReason}`);
  lines.push("", `Summary: ${c.summary}`, `Reason: ${c.reason}`, "", "Endpoints (shapes are complete, after the change):");
  c.endpoints.forEach((e, i) => {
    lines.push(`  ${i + 1}. ${e.method} ${e.path}${e.breaking ? "  BREAKING: callers of the old version stop working" : ""}`);
    lines.push(`     Request:  ${e.requestShape}`);
    lines.push(`     Response: ${e.responseShape}`);
  });
  lines.push("", `Files changed by ${c.fromAgent} (may not be in your checkout): ${c.files.join(", ")}`, "");
  if (c.fromAgent === agentId && c.status !== "rejected") {
    lines.push("This is your own change; other agents acknowledge it.");
  } else if (ackedAt) {
    lines.push(`You acknowledged this at ${ackedAt}.`);
  } else {
    lines.push(`Next: update your code to match, then call ack_update with id ${c.id}.`);
  }
  return lines.join("\n");
}

export function formatPublished(result: PublishResult): string {
  const c = result.change;
  const lines = [
    AUTO_APPROVE
      ? `Published ${c.id}. It was approved automatically (bridge step 2 has no human approval yet), so other agents now see it in get_updates.`
      : `Published ${c.id}. It is waiting for human approval; other agents see it only after it is approved. Tell the user: "Published ${c.id}; review it with \`bridge pending\`."`,
    `Recorded: ${where(c)}; ${c.endpoints.length} endpoint${c.endpoints.length === 1 ? "" : "s"}; ${c.files.length} file${c.files.length === 1 ? "" : "s"}.`,
  ];
  if (c.gitDirty) lines.push("Some listed files are not committed yet. That is fine; readers are told the commit may not contain them.");
  if (result.superseded.length) lines.push(`This replaces your earlier ${result.superseded.join(", ")}, which other agents will no longer see.`);
  if (!AUTO_APPROVE) lines.push("Do not run `bridge approve` or `bridge reject` yourself; only the user approves changes.");
  return lines.join("\n");
}

export function formatAck(result: AckResult): string {
  const c = result.change;
  const first = result.alreadyAt
    ? `${c.id} was already acknowledged at ${result.alreadyAt}. Nothing changed.`
    : `Acknowledged ${c.id}. It will not appear in get_updates again.`;
  const rest = result.remaining === 0 ? "No updates left." : `${result.remaining} update${result.remaining === 1 ? "" : "s"} left; call get_updates to see them.`;
  return `${first}\n${rest}`;
}
