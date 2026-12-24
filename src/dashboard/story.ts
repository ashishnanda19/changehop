/**
 * Phase 11's pages: Home (what needs you, what happened since you last
 * looked), Sessions (what each agent did, always in the same rows) and the
 * Timeline. For someone who does not read the code: counts in words, file
 * names behind a closed disclosure, and what an agent says never mixed with
 * what git shows.
 */
import type { BriefKind, BriefSize } from "../core/briefs.js";
import type { FileStat } from "../core/memory.js";
import type { Need } from "../core/needs.js";
import type { Story, StoryItem } from "../core/story.js";
import type { TimelineEvent, TimelineKind } from "../core/timeline.js";
import { sizeText } from "../core/words.js";
import { html, raw, type Html } from "./html.js";
import { code, csrfField, plural, time, when, type PageContext } from "./render.js";

export const HOME_STORIES = 5;
const HOME_EVENTS = 12;
export const SESSIONS_PER_PAGE = 20;
export const EVENTS_PER_PAGE = 50;
const ASKED_SHOWN = 5;
const TEXT_SHOWN = 300;

const cut = (text: string) => (text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN - 1)}…` : text);

/** Text with the change ids it is about as links. */
function linked(text: string, ids: string[]): Html {
  return html`${text.split(/\b(c\d+)\b/).map((part) => (ids.includes(part) ? code(part) : part))}`;
}

// ---------------------------------------------------------------- one session

function changedLines(files: FileStat[], more: number): string {
  if (!files.length) return "No file changed";
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed ?? 0), 0);
  const parts = [added ? `${plural(added, "line")} added` : "", removed ? `${plural(removed, "line")} removed` : ""].filter(Boolean);
  // Line counts cover the listed files only.
  return `${plural(files.length + more, "file")} changed${parts.length && !more ? ` (${parts.join(", ")})` : ""}`;
}

function list(items: Html[], none: string): Html {
  return items.length ? html`<ul class="plain">${items.map((i) => html`<li>${i}</li>`)}</ul>` : html`<span class="none">${none}</span>`;
}

const names = (paths: string[]) => html`<ul class="plain files">${paths.map((p) => html`<li><span class="path">${p}</span></li>`)}</ul>`;

function gitSays(s: Story): Html {
  const files = s.files ?? [];
  const facts: Html[] = [];
  if (s.files) facts.push(html`${changedLines(files, s.moreFiles)}${s.commits.length ? `, ${plural(s.commits.length, "commit")}` : ""}.`);
  else if (s.commits.length) facts.push(html`${plural(s.commits.length, "commit")}.`);
  if (s.filesNote) facts.push(html`${s.filesNote}`);
  if (s.notChanged.length) facts.push(html`<span class="risk-word">It says it changed ${plural(s.notChanged.length, "file")} where git shows no change.</span>`);
  if (s.notMentioned.length) facts.push(html`Its report does not mention ${s.notMentioned.length} of the changed files.`);
  if (s.unsure.length) facts.push(html`${s.unsure.length} more changed while another agent worked in the same folder. changehop cannot tell who changed ${s.unsure.length === 1 ? "it" : "them"}.`);
  if (s.checks) facts.push(html`${s.checks}`);
  const detail = files.length || s.commits.length || s.notChanged.length || s.unsure.length;
  return html`${list(facts, "changehop cannot tell.")}${
    detail
      ? html`<details class="more-files"><summary>Show files<span class="vh"> of ${s.title}</span></summary>
      ${files.length ? html`<ul class="plain files">${files.map((f) => html`<li><span class="path">${f.path}</span>${f.added === null ? "" : ` +${f.added} −${f.removed ?? 0}`}${s.notMentioned.includes(f.path) ? " (not in its report)" : ""}</li>`)}</ul>` : ""}
      ${s.moreFiles ? html`<p>and ${s.moreFiles} more.</p>` : ""}
      ${s.notChanged.length ? html`<p>It says it changed these, and git shows no change:</p>${names(s.notChanged)}` : ""}
      ${s.unsure.length ? html`<p>Changed, and changehop cannot tell by whom:</p>${names(s.unsure)}` : ""}
      ${s.commits.length ? html`<p>Commits:</p><ul class="plain files">${s.commits.map((c) => html`<li>${c}</li>`)}</ul>` : ""}
      </details>`
      : ""
  }`;
}

function saysItDid(s: Story): Html {
  const items = [
    ...s.says.map((i: StoryItem) => html`${i.did}`),
    ...s.published.map((p) => html`Published ${code(p.id)}: ${p.summary}`),
    ...(s.lastMessage ? [html`It reported nothing. Its last message: “${cut(s.lastMessage)}”`] : []),
  ];
  return list(items, s.saysNote ?? "It has not said yet.");
}

function notAsked(s: Story): Html {
  if (s.unasked.length) return html`<ul class="plain">${s.unasked.map((i) => html`<li class="risk-word">${i.did}</li>`)}</ul>`;
  if (s.kind === "run") return html`<span class="none">changehop does not check this for a run it started. Look at its branch.</span>`;
  if (!s.asked.length) return html`<span class="none">changehop cannot tell, because it has no request to compare with.</span>`;
  if (!s.says.some((i) => i.from === "report")) return html`<span class="none">changehop cannot tell, because it reported no work.</span>`;
  return html`<span class="none">It reported nothing beyond what you asked.</span>`;
}

const BRIEF_WHEN: Record<BriefKind, string> = {
  session: "when it started",
  updates: "with approved changes",
  project: "when it asked for the project brief",
  handoff: "with your handoff",
  run: "to do this run",
};

function briefs(given: BriefSize[]): Html {
  const byKind = new Map<BriefKind, BriefSize[]>();
  for (const b of given) byKind.set(b.kind, [...(byKind.get(b.kind) ?? []), b]);
  return list(
    [...byKind].map(([kind, all]) => {
      const total = all.reduce((n, b) => n + b.chars, 0);
      return html`${sizeText(total)}, ${BRIEF_WHEN[kind]}${all.length > 1 ? ` (${all.length} times, added together)` : ""}`;
    }),
    "changehop recorded none.",
  );
}

export function storyBlock(s: Story, ctx: PageContext, level: 2 | 3): Html {
  const title = html`<span class="who">${s.name}:</span> ${s.title}`;
  const more = s.asked.length - ASKED_SHOWN;
  return html`<article class="agent-log story" id="${s.key}" aria-labelledby="h-${s.key}">
  ${level === 2 ? html`<h2 id="h-${s.key}">${title}</h2>` : html`<h3 id="h-${s.key}">${title}</h3>`}
  <p class="meta">${when(s.lastAt, ctx.now)} · ${s.stopped ? html`<strong class="risk-word">${s.state}</strong>` : s.state}</p>
  <dl class="status">
    <dt>You asked</dt><dd>${s.asked.length ? list([...s.asked.slice(0, ASKED_SHOWN).map((q) => html`“${cut(q.text)}”`), ...(more > 0 ? [html`and ${more} more, on <a href="/asked">Asked</a>`] : [])], "") : html`<span class="none">${s.askedNote}</span>`}</dd>
    <dt>It says it did</dt><dd>${saysItDid(s)}</dd>
    <dt>Git confirms</dt><dd>${gitSays(s)}</dd>
    <dt>You did not ask for</dt><dd>${notAsked(s)}</dd>
    <dt>Unfinished</dt><dd>${list(s.unfinished.map((u) => html`${linked(u, s.published.map((p) => p.id))}`), "Nothing changehop knows of.")}</dd>
    <dt>Brief it got</dt><dd>${briefs(s.given)}</dd>
  </dl>
</article>`;
}

// ---------------------------------------------------------------- Home

const NEED_LINK: Record<Need["kind"], [href: string, label: string] | null> = {
  approval: ["/waiting", "See it on Waiting"],
  contradiction: ["/waiting", "Read them and choose"],
  change: ["/waiting", "Read it and decide"],
  run: ["/sessions", "See what it did"],
  cut: ["/sessions", "See what it did"],
  question: ["/sessions", "See the session"],
  "not-applied": ["/agents", "See the agents"],
  unpublished: ["/waiting", "See what changed"],
  hook: null,
};

function needItem(n: Need): Html {
  const link = NEED_LINK[n.kind];
  const anchor = (n.kind === "change" || n.kind === "contradiction") && n.ids[0] ? `#${n.ids[0]}` : "";
  return html`<li class="req"><p>${linked(n.text, n.ids)}${n.more ? html` <span class="meta">${n.more}</span>` : ""}${link ? html` <a href="${link[0]}${anchor}">${link[1]}<span class="vh">${n.ids.length ? `: ${n.ids.join(", ")}` : ""}</span></a>` : ""}</p></li>`;
}

function eventItem(e: TimelineEvent, at: Html): Html {
  return html`<li>${at} ${linked(e.text, e.changes)}${e.why ? html` <span class="for">Why: ${cut(e.why)}</span>` : ""}${
    e.brief ? html`<details class="more-files"><summary>Show brief (${sizeText(e.brief.length)})</summary><pre>${e.brief}</pre></details>` : ""
  }</li>`;
}

export interface HomeData {
  needs: Need[];
  /** One more than shown when there are more. */
  stories: Story[];
  events: TimelineEvent[];
  looked: string | null;
  /** When this page was made: what the button marks as seen. */
  at: string;
}

export function homeBody(d: HomeData, ctx: PageContext): Html {
  const shown = d.stories.slice(0, HOME_STORIES);
  const moreStories = d.stories.length > shown.length;
  // What a session above already says is not said twice.
  const told = new Set(shown.flatMap((s) => s.published.map((p) => p.id)));
  const events = d.events.filter((e) => !(e.published && e.changes.every((id) => told.has(id))));
  const nothing = !shown.length && !events.length;
  const since = d.looked ? html`You last pressed “I have seen this” ${when(d.looked, ctx.now)}.` : html`You have not marked anything as seen yet, so this is the last 7 days.`;
  return html`<h1>What needs you</h1>
${d.needs.length ? html`<ul class="reqlist">${d.needs.map(needItem)}</ul>` : html`<p class="empty">Nothing needs you now.</p>`}
<section class="since" aria-labelledby="h-since">
<h2 class="label" id="h-since">Since you last looked</h2>
<p class="lede">${since}</p>
${
  nothing
    ? html`<p class="empty">${d.looked ? "Nothing new since you last looked." : "Nothing has happened yet. When you work with an agent here, what it did appears on this page."} Everything earlier is on <a href="/sessions">Sessions</a> and <a href="/timeline">Timeline</a>.</p>`
    : html`${shown.map((s) => storyBlock(s, ctx, 3))}
${moreStories ? html`<p>There are more sessions. <a href="/sessions">See them all</a>.</p>` : ""}
${events.length ? html`<h3 class="label">Changes, decisions and handoffs</h3><ol class="events long">${events.slice(0, HOME_EVENTS).map((e) => eventItem(e, html`<span class="ago">${when(e.at, ctx.now)}:</span>`))}</ol>` : ""}
${events.length > HOME_EVENTS ? html`<p>and ${events.length - HOME_EVENTS} more on the <a href="/timeline">Timeline</a>.</p>` : ""}
<form method="post" action="/seen" class="seen">${csrfField(ctx)}<input type="hidden" name="at" value="${d.at}">
<p class="buttons"><button type="submit" class="primary">I have seen this</button></p>
<p class="meta">Marks everything up to now as seen${moreStories || events.length > HOME_EVENTS ? ", also what this page has no room for" : ""}. What needs you stays until you act on it.</p></form>`
}
</section>`;
}

// ---------------------------------------------------------------- Sessions

function address(path: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return q ? `${path}?${q}` : path;
}

function pager(path: string, params: Record<string, string | undefined>, page: number, more: boolean): Html {
  if (!page && !more) return html``;
  const to = (n: number) => address(path, { ...params, page: n > 0 ? String(n + 1) : undefined });
  return html`<nav class="filters" aria-label="Pages">${page ? html`<a href="${to(page - 1)}">Newer</a>` : ""}${more ? html`<a href="${to(page + 1)}">Older</a>` : ""}</nav>`;
}

export function sessionsBody(all: Story[], f: { agent: string | undefined; page: number; agentIds: string[] }, ctx: PageContext): Html {
  const shown = all.slice(0, SESSIONS_PER_PAGE);
  const filter = (id: string | undefined, label: string) => html`<a href="${address("/sessions", { agent: id })}"${f.agent === id ? raw(' aria-current="page"') : ""}>${label}</a>`;
  return html`<h1>What each agent did</h1>
<p class="lede">One entry per session, newest first. What the agent says and what git shows are kept apart. Each request on its own, and the form to record one, are on <a href="/asked">Asked</a>.</p>
<nav class="filters" aria-label="Agent">${filter(undefined, "All agents")}${f.agentIds.map((id) => filter(id, ctx.names(id)))}</nav>
${
  shown.length
    ? shown.map((s) => storyBlock(s, ctx, 2))
    : html`<p class="empty">No sessions${f.agent ? ` of ${ctx.names(f.agent)}` : ""}${f.page ? " this far back" : " yet"}. changehop learns about a session from its hooks, when an agent works in this project.</p>`
}
${pager("/sessions", { agent: f.agent }, f.page, all.length > shown.length)}
<p class="meta">The size of a brief is counted in characters; tokens are an estimate. Whether briefs save tokens or time has not been measured, so changehop does not say they do.</p>`;
}

// ---------------------------------------------------------------- Timeline

const KINDS: Array<[TimelineKind | undefined, string]> = [
  [undefined, "Everything"],
  ["change", "Changes"],
  ["decision", "Decisions"],
  ["handoff", "Handoffs"],
];

export interface TimelineView {
  query: string;
  kind: TimelineKind | undefined;
  agent: string | undefined;
  page: number;
  agentIds: string[];
}

export function timelineBody(found: { events: TimelineEvent[]; total: number }, f: TimelineView, ctx: PageContext): Html {
  const days = new Map<string, TimelineEvent[]>();
  for (const e of found.events) {
    const day = time(e.at).slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  const today = time(new Date(ctx.now).toISOString()).slice(0, 10);
  const yesterday = time(new Date(ctx.now - 86_400_000).toISOString()).slice(0, 10);
  const filtered = Boolean(f.query || f.kind || f.agent);
  const option = (value: string | undefined, label: string, current: string | undefined) => html`<option value="${value ?? ""}"${value === current ? raw(" selected") : ""}>${label}</option>`;
  return html`<h1>Timeline</h1>
<p class="lede">Every change, decision and handoff, newest first. The changes alone, as a table, are in <a href="/history">History</a>.</p>
<form method="get" action="/timeline" class="search" role="search">
  <p class="wide"><label for="tl-q">Search</label><input id="tl-q" type="search" name="q" value="${f.query}" maxlength="200" placeholder="For example: fullName, or c12"></p>
  <p><label for="tl-kind">Show</label><select id="tl-kind" name="kind">${KINDS.map(([k, label]) => option(k, label, f.kind))}</select></p>
  <p><label for="tl-agent">Agent</label><select id="tl-agent" name="agent">${option(undefined, "All agents", f.agent)}${f.agentIds.map((id) => option(id, ctx.names(id), f.agent))}</select></p>
  <p><button type="submit">Search</button></p>
</form>
${filtered ? html`<p class="meta" role="status">${plural(found.total, "result")}. <a href="/timeline">Show everything</a></p>` : ""}
${
  found.events.length
    ? [...days].map(
        ([day, events]) => html`<section class="day"><h2 class="label">${day === today ? "Today" : day === yesterday ? "Yesterday" : day}</h2>
<ol class="events long">${events.map((e) => eventItem(e, html`<time class="ago" datetime="${e.at}">${time(e.at).slice(11)}</time>`))}</ol></section>`,
      )
    : html`<p class="empty">${filtered ? "Nothing matches. Every word you type must appear in the same entry." : "Nothing yet. Changes, decisions and handoffs appear here as they happen."}</p>`
}
${pager("/timeline", { q: f.query, kind: f.kind, agent: f.agent }, f.page, (f.page + 1) * EVENTS_PER_PAGE < found.total)}`;
}
