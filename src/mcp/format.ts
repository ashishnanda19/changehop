// Plain text the agents read. Each update must make sense on its own: the
// reader may be on another branch without the publisher's files.
import type { ProgressResult } from "../core/memory.js";
import { quoteRequest, type ReportResult, type Request } from "../core/work.js";
import { AUTO_APPROVE, isBreaking, type Change, type PublishResult } from "../core/changes.js";
import { itemLine } from "../core/itemtext.js";
import { describeDiff, diffShapes, isEmptyDiff } from "../core/shapes.js";
import type { AckResult, Details, Dropped, MergedEndpoint, ReaderView, UpdateItem } from "../core/updates.js";

function where(c: Change): string {
  const commit = c.gitCommit ? `commit ${c.gitCommit.slice(0, 7)}` : "no commit yet";
  return `branch ${c.gitBranch}, ${commit}${c.gitDirty ? " (+ uncommitted edits)" : ""}`;
}

function endpointList(item: UpdateItem): string {
  return [...item.endpoints.map((e) => `${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}`), ...item.items.map((i) => `${i.kind} ${i.name}${i.breaking ? " (breaking)" : ""}`)].join(", ");
}

/** Database, type, dependency and environment-variable lines, then decisions. */
function itemLines(item: UpdateItem, indent: string): string[] {
  const lines = item.items.map((i) => `${indent}${itemLine(i)}`);
  if (item.decisions.length) {
    lines.push(`${indent}Decisions to keep:`, ...item.decisions.map((d) => `${indent}  - ${d.decision}${d.why ? ` (why: ${d.why})` : ""}`));
  }
  return lines;
}

/**
 * One line per change in the update. With many, keep every breaking one and
 * the latest, and count the rest: shortening must never hide a break.
 */
export function history(item: UpdateItem, max = 5): string[] {
  const line = (c: Change) => `${c.id}${isBreaking(c) ? " (breaking)" : ""}: ${c.summary}`;
  if (item.members.length <= max) return item.members.map(line);
  const keep = item.members.filter((c, i) => isBreaking(c) || i === item.members.length - 1);
  const skipped = item.members.length - keep.length;
  return [...keep.map(line), `(+${skipped} smaller non-breaking change${skipped === 1 ? "" : "s"}; the shapes include them)`];
}

/** One line naming approved changes the reader was not sent, so a withheld change is never hidden. */
function withheldLines(view: ReaderView): string[] {
  if (!view.withheld?.length) return [];
  return ["", `Not sent to you, because changehop found nothing in your folders that uses it: ${view.withheld.map((w) => `${w.id} (${w.what})`).join(", ")}. If you do use it, call get_details with that id.`];
}

function droppedLines(dropped: Dropped[]): string[] {
  if (!dropped.length) return [];
  return ["", "Skipped, nothing for you to do:", ...dropped.map((d) => `- ${d.note}`)];
}

const NONE = /^\s*(none|-|n\/a|empty)?\s*$/i;

/**
 * What changed in one endpoint since the version the reader had, field by
 * field, or null when that cannot be worked out (no earlier version, shapes
 * changehop cannot read, or no field changed).
 */
export function fieldChanges(e: MergedEndpoint): string | null {
  if (!e.before) return null;
  const parts: string[] = [];
  for (const [label, was, now] of [
    ["request", e.before.requestShape, e.requestShape],
    ["response", e.before.responseShape, e.responseShape],
  ] as const) {
    const diff = diffShapes(was, now);
    if (!diff) return null;
    if (!isEmptyDiff(diff)) parts.push(`${label}: ${describeDiff(diff)}`);
  }
  return parts.length ? parts.join("; ") : null;
}

/**
 * One short update: per endpoint what changed and the new shape, then the
 * files to read. Reasons and the change-by-change history stay in
 * get_details. Breaking endpoints are always marked.
 */
/** Does the reader's checkout have this change's files as published? null: changehop cannot tell. */
export type HasFiles = (change: Change) => boolean | null;

function filesLine(item: UpdateItem, has: HasFiles): string {
  const c = item.latest;
  const files = item.files.join(", ");
  const have = has(c);
  if (have === null) {
    return `    Files changed: ${files}. changehop could not tell whether your checkout has these files as published, so do not rely on them; the shapes above are complete.`;
  }
  if (!have) {
    const at = `branch ${c.gitBranch}${c.gitCommit ? `, commit ${c.gitCommit.slice(0, 7)}` : ""}${c.gitDirty ? " + uncommitted edits" : ""}`;
    return `    Files changed (on ${at}): ${files}. Your checkout's copies differ from what was published, so do not rely on them; the shapes above are complete.`;
  }
  return `    Files, only if you need more than the shapes above: ${files}`;
}

function shortItem(item: UpdateItem, has: HasFiles): string[] {
  const c = item.latest;
  const merged = item.members.length > 1 ? ` (${item.members.length} changes merged)` : "";
  const lines = [`${item.id}  ${item.breaking ? "BREAKING  " : ""}from ${item.fromAgent}, ${where(c)}${merged}`];
  // With no endpoints, the item lines and the publisher's summary say what changed.
  let explained = item.endpoints.length > 0;
  for (const e of item.endpoints) {
    lines.push(`    ${e.method} ${e.path}${e.breaking ? "  BREAKING" : ""}`);
    const changes = fieldChanges(e);
    if (changes) lines.push(`      Changed since ${e.before!.id}: ${changes}`);
    else explained = false;
    const requestChanged = e.before ? !diffIsEmpty(e.before.requestShape, e.requestShape) : !NONE.test(e.requestShape);
    if (requestChanged) lines.push(`      New request:  ${e.requestShape}`);
    lines.push(`      New response: ${e.responseShape}`);
  }
  lines.push(...itemLines(item, "    "));
  // Without a field-by-field comparison, the publisher's own words say what changed.
  if (!explained) {
    if (item.members.length === 1) lines.push(`    What changed: ${c.summary}`);
    else lines.push("    What changed, oldest first:", ...history(item).map((h) => `      - ${h}`));
  }
  for (const o of item.overruled ?? []) lines.push(`    Left out: what ${o.from} said about ${o.what}. ${o.by}, from another agent, replaced it.`);
  lines.push(filesLine(item, has));
  return lines;
}

function diffIsEmpty(was: string, now: string): boolean {
  const diff = diffShapes(was, now);
  return diff ? isEmptyDiff(diff) : was.replace(/\s+/g, "") === now.replace(/\s+/g, "");
}

export function formatUpdates(view: ReaderView, agentId: string, has: HasFiles = () => true): string {
  const { items } = view;
  if (items.length === 0) {
    return ["No new updates. You have handled everything other agents published.", ...droppedLines(view.dropped), ...withheldLines(view)].join("\n");
  }
  const lines = [
    `${items.length} update${items.length === 1 ? "" : "s"} to handle (breaking first).`,
    "Each one lists the endpoints, what changed and the complete new shapes, approved by a human: trust them rather than re-reading other agents' code. Change your code to match, then call ack_update with its id; if it already matches, acknowledge it too. Call get_details only if you need the reasons or the change-by-change history.",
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
    lines.push(...shortItem(item, has));
  }
  lines.push(...droppedLines(view.dropped), ...withheldLines(view));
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
      lines.push(`  - ${m.id}${isBreaking(m) ? " (breaking)" : ""}: ${m.summary} Why: ${m.reason}`);
    }
  } else {
    lines.push("", `Summary: ${c.summary}`, `Reason: ${c.reason}`);
    if (c.reverts.length) lines.push(`This undoes: ${c.reverts.map((s) => `c${s}`).join(", ")}`);
  }

  if (item.endpoints.length) lines.push("", `Endpoints (shapes are complete, after ${merged ? "all of these changes" : "the change"}):`);
  item.endpoints.forEach((e, i) => {
    lines.push(`  ${i + 1}. ${e.method} ${e.path}${e.breaking ? "  BREAKING: callers of the old version stop working" : ""}`);
    lines.push(`     Request:  ${e.requestShape}`);
    lines.push(`     Response: ${e.responseShape}`);
    const changes = fieldChanges(e);
    if (changes) lines.push(`     Changed since ${e.before!.id}: ${changes}`);
  });
  if (item.items.length || item.decisions.length) lines.push("", "Beyond the API:", ...itemLines(item, "  "));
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
  if (result.dropped) {
    const since = result.dropped.since ? ` (as of ${result.dropped.since})` : "";
    return [
      `Published ${c.id}, and changehop dropped it: together with ${result.drafts.length ? `your pending ${result.drafts.join(", ")}` : "what it undoes"}, it leaves the API exactly as the other agents already have it${since}.`,
      "Nothing waits for approval and nothing is sent. If the API really did change (for example its behaviour, not its shapes), publish a change that says so.",
      `Tell the user: "changehop dropped ${[...result.drafts, c.id].join(", ")}: no net API change."`,
    ].join("\n");
  }
  const auto = result.auto;
  const lines = [
    AUTO_APPROVE || auto?.action === "approved"
      ? `Published ${c.id}. ${auto ? "This project is in automatic mode and the change matched none of its rules, so changehop approved it" : "It was approved automatically"}: other agents now see it in get_updates.${auto ? " changehop is starting the agents it can run on their own branches; it never merges. Tell the user: \"changehop approved " + c.id + " automatically; see \`changehop auto\`.\"" : ""}`
      : auto
        ? `Published ${c.id}. This project is in automatic mode, but ${c.id} waits for human approval because it ${auto.reasons.join("; it ")}. Tell the user: "Published ${c.id}; it needs your review (\`changehop pending\`)."`
        : `Published ${c.id}. It is waiting for human approval; other agents see it only after it is approved. Tell the user: "Published ${c.id}; review it with \`changehop pending\`."`,
    `Recorded: ${where(c)}; ${c.endpoints.length} endpoint${c.endpoints.length === 1 ? "" : "s"}; ${c.items.length ? `${c.items.length} other item${c.items.length === 1 ? "" : "s"}; ` : ""}${c.files.length} file${c.files.length === 1 ? "" : "s"}.`,
  ];
  if (result.contradicts?.length) {
    lines.push(
      `It contradicts another agent's change about ${result.contradicts.join(", ")}: the two describe it differently. The user decides which one is right, and nobody gets this one until then. Tell the user, and do not publish it again to get around that: call get_updates later for the answer.`,
    );
  }
  if (c.gitDirty) lines.push("Some listed files are not committed yet. That is fine; readers are told the commit may not contain them.");
  if (result.drafts.length) {
    lines.push(
      `It includes your earlier pending ${result.drafts.join(", ")} for the same endpoints, so the user reviews them as one change and the other agents get the end result.`,
    );
  }
  if (c.reverts.length) lines.push(`It undoes ${c.reverts.map((s) => `c${s}`).join(", ")}. Agents that never applied those will get neither.`);
  if (result.superseded.length) lines.push(`This replaces your earlier ${result.superseded.join(", ")}, which other agents will no longer see.`);
  const lane = c.warnings.filter((w) => w.kind === "lane-listed" || w.kind === "lane-git");
  if (lane.length) {
    lines.push(
      "",
      "Outside your lane (changehop.config.json assigns these folders to another agent; the user will see this warning):",
      ...lane.map((w) => `- ${w.message}`),
      "If you meant to change another agent's files, tell the user why. Otherwise leave those files to their owner and publish a corrected change.",
    );
  }
  const unchecked = c.warnings.filter((w) => w.kind === "not-checked");
  if (unchecked.length) {
    lines.push("", "Not checked (the user will see this too):", ...unchecked.map((w) => `- ${w.message}`));
  }
  const gitWarnings = c.warnings.filter((w) => !lane.includes(w) && !unchecked.includes(w));
  if (gitWarnings.length) {
    lines.push(
      "",
      "Check against git (the user will see these too):",
      ...gitWarnings.map((w) => `- ${w.message}`),
      "If a route above really changed its request or response, publish another change for it. If a listed file is wrong, that is fine to mention to the user.",
    );
  }
  if (!AUTO_APPROVE) lines.push("", "Do not run `changehop approve` or `changehop reject` yourself; only the user approves changes.");
  return lines.join("\n");
}

export function formatAck(result: AckResult): string {
  const first = result.newlyAcked.length
    ? `Acknowledged ${result.ids.join("+")}. It will not appear in get_updates again.`
    : `${result.ids.join("+")} was already acknowledged. Nothing changed.`;
  const rest = result.remaining === 0 ? "No updates left." : `${result.remaining} update${result.remaining === 1 ? "" : "s"} left; call get_updates to see them.`;
  return [first, rest, ...droppedLines(result.dropped)].join("\n");
}

/** The agent's open requests, for the end of get_updates. Empty when there are none. */
export function formatOpenRequests(list: Request[]): string {
  if (!list.length) return "";
  return (
    `\n\nYour open requests: ${list.map((q) => `${q.id} "${quoteRequest(q.text)}"`).join(", ")}\n` +
    "When you finish one, call report_work: say in plain English what you did, list the files, and give the request id each change serves (request: null for anything nobody asked for)."
  );
}

export function formatReport(r: ReportResult): string {
  const lines = [`Recorded your report (${r.items.length === 1 ? "1 item" : `${r.items.length} items`}). The person sees it next to what they asked and what git shows.`];
  for (const it of r.items) {
    const parts: string[] = [];
    const yes = it.files.filter((f) => f.confirmed === true).map((f) => f.path);
    const no = it.files.filter((f) => f.confirmed === false).map((f) => f.path);
    const unknown = it.files.filter((f) => f.confirmed === null).map((f) => f.path);
    if (yes.length) parts.push(`git confirms ${yes.join(", ")} changed`);
    for (const f of no) parts.push(`git shows no change to ${f} since ${it.request ?? "your latest request"}`);
    if (unknown.length && (it.request || r.askedKnown)) parts.push(`changehop could not check ${unknown.join(", ")} with git`);
    lines.push(`- "${it.did}"${it.request ? ` for ${it.request}` : r.askedKnown ? " for no request: the person will see it as not part of any request" : ""}${parts.length ? `; ${parts.join("; ")}` : ""}.`);
  }
  if (!r.askedKnown && r.items.some((it) => !it.request)) lines.push("changehop did not record what the person asked, so it does not say whether an item was asked for.");
  if (r.notReported.length) {
    lines.push("");
    for (const n of r.notReported) lines.push(`Not reported: ${n.file} changed since your request ${n.request}, but no item mentions it.`);
    lines.push("If you changed these, call report_work again with an item for each (request: null if nobody asked for it). If you did not, tell the person.");
  }
  return lines.join("\n");
}

/** What save_progress tells the agent. */
export function formatSuggested(r: { saved: number; known: number }): string {
  const n = (x: number) => `${x} line${x === 1 ? "" : "s"}`;
  return (
    (r.saved ? `Saved ${n(r.saved)} for the person to check with \`changehop learn show\`. No agent gets them before that.` : "Nothing new was saved.") +
    (r.known ? ` ${n(r.known)} said something changehop already had or the person had taken out.` : "") +
    " Tell the person, and do not call suggest_past again unless they ask."
  );
}

export function formatProgress(result: ProgressResult): string {
  const kinds = new Map<string, number>();
  for (const m of result.saved) kinds.set(m.kind, (kinds.get(m.kind) ?? 0) + 1);
  const what = [...kinds].map(([k, n]) => `${n} ${k}`).join(", ");
  const lines = [`Saved: ${what || "nothing new"} (${result.saved.map((m) => m.id).join(", ") || "no new notes"}).`];
  if (result.goal) lines.push(`Goal ${result.goal.id}${result.goal.closedAt ? " is finished" : ""}: ${result.goal.text}`);
  if (result.closed) lines.push(`Closed ${result.closed} earlier note${result.closed === 1 ? "" : "s"} it replaces.`);
  lines.push("The next session starts from these notes and from git. Save again when something changes.");
  return lines.join("\n");
}
