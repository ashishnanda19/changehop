/**
 * The dashboard's pages, server-rendered. No JavaScript: every action is a
 * plain form. Each change is drawn as a declaration with numbered boxes, in
 * plain English; code (shapes, files, commits) stays inside a closed
 * "Show code" disclosure. The stamp appears only where a person decided.
 */
import type { AgentWork, ItemFile, RequestView } from "../core/work.js";
import type { Untrusted } from "../core/approval.js";
import type { WorktreeUnpublished } from "../core/unpublished.js";
import type { NotPickedUp } from "../core/updates.js";
import { contradicted, type Change } from "../core/changes.js";
import type { AgentStatus } from "../core/status.js";
import { ago, lanesLine, netLine } from "../cli/format.js";
import { itemLine } from "../core/itemtext.js";
import type { Requirement } from "../core/requirements.js";
import type { LoadedLanes, WorktreeEdits } from "../core/lanes.js";
import { andList } from "../core/words.js";
import { LIMITS_NOTE, type ContractReport, type Finding } from "../core/contract/check.js";
import { esc, html, raw, toString, type Html } from "./html.js";
import { statusLabel, type ActivityEvent, type AgentActivity, type Declaration, type HistoryFilter, type HistoryRow, type Names } from "./model.js";

export type Section = "home" | "waiting" | "sessions" | "timeline" | "agents" | "requirements" | "check" | "change";

export interface Flash {
  kind: "ok" | "error";
  text: string;
}

export interface PageContext {
  names: Names;
  csrf: string;
  pendingCount: number;
  /** Shown on the right of the top bar: the repository and branch. */
  where: string;
  flash: Flash | null;
  now: number;
  /** For pending changes: frontend lines the contract check says would break if approved. */
  breaks?: Map<number, Finding[]>;
  /** An approval passphrase is set, so the approve form asks for it. */
  passphrase?: boolean;
  /** The project is in automatic mode (Phase 6 C). */
  automatic?: boolean;
  /** The state this page shows, and its path: for the live strip on pages with a form. */
  live?: { token: string; path: string };
}

/** Seconds between refreshes: a whole page with nothing to type in, or the live strip. */
export const REFRESH_SECONDS = 5;

/** A field the person types in: a reload would lose it. */
const TYPED_FIELD = /<textarea\b|<input\b(?![^>]*\btype="(?:hidden|submit|checkbox|radio|button)")/;

// ---------------------------------------------------------------- helpers

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function time(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function when(iso: string, now: number): Html {
  return html`<time datetime="${iso}" title="${time(iso)}">${ago(iso, now)}</time>`;
}

export function code(id: string): Html {
  return html`<a class="code" href="/c/${id}">${id}</a>`;
}

function receiversOf(d: Declaration, names: Names): string {
  return d.receivers.length ? andList(d.receivers.map((a) => names(a.id))) : "the other agents";
}

export function csrfField(ctx: PageContext): Html {
  return html`<input type="hidden" name="csrf" value="${ctx.csrf}">`;
}

function stamp(c: Change): Html {
  const s = statusLabel(c);
  if (!s.stamp || !c.decidedAt) return html``;
  return html`<span class="stamp ${s.stamp} tilt-${c.seq % 4}"><span class="stamp-word">${s.stamp === "cleared" ? "Cleared" : "Refused"}</span><span class="stamp-date">${time(c.decidedAt)}</span></span>`;
}

/** The decision in words, with a mark only for a person's decision. */
function statusText(c: Change): Html {
  const s = statusLabel(c);
  if (s.stamp) return html`<span class="mark ${s.stamp}">${s.text}</span>`;
  if (c.status === "pending") return html`<span class="mark waiting">${s.text}</span>`;
  return s.link ? html`<span class="mark quiet">${s.text.replace(s.link, "")}${code(s.link)}</span>` : html`<span class="mark quiet">${s.text}</span>`;
}

// ---------------------------------------------------------------- layout

const NAV: Array<[Exclude<Section, "change">, string, string]> = [
  ["home", "/", "Home"],
  ["waiting", "/waiting", "Waiting"],
  ["sessions", "/sessions", "Sessions"],
  ["timeline", "/timeline", "Timeline"],
  ["agents", "/agents", "Agents"],
  ["requirements", "/requirements", "Requirements"],
  ["check", "/check", "Check"],
];

export function page(
  ctx: PageContext,
  opts: { title: string; section: Section; body: Html; rail?: Html; refreshSeconds?: number; /** Something to read: never reload it, only say when there is news. */ still?: boolean },
): string {
  const nav = NAV.map(([key, href, label]) => {
    const text = key === "waiting" ? `${label} (${ctx.pendingCount})` : label;
    return html`<a href="${href}"${opts.section === key ? raw(' aria-current="page"') : ""}>${text}</a>`;
  });
  const flash = ctx.flash
    ? html`<p class="flash ${ctx.flash.kind}" role="${ctx.flash.kind === "error" ? "alert" : "status"}">${ctx.flash.text}</p>`
    : "";
  const typed = opts.still || TYPED_FIELD.test(toString(opts.body));
  const refresh = opts.refreshSeconds ?? (typed ? 0 : REFRESH_SECONDS);
  const live =
    typed && ctx.live
      ? html`<iframe class="live" src="/live?since=${ctx.live.token}&amp;page=${encodeURIComponent(ctx.live.path)}" title="Live updates"></iframe>`
      : "";
  const doc = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
${refresh ? raw(`<meta http-equiv="refresh" content="${refresh}">`) : ""}
<title>${opts.title} · changehop</title>
<link rel="icon" type="image/svg+xml" href="/assets/logo.svg"><link rel="stylesheet" href="/assets/style.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar">
  <a class="brand" href="/"><img src="/assets/logo.svg" width="28" height="28" alt="">changehop</a>
  <nav aria-label="Sections">${nav}</nav>
  <span class="where">${ctx.where}</span>
</header>
<div class="layout${opts.rail ? "" : " single"}">
  <main id="main">${ctx.automatic ? html`<p class="flash mode" role="status">Automatic mode is on: changehop approves ordinary changes itself and starts the agents that receive them. Stop it with <code>changehop stop</code>; see every decision with <code>changehop auto</code>.</p>` : ""}${live}${flash}${opts.body}</main>
  ${opts.rail ? html`<aside class="rail" aria-label="Recent activity">${opts.rail}</aside>` : ""}
</div>
</body>
</html>
`;
  return toString(doc);
}

// ---------------------------------------------------------------- the declaration

function boxRequirements(d: Declaration, ctx: PageContext, open: Requirement[], back: string): Html {
  const linked = d.requirements;
  const choices = open.filter((r) => !linked.some((l) => l.seq === r.seq));
  const id = d.change.id;
  return html`<section class="box">
  <h3><span class="n">3</span> For requirement</h3>
  ${
    linked.length
      ? html`<ul class="reqs">${linked.map(
          (r) => html`<li><span class="rid">${r.id}</span> ${r.title}${r.doneAt ? html` <span class="mark quiet">met</span>` : ""}
            <form method="post" action="/c/${id}/unlink" class="inline">${csrfField(ctx)}<input type="hidden" name="back" value="${back}"><input type="hidden" name="requirement" value="${r.id}"><button class="link" type="submit">Unlink<span class="vh"> ${r.id} from ${id}</span></button></form></li>`,
        )}</ul>`
      : html`<p class="none">Not linked to a requirement yet.</p>`
  }
  <details class="linker">
    <summary>Link ${id} to a requirement</summary>
    ${
      choices.length
        ? html`<form method="post" action="/c/${id}/link" class="row-form">${csrfField(ctx)}<input type="hidden" name="back" value="${back}">
      <label for="req-${id}">Requirement</label>
      <select id="req-${id}" name="requirement">${choices.map((r) => html`<option value="${r.id}">${r.id}: ${r.title}</option>`)}</select>
      <button type="submit" class="small">Link</button></form>`
        : ""
    }
    <form method="post" action="/c/${id}/link" class="row-form">${csrfField(ctx)}<input type="hidden" name="back" value="${back}">
      <label for="newreq-${id}">${choices.length ? "Or record a new one" : "Record what you asked for"}</label>
      <input id="newreq-${id}" name="title" maxlength="200" required placeholder="For example: profile page shows each user's avatar">
      <button type="submit" class="small">Record and link</button></form>
  </details>
</section>`;
}

function boxNet(d: Declaration, ctx: PageContext): Html {
  const to = receiversOf(d, ctx.names);
  const c = d.change;
  const lines: Html[] = d.net
    ? d.net.map((e) => html`<li>${netLine(e, true)}</li>`)
    : c.endpoints.map((e) => html`<li>${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}</li>`);
  const replaced = d.replaces.filter((r) => !c.reverts.includes(r.seq));
  const withdrawn = d.replaces.filter((r) => c.reverts.includes(r.seq) && r.status === "pending");
  const items = [...d.drafts, c].flatMap((m) => m.items);
  const title = c.endpoints.length ? (d.net ? `Net change for ${to}` : "Endpoints") : `What ${to} will get`;
  return html`<section class="box left">
  <h3><span class="n">4</span> ${title}</h3>
  ${lines.length ? html`<ul class="plain">${lines}</ul>` : ""}
  ${items.length ? html`<p class="check"><strong>Beyond the API:</strong></p><ul class="plain">${items.map((i) => html`<li class="${i.breaking ? "risk" : ""}">${itemLine(i)}</li>`)}</ul>` : ""}
  ${c.reverts.length ? html`<p>Undoes ${c.reverts.map((x, i) => html`${i ? ", " : ""}${code(`c${x}`)}`)}. An agent that never applied ${c.reverts.length === 1 ? "it" : "them"} gets neither.</p>` : ""}
  ${replaced.length ? html`<p>Approving also replaces ${replaced.map((r, i) => html`${i ? ", " : ""}${code(r.id)}`)}, an earlier version of the same change.</p>` : ""}
  ${withdrawn.length ? html`<p>Approving also withdraws ${withdrawn.map((r, i) => html`${i ? ", " : ""}${code(r.id)}`)}, still waiting, since this undoes it.</p>` : ""}
</section>`;
}

function boxBreak(d: Declaration, ctx: PageContext): Html {
  const endpoints = d.net ?? d.change.endpoints;
  const breaking = endpoints.filter((e) => e.breaking);
  const safe = endpoints.filter((e) => !e.breaking);
  const to = receiversOf(d, ctx.names);
  const items = [...d.drafts, d.change].flatMap((m) => m.items);
  return html`<section class="box">
  <h3><span class="n">5</span> What could break</h3>
  <ul class="plain">
    ${breaking.map((e) => html`<li class="risk"><strong>Breaks:</strong> ${e.method} ${e.path}. ${to}'s code that calls it the old way stops working until it is updated.</li>`)}
    ${items.filter((i) => i.breaking).map((i) => html`<li class="risk"><strong>Breaks:</strong> ${i.kind === "schema" ? `the ${i.name} table` : `${i.kind} ${i.name}`}. ${to}'s code that uses it the old way stops working until it is updated.</li>`)}
    ${items.some((i) => i.kind === "env" && i.action !== "removed") ? html`<li>New environment variable names: ${to} will need the values from you; changehop never carries them.</li>` : ""}
    ${safe.length ? html`<li><strong>Safe:</strong> ${safe.map((e) => `${e.method} ${e.path}`).join(", ")}. Existing callers should keep working.</li>` : ""}
  </ul>
  ${frontendBreaks(ctx.breaks?.get(d.change.seq) ?? [])}
  ${laneLines(d).length ? html`<p class="check risk"><strong>Outside its lane:</strong></p><ul class="plain check-list">${laneLines(d).map((w) => html`<li>${w}</li>`)}</ul>` : ""}
  ${
    d.warnings.some((w) => !isLaneWarning(w))
      ? html`<p class="check"><strong>Check against git:</strong></p><ul class="plain check-list">${gitNotes(d).map((w) => html`<li>${w}</li>`)}</ul>`
      : ""
  }
</section>`;
}

export function isLaneWarning(w: { kind: string }): boolean {
  return w.kind === "lane-listed" || w.kind === "lane-git";
}

/**
 * Lane warnings in plain words, one line per folder: how many files the
 * change lists there, and how many git shows edited by someone changehop
 * cannot name. The file names are under Show code.
 */
export function laneLines(d: Declaration): string[] {
  const groups = new Map<string, { owner: string; folder: string; listed: number; git: number }>();
  const odd: string[] = [];
  for (const w of d.warnings.filter(isLaneWarning)) {
    const m = w.message.match(/ in (.+)'s lane \(([^)]+)\)/);
    if (!m) {
      odd.push(w.message);
      continue;
    }
    const key = `${m[1]}|${m[2]}`;
    const g = groups.get(key) ?? { owner: m[1]!, folder: m[2]!, listed: 0, git: 0 };
    if (w.kind === "lane-listed") g.listed++;
    else g.git++;
    groups.set(key, g);
  }
  const lines: string[] = [];
  for (const g of groups.values()) {
    if (g.listed) lines.push(`It changes ${plural(g.listed, "file")} in ${g.folder}, which belongs to ${g.owner}.`);
    if (g.git) lines.push(`git shows ${plural(g.git, "other file")} in ${g.folder} (${g.owner}'s folder) edited, not listed in this change. changehop cannot tell who edited ${g.git === 1 ? "it" : "them"}.`);
  }
  return lines.length || odd.length ? [...lines, ...odd, "Lanes only warn; approving is still up to you. The file names are under Show code."] : [];
}

/** What `changehop check` says approving this change would break in the frontend as it is now. */
function frontendBreaks(found: Finding[]): Html {
  if (found.length === 0) return html``;
  return html`<p class="check risk"><strong>Breaks in the frontend as it is now:</strong></p>
  <ul class="plain check-list">${found.slice(0, 5).map((f) => html`<li>${f.file} line ${f.line} ${f.kind === "unknown-request-field" || f.kind === "missing-request-field" ? f.message.replace(/ \(as of .*\)\.$/, ".") : `uses "${f.field ?? ""}" from ${f.endpoint}`}.</li>`)}${found.length > 5 ? html`<li>and ${found.length - 5} more (see <a href="/check">Check</a>).</li>` : ""}</ul>`;
}

/** The git check's findings in plain words, one line per kind; the exact notes are under Show code. */
function gitNotes(d: Declaration): string[] {
  const kinds = new Set(d.warnings.filter((w) => !isLaneWarning(w)).map((w) => w.kind));
  const routes = d.warnings.filter((w) => w.kind === "unpublished-route").length;
  const notes: string[] = [];
  if (kinds.has("no-diff")) notes.push("git shows no code changes for it. The code may be on another branch or not saved yet.");
  if (kinds.has("file-unchanged")) notes.push("Some files it lists have no changes in git.");
  if (routes) notes.push(`git shows ${routes === 1 ? "an API route" : `${routes} API routes`} changed in the code that this change does not mention. Ask the agent before approving.`);
  return [...notes, "The exact notes are under Show code."];
}

/** Who gets it, who does not, and why. Agents with the same answer share a line. */
function targetList(d: Declaration, ctx: PageContext): Html {
  if (!d.targets.length) return html``;
  const lines = new Map<string, string[]>();
  for (const t of d.targets) lines.set(`${t.sent ? "Goes to" : "Not sent to"}\n${t.why}`, [...(lines.get(`${t.sent ? "Goes to" : "Not sent to"}\n${t.why}`) ?? []), ctx.names(t.agentId)]);
  return html`<ul class="plain check-list">${[...lines].map(([key, who]) => {
    const [label, why] = key.split("\n") as [string, string];
    return html`<li><strong>${label} ${andList(who)}:</strong> ${why}.</li>`;
  })}</ul>`;
}

/** The question two contradicting changes ask: what differs, in plain words. The exact shapes are under Show code. */
function question(d: Declaration, ctx: PageContext): Html {
  if (!d.against.length) return html``;
  return html`<div class="question"><h4 class="risk-word">Which one is right?</h4>
  <ul class="plain">${d.against.map((x) => html`<li>${x.what}, also described by ${code(x.other.id)} from ${ctx.names(x.other.fromAgent)} (${x.other.status === "pending" ? "waiting too" : "approved"}). ${x.plain}.</li>`)}</ul>
  <p class="check">changehop never picks a side: no agent gets this one until you choose. To keep the other, reject this one.</p></div>`;
}

function approveLabel(d: Declaration, to: string): string {
  const rivals = contradicted(d.against);
  const refused = rivals.filter((c) => c.status === "pending").map((c) => c.id);
  const replaced = rivals.filter((c) => c.status !== "pending").map((c) => c.id);
  if (rivals.length) return `Use ${d.change.id}${refused.length ? ` and refuse ${andList(refused)}` : ""}${replaced.length ? ` instead of ${andList(replaced)}` : ""}`;
  return d.receivers.length ? `Approve and send to ${to}` : "Approve";
}

function boxDecision(d: Declaration, ctx: PageContext, back: string): Html {
  const c = d.change;
  const from = ctx.names(c.fromAgent);
  const to = receiversOf(d, ctx.names);
  const without = d.targets.filter((t) => !t.sent).map((t) => ctx.names(t.agentId));
  if (c.status === "pending") {
    return html`<section class="box wide decision">
  <div class="act">
    <h3><span class="n">6</span> Your decision</h3>
    ${d.waits ? html`<p><strong>Why it waits:</strong> ${d.waits}</p>` : ""}
    ${question(d, ctx)}
    ${targetList(d, ctx)}
    <form method="post" action="/c/${c.id}/decide">
      ${csrfField(ctx)}<input type="hidden" name="back" value="${back}">${d.against.length ? html`<input type="hidden" name="over" value="${contradicted(d.against).map((x) => x.id).join(",")}">` : ""}
      <p class="confirm"><input type="checkbox" id="read-${c.id}" name="confirm" value="yes" required> <label for="read-${c.id}">I have read this change</label></p>
      ${without.length ? html`<p class="confirm"><input type="checkbox" id="all-${c.id}" name="everyone" value="yes"> <label for="all-${c.id}">Send it to ${andList(without)} too</label></p>` : ""}
      <label class="note-label" for="note-${c.id}">Note for ${from}, sent only if you reject</label>
      <textarea id="note-${c.id}" name="note" rows="1" maxlength="2000" placeholder="What should ${from} change?"></textarea>
      ${ctx.passphrase ? html`<label class="note-label" for="pass-${c.id}">Approval passphrase, needed only to approve</label>
      <input type="password" id="pass-${c.id}" name="passphrase" autocomplete="current-password" maxlength="1000">` : ""}
      <p class="buttons">
        <button type="submit" name="decision" value="approve" class="primary">${approveLabel(d, to)}</button>
        <button type="submit" name="decision" value="reject" class="refuse">Reject and return to ${from}</button>
      </p>
    </form>
  </div>
  <div class="slot"><span class="slot-label">For your stamp</span><span class="ring">Not yet stamped</span></div>
</section>`;
  }
  const s = statusLabel(c);
  return html`<section class="box wide decision">
  <div class="act">
    <h3><span class="n">6</span> Decision</h3>
    <p>${statusText(c)}${c.decidedAt && s.stamp ? html` on ${time(c.decidedAt)}` : ""}.</p>
    ${c.rejectReason ? html`<p><strong>Your note to ${from}:</strong> ${c.rejectReason}</p>` : ""}
    ${c.status === "rejected" ? html`<p>Only ${from} sees this change, with your note.</p>` : ""}
    ${c.approvalHolds === false
      ? html`<p>It is not signed with your approval passphrase, or it changed after it was signed, so no agent gets it. If you want to send it, review it and run <strong>changehop approve ${c.id}</strong> in your terminal.</p>`
      : c.status === "approved" && d.receivers.length ? html`<p>${to} get${d.receivers.length === 1 ? "s" : ""} it the next time ${d.receivers.length === 1 ? "it calls" : "they call"} get_updates, or from its hook when a session or task starts.</p>` : ""}
    ${c.approvedAt ? targetList(d, ctx) : ""}
  </div>
  <div class="slot">${s.stamp ? stamp(c) : c.approvalHolds === false ? html`<span class="slot-label">No stamp: you did not approve this with your passphrase</span>` : html`<span class="slot-label">No stamp: changehop closed this, not you</span>`}</div>
</section>`;
}

function lifecycle(d: Declaration, ctx: PageContext): Html {
  const c = d.change;
  const stamped = c.approvalHolds !== false && (c.status === "approved" || c.status === "rejected" || c.approvedAt !== null);
  const steps: Array<{ label: string; detail: string; done: boolean }> = [
    { label: "Published", detail: time(c.createdAt), done: true },
    { label: "Drafts merged", detail: d.drafts.length ? d.drafts.map((x) => x.id).join(", ") : "none", done: d.drafts.length > 0 },
    {
      label: "Stamped",
      detail: c.status === "pending" ? "waiting for you" : c.decidedAt && stamped ? `${statusLabel(c).stamp === "refused" ? "refused" : "cleared"} ${time(c.decidedAt)}` : "not stamped",
      done: stamped,
    },
  ];
  for (const r of d.receivers) {
    const ack = d.acks.find((a) => a.agentId === r.id);
    const detail = ack
      ? ack.autoReason === "reverted"
        ? "skipped: undone first"
        : ack.autoReason === "replaced"
          ? "skipped: newer change"
          : time(ack.ackedAt)
      : c.status === "rejected"
        ? "never sent"
        : "not yet";
    steps.push({ label: `Applied by ${ctx.names(r.id)}`, detail, done: Boolean(ack) });
  }
  return html`<ol class="life" aria-label="Where ${c.id} is">${steps.map(
    (s) => html`<li class="${s.done ? "done" : ""}"><span class="step">${s.label}</span> <span class="detail">${s.detail}</span>${s.done ? html`<span class="vh"> (done)</span>` : ""}</li>`,
  )}</ol>`;
}

function codeDetails(d: Declaration): Html {
  const c = d.change;
  return html`<details class="show-code" id="code-${c.id}">
  <summary>Show code<span class="vh"> for ${c.id}</span></summary>
  <div class="code-body">
    ${c.endpoints.map(
      (e) => html`<h4>${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}</h4>
      <dl><dt>Request</dt><dd><pre>${e.requestShape}</pre></dd><dt>Response</dt><dd><pre>${e.responseShape}</pre></dd></dl>`,
    )}
    ${d.net?.length ? html`<h4>Changed since the last version the other agents got</h4><ul class="plain">${d.net.map((e) => html`<li><pre>${netLine(e, false)}</pre></li>`)}</ul>` : ""}
    ${d.against.length ? html`<h4>What the contradicting changes say</h4><ul class="plain">${d.against.map((x) => html`<li>${x.what}<pre>${c.id}: ${x.mine}</pre><pre>${x.other.id}: ${x.theirs}</pre></li>`)}</ul>` : ""}
    ${d.drafts.length ? html`<h4>Merged drafts</h4><ul class="plain">${d.drafts.map((x) => html`<li>${code(x.id)}: ${x.summary} Why: ${x.reason}</li>`)}</ul>` : ""}
    ${d.warnings.length ? html`<h4>What the git and lane checks found</h4><ul class="plain">${d.warnings.map((w) => html`<li>${w.message}${d.drafts.length ? ` (${w.changeId})` : ""}</li>`)}</ul>` : ""}
    ${c.decisions.length ? html`<h4>Decisions recorded with it</h4><ul class="plain">${c.decisions.map((x) => html`<li>${x.decision}${x.why ? ` (why: ${x.why})` : ""}</li>`)}</ul>` : ""}
    ${d.skillsUsed.length ? html`<h4>Skills the agent used</h4><p>${d.skillsUsed.join(", ")}</p>` : ""}
    <h4>Files</h4><ul class="plain files">${d.files.map((f) => html`<li><pre>${f}</pre></li>`)}</ul>
    <h4>Where</h4><p>Branch ${c.gitBranch}${c.gitCommit ? html`, commit <span class="mono">${c.gitCommit.slice(0, 12)}</span>${c.gitDirty ? " with uncommitted edits" : ""}` : ", no commit yet"}.</p>
  </div>
</details>`;
}

export function declaration(d: Declaration, ctx: PageContext, open: Requirement[], back: string): Html {
  const c = d.change;
  const to = receiversOf(d, ctx.names);
  return html`<article class="decl" id="${c.id}" aria-labelledby="h-${c.id}">
  <header class="decl-head">
    <h2 id="h-${c.id}">${code(c.id)}</h2>
    <p class="meta">from ${ctx.names(c.fromAgent)} to ${to} · ${when(c.createdAt, ctx.now)}</p>
    ${d.breaking ? html`<p class="breaking"><strong>Breaking</strong> ${to}'s code will stop working until it is updated.</p>` : ""}
  </header>
  <div class="boxes">
    <section class="box wide">
      <h3><span class="n">1</span> What changed</h3>
      <p class="say">${c.summary}</p>
      ${d.drafts.length ? html`<p class="aside">Includes ${plural(d.drafts.length, "earlier pending change")} to the same endpoints (${d.drafts.map((x, i) => html`${i ? ", " : ""}${code(x.id)}`)}), merged into this one. Nothing to review separately.</p>` : ""}
    </section>
    <section class="box left"><h3><span class="n">2</span> Why</h3><p>${c.reason}</p></section>
    ${boxRequirements(d, ctx, open, back)}
    ${boxNet(d, ctx)}
    ${boxBreak(d, ctx)}
    ${boxDecision(d, ctx, back)}
  </div>
  ${lifecycle(d, ctx)}
  ${codeDetails(d)}
</article>`;
}

// ---------------------------------------------------------------- the rail

export function rail(activity: AgentActivity[], stamped: Change[], ctx: PageContext): Html {
  return html`<section class="rail-part">
  <h2 class="label">What the agents did</h2>
  ${activity.map(
    (a) => html`<div class="agent"><h3>${a.agent.displayName}</h3>
    ${a.events.length ? html`<ul class="events">${a.events.slice(0, 3).map((e) => html`<li>${eventItem(e, ctx)}</li>`)}</ul>` : html`<p class="none">Nothing yet.</p>`}</div>`,
  )}
  <p class="more"><a href="/agents">All activity</a></p>
</section>
<section class="rail-part">
  <h2 class="label">Recently stamped</h2>
  ${
    stamped.length
      ? html`<ul class="stamped">${stamped.map((c) => html`<li>${stamp(c)}<span>${code(c.id)} ${c.summary}</span></li>`)}</ul>`
      : html`<p class="none">No decisions yet.</p>`
  }
  <p class="more"><a href="/history">Full history</a></p>
</section>`;
}

function eventItem(e: ActivityEvent, ctx: PageContext): Html {
  return html`<span class="ids">${e.ids.map((id, i) => html`${i ? "+" : ""}${code(id)}`)}</span> ${e.text} <span class="ago">${when(e.at, ctx.now)}</span>`;
}

// ---------------------------------------------------------------- pages

/** Approved updates an agent has not picked up. Shown on the Waiting and Agents pages. */
export function notPickedUpSection(list: NotPickedUp[], ctx: PageContext): Html {
  if (!list.length) return html``;
  const now = Date.now();
  return html`<section class="unpublished waiting-pickup" aria-label="Approved but not picked up yet">
<h2 class="label">Approved but not picked up yet</h2>
<ul class="reqlist">${list.map((w) => html`<li class="req"><p>${ctx.names(w.agentId)} has not picked up ${w.items.map((i) => `${i.id} (${i.breaking ? "breaking, " : ""}approved ${ago(i.approvedAt, now)})`).join(", ")}. ${w.lastSeenAt ? `It last connected ${ago(w.lastSeenAt, now)}.` : "It has never connected to changehop."}${w.deliveredAt ? ` Its hook delivered ${w.items.length === 1 ? "it" : "them"} ${ago(w.deliveredAt, now)}; not acknowledged yet.` : ""}</p></li>`)}</ul>
<p class="meta">An agent gets updates from its hook when a session or task starts, or when it calls get_updates. It acknowledges each after applying it.</p>
</section>`;
}

/** Backend changes nobody published, per worktree. Shown on the Waiting and Check pages. */
export function unpublishedSection(list: WorktreeUnpublished[]): Html {
  return html`${list.map((w) =>
    w.error
      ? html`<section class="unpublished"><h2 class="label">Could not check for unpublished changes</h2><p>${w.error}</p></section>`
      : w.items.length
        ? html`<section class="unpublished" aria-label="Changed in the backend code but not published">
<h2 class="label risk-word">Changed in the backend code but not published</h2>
<p class="meta">${w.worktree}, branch ${w.branch}. Compared with ${w.base}.</p>
<ul class="reqlist">${w.items.map((i) => html`<li class="req"><p>${i.kind === "unknown" ? "Cannot tell: " : ""}${i.message}</p></li>`)}</ul>
<p class="meta">Ask the agent that made it to publish it. If it does not need publishing, run <strong>changehop accept</strong> in your terminal.</p>
</section>`
        : w.note
          ? html`<p class="meta">${w.note}</p>`
          : "",
  )}`;
}

/** Changes marked approved whose approval does not hold under the passphrase. */
export function untrustedSection(list: Untrusted[]): Html {
  if (!list.length) return html``;
  return html`<section class="unpublished" aria-label="Approvals that do not hold">
<h2 class="label risk-word">Approvals that do not hold</h2>
<ul class="reqlist">${list.map((u) => html`<li class="req"><p>${
    u.reason === "its approval is not signed with your passphrase"
      ? `${u.id} is marked approved, but the approval is not signed with your passphrase, so no agent gets it.`
      : `${u.id} was changed after you approved it, so the approval no longer holds and no agent gets it.`
  }</p></li>`)}</ul>
<p class="meta">If you did not do this, something wrote to changehop's database directly. To send one anyway, review it and run <strong>changehop approve ${list[0]!.id}</strong> in your terminal.</p>
</section>`;
}

export function waitingBody(items: Declaration[], ctx: PageContext, open: Requirement[], unpublished: WorktreeUnpublished[] = [], waitingFor: NotPickedUp[] = [], untrusted: Untrusted[] = [], work: AgentWork[] = []): Html {
  const extra = html`${untrustedSection(untrusted)}${waitingFlagsSection(work, ctx.names)}${unpublishedSection(unpublished)}${notPickedUpSection(waitingFor, ctx)}`;
  if (items.length === 0) {
    return html`${extra}<h1>Nothing is waiting for you</h1>
<div class="empty">
  <p>When an agent publishes an API change, it appears here as a declaration: what changed, why, and what could break, in plain English. You approve it before any other agent sees it.</p>
  <p>This page checks again every ${String(REFRESH_SECONDS)} seconds. Decisions you already made are in <a href="/history">History</a>.</p>
</div>`;
  }
  const breaking = items.filter((d) => d.breaking).length;
  return html`${extra}<div class="heading"><h1>${plural(items.length, "change")} waiting for your stamp${breaking ? html`, <span class="risk-word">${breaking} breaking</span>` : ""}</h1>
${items.length > 1 ? html`<p class="jump">Oldest first: ${items.map((d, i) => html`${i ? ", " : ""}<a href="#${d.change.id}">${d.change.id}</a>`)}</p>` : ""}</div>
${items.map((d) => declaration(d, ctx, open, `/waiting#${d.change.id}`))}`;
}

export function changeBody(d: Declaration, ctx: PageContext, open: Requirement[]): Html {
  return html`<p class="crumb"><a href="${d.change.status === "pending" ? "/waiting" : "/history"}">${d.change.status === "pending" ? "Waiting" : "History"}</a></p>
<h1 class="vh">Change ${d.change.id}</h1>
${declaration(d, ctx, open, `/c/${d.change.id}`)}`;
}

const FILTERS: Array<[HistoryFilter, string]> = [
  ["all", "All"],
  ["waiting", "Waiting"],
  ["cleared", "Cleared"],
  ["refused", "Refused"],
  ["other", "Merged, replaced or dropped"],
];

export function historyBody(rows: HistoryRow[], filter: HistoryFilter, ctx: PageContext): Html {
  return html`<p class="crumb"><a href="/timeline">Timeline</a></p>
<h1>History</h1>
<p class="lede">Every change an agent published, and what was decided.</p>
<nav class="filters" aria-label="Show">${FILTERS.map(
    ([key, label]) => html`<a href="/history${key === "all" ? "" : `?show=${key}`}"${key === filter ? raw(' aria-current="page"') : ""}>${label}</a>`,
  )}</nav>
${
  rows.length
    ? html`<table class="ledger">
  <thead><tr><th scope="col">Change</th><th scope="col">Decision</th><th scope="col">What changed</th><th scope="col">For requirement</th><th scope="col">From</th><th scope="col">Published</th></tr></thead>
  <tbody>${rows.map(
    (r) => html`<tr>
    <th scope="row">${code(r.change.id)}</th>
    <td>${statusText(r.change)}</td>
    <td>${r.breaking ? html`<strong class="risk-word">Breaking.</strong> ` : ""}${r.change.warnings.some(isLaneWarning) ? html`<strong class="risk-word">Outside its lane.</strong> ` : ""}${r.change.summary}</td>
    <td>${r.requirements.length ? r.requirements.map((q, i) => html`${i ? "; " : ""}<span class="rid">${q.id}</span> ${q.title}`) : html`<span class="none">none</span>`}</td>
    <td>${ctx.names(r.change.fromAgent)}</td>
    <td>${when(r.change.createdAt, ctx.now)}</td>
  </tr>`,
  )}</tbody>
</table>`
    : html`<p class="empty">No changes match. ${filter === "all" ? "When an agent publishes one, it is listed here." : html`<a href="/history">Show all</a>.`}</p>`
}`;
}

/** The Agents page's lanes section: who owns which folders, and uncommitted edits there. */
export interface LanesInfo {
  loaded: LoadedLanes;
  edits: WorktreeEdits[];
}

function lanesSection(info: LanesInfo, ctx: PageContext): Html {
  const { loaded } = info;
  if (!loaded.config) {
    return html`<section class="lanes" aria-labelledby="h-lanes">
  <h2 id="h-lanes">Lanes</h2>
  ${
    loaded.error
      ? html`<p class="risk"><strong>Lanes are not checked.</strong> ${loaded.error.split("\n")[0]} Run <strong>changehop lanes</strong> for an example.</p>`
      : html`<p class="meta">No lanes are set, so changehop does not warn when an agent edits another agent's folders. Run <strong>changehop lanes</strong> to see how to set them.</p>`
  }
</section>`;
  }
  const owners = new Map<string, string[]>();
  for (const l of loaded.config.lanes) owners.set(l.agent, [...(owners.get(l.agent) ?? []), `${l.folder}/`]);
  return html`<section class="lanes" aria-labelledby="h-lanes">
  <h2 id="h-lanes">Lanes</h2>
  <ul class="plain">${[...owners].sort((a, b) => ctx.names(a[0]).localeCompare(ctx.names(b[0]))).map(([agent, folders]) => html`<li><strong>${ctx.names(agent)}:</strong> ${folders.sort().join(", ")}</li>`)}<li class="meta">Everything else is shared. Lanes only warn; nothing is blocked.</li></ul>
  ${info.edits
    .filter((w) => w.byLane.some((g) => g.lane))
    .map(
      (w) => html`<p class="check"><strong>Uncommitted edits on ${w.branch}:</strong> ${w.byLane
        .filter((g) => g.lane)
        .map((g, i) => html`${i ? "; " : ""}${plural(g.files.length, "file")} in ${g.lane!.folder}/ (${ctx.names(g.lane!.agent)})`)}.</p>
  <ul class="plain check-list">${w.warnings.map((x) => html`<li class="risk"><strong>Another agent's folder:</strong> ${x}</li>`)}<li>${w.authorNote}</li></ul>`,
    )}
</section>`;
}

/** Skills an agent loads from this checkout, and the ones it said it used in changes. */
export interface AgentSkillsInfo {
  onDisk: Map<string, Array<{ name: string; folder: string; installed: unknown }>>;
  used: Map<string, Array<{ skill: string; changes: string[] }>>;
  /** Set when the skill folders could not be read. */
  error?: string;
}

function agentSkills(id: string, info: AgentSkillsInfo | undefined): Html {
  if (!info) return html``;
  if (info.error) return html`<p class="meta skills-line"><strong>Skills:</strong> changehop could not read the skill folders (${info.error}), so this does not show them.</p>`;
  const have = info.onDisk.get(id) ?? [];
  const used = info.used.get(id) ?? [];
  return html`<p class="meta skills-line"><strong>Skills:</strong> ${have.length ? have.map((k, i) => html`${i ? ", " : ""}${k.name}`) : "none in this checkout"}${
    used.length ? html`. <strong>Used in changes:</strong> ${used.map((u, i) => html`${i ? "; " : ""}${u.skill} (${u.changes.join(", ")})`)}` : ""
  }.</p>`;
}

/** What each agent is doing now, what is unfinished and what is blocked: the same as `changehop status`. */
function statusSection(list: AgentStatus[]): Html {
  const lines = (items: string[], none: string) => (items.length ? html`<ul class="plain">${items.map((i) => html`<li>${i}</li>`)}</ul>` : html`<span class="none">${none}</span>`);
  return html`${list.map(
    (a) => html`<section class="agent-log">
  <h2>${a.name}</h2>
  <dl class="status">
    <dt>Now</dt><dd>${a.now}</dd>
    <dt>Unfinished</dt><dd>${lines(a.unfinished, "Nothing changehop knows of")}</dd>
    <dt>Blocked</dt><dd>${lines(a.blocked, "Nothing")}</dd>
    <dt>Gets changes</dt><dd>${a.gets}</dd>
  </dl>
</section>`,
  )}`;
}

export function agentsBody(activity: AgentActivity[], reqOf: (id: string) => Requirement[], ctx: PageContext, lanes?: LanesInfo, skills?: AgentSkillsInfo, waitingFor: NotPickedUp[] = [], status: AgentStatus[] = []): Html {
  return html`${status.length ? html`<h1>What each agent is doing</h1>${statusSection(status)}` : ""}
${notPickedUpSection(waitingFor, ctx)}
${lanes ? lanesSection(lanes, ctx) : ""}
${status.length ? html`<h2 class="label">What each agent did</h2>` : html`<h1>What each agent did</h1>`}
${
  activity.length
    ? activity.map(
        (a) => html`<section class="agent-log">
  <h2>${a.agent.displayName}</h2>
  <p class="meta">${a.agent.lastSeenAt ? html`Last talked to changehop ${when(a.agent.lastSeenAt, ctx.now)}` : "Has not talked to changehop yet"}</p>
  ${agentSkills(a.agent.id, skills)}
  ${
    a.events.length
      ? html`<ol class="events long">${a.events.map((e) => {
          const reqs = e.ids.flatMap((id) => reqOf(id));
          return html`<li>${eventItem(e, ctx)}${reqs.length ? html`<span class="for">for ${reqs.map((r, i) => html`${i ? "; " : ""}<span class="rid">${r.id}</span> ${r.title}`)}</span>` : ""}</li>`;
        })}</ol>`
      : html`<p class="none">Nothing yet.</p>`
  }
</section>`,
      )
    : html`<p class="empty">No agents are registered. Run <strong>changehop init</strong> in the repository.</p>`
}`;
}

/** A file path: plain text, not a link. */
function filePath(path: string): Html {
  return html`<span class="path">${path}</span>`;
}

/** The Waiting page's short list of work nobody asked for, linking to the Asked page. */
export function waitingFlagsSection(view: AgentWork[], names: Names): Html {
  const flags = view.flatMap((a) => a.flags.filter((f) => f.kind !== "no-work"));
  void names;
  if (!flags.length) return html``;
  return html`<section class="unpublished" aria-label="Work nobody asked for">
<h2 class="label risk-word">Work nobody asked for</h2>
<ul class="reqlist">${flags.map((f) => html`<li class="req"><p>${f.text}</p></li>`)}</ul>
<p class="meta">Compared with what you asked each agent. <a href="/asked">See each request, what the agent says it did, and what git confirms</a>.</p>
</section>`;
}

function itemFiles(files: ItemFile[]): Html {
  return html`${files.map((f, i) => html`${i ? ", " : ""}${filePath(f.path)}${f.confirmed === false ? html` <span class="risk-word">(git shows no change)</span>` : ""}`)}`;
}

function gitConfirms(q: RequestView): Html {
  if (q.gitChanged === null) return html`changehop could not compare this request with git.`;
  if (!q.gitChanged.length) return html`no file changed after it.`;
  if (q.shared) {
    return html`${q.attributed.length ? html`${q.attributed.map((f, i) => html`${i ? ", " : ""}${filePath(f)}`)}` : "no file"} changed after it through this agent's edits. Several agents work in this checkout, so only edits its hooks saw count as its own.`;
  }
  return html`${q.gitChanged.map((f, i) => html`${i ? ", " : ""}${filePath(f)}`)} changed after it (by this agent, or by you).`;
}

/** The Asked page: per agent, each request, what the agent says it did, and what git confirms, apart. */
export function requestsBody(view: AgentWork[], ctx: Pick<PageContext, "names" | "csrf">, unattributed: Map<string, string[]> = new Map(), agentIds: string[] = view.map((a) => a.agentId)): Html {
  const shown = view.filter((a) => a.requests.length || a.unasked.length);
  const form = html`<form method="post" action="/asked" class="record">
  ${csrfField(ctx as PageContext)}
  <h2 class="label">Record what you asked</h2>
  <label for="ask-agent">Agent</label>
  <select id="ask-agent" name="agent">${agentIds.map((id) => html`<option value="${id}">${ctx.names(id)}</option>`)}</select>
  <label for="ask-text">What you asked it</label>
  <textarea id="ask-text" name="text" rows="2" maxlength="4000" required placeholder="For example: add a nickname field to users"></textarea>
  <p class="buttons"><button type="submit" class="primary">Record request</button></p>
</form>`;
  const agentBlock = (a: AgentWork) => html`<section class="agent-work">
<h2>${a.name}</h2>
${a.flags.length ? html`<div class="unpublished"><h3 class="label risk-word">Needs your attention</h3><ul class="reqlist">${a.flags.map((f) => html`<li class="req"><p>${f.text}</p></li>`)}</ul></div>` : ""}
${a.requests.slice(0, 20).map(
  (q) => html`<article class="req asked">
  <h3><span class="rid">${q.id}</span> “${q.text}”</h3>
  <p class="meta">${time(q.createdAt)} · ${q.source === "hook" ? "captured from your prompt" : "typed by you"}${q.redacted ? " · something that looked like a secret was removed" : ""}</p>
  <h4 class="label">${a.name} says</h4>
  ${q.items.length ? html`<ul>${q.items.map((it) => html`<li>${it.did}${it.files.length ? html` <span class="meta">(${itemFiles(it.files)})</span>` : ""}</li>`)}</ul>` : html`<p class="none">Nothing reported for it yet.</p>`}
  <h4 class="label">Git confirms</h4>
  <p>${gitConfirms(q)}</p>
</article>`,
)}
</section>`;
  return html`<p class="crumb"><a href="/sessions">Sessions</a></p>
<h1>What you asked, and what was done</h1>
<p class="lede">Each request you gave an agent, what the agent says it did, and, apart from that, what git shows changed. Work that matches no request is marked.</p>
${shown.length ? shown.map(agentBlock) : html`<p class="none">No requests recorded yet. Turn on capture with <strong>changehop capture on</strong> in your terminal, or record one below.</p>`}
${[...unattributed].filter(([, f]) => f.length).map(([w, files]) => html`<p class="meta">Changed in ${w}, and changehop cannot tell by whom (several agents work there, and no edit hook saw these): ${files.map((f, i) => html`${i ? ", " : ""}${filePath(f)}`)}</p>`)}
${form}`;
}

export function requirementsBody(reqs: Array<Requirement & { linked: Change[] }>, ctx: PageContext): Html {
  const openReqs = reqs.filter((r) => !r.doneAt);
  const done = reqs.filter((r) => r.doneAt);
  const item = (r: Requirement & { linked: Change[] }) => html`<li class="req">
    <h3><span class="rid">${r.id}</span> ${r.title}</h3>
    ${r.details ? html`<p>${r.details}</p>` : ""}
    <p class="linked">${r.linked.length ? html`Changes: ${r.linked.map((c, i) => html`${i ? "; " : ""}${code(c.id)} ${statusText(c)}`)}` : html`<span class="none">No changes linked yet. Link one from its page.</span>`}</p>
    <form method="post" action="/requirements/${r.id}/done" class="inline">${csrfField(ctx)}<input type="hidden" name="done" value="${r.doneAt ? "no" : "yes"}">
      <button type="submit" class="small">${r.doneAt ? "Reopen" : "Mark met"}<span class="vh"> ${r.id}</span></button></form>
  </li>`;
  return html`<h1>Requirements</h1>
<p class="lede">What you asked the agents for. Link each change to the requirement it was meant to meet, and read the change next to it. Agents never see these.</p>
<form method="post" action="/requirements" class="record">
  ${csrfField(ctx)}
  <h2 class="label">Record a requirement</h2>
  <label for="req-title">What you asked for</label>
  <input id="req-title" name="title" maxlength="200" required placeholder="For example: profile page shows each user's avatar">
  <label for="req-details">Details (optional)</label>
  <textarea id="req-details" name="details" rows="3" maxlength="2000"></textarea>
  <p class="buttons"><button type="submit" class="primary">Record requirement</button></p>
</form>
<h2 class="label">Open</h2>
${openReqs.length ? html`<ul class="reqlist">${openReqs.map(item)}</ul>` : html`<p class="none">None open.</p>`}
${done.length ? html`<h2 class="label">Met</h2><ul class="reqlist">${done.map(item)}</ul>` : ""}`;
}

export function errorPage(status: number, title: string, next: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · changehop</title><link rel="icon" type="image/svg+xml" href="/assets/logo.svg"><link rel="stylesheet" href="/assets/style.css"></head><body><header class="bar"><span class="brand"><img src="/assets/logo.svg" width="28" height="28" alt="">changehop</span></header><div class="layout single"><main id="main"><h1>${esc(title)}</h1><div class="empty"><p>${esc(next)}</p></div><p class="meta">HTTP ${status}</p></main></div></body></html>`;
}

export function checkBody(report: ContractReport | null, error: string | null, unpublished: WorktreeUnpublished[] = []): Html {
  if (!report) {
    return html`<h1>Contract check</h1>${unpublishedSection(unpublished)}<div class="empty"><p>${error ?? "The check did not run."}</p></div>`;
  }
  const r = report;
  return html`<h1>Contract check</h1>${unpublishedSection(unpublished)}
<p class="lede">Do the frontend's API calls match the backend? changehop compared ${r.calls === 1 ? "1 call" : `${r.calls} calls`} in ${r.frontendFiles.length === 1 ? "1 frontend file" : `${r.frontendFiles.length} frontend files`} with ${r.routes === 1 ? "1 backend route" : `${r.routes} backend routes`}, using the shapes read from the backend code and the ones you approved. Field names were checked for ${r.callsWithShapes} of the calls. It runs again each time you open this page.</p>${r.byLanes ? `\n<p class="muted">${esc(lanesLine(r.byLanes))}</p>` : ""}
${
  r.problems.length
    ? html`<h2 class="label">${r.problems.length === 1 ? "1 problem" : `${r.problems.length} problems`}</h2>
<ul class="findings">${r.problems.map(
        (f) => html`<li class="finding">
  <p><strong>${f.file}, line ${f.line}</strong> ${f.message}</p>
  <details class="show-code"><summary>Show code<span class="vh"> for ${f.file} line ${f.line}</span></summary><div class="code-body"><pre>${f.code}</pre></div></details>
</li>`,
      )}</ul>`
    : r.calls === 0
      ? html`<p class="flash error" role="status">Nothing was checked: there were no API calls to compare (below).</p>`
      : html`<p class="flash ok" role="status">No problems found${r.notChecked.length ? ", but not everything could be verified (below)." : `. All ${r.calls === 1 ? "1 call was" : `${r.calls} calls were`} verified.`}</p>`
}
${r.notChecked.length ? html`<h2 class="label">Could not verify</h2><ul class="reqlist notchecked">${r.notChecked.map((n) => html`<li class="req"><p>${n.reason}</p></li>`)}</ul>` : ""}
<p class="meta">${LIMITS_NOTE} The same check runs in your terminal with <strong>changehop check</strong>.</p>`;
}

/** The live strip: a tiny page inside an iframe, refreshing itself, so the page around it keeps what the person typed. */
export function livePage(news: string | null, checkedAt: string, back: string): string {
  const body = news
    ? html`<p class="live-news"><strong>New since this page loaded:</strong> ${news} <a href="${back}" target="_top">Reload</a></p>`
    : html`<p class="live-quiet">Up to date (checked ${checkedAt})</p>`;
  return toString(html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="${String(REFRESH_SECONDS)}">
<title>Live updates · changehop</title>
<link rel="icon" type="image/svg+xml" href="/assets/logo.svg"><link rel="stylesheet" href="/assets/style.css">
</head>
<body class="live-body">${body}</body>
</html>
`);
}

