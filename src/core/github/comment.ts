/**
 * What a comment says. Everything that comes from the code, and that can be
 * anybody's, is made harmless: it can mention nobody, link nowhere and add no
 * HTML.
 */
import type { FitFinding, FitReport } from "../fit/fit.js";
import { CHANGEHOP_VERSION } from "../version.js";
import { andList } from "../words.js";
import { MARK } from "./api.js";

export interface About {
  report: FitReport;
  /** The pull request the comment is on. */
  number: number;
  into: string;
  /** Its last commit. */
  commit: string;
  compared: number[];
  more: number;
  /** Where the line is in the branch it was written in. */
  place: (f: FitFinding) => { line: number; url: string } | null;
  /** The page of this run. */
  run: string | null;
}

const count = (n: number, one: string, more = `${one}s`) => (n === 1 ? `1 ${one}` : `${n} ${more}`);

export const breaksOf = (r: FitReport): FitFinding[] => r.findings.filter((f) => f.level === "break");

/** Whom it breaks with. With the target branch already: then the others only have it from there. */
export function partners(a: Pick<About, "report" | "number" | "into">, found = breaksOf(a.report)): string[] {
  const me = `#${a.number}`;
  const all = found.flatMap((f) => (f.pairs.some((p) => p.includes(a.into)) ? [a.into] : f.pairs.map(([x, y]) => (x === me ? y : x))));
  return [...new Set(all)].sort((x, y) => Number(x.startsWith("#")) - Number(y.startsWith("#")) || Number(x.slice(1)) - Number(y.slice(1)));
}

/** The pull requests a comment names. */
export function namedIn(body: string): number[] {
  return (body.match(/^<!-- changehop fit with=([\d,]*) -->/)?.[1] ?? "").split(",").filter(Boolean).map(Number);
}

export function commentBody(a: About, shown = 10): string {
  const { report: r } = a;
  const breaks = breaksOf(r);
  const looks = r.findings.filter((f) => f.level === "look");
  const names = partners(a);
  const out: string[] = [`${MARK} with=${names.filter((n) => n.startsWith("#")).map((n) => n.slice(1)).join(",")} -->`];

  if (breaks.length) {
    out.push(`### Together with ${andList(names.map(side))} this breaks`, "", `Git merges them without a conflict there, but the merged code is wrong in ${count(breaks.length, "place")}:`, "");
    out.push(...list(breaks, a, shown));
  } else out.push("### Nothing breaks", "", `changehop found nothing that breaks between this pull request and ${others(a)}. That is not a proof.`, "");
  if (looks.length) out.push("<details>", `<summary>${count(looks.length, "thing")} to look at: probably a break, but not sure from the code</summary>`, "", ...list(looks, a, shown), "</details>", "");
  if (r.conflicts.length) {
    out.push("<details>", `<summary>${count(r.conflicts.length, "conflict")} that git stops at by itself</summary>`, "");
    for (const c of r.conflicts.slice(0, shown)) out.push(`- ${code(c.file)}, with ${andList([...new Set(c.pairs.map((p) => plain(p.find((n) => n !== `#${a.number}`)!)))])}: ${text(c.what)}`);
    if (r.conflicts.length > shown) out.push(`- and ${r.conflicts.length - shown} more`);
    out.push("", "</details>", "");
  }
  out.push("<details>", "<summary>Not checked</summary>", "");
  if (a.more) out.push(`- ${count(a.more, "more open pull request")}: only those that changed last are compared.`);
  if (r.leftOut.length) out.push(`- ${count(r.leftOut.length, "more open pull request")} (${r.leftOut.map((n) => Number(n.slice(1))).sort((x, y) => x - y).join(", ")}): there was no time left to compare them.`);
  for (const n of r.notRead) out.push(`- ${text(n)}`);
  out.push("", "</details>", "");
  out.push(`<sub>Compared with ${others(a)}, at ${a.commit.slice(0, 7)}, by changehop ${CHANGEHOP_VERSION}. It read the code and ran none of it, and it can be wrong.${a.run ? ` [This run](${a.run})` : ""}</sub>`);
  return `${out.join("\n")}\n`;
}

/** Without "#": GitHub would put a note into every one of them. */
function others(a: About): string {
  return `${code(a.into)}${a.compared.length ? ` and ${count(a.compared.length, "other open pull request")} (${a.compared.join(", ")})` : ""}`;
}

const side = (name: string) => (/^#\d+$/.test(name) ? name : code(name));
const plain = (name: string) => (/^#\d+$/.test(name) ? name.slice(1) : code(name));

function list(found: FitFinding[], a: About, shown: number): string[] {
  const out: string[] = [];
  const me = `#${a.number}`;
  // Only a break names another pull request with a link.
  const who = (name: string, f: FitFinding) => (name === me ? "this pull request" : f.level === "break" ? side(name) : `pull request ${plain(name)}`.replace(/^pull request `/, "`"));
  for (const f of found.slice(0, shown)) {
    const at = a.place(f);
    const where = `${code(f.file)}, line ${at?.line ?? f.line}${at ? "" : " of the merged code"}`;
    out.push(`**${at ? `[${where}](${at.url})` : where}**, written in ${who(f.by, f)}`, "");
    if (f.code) out.push(...fenced(f.code), "");
    const why = f.why ? ` ${upper(who(f.other, f))} ${text(f.why)}.` : "";
    const also = f.also.length ? ` The same in ${andList(f.also.slice(0, 3).map(code))}${f.also.length > 3 ? ` and ${f.also.length - 3} more files` : ""}.` : "";
    out.push(`${upper(text(f.message))}${why}${also}`, "");
  }
  if (found.length > shown) out.push(`And ${found.length - shown} more${a.run ? `: [the whole list](${a.run})` : ""}.`, "");
  return out;
}

const upper = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** The longest row of backticks in it, and one more. */
const ticks = (s: string, least: number) => "`".repeat(Math.max(least, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));

function fenced(line: string): string[] {
  const one = line.replace(/[\r\n]+/g, " ");
  const f = ticks(one, 3);
  return [f, one, f];
}

/** In code GitHub links and mentions nothing. */
export function code(s: string): string {
  const one = s.replace(/[\r\n]+/g, " ");
  const t = ticks(one, 1);
  const pad = /^`|`$|^ .* $/.test(one) ? " " : "";
  return one.trim() ? `${t}${pad}${one}${pad}${t}` : "` `";
}

/** A sentence of changehop's. What stands in quotes is a name from the code. */
export function text(s: string): string {
  return s
    .replace(/[\r\n]+/g, " ")
    .split(/"([^"]+)"/)
    .map((part, i) => (i % 2 ? code(part) : part.replace(/[\\`*_{}[\]<>|~&!]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === "&" ? "&amp;" : `\\${c}`)).replace(/[@#]|:(?=\/\/)|www(?=\.)/gi, (c) => `${c}<!-- -->`)))
    .join("");
}

/** A line of GitHub's own that puts a warning on the check. */
export function warning(f: FitFinding, message: string): string {
  const data = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const property = (s: string) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
  return `::warning file=${property(f.file)},line=${f.line}::${data(message)}`;
}
