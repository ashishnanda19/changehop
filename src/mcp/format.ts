// Plain text the agents read. Each update must make sense on its own: the
// reader may be on another branch without the publisher's files.
import { AUTO_APPROVE, type Change, type PublishResult } from "../core/changes.js";
import type { AckResult, Details, Dropped, ReaderView, UpdateItem } from "../core/updates.js";

function where(c: Change): string {
  const commit = c.gitCommit ? `commit ${c.gitCommit.slice(0, 7)}` : "no commit yet";
  return `branch ${c.gitBranch}, ${commit}${c.gitDirty ? " (+ uncommitted edits)" : ""}`;
}

function endpointList(item: UpdateItem): string {
  return item.endpoints.map((e) => `${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}`).join(", ");
}

/**
 * One line per change in the update. With many, keep every breaking one and
 * the latest, and count the rest: shortening must never hide a break.
 */
export function history(item: UpdateItem, max = 5): string[] {
  const line = (c: Change) => `${c.id}${c.endpoints.some((e) => e.breaking) ? " (breaking)" : ""}: ${c.summary}`;
  if (item.members.length <= max) return item.members.map(line);
  const keep = item.members.filter((c, i) => c.endpoints.some((e) => e.breaking) || i === item.members.length - 1);
  const skipped = item.members.length - keep.length;
  return [...keep.map(line), `(+${skipped} smaller non-breaking change${skipped === 1 ? "" : "s"}; the shapes include them)`];
}

function droppedLines(dropped: Dropped[]): string[] {
  if (!dropped.length) return [];
  return ["", "Skipped, nothing for you to do:", ...dropped.map((d) => `- ${d.note}`)];
}

export function formatUpdates(view: ReaderView, agentId: string): string {
  const { items } = view;
  if (items.length === 0) {
    return ["No new updates. You have handled everything other agents published.", ...droppedLines(view.dropped)].join("\n");
  }
  const lines = [
    `${items.length} update${items.length === 1 ? "" : "s"} to handle (breaking first).`,
    "For each one: call get_details with its id, change your code to match, then call ack_update with the same id.",
    "",
  ];
  for (const item of items) {
    const c = item.latest;
    if (item.kind === "rejected" && c.fromAgent === agentId) {
      lines.push(`${item.id}  YOUR CHANGE WAS REJECTED${c.rejectReason ? `: ${c.rejectReason}` : ""}`);
      lines.push(`    ${endpointList(item)}`);
      lines.push(`    ${c.summary}`);
      lines.push("    Fix or drop it, publish again if needed, then call ack_update with this id.");
      continue;
    }
    const merged = item.members.length > 1 ? ` (${item.members.length} changes merged; final shapes only)` : "";
    lines.push(`${item.id}  ${item.breaking ? "BREAKING  " : ""}from ${item.fromAgent}, ${where(c)}${merged}`);
    lines.push(`    ${endpointList(item)}`);
    if (item.members.length === 1) lines.push(`    ${c.summary}`);
    else lines.push(...history(item).map((h) => `    - ${h}`));
  }
  lines.push(...droppedLines(view.dropped));
  return lines.join("\n");
}

export function formatDetails(details: Details, agentId: string): string {
  const { item } = details;
  const c = item.latest;
  const merged = item.members.length > 1;
  const lines: string[] = [];
  if (merged) {
    lines.push(`Update ${item.id} from ${item.fromAgent}: ${item.members.length} changes merged. Only the final shapes are shown.`);
    if (details.askedFor) lines.push(`(You asked for ${details.askedFor}; it is part of this update, so here is the whole update.)`);
    lines.push(`Latest: ${c.id}, published ${c.createdAt} on ${where(c)}`);
  } else {
    lines.push(`Change ${c.id} from ${c.fromAgent}${c.fromAgent === agentId ? " (you)" : ""}`);
    lines.push(
      `Status: ${c.status}${c.status === "superseded" && c.supersededBy ? ` (a newer change, c${c.supersededBy}, replaces it)` : ""}`,
    );
    lines.push(`Published: ${c.createdAt} on ${where(c)}`);
  }
  if (item.members.some((m) => m.gitDirty)) lines.push("Note: some files were not committed when this was published, so that commit may not contain them yet.");
  if (item.kind === "rejected" && c.rejectReason) lines.push(`Rejected because: ${c.rejectReason}`);

  if (merged) {
    lines.push("", "What happened, oldest first:");
    for (const m of item.members) {
      lines.push(`  - ${m.id}${m.endpoints.some((e) => e.breaking) ? " (breaking)" : ""}: ${m.summary} Why: ${m.reason}`);
    }
  } else {
    lines.push("", `Summary: ${c.summary}`, `Reason: ${c.reason}`);
    if (c.reverts.length) lines.push(`This undoes: ${c.reverts.map((s) => `c${s}`).join(", ")}`);
  }

  lines.push("", `Endpoints (shapes are complete, after ${merged ? "all of these changes" : "the change"}):`);
  item.endpoints.forEach((e, i) => {
    lines.push(`  ${i + 1}. ${e.method} ${e.path}${e.breaking ? "  BREAKING: callers of the old version stop working" : ""}`);
    lines.push(`     Request:  ${e.requestShape}`);
    lines.push(`     Response: ${e.responseShape}`);
  });
  lines.push("", `Files changed by ${item.fromAgent} (may not be in your checkout): ${item.files.join(", ")}`, "");

  if (item.fromAgent === agentId && item.kind !== "rejected") {
    lines.push("This is your own change; other agents acknowledge it.");
  } else if (details.acked.length === item.members.length) {
    lines.push(`You acknowledged this at ${details.acked.map((a) => a.ackedAt).sort().at(-1)}.`);
  } else {
    lines.push(`Next: update your code to match, then call ack_update with id ${item.id}.`);
  }
  return lines.join("\n");
}

export function formatPublished(result: PublishResult): string {
  const c = result.change;
  const lines = [
    AUTO_APPROVE
      ? `Published ${c.id}. It was approved automatically, so other agents now see it in get_updates.`
      : `Published ${c.id}. It is waiting for human approval; other agents see it only after it is approved. Tell the user: "Published ${c.id}; review it with \`bridge pending\`."`,
    `Recorded: ${where(c)}; ${c.endpoints.length} endpoint${c.endpoints.length === 1 ? "" : "s"}; ${c.files.length} file${c.files.length === 1 ? "" : "s"}.`,
  ];
  if (c.gitDirty) lines.push("Some listed files are not committed yet. That is fine; readers are told the commit may not contain them.");
  if (c.reverts.length) lines.push(`It undoes ${c.reverts.map((s) => `c${s}`).join(", ")}. Agents that never applied those will get neither.`);
  if (result.superseded.length) lines.push(`This replaces your earlier ${result.superseded.join(", ")}, which other agents will no longer see.`);
  if (c.warnings.length) {
    lines.push(
      "",
      "Check against git (the user will see these too):",
      ...c.warnings.map((w) => `- ${w.message}`),
      "If a route above really changed its request or response, publish another change for it. If a listed file is wrong, that is fine to mention to the user.",
    );
  }
  if (!AUTO_APPROVE) lines.push("", "Do not run `bridge approve` or `bridge reject` yourself; only the user approves changes.");
  return lines.join("\n");
}

export function formatAck(result: AckResult): string {
  const first = result.newlyAcked.length
    ? `Acknowledged ${result.ids.join("+")}. It will not appear in get_updates again.`
    : `${result.ids.join("+")} was already acknowledged. Nothing changed.`;
  const rest = result.remaining === 0 ? "No updates left." : `${result.remaining} update${result.remaining === 1 ? "" : "s"} left; call get_updates to see them.`;
  return [first, rest, ...droppedLines(result.dropped)].join("\n");
}
