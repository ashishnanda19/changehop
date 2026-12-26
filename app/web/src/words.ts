/** The few sentences the page puts together itself. The rest is the core's text. */
import type { Card, Need, Summary } from "./types.js";

export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The product's own name keeps its small letter. */
export const capital = (text: string) => (text.startsWith("changehop") ? text : text.charAt(0).toUpperCase() + text.slice(1));

export function ago(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return `${count(minutes, "minute", "minutes")} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${count(hours, "hour", "hours")} ago` : `${count(Math.floor(hours / 24), "day", "days")} ago`;
}

export interface Loose {
  text: string;
  more: string | null;
  /** It went wrong, or it holds somebody up. */
  tone: "wrong" | "held" | "open";
}

const WRONG = ["run", "approval", "hook"];

/** What needs a look besides the waiting changes, as the Mac app's Home lists it. */
export function loose(s: Summary): Loose[] {
  const waiting = new Set(s.changes.map((c) => c.id));
  const needs = s.needs.filter((n: Need) => [...WRONG, "unpublished"].includes(n.kind)).map((n): Loose => ({ text: n.text, more: n.more, tone: WRONG.includes(n.kind) ? "wrong" : "held" }));
  const blocked = s.agents.flatMap((a) =>
    a.blocked
      .filter((line) => {
        // Waiting changes and runs are listed already.
        const first = line.split(/[ :]/)[0]!;
        return !waiting.has(first) && !/^r\d+$/.test(first);
      })
      .map((line): Loose => ({ text: `${a.name}: ${line}`, more: null, tone: "held" })),
  );
  const unfinished = s.agents.flatMap((a) => a.unfinished.map((line): Loose => ({ text: `${a.name}: ${line}`, more: null, tone: "open" })));
  return [...needs, ...blocked, ...unfinished];
}

export function headline(s: Summary): string {
  if (s.waiting) return count(s.waiting, "change is waiting", "changes are waiting");
  return loose(s).length ? "Nothing to approve" : "All clear";
}

export function subline(s: Summary): string {
  if (s.waiting) return `No other agent gets ${s.waiting === 1 ? "it" : "them"} before your yes.`;
  if (s.mode === "automatic") return "Automatic mode: changehop approves ordinary changes and asks you about the risky ones.";
  return "When an agent publishes a change, it stops here first.";
}

/** Cut at a word, for a place with little room. */
export function short(text: string, most: number): string {
  if (text.length <= most) return text;
  const cut = text.slice(0, most - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > most / 2 ? cut.lastIndexOf(" ") : most - 1).replace(/[,;: ]+$/, "")}…`;
}

/** Changes that belong together are sent as one, "c1+c3". The newest one has all of it. */
export const newest = (id: string) => id.split("+").at(-1)!;

export function rowLine(c: Card, now = Date.now()): string {
  return capital([c.contradicts?.length ? `contradicts ${c.contradicts.join(", ")}` : null, c.breaking ? "breaking" : null, `from ${c.from.name}`, c.about, ago(c.createdAt, now)].filter(Boolean).join(", "));
}

/** A circle waits, a square was sent. An approval that does not hold still waits. */
export function statusLine(c: { status: string; approvalProblem?: string | null }): "waiting" | "sent" | "closed" {
  if (c.status === "pending" || c.approvalProblem) return "waiting";
  return c.status === "approved" ? "sent" : "closed";
}
