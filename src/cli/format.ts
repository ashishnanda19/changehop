// What the human reads. `pending` is plain English with no code; `show`
// has the full detail, including request and response shapes.
import type { AgentRecord } from "../core/agents.js";
import { isBreaking, type Change } from "../core/changes.js";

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

export function namesFrom(agents: AgentRecord[]): Names {
  const map = new Map(agents.map((a) => [a.id, a.displayName]));
  return (id) => map.get(id) ?? id;
}

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

function localTime(iso: string): string {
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
function whatCouldBreak(c: Change, s: Style): string[] {
  const lines: string[] = [];
  const breaking = c.endpoints.filter((e) => e.breaking);
  const safe = c.endpoints.filter((e) => !e.breaking);
  for (const e of breaking) {
    lines.push(`  ${s.red("✗")} ${e.method} ${e.path}: code that calls this the old way will stop working until it is updated.`);
  }
  if (safe.length) {
    lines.push(`  ${s.green("✓")} ${safe.map((e) => `${e.method} ${e.path}`).join(", ")}: existing callers should keep working.`);
  }
  return lines;
}

export interface PendingContext {
  replaces: Map<number, Change[]>;
  names: Names;
  now?: number;
}

export function formatPendingOne(c: Change, ctx: PendingContext, s: Style): string {
  const breaking = isBreaking(c);
  const header = `${s.bold(c.id)}  from ${ctx.names(c.fromAgent)}, ${ago(c.createdAt, ctx.now)}, ${commitText(c)}`;
  const lines = [header];
  if (breaking) lines.push(s.red(s.bold("  ⚠ BREAKING: other agents' code will stop working until they update it.")));
  lines.push(`  ${s.bold("What changed:")} ${c.summary}`);
  lines.push(`  ${s.bold("Why:")} ${c.reason}`);
  lines.push(`  ${s.bold("What could break:")}`);
  lines.push(...whatCouldBreak(c, s).map((l) => `  ${l}`));
  if (c.reverts.length) {
    lines.push(`  ${s.bold("Undoes:")} ${c.reverts.map((x) => `c${x}`).join(", ")}. Agents that never applied ${c.reverts.length === 1 ? "it" : "them"} will get neither.`);
  }
  if (c.warnings.length) {
    lines.push(`  ${s.yellow(s.bold("Check against git:"))}`);
    lines.push(...c.warnings.map((w) => `    ${s.yellow("?")} ${w.message}`));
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
  lines.push(`  ${s.bold("Files:")} ${c.files.join(", ")}`);
  lines.push(s.dim(`  Details: bridge show ${c.id}   Approve: bridge approve ${c.id}   Reject: bridge reject ${c.id} "why"`));
  return lines.join("\n");
}

export function formatPending(changes: Change[], ctx: PendingContext, s: Style): string {
  if (changes.length === 0) return "Nothing is waiting for approval.\n";
  const breaking = changes.filter(isBreaking).length;
  const head =
    `${plural(changes.length, "change")} waiting for your approval` +
    (breaking ? `, ${s.red(s.bold(`${breaking} breaking`))}` : "") +
    ". Other agents see a change only after you approve it.";
  return [head, "", changes.map((c) => formatPendingOne(c, ctx, s)).join("\n\n"), ""].join("\n");
}

export interface ShowContext {
  names: Names;
  acks: Array<{ agentId: string; ackedAt: string; autoReason: string | null }>;
}

export function formatShow(c: Change, ctx: ShowContext, s: Style): string {
  const statusText: Record<Change["status"], string> = {
    pending: s.yellow("pending: waiting for your approval"),
    approved: s.green(`approved${c.decidedAt ? ` on ${localTime(c.decidedAt)}` : ""}: other agents can see it`),
    rejected: s.red(`rejected${c.decidedAt ? ` on ${localTime(c.decidedAt)}` : ""}: only ${ctx.names(c.fromAgent)} sees it, with your note`),
    superseded: s.dim(`superseded by c${c.supersededBy}: other agents now get that one instead`),
  };
  const lines = [
    `${s.bold(`Change ${c.id}`)}${isBreaking(c) ? `  ${s.red(s.bold("BREAKING"))}` : ""}`,
    `Status:    ${statusText[c.status]}`,
    `From:      ${ctx.names(c.fromAgent)} (${c.fromAgent}), ${localTime(c.createdAt)}`,
    `Where:     ${commitText(c)}`,
  ];
  if (c.rejectReason) lines.push(`Your note: ${c.rejectReason}`);
  lines.push("", `${s.bold("What changed:")} ${c.summary}`, `${s.bold("Why:")} ${c.reason}`, "", s.bold("Endpoints:"));
  c.endpoints.forEach((e, i) => {
    lines.push(`  ${i + 1}. ${e.method} ${e.path}${e.breaking ? `  ${s.red("BREAKING")}` : ""}`);
    lines.push(`     Request:  ${e.requestShape}`);
    lines.push(`     Response: ${e.responseShape}`);
  });
  lines.push("", `${s.bold("Files:")} ${c.files.join(", ")}`);
  if (c.reverts.length) lines.push(`${s.bold("Undoes:")} ${c.reverts.map((x) => `c${x}`).join(", ")}`);
  if (c.warnings.length) {
    lines.push("", s.yellow(s.bold("Check against git (when it was published):")), ...c.warnings.map((w) => `  ${s.yellow("?")} ${w.message}`));
  }
  if (c.approvedAt || ctx.acks.length) {
    const how = (a: ShowContext["acks"][number]) =>
      a.autoReason === "reverted"
        ? `${ctx.names(a.agentId)} (skipped: undone before they applied it)`
        : a.autoReason === "replaced"
          ? `${ctx.names(a.agentId)} (skipped: a newer change covered it)`
          : `${ctx.names(a.agentId)} (${localTime(a.ackedAt)})`;
    lines.push(`${s.bold("Handled by:")} ${ctx.acks.length ? ctx.acks.map(how).join(", ") : "nobody yet"}`);
  }
  if (c.status === "pending") lines.push("", s.dim(`Approve: bridge approve ${c.id}   Reject: bridge reject ${c.id} "why"`));
  return lines.join("\n") + "\n";
}

export function formatLog(changes: Change[], names: Names, s: Style): string {
  if (changes.length === 0) return "No changes match.\n";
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
        [
          c.id.padEnd(idWidth),
          colour[c.status](c.status.padEnd(10)),
          localTime(c.createdAt),
          names(c.fromAgent).padEnd(nameWidth),
          isBreaking(c) ? s.red("BREAKING") : "        ",
          c.summary,
        ].join("  "),
      )
      .join("\n") + "\n"
  );
}
