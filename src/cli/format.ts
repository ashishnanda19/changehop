// What the human reads. `pending` is plain English with no code; `show`
// has the full detail, including request and response shapes.
import { itemLine } from "../core/itemtext.js";
import type { Untrusted } from "../core/approval.js";
import type { AgentRecord } from "../core/agents.js";
import { contradicted, isBreaking, type Change, type NetEndpoint } from "../core/changes.js";
import type { Contradiction } from "../core/contradictions.js";
import type { Target } from "../core/affects.js";
import type { ContractReport, LaneSort } from "../core/contract/check.js";
import type { WorktreeUnpublished } from "../core/unpublished.js";
import type { NotPickedUp } from "../core/updates.js";
import { commandLabel, folderText, type CodeCoverage, type VerifyNote } from "../core/projectcmds.js";
import { LIMITS_NOTE } from "../core/contract/check.js";
import { lanesExample, LANES_FILE, type LoadedLanes, type WorktreeEdits } from "../core/lanes.js";
import { describeDiff, describeDiffPlain, diffShapes, isEmptyDiff, type ShapeDiff } from "../core/shapes.js";

export interface Style {
  bold: (s: string) => string;
  red: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  dim: (s: string) => string;
}

export function makeStyle(color: boolean): Style {
  const wrap = (open: number, close: number) => (s: string) => (color ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  return { bold: wrap(1, 22), red: wrap(31, 39), green: wrap(32, 39), yellow: wrap(33, 39), dim: wrap(2, 22) };
}

export type Names = (agentId: string) => string;

export function isLaneWarning(w: { kind: string }): boolean {
  return w.kind === "lane-listed" || w.kind === "lane-git";
}

export function namesFrom(agents: AgentRecord[]): Names {
  const map = new Map(agents.map((a) => [a.id, a.displayName]));
  return (id) => map.get(id) ?? id;
}

export { ago } from "../core/words.js";
import { ago, andList } from "../core/words.js";

export function localTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function commitText(c: Change): string {
  if (!c.gitCommit) return `on branch ${c.gitBranch} (no commit yet)`;
  return `on branch ${c.gitBranch} at commit ${c.gitCommit.slice(0, 7)}${c.gitDirty ? ", with uncommitted edits" : ""}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Plain-English consequences, endpoint by endpoint. No shapes. */
function whatCouldBreak(endpoints: Array<{ method: string; path: string; breaking: boolean }>, s: Style): string[] {
  const lines: string[] = [];
  const breaking = endpoints.filter((e) => e.breaking);
  const safe = endpoints.filter((e) => !e.breaking);
  for (const e of breaking) {
    lines.push(`  ${s.red("✗")} ${e.method} ${e.path}: code that calls this the old way will stop working until it is updated.`);
  }
  if (safe.length) {
    lines.push(`  ${s.green("✓")} ${safe.map((e) => `${e.method} ${e.path}`).join(", ")}: existing callers should keep working.`);
  }
  return lines;
}

/** "<agent> (frontend/app.js mentions GET /api/users/:id)": agents with the same reason are named together. */
export function targetText(targets: readonly Target[], names: Names): string {
  const byWhy = new Map<string, string[]>();
  for (const t of targets) byWhy.set(t.why, [...(byWhy.get(t.why) ?? []), names(t.agentId)]);
  return [...byWhy].map(([why, who]) => `${andList(who)} (${why})`).join("; ");
}

/** Who gets a change and who does not, each with the reason. */
function targetLines(targets: readonly Target[], names: Names, s: Style): string[] {
  const sent = targets.filter((t) => t.sent);
  const not = targets.filter((t) => !t.sent);
  return [...(sent.length ? [`${s.bold("Goes to:")} ${targetText(sent, names)}`] : []), ...(not.length ? [`${s.bold("Not sent to:")} ${targetText(not, names)}`] : [])];
}

/** The question two contradicting changes ask the person: both versions, side by side. */
function questionLines(c: Change, against: readonly Contradiction[], names: Names, s: Style): string[] {
  if (!against.length) return [];
  const lines = [s.red(s.bold("Which one is right?"))];
  for (const x of against) {
    lines.push(`  About ${x.what}:`, `    ${c.id} (this change): ${x.mine}`, `    ${x.other.id} from ${names(x.other.fromAgent)}, ${x.other.status === "pending" ? "waiting too" : "approved"}: ${x.theirs}`);
  }
  const ids = contradicted(against).map((o) => o.id);
  lines.push(`  To use this one: changehop approve ${c.id} --over ${ids.join(",")}. To keep the other: changehop reject ${c.id}.`);
  return lines;
}

export interface PendingContext {
  /** Who each pending change goes to, and why (affects.ts). */
  targets?: Map<number, Target[]>;
  /** What each pending change contradicts. */
  against?: Map<number, Contradiction[]>;
  /** One sentence each: why it waits. */
  waits?: Map<number, string>;
  replaces: Map<number, Change[]>;
  /** Earlier pending changes merged into each pending change. */
  drafts: Map<number, Change[]>;
  /** Each pending change compared with what the other agents last received. */
  net: Map<number, NetEndpoint[]>;
  names: Names;
  now?: number;
  /** changehop.config.json is broken: lanes are not being checked. */
  lanesError?: string | null;
  /** For changes with files changehop cannot read: the person's commands on that code. */
  verified?: Map<number, VerifyNote | null>;
}

/** `changehop check`: the code changehop did not read, and what covers it. */
export function unreadLine(c: CodeCoverage): string {
  const n = c.files.length;
  const top = [...new Set(c.files.map((f) => (f.includes("/") ? `${f.split("/")[0]}/` : "the top folder")))].sort();
  const what = c.languages.includes(" and ") ? `${n} files in ${c.languages}` : `${n} ${c.languages} ${n === 1 ? "file" : "files"}`;
  const it = n === 1 ? "it" : "them";
  const parts = [`changehop reads JavaScript, TypeScript and the routes of FastAPI. Not read: ${what} (${top.join(", ")}).`];
  if (c.covering.length) parts.push(`Your commands cover ${c.uncoveredFolders.length ? "some of them" : it}: ${c.covering.map(commandLabel).join(", ")}. Run \`changehop verify\` to run them.`);
  if (c.uncoveredFolders.length) parts.push(`No command covers ${c.uncoveredFolders.map(folderText).join(", ")}, so changehop could not verify ${it}.`);
  return parts.join(" ");
}

/** One line on code changehop cannot read: what covers it, and whether it ran on this code. */
export function verifyLine(note: VerifyNote, now?: number): string {
  const { coverage, run } = note;
  const shown = coverage.files.slice(0, 3).join(", ") + (coverage.files.length > 3 ? `, and ${coverage.files.length - 3} more` : "");
  const parts = [`changehop cannot read ${coverage.languages}${/Python/.test(coverage.languages) ? ", apart from the routes of FastAPI" : ""} (${shown}).`];
  if (coverage.uncoveredFolders.length) {
    parts.push(`No command covers ${coverage.uncoveredFolders.map(folderText).join(", ")}, so changehop could not verify ${coverage.files.length === 1 ? "it" : "them"}.`);
  }
  if (coverage.covering.length) {
    if (!run) parts.push("Your commands have not run on this code yet: run `changehop verify`.");
    else {
      const said = coverage.covering.map((c) => {
        const r = run.results.find((x) => x.kind === c.kind && x.folder === c.folder);
        return `${commandLabel(c)} ${!r ? "did not run" : r.ok ? "passed" : r.timedOut ? "ran out of time" : "failed"}`;
      });
      parts.push(`Your commands on this code: ${said.join(", ")} (${ago(run.finishedAt, now)}).`);
    }
  }
  return parts.join(" ");
}

/**
 * How one endpoint differs from what the other agents last received.
 * `plain` gives field names only (for `pending`); otherwise with types.
 */
export function netLine(e: NetEndpoint, plain: boolean): string {
  const route = `${e.method} ${e.path}`;
  if (!e.base) return `${route}: new to the other agents (they have no approved version of it yet).`;
  const since = `compared with ${e.base.id}, the last version they got`;
  if (e.same) return `${route}: no change in shape (${since}).`;
  const req = diffShapes(e.base.requestShape, e.requestShape);
  const res = diffShapes(e.base.responseShape, e.responseShape);
  if (!req || !res) return `${route}: shapes differ from ${e.base.id}, the last version they got; changehop could not compare them field by field.`;
  const say = (d: ShapeDiff) => (plain ? describeDiffPlain(d) : describeDiff(d));
  const parts = [...(isEmptyDiff(req) ? [] : [`request ${say(req)}`]), ...(isEmptyDiff(res) ? [] : [`response ${say(res)}`])];
  return `${route}: ${parts.length ? parts.join("; ") : "same fields, written differently"} (${since}).`;
}

function draftLine(d: Change): string {
  return `${d.id}${isBreaking(d) ? " (breaking)" : ""}: ${d.summary}`;
}

export function formatPendingOne(c: Change, ctx: PendingContext, s: Style): string {
  const drafts = ctx.drafts.get(c.seq) ?? [];
  const net = ctx.net.get(c.seq) ?? c.endpoints.map((e) => ({ ...e, base: null, same: false }));
  const items = [...drafts, c].flatMap((m) => m.items);
  const decisions = [...drafts, c].flatMap((m) => m.decisions);
  const breaking = net.some((e) => e.breaking) || items.some((i) => i.breaking);
  const header = `${s.bold(c.id)}  from ${ctx.names(c.fromAgent)}, ${ago(c.createdAt, ctx.now)}, ${commitText(c)}`;
  const lines = [header];
  const waits = ctx.waits?.get(c.seq);
  if (waits) lines.push(`  ${s.bold("Why it waits:")} ${waits}`);
  lines.push(...questionLines(c, ctx.against?.get(c.seq) ?? [], ctx.names, s).map((l) => `  ${l}`));
  if (breaking) lines.push(s.red(s.bold("  ⚠ BREAKING: other agents' code will stop working until they update it.")));
  lines.push(`  ${s.bold("What changed:")} ${c.summary}`);
  lines.push(`  ${s.bold("Why:")} ${c.reason}`);
  if (drafts.length) {
    lines.push(`  ${s.bold(`Includes ${plural(drafts.length, "earlier pending change")}`)} to the same endpoints, merged into this one (nothing to review separately):`);
    lines.push(...drafts.map((d) => `    ${draftLine(d)}`));
  }
  if (net.length) {
    lines.push(`  ${s.bold("Net change for the other agents:")}`);
    lines.push(...net.map((e) => `    ${netLine(e, true)}`));
  }
  if (items.length) {
    lines.push(`  ${s.bold("Beyond the API:")}`);
    lines.push(...items.map((i) => `    ${i.breaking ? s.red(itemLine(i)) : itemLine(i)}`));
  }
  if (decisions.length) {
    lines.push(`  ${s.bold("Decisions:")}`);
    lines.push(...decisions.map((d) => `    ${d.decision}${d.why ? ` (why: ${d.why})` : ""}`));
  }
  if (net.length) {
    lines.push(`  ${s.bold("What could break:")}`);
    lines.push(...whatCouldBreak(net, s).map((l) => `  ${l}`));
  }
  if (c.reverts.length) {
    lines.push(`  ${s.bold("Undoes:")} ${c.reverts.map((x) => `c${x}`).join(", ")}. Agents that never applied ${c.reverts.length === 1 ? "it" : "them"} will get neither.`);
  }
  const tagged = (lane: boolean) =>
    [...drafts, c].flatMap((m) => m.warnings.filter((w) => isLaneWarning(w) === lane).map((w) => (drafts.length ? `${w.message} (${m.id})` : w.message)));
  const lanes = tagged(true);
  if (lanes.length) {
    lines.push(`  ${s.red(s.bold("Outside its lane:"))}`);
    lines.push(...[...new Set(lanes)].map((w) => `    ${s.red("!")} ${w}`));
  }
  const warnings = tagged(false);
  if (warnings.length) {
    lines.push(`  ${s.yellow(s.bold("Check against git:"))}`);
    lines.push(...[...new Set(warnings)].map((w) => `    ${s.yellow("?")} ${w}`));
  }
  const replaced = ctx.replaces.get(c.seq) ?? [];
  if (replaced.length) {
    const undone = replaced.filter((r) => c.reverts.includes(r.seq));
    const older = replaced.filter((r) => !c.reverts.includes(r.seq));
    if (older.length) lines.push(`  ${s.bold("Approving also replaces:")} ${older.map((r) => `${r.id} (${r.status})`).join(", ")}, an earlier version of the same change.`);
    if (undone.some((r) => r.status === "pending")) {
      lines.push(`  ${s.bold("Approving also withdraws:")} ${undone.filter((r) => r.status === "pending").map((r) => r.id).join(", ")} (still pending), since this undoes it.`);
    }
  }
  lines.push(`  ${s.bold("Files:")} ${[...new Set([...drafts, c].flatMap((m) => m.files))].sort().join(", ")}`);
  const note = ctx.verified?.get(c.seq);
  if (note) lines.push(`  ${s.bold("Your commands:")} ${verifyLine(note, ctx.now)}`);
  lines.push(...targetLines(ctx.targets?.get(c.seq) ?? [], ctx.names, s).map((l) => `  ${l}`));
  const skills = [...new Set([...drafts, c].flatMap((m) => m.skillsUsed))].sort();
  if (skills.length) lines.push(`  ${s.bold("Skills used:")} ${skills.join(", ")}`);
  lines.push(s.dim(`  Details: changehop show ${c.id}   Approve: changehop approve ${c.id}   Reject: changehop reject ${c.id} "why"`));
  return lines.join("\n");
}

export function formatPending(changes: Change[], ctx: PendingContext, s: Style): string {
  const lanesNote = ctx.lanesError ? `${s.yellow(s.bold("Lanes are not checked:"))} ${ctx.lanesError}\n\n` : "";
  if (changes.length === 0) return `${lanesNote}Nothing is waiting for approval.\n`;
  const breaking = changes.filter((c) => (ctx.net.get(c.seq) ?? c.endpoints).some((e) => e.breaking) || isBreaking(c)).length;
  const head =
    `${plural(changes.length, "change")} waiting for your approval` +
    (breaking ? `, ${s.red(s.bold(`${breaking} breaking`))}` : "") +
    ". Other agents see a change only after you approve it.";
  return lanesNote + [head, "", changes.map((c) => formatPendingOne(c, ctx, s)).join("\n\n"), ""].join("\n");
}

export interface ShowContext {
  names: Names;
  drafts: Change[];
  /** Only for a pending change: compared with what the other agents last received. */
  net: NetEndpoint[] | null;
  acks: Array<{ agentId: string; ackedAt: string; autoReason: string | null }>;
  /** Agents other than the publisher; each is tracked separately. */
  receivers?: string[];
  /** Who it goes to, or was sent to, and why. */
  targets?: Target[];
  /** Only for a pending change. */
  against?: Contradiction[];
  waits?: string | null;
}

export function formatShow(c: Change, ctx: ShowContext, s: Style): string {
  const statusText: Record<Change["status"], string> = {
    pending: s.yellow("pending: waiting for your approval"),
    approved: s.green(`approved${c.decidedAt ? ` on ${localTime(c.decidedAt)}` : ""}: other agents can see it`),
    rejected: s.red(`rejected${c.decidedAt ? ` on ${localTime(c.decidedAt)}` : ""}: only ${ctx.names(c.fromAgent)} sees it, with your note`),
    superseded: c.droppedReason
      ? s.dim("dropped by changehop: with its drafts it left the API as the other agents already had it, so nothing was sent")
      : c.draftOf !== null
        ? s.dim(`merged into c${c.draftOf}, a newer pending change to the same endpoints; it is reviewed and sent as part of that`)
        : s.dim(`superseded by c${c.supersededBy}: other agents now get that one instead`),
  };
  const lines = [
    `${s.bold(`Change ${c.id}`)}${isBreaking(c) ? `  ${s.red(s.bold("BREAKING"))}` : ""}`,
    `Status:    ${statusText[c.status]}`,
    `From:      ${ctx.names(c.fromAgent)} (${c.fromAgent}), ${localTime(c.createdAt)}`,
    `Where:     ${commitText(c)}`,
  ];
  if (ctx.waits) lines.push(`Waits:     ${ctx.waits}`);
  if (c.rejectReason) lines.push(`Your note: ${c.rejectReason}`);
  if (ctx.against?.length) lines.push("", ...questionLines(c, ctx.against, ctx.names, s));
  lines.push("", `${s.bold("What changed:")} ${c.summary}`, `${s.bold("Why:")} ${c.reason}`);
  if (c.endpoints.length) lines.push("", s.bold("Endpoints:"));
  c.endpoints.forEach((e, i) => {
    lines.push(`  ${i + 1}. ${e.method} ${e.path}${e.breaking ? `  ${s.red("BREAKING")}` : ""}`);
    lines.push(`     Request:  ${e.requestShape}`);
    lines.push(`     Response: ${e.responseShape}`);
  });
  if (c.items.length) lines.push("", s.bold("Beyond the API:"), ...c.items.map((i) => `  ${i.breaking ? s.red(itemLine(i)) : itemLine(i)}`));
  if (c.decisions.length) lines.push("", s.bold("Decisions:"), ...c.decisions.map((d) => `  ${d.decision}${d.why ? ` (why: ${d.why})` : ""}`));
  if (ctx.drafts.length) {
    lines.push("", s.bold(`Includes ${plural(ctx.drafts.length, "earlier pending change")}, merged into this one:`));
    for (const d of ctx.drafts) lines.push(`  ${draftLine(d)} Why: ${d.reason}`);
  }
  if (ctx.net) {
    lines.push("", s.bold("Net change for the other agents:"), ...ctx.net.map((e) => `  ${netLine(e, false)}`));
  }
  lines.push("", `${s.bold("Files:")} ${c.files.join(", ")}`);
  if (c.skillsUsed.length) lines.push(`${s.bold("Skills used:")} ${c.skillsUsed.join(", ")}`);
  if (c.reverts.length) lines.push(`${s.bold("Undoes:")} ${c.reverts.map((x) => `c${x}`).join(", ")}`);
  const lanes = c.warnings.filter(isLaneWarning);
  const others = c.warnings.filter((w) => !isLaneWarning(w));
  if (lanes.length) lines.push("", s.red(s.bold("Outside its lane (when it was published):")), ...lanes.map((w) => `  ${s.red("!")} ${w.message}`));
  if (others.length) {
    lines.push("", s.yellow(s.bold("Check against git (when it was published):")), ...others.map((w) => `  ${s.yellow("?")} ${w.message}`));
  }
  lines.push(...targetLines(ctx.targets ?? [], ctx.names, s));
  if (c.approvedAt || ctx.acks.length) {
    const how = (a: ShowContext["acks"][number]) =>
      a.autoReason === "reverted"
        ? `${ctx.names(a.agentId)} (skipped: undone before they applied it)`
        : a.autoReason === "replaced"
          ? `${ctx.names(a.agentId)} (skipped: a newer change covered it)`
          : `${ctx.names(a.agentId)} (${localTime(a.ackedAt)})`;
    lines.push(`${s.bold("Handled by:")} ${ctx.acks.length ? ctx.acks.map(how).join(", ") : "nobody yet"}`);
    const waiting = (ctx.receivers ?? []).filter((id) => !ctx.acks.some((a) => a.agentId === id) && ctx.targets?.find((t) => t.agentId === id)?.sent !== false);
    if (c.status === "approved" && ctx.acks.length && waiting.length) lines.push(`${s.bold("Not yet:")} ${waiting.map(ctx.names).join(", ")}`);
  }
  if (c.status === "pending") lines.push("", s.dim(`Approve: changehop approve ${c.id}   Reject: changehop reject ${c.id} "why"`));
  return lines.join("\n") + "\n";
}

/** `hidePending`: the shell may be an agent's, so pending changes show only their id and time. */
export function formatLog(changes: Change[], names: Names, s: Style, hidePending = false, filtered = false): string {
  if (changes.length === 0) return filtered ? "No changes match.\n" : "No changes yet. When an agent publishes an API change, it appears here.\n";
  const colour: Record<Change["status"], (x: string) => string> = {
    pending: s.yellow,
    approved: s.green,
    rejected: s.red,
    superseded: s.dim,
  };
  const idWidth = Math.max(...changes.map((c) => c.id.length));
  const nameWidth = Math.max(...changes.map((c) => names(c.fromAgent).length));
  return (
    changes
      .map((c) =>
        hidePending && c.status === "pending"
          ? [c.id.padEnd(idWidth), s.yellow("pending, details hidden"), localTime(c.createdAt), s.dim("(run `changehop log` in your own terminal to see it)")].join("  ")
          : [
          c.id.padEnd(idWidth),
          colour[c.status]((c.droppedReason ? "dropped" : c.draftOf !== null ? "merged" : c.status).padEnd(10)),
          localTime(c.createdAt),
          names(c.fromAgent).padEnd(nameWidth),
          isBreaking(c) ? s.red("BREAKING") : "        ",
          (c.approvalHolds === false ? `${s.red("[approval does not hold]")} ` : "") + (c.warnings.some(isLaneWarning) ? `${s.red("[outside its lane]")} ` : "") + c.summary,
            ].join("  "),
      )
      .join("\n") + "\n"
  );
}

/** Approved updates an agent has not picked up, and how long they have waited. Empty when there are none. */
export function formatNotPickedUp(list: NotPickedUp[], names: Names, s: Style, now = Date.now()): string {
  if (!list.length) return "";
  const lines = [s.yellow(s.bold("Approved but not picked up yet:"))];
  for (const w of list) {
    const what = w.items.map((i) => `${i.id} (${i.breaking ? "breaking, " : ""}approved ${ago(i.approvedAt, now)})`).join(", ");
    const seen = w.lastSeenAt ? `It last connected ${ago(w.lastSeenAt, now)}.` : "It has never connected to changehop.";
    const delivered = w.deliveredAt ? ` Its hook delivered ${w.items.length === 1 ? "it" : "them"} ${ago(w.deliveredAt, now)}; not acknowledged yet.` : "";
    lines.push(`  ${names(w.agentId)} has not picked up ${what}. ${seen}${delivered}`);
  }
  lines.push(s.dim("  An agent gets updates from its hook when a session or task starts (`changehop delivery`), or when it calls get_updates. It acknowledges each after applying it."), "");
  return lines.join("\n") + "\n";
}

/** Changes marked approved whose approval does not hold under the passphrase. Empty when there are none. */
export function formatUntrusted(list: Untrusted[], s: Style): string {
  if (!list.length) return "";
  const lines = [s.red(s.bold("Approvals that do not hold:"))];
  for (const u of list) {
    lines.push(
      u.reason === "its approval is not signed with your passphrase"
        ? `  ${s.red("!")} ${u.id} is marked approved, but the approval is not signed with your passphrase, so no agent gets it.`
        : `  ${s.red("!")} ${u.id} was changed after you approved it, so the approval no longer holds and no agent gets it.`,
    );
  }
  lines.push(
    s.dim("  If you did not do this, something wrote to changehop's database directly. To send one anyway, review it and approve it with `changehop approve <id>`."),
    "",
  );
  return lines.join("\n") + "\n";
}

/** Backend changes nobody published, per worktree. Empty when there are none to show. */
export function formatUnpublished(list: WorktreeUnpublished[], s: Style): string {
  const lines: string[] = [];
  for (const w of list) {
    const where = `${w.worktree}, branch ${w.branch}`;
    if (w.error) {
      lines.push(s.yellow(s.bold(`Could not check for unpublished changes (${where}):`)), `  ${s.yellow("?")} ${w.error}`, "");
      continue;
    }
    if (w.note) lines.push(s.dim(`Unpublished changes (${where}): ${w.note}`), "");
    if (!w.items.length) continue;
    lines.push(s.red(s.bold(`Changed in the backend code but not published (${where}):`)));
    for (const i of w.items) lines.push(`  ${i.kind === "unknown" ? s.yellow("?") : s.red("!")} ${i.message}`);
    lines.push(s.dim(`  Compared with ${w.base}. Ask the agent that made it to publish it, or run \`changehop accept\` if it does not need publishing.`), "");
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

export function formatCheck(r: ContractReport, s: Style): string {
  const lines: string[] = [];
  const files = (n: number) => plural(n, "file");
  lines.push(
    `Checked ${plural(r.calls, "API call")} in ${files(r.frontendFiles.length)} of frontend code against ${plural(r.routes, "backend route")}` +
      ` (${files(r.backendFiles.length)}), using the shapes in the backend code and in approved changehop changes. Field names checked for ${r.callsWithShapes} of the calls.`,
  );
  if (r.byLanes) lines.push(lanesLine(r.byLanes));
  lines.push("");
  if (r.problems.length === 0) {
    if (r.calls === 0) lines.push(s.yellow("Nothing was checked: there were no API calls to compare (below)."));
    else lines.push(s.green("No problems found.") + (r.notChecked.length ? s.yellow(" But not everything could be verified (below).") : ` All ${plural(r.calls, "call")} were verified.`));
  } else {
    lines.push(s.red(s.bold(`${plural(r.problems.length, "problem")}:`)));
    for (const p of r.problems) lines.push(`  ${s.bold(`${p.file}:${p.line}`)}  ${p.message}`);
  }
  if (r.notChecked.length) {
    lines.push("", s.yellow(s.bold("Could not verify:")));
    for (const n of r.notChecked) lines.push(`  ${s.yellow("?")} ${n.reason}`);
  }
  lines.push("", s.dim(LIMITS_NOTE));
  return lines.join("\n") + "\n";
}

export interface LanesView {
  loaded: LoadedLanes;
  edits: WorktreeEdits[];
  names: Names;
  agentIds: string[];
}

export function formatLanes(v: LanesView, s: Style): string {
  const lines: string[] = [];
  if (!v.loaded.config) {
    if (v.loaded.error) {
      lines.push(s.red(s.bold("Lanes are not checked:")) + " " + v.loaded.error);
    } else {
      lines.push(
        `No lanes are set. To give each agent its own folders, create ${LANES_FILE} at the top of the repository, for example:`,
        "",
        ...lanesExample(v.agentIds).split("\n").map((l) => `  ${l}`),
        "",
        `Agent ids: ${v.agentIds.join(", ") || "none yet (run \`changehop init\`)"}. Folders are relative to the repository; the most specific folder wins, and files in no lane are shared.`,
        "changehop then warns you when a change touches another agent's folder. It never blocks anything.",
      );
    }
    return lines.join("\n") + "\n";
  }
  lines.push(s.bold(`Lanes (${LANES_FILE}):`));
  const byAgent = new Map<string, string[]>();
  for (const l of v.loaded.config.lanes) byAgent.set(l.agent, [...(byAgent.get(l.agent) ?? []), `${l.folder}/`]);
  for (const [agent, folders] of [...byAgent].sort((a, b) => v.names(a[0]).localeCompare(v.names(b[0])))) lines.push(`  ${v.names(agent)}: ${folders.sort().join(", ")}`);
  lines.push(s.dim("  Everything else is shared."));
  for (const w of v.edits) {
    lines.push("", s.bold(`Uncommitted edits in ${w.path} (branch ${w.branch}):`));
    if (!w.byLane.length) {
      lines.push(`  ${w.authorNote}`);
      continue;
    }
    for (const g of w.byLane) {
      const where = g.lane ? `${g.lane.folder}/ (${v.names(g.lane.agent)}'s lane)` : "shared";
      lines.push(`  ${where}: ${g.files.slice(0, 6).join(", ")}${g.files.length > 6 ? `, and ${g.files.length - 6} more` : ""}`);
    }
    for (const warning of w.warnings) lines.push(`  ${s.red("!")} ${warning}`);
    lines.push(`  ${s.dim(w.authorNote)}`);
  }
  lines.push("", s.dim("Lanes only warn; nothing is blocked. Changes that touch another agent's folders are marked in `changehop pending`."));
  return lines.join("\n") + "\n";
}

/** How the contract check sorted backend from frontend by lanes. */
export function lanesLine(by: LaneSort): string {
  if (by.unused) return "The lanes in changehop.config.json do not separate backend from frontend, so files were sorted by their code.";
  const say = (list: LaneSort["backend"]) =>
    [...new Set(list.map((l) => l.agent))].map((a) => `${a} (${list.filter((l) => l.agent === a).map((l) => l.folder).join(", ")})`).join(", ");
  return `Backend and frontend from the lanes in changehop.config.json: backend = ${say(by.backend)}, frontend = ${say(by.frontend)}.`;
}
