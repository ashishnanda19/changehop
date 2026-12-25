/**
 * Reading a project's own past (Phase 17): its git history, its documents,
 * the agents' instruction files and, after a separate yes, what the person
 * typed to an agent about it. Fixed rules pick the lines: no model, no
 * network. Every line says where it comes from, and is marked unsure where
 * the rules cannot stand behind it. Nothing here reaches an agent;
 * core/past.ts keeps the lines until the person decides.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { ADAPTERS } from "../adapters/index.js";
import type { AgentEnv } from "../adapters/types.js";
import { listFiles, tryGit } from "./git.js";
import { expand } from "./memory.js";
import type { PastKind, PastOrigin } from "./past.js";
import { cleanText } from "./plaintext.js";
import { choice, oneLine, saidLines, TEXT_MAX, wordCount } from "./said.js";
import { findSecret, isSecretFile, readEnvFiles } from "./secrets.js";
import { stem, STOP } from "./words.js";

export interface FoundLine {
  key: string;
  kind: PastKind;
  text: string;
  why: string | null;
  origin: PastOrigin;
  source: string;
  unsure: string | null;
  /** How big the commit behind it was, in code files: the bigger ones are listed first when there are many. */
  weight?: number;
}

export interface PastReport {
  commits: number;
  documents: string[];
  instructions: string[];
  /** Null when the person did not allow it. `files` had something the person typed in this project. */
  conversations: { files: number; messages: number; unreadable: number; from: string | null; to: string | null } | null;
  /** Lines left out whole, because they looked like a secret or personal data. */
  leftOut: number;
  notes: string[];
}

export interface PastRead {
  lines: FoundLine[];
  /** The kinds of sources that were read this time. */
  origins: PastOrigin[];
  report: PastReport;
}

export interface LearnContext {
  root: string;
  worktree: string;
  env: AgentEnv;
  conversations: boolean;
}

const COMMITS_MAX = 3000;
const FILES_MAX = 200;
const FILE_BYTES = 512 * 1024;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const short = (sha: string) => sha.slice(0, 10);

/** A fingerprint of what a line says, whatever its place, capitals and marks. */
export function lineKey(kind: PastKind, text: string): string {
  return createHash("sha256").update(`${kind}\0${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`).digest("hex");
}

function line(l: Omit<FoundLine, "key" | "text" | "why" | "unsure"> & { text: string; why?: string | null; unsure?: string | null }): FoundLine {
  const text = cut(oneLine(l.text), TEXT_MAX);
  return { kind: l.kind, origin: l.origin, source: l.source, text, key: lineKey(l.kind, text), why: l.why ? cut(oneLine(l.why), TEXT_MAX) : null, unsure: l.unsure ?? null };
}

const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[\p{Lu}"'`(])/u);
const reasonIn = (text: string) => sentences(oneLine(text)).find((s) => /\b(because|so that|since|to avoid|why:)/i.test(s) && s.length <= 300) ?? null;

// ---------------------------------------------------------------------------
// Documents and instruction files
// ---------------------------------------------------------------------------

const FEATURES = /^(?:(?:key|main|core|current|our|all)\s+)?(?:features?|feature list|capabilities|functionality|highlights|what (?:it|this(?: app| project| tool)?) does|what you (?:can do|get)|what(?:'s| is) (?:included|built|done|working))$/i;
const DECISIONS = /\b(?:(?:design|technical|tech|technology|architecture|architectural) (?:decisions?|choices)|decisions?|tech(?:nology)? stack|stack)\b/i;
/** Under such a heading stands what is not, or not yet, part of the project. */
const NOT_NOW = /\b(?:plans?|planned|roadmap|future|coming|upcoming|to[- ]?dos?|ideas?|backlog|next steps?|not yet|won'?t|non[- ]?goals?|not (?:in|now|doing)|out of scope|wish ?list|requests?|deprecated|removed|limits?|limitations?|known issues|rejected|alternatives|considered|open|pending|undecided|proposed|proposals?|questions?)\b/i;
const ITEM_NOT_NOW = /\((?:planned|coming soon|soon|todo|to do|wip|not yet[^)]*|in progress|future)\)|^(?:todo|tbd|wip|planned)\b|~~/i;
const REPLACED = /\b(?:superseded|no longer|reversed|obsolete|outdated|replaced by|undone)\b/i;

const SKIP_DOCS = /(^|\/)(?:node_modules|vendor|third[_-]party|fixtures?|templates?|test|tests|__tests__|\.[^/]+|licen[cs]es?)\/|(^|\/)(?:licen[cs]e|contributing|code_of_conduct|security|gemini)(?:\.[^/]*)?$/i;
const ADR = /(^|\/)(?:adrs?|decisions|decision-records|architecture-decisions)\/[^/]+\.mdx?$/i;
const DECISION_LOG = /(^|\/)(?:decisions?|decision-log)\.mdx?$/i;
const CHANGES = /(^|\/)(?:changelog|changes|history|release-?notes|releases|news)\.mdx?$/i;

interface Item {
  /** The number of a numbered item. */
  n: number | null;
  text: string;
  line: number;
  headings: string[];
}
interface Heading {
  text: string;
  line: number;
  level: number;
}

const plain = (md: string) =>
  oneLine(
    md
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/\*\*|__|\*(?=\S)|(?<=\S)\*/g, "")
      .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, ""),
  );

/** Top-level list items with the headings above them, the headings, and the first real paragraph. */
function markdown(text: string): { items: Item[]; headings: Heading[]; intro: { text: string; line: number } | null } {
  const blank = (m: string) => "\n".repeat(m.split("\n").length - 1);
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/<!--\s*([\w-]+):(?:start|begin)\b[^>]*-->[\s\S]*?<!--\s*\1:end\b[^>]*-->/gi, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/^---\n[\s\S]*?\n---(?=\n)/, blank)
    .split("\n");
  const items: Item[] = [];
  const headings: Heading[] = [];
  const above: Heading[] = [];
  let intro: { text: string; line: number } | null = null;
  let introOpen = false;
  let item: Item | null = null;
  let fence: string | null = null;
  lines.forEach((l, i) => {
    const f = /^\s*(```+|~~~+)/.exec(l)?.[1];
    if (f) fence = fence === null ? f : l.trim().startsWith(fence) ? null : fence;
    if (f || fence !== null || !l.trim()) {
      item = null;
      introOpen = false;
      return;
    }
    const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(l);
    if (h) {
      const heading = { level: h[1]!.length, text: plain(h[2]!).replace(/:$/, ""), line: i + 1 };
      while (above.length && above.at(-1)!.level >= heading.level) above.pop();
      above.push(heading);
      headings.push(heading);
      item = null;
      introOpen = false;
      return;
    }
    const m = /^ ?(?:[-*+]|(\d+)[.)])\s+(.+)$/.exec(l);
    if (m) {
      item = { n: m[1] ? Number(m[1]) : null, text: m[2]!, line: i + 1, headings: above.map((a) => a.text) };
      items.push(item);
      introOpen = false;
      return;
    }
    if (item && !/^\s*(?:[-*+]|\d+[.)])\s/.test(l)) {
      item.text += ` ${l.trim()}`;
      return;
    }
    item = null;
    if (introOpen) intro!.text += ` ${l.trim()}`;
    else if (!intro && !headings.some((x) => x.level === 2) && /^[^\s|<!>]/.test(l) && !l.startsWith("[!") && !/\bsponsor/i.test(l) && wordCount(plain(l)) >= 3) {
      intro = { text: l.trim(), line: i + 1 };
      introOpen = true;
    }
  });
  return { items, headings, intro };
}

/** An item's first sentence (or two), or null when it says nothing about the project as it is now. */
function said(item: Item): string | null {
  if (/^\[ \]/.test(item.text) || ITEM_NOT_NOW.test(item.text)) return null;
  // "PR #12 by @somebody" is no part of it.
  const [first = "", second] = sentences(plain(item.text.replace(/^\[[xX]\]\s*/, "")).replace(/[\s(]*\b(?:in |PR |by @\S+ in )*#\d+\b.*$|\s+by @[\w-]+\b.*$/i, ""));
  // "Hands work over." says little without the sentence after it.
  const text = second && wordCount(first) < 6 ? `${first} ${second}` : first;
  return wordCount(text) >= 2 && text.length >= 8 ? text : null;
}

/** The text of a file inside the project, or null. Links are followed only within it; secret files never. */
function textOf(worktree: string, file: string): string | null {
  if (isSecretFile(file)) return null;
  try {
    const path = join(worktree, file);
    const real = realpathSync(path);
    const inside = relative(realpathSync(worktree), real);
    if (inside.startsWith("..") || isSecretFile(real) || inside.split(sep).includes(".git")) return null;
    const stat = lstatSync(real);
    return stat.isFile() && stat.size <= FILE_BYTES ? readFileSync(real, "utf8") : null;
  } catch {
    return null;
  }
}

/** What one document or instruction file says now, before it is compared with anything else. */
export function fileLines(worktree: string, file: string, origin: PastOrigin): FoundLine[] {
  const text = textOf(worktree, file);
  if (text === null) return [];
  if (file === "package.json") {
    try {
      const about = (JSON.parse(text) as { description?: unknown }).description;
      return typeof about === "string" && wordCount(about) >= 3 ? [line({ kind: "about", text: about, origin, source: file })] : [];
    } catch {
      return [];
    }
  }
  const md = markdown(text);
  const at = (n: number) => `${file}:${n}`;
  const out: FoundLine[] = [];

  if (origin === "document" && ADR.test(file) && !/(^|\/)(?:readme|index|.*template.*)\.mdx?$/i.test(file)) {
    const title = md.headings[0];
    const status = /^[#*\s-]*status\b[\W_]*([a-z]+)/im.exec(text)?.[1]?.toLowerCase() ?? null;
    if (!title || /^(?:rejected|superseded|deprecated|replaced|withdrawn)$/.test(status ?? "")) return [];
    const words = title.text.replace(/^(?:adr[-\s]*)?\d+\s*[:.–-]*\s*/i, "");
    if (wordCount(words) < 2) return [];
    const unsure = status === "accepted" || status === "approved" || status === "decided" ? null : status === null ? "the record does not say whether it was accepted" : `the record's status is "${status}"`;
    return [line({ kind: "decision", text: words, origin, source: at(title.line), unsure })];
  }

  if (origin === "document" && /^readme\.mdx?$/i.test(file) && md.intro) {
    const intro = plain(md.intro.text);
    out.push(line({ kind: "about", text: sentences(intro).slice(0, 2).join(" ").replace(/:$/, "."), origin, source: at(md.intro.line) }));
  }
  const log = origin === "document" && DECISION_LOG.test(file);
  // The README of one package lists that package's features, not the project's.
  const partOfProject = /\/readme\.mdx?$/i.test(file) && !/^docs?\//i.test(file);
  // A numbered log grows at its end: the newest decision comes first here.
  const numbered = log && md.items.length > 1 && md.items.every((x, i) => x.n !== null && (i === 0 || x.n > md.items[i - 1]!.n!));
  for (const item of numbered ? [...md.items].reverse() : md.items) {
    if (item.headings.some((h) => NOT_NOW.test(h))) continue;
    const text = said(item);
    if (!text) continue;
    const under = (what: RegExp) => item.headings.some((h) => what.test(h));
    const change = origin === "document" && CHANGES.test(file);
    const kind: PastKind | null = change
      ? /^(?:added|new|features?|new features?)$/i.test(item.headings.at(-1) ?? "") && !/^(?:bump|upgrade|update|improve|fix|refactor)/i.test(text) ? "feature" : null
      : log || under(DECISIONS) ? "decision" : origin === "document" && !partOfProject && under(FEATURES) ? "feature" : origin === "instructions" && wordCount(text) >= 4 ? "rule" : null;
    if (!kind) continue;
    const whole = plain(item.text);
    out.push(line({ kind, text, why: kind === "decision" ? reasonIn(whole.slice(text.length)) : null, origin, source: at(item.line), unsure: REPLACED.test(whole) ? "it says itself that something was replaced" : missingFile(worktree, file, text) }));
  }
  if (log && !out.length) {
    for (const h of md.headings) {
      const words = h.text.replace(/^(?:\d{4}-\d{2}-\d{2}|\d+)\s*[:.–-]*\s*/, "");
      if (h.level > 1 && wordCount(words) >= 3 && !NOT_NOW.test(words)) out.push(line({ kind: "decision", text: words, origin, source: at(h.line) }));
    }
  }
  return out;
}

/** A line that names a file which is no longer there may be old. */
function missingFile(worktree: string, from: string, text: string): string | null {
  for (const m of text.matchAll(/`((?:[\w.@-]+\/)+[\w.@-]+\.\w{1,5})`/g)) {
    if (![m[1]!, join(from, "..", m[1]!)].some((f) => existsSync(join(worktree, f)))) return `it names ${m[1]}, which is not there`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Git history
// ---------------------------------------------------------------------------

interface Commit {
  sha: string;
  /** Without "feat(x):" and "(#12)". */
  subject: string;
  type: string | null;
  body: string;
  /** Files it touched, under the names they have today. */
  files: string[];
  created: string[];
}

function commits(worktree: string): Commit[] {
  const log = tryGit(worktree, ["log", "--no-merges", `-n${COMMITS_MAX}`, "--name-status", "-M", "--format=%x1e%H%x1f%s%x1f%b%x1f"]);
  if (!log) return [];
  const renamed = new Map<string, string>();
  const undone = new Set<string>();
  const out: Commit[] = [];
  for (const record of log.split("\x1e").slice(1)) {
    const [sha = "", rawSubject = "", body = "", changes = ""] = record.split("\x1f");
    const files: string[] = [];
    const created: string[] = [];
    const today = (f: string) => renamed.get(f) ?? f;
    const renames: Array<[string, string]> = [];
    for (const row of changes.split("\n")) {
      const [status = "", a, b] = row.split("\t");
      if (!a) continue;
      if (/^R/.test(status) && b) {
        files.push(today(b));
        renames.push([a, today(b)]);
      } else if (!/^D/.test(status)) {
        files.push(today(b ?? a));
        if (/^[AC]/.test(status)) created.push(today(b ?? a));
      }
    }
    // Older commits know the file by its earlier name.
    for (const [from, to] of renames) renamed.set(from, to);
    const subject = oneLine(rawSubject);
    // Newest first, so a revert that was itself reverted is already in `undone`.
    if (undone.has(sha) || undone.has(subject)) continue;
    const revert = /^Revert "(.+)"$/.exec(subject);
    const reverted = [...body.matchAll(/\bThis reverts commit ([0-9a-f]{40})/g)].map((m) => m[1]!);
    if (revert || reverted.length) {
      for (const r of reverted) undone.add(r);
      if (revert && !reverted.length) undone.add(revert[1]!);
      continue;
    }
    // Some projects start every subject with a small picture; ✨ stands for a new feature.
    const pictures = /^(?:[\p{Extended_Pictographic}\uFE0F\u200D]|:[a-z_]+:|\s)+/u.exec(subject)?.[0] ?? "";
    const words = subject.slice(pictures.length);
    const m = /^(\w+)(?:\([^)]*\))?!?:\s+(.+)$/.exec(words);
    out.push({ sha, type: m ? m[1]!.toLowerCase() : /✨|:sparkles:/.test(pictures) ? "feat" : null, subject: (m ? m[2]! : words).replace(/\s*\(#\d+\)$/, ""), body: cleanText(body), files, created });
  }
  return out;
}

const ADDS = /^(?:adds?|added|implement(?:s|ed)?|introduc(?:e|es|ed)|builds?|built|creat(?:e|es|ed)|support(?:s|ed)?|launch(?:es|ed)?)\s+\S/i;
const SMALL = /\b(?:tests?|typos?|readme|docs?|documentation|changelog|lint(?:er|ing)?|ci|comments?|gitignore|licen[cs]e|dependenc(?:y|ies)|types?|log(?:s|ging)?|missing|files?|formatting|todo|placeholder)\b/i;
const NOT_CODE = /(^|\/)(?:tests?|__tests__|spec|docs?|\.[^/]+)\/|\.(?:test|spec)\.|_test\.|\.(?:mdx?|txt|json|ya?ml|toml|lock|svg|png|jpe?g|gif|ico|snap|ini|cfg)$|(^|\/)\.[^/]+$/i;
const REMOVES = /^(?:remov(?:e|es|ed)|drops?|dropped|delet(?:e|es|ed)|disabl(?:e|es|ed))\s+(.+)$/i;

const wordsOf = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem));
const mentions = (text: string, phrase: string) => new RegExp(`(?<![\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(text);

function gitLines(worktree: string, list: Commit[]): FoundLine[] {
  const there = new Set<string>();
  try {
    for (const f of listFiles(worktree)) if (existsSync(join(worktree, f))) there.add(f);
  } catch {
    // Without a list of files, everything counts as gone, and is marked unsure.
  }
  const out: FoundLine[] = [];
  for (const c of list) {
    const source = `commit ${short(c.sha)}`;
    const weight = c.files.filter((f) => !NOT_CODE.test(f)).length;
    const picked = c.type === null || /^(?:feat|feature|refactor|perf|build|chore)$/.test(c.type) ? choice(c.subject) : null;
    if (picked && wordCount(c.subject) >= 3 && !/^(?:bump|upgrade|update dep)/i.test(c.subject)) {
      out.push({ ...line({ kind: "decision", text: c.subject, why: reasonIn(c.body), origin: "git", source }), weight });
      continue;
    }
    const named = c.type === "feat" || c.type === "feature";
    if (!named && !(c.type === null && ADDS.test(c.subject) && !SMALL.test(c.subject))) continue;
    if (wordCount(c.subject) < 2) continue;
    const code = (named ? c.files : c.created).filter((f) => named || !NOT_CODE.test(f));
    const unsure = !code.length ? "the commit added no new code file, so this may be a small thing" : code.some((f) => there.has(f)) ? null : "its files are gone or have moved, so it may have been taken out";
    out.push({ ...line({ kind: "feature", text: c.subject, origin: "git", source, unsure }), weight });
  }
  return out;
}

/** Later commits that took something out or replaced it make earlier lines about it unsure. */
function markOvertaken(lines: FoundLine[], list: Commit[]): void {
  const order = new Map(list.map((c, i) => [`commit ${short(c.sha)}`, i]));
  const news = list.flatMap((c, i) => {
    const from = choice(c.subject)?.from ?? null;
    const removed = REMOVES.exec(c.subject)?.[1] ?? null;
    return from || removed ? [{ i, from, removed: removed ? wordsOf(removed) : null, says: `commit ${short(c.sha)}, "${cut(c.subject, 80)}"` }] : [];
  });
  for (const l of lines) {
    if (l.unsure) continue;
    // A commit is only overtaken by newer ones; a file has no date, so by any.
    const own = order.get(l.source) ?? Infinity;
    const words = wordsOf(l.text);
    const by = news.find((n) => {
      if (n.i >= own) return false;
      if (n.from && mentions(l.text, n.from)) return true;
      return l.kind === "feature" && n.removed !== null && n.removed.size > 0 && [...n.removed].every((w) => words.has(w));
    });
    if (by) l.unsure = `${by.says}, may have changed this`;
  }
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

async function conversationLines(ctx: LearnContext): Promise<{ lines: FoundLine[]; report: NonNullable<PastReport["conversations"]> }> {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const worktrees = (tryGit(ctx.worktree, ["worktree", "list", "--porcelain"]) ?? "").split("\n").flatMap((l) => (l.startsWith("worktree ") ? [l.slice(9)] : []));
  const folders = [...new Set([ctx.root, ctx.worktree, ...worktrees].flatMap((f) => [f, real(f)]))];
  const inProject = (cwd: string) => [cwd, real(cwd)].some((c) => folders.some((f) => c === f || c.startsWith(f + sep)));
  const report: NonNullable<PastReport["conversations"]> = { files: 0, messages: 0, unreadable: 0, from: null, to: null };
  const found: Array<{ at: string; line: FoundLine }> = [];
  for (const adapter of ADAPTERS) {
    if (!adapter.conversations) continue;
    for (const file of adapter.conversations.files(folders, ctx.env)) {
      let known = 0;
      let unknown = 0;
      let messages = 0;
      try {
        for await (const raw of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity })) {
          if (!raw || !adapter.conversations.worthReading(raw)) continue;
          let value: unknown;
          try {
            value = JSON.parse(raw);
          } catch {
            unknown++; // A line cut off while it was written.
            continue;
          }
          const entry = value && typeof value === "object" ? adapter.conversations.entry(value as Record<string, unknown>) : null;
          if (!entry) {
            unknown++;
            continue;
          }
          known++;
          if (entry.typed === null || !inProject(entry.folder) || Number.isNaN(Date.parse(entry.at))) continue;
          messages++;
          const day = entry.at.slice(0, 10);
          if (!report.from || day < report.from) report.from = day;
          if (!report.to || day > report.to) report.to = day;
          for (const s of saidLines(entry.typed)) {
            const source = `you, to ${adapter.displayName} on ${day}`;
            found.push({ at: entry.at, line: line({ ...s, origin: "conversation", source, unsure: "you said it; changehop cannot tell whether it was done or still holds" }) });
          }
        }
      } catch {
        unknown++;
      }
      if (messages) report.files++;
      else if (unknown && !known) report.unreadable++;
      report.messages += messages;
    }
  }
  return { lines: found.sort((a, b) => b.at.localeCompare(a.at)).map((f) => f.line), report };
}

// ---------------------------------------------------------------------------
// All of it
// ---------------------------------------------------------------------------

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/i;
/** Ten digits or more in one number: a phone, a card, an account. A date has eight. */
const longNumber = (text: string) => (text.match(/\+?\d[\d ()/-]{8,}\d/g) ?? []).some((n) => n.replace(/\D/g, "").length >= 10);

/** The same thing said in nearly the same words, for instance in the README and in a commit. */
function sameThing(a: Set<string>, b: Set<string>): boolean {
  if (a.size < 3 || b.size < 3) return false;
  const both = [...a].filter((w) => b.has(w)).length;
  return both / (a.size + b.size - both) >= 0.8;
}

const INSTRUCTIONS = [...new Set(ADAPTERS.flatMap((a) => [...(a.instructions ?? []), ...(a.surfaces ?? []).flatMap((s) => s.instructions ?? [])]))];
/** The same names in a subfolder are instructions for that part, not documents. */
const isInstruction = (file: string) => INSTRUCTIONS.some((p) => !p.includes("*") && basename(p) === basename(file));

/** The agents' instruction files in this project, without changehop's own. */
function instructionFiles(worktree: string): string[] {
  const seen = new Set<string>();
  return [...new Set(INSTRUCTIONS.flatMap((p) => expand(worktree, p)))].filter((f) => {
    if (/(^|\/)(?:changehop|bridge)\.mdc?$/.test(f) || textOf(worktree, f) === null) return false;
    const real = realpathSync(join(worktree, f)); // One agent's file is often a link to another's.
    return seen.has(real) ? false : Boolean(seen.add(real));
  });
}

const isChanges = (l: FoundLine) => l.origin === "document" && CHANGES.test(l.source.replace(/:\d+$/, ""));

/**
 * At most `most` of these lines, taking turns between the documents, the
 * commits (biggest first), the changelog and the rest, so that a long list in
 * one place does not push out the others. They come back in their first order.
 */
export function mainOnes(lines: FoundLine[], most: number): FoundLine[] {
  const groups = new Map<string, FoundLine[]>();
  for (const l of lines) {
    const g = isChanges(l) ? "changes" : l.origin;
    groups.set(g, [...(groups.get(g) ?? []), l]);
  }
  for (const [g, list] of groups) groups.set(g, [...list].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)));
  const picked = new Set<FoundLine>();
  while (picked.size < most && [...groups.values()].some((g) => g.length)) {
    for (const g of groups.values()) if (g.length && picked.size < most) picked.add(g.shift()!);
  }
  return lines.filter((l) => picked.has(l));
}

/** Does this project have a past worth asking about? */
export function hasPast(worktree: string): boolean {
  return Number(tryGit(worktree, ["rev-list", "--count", "--max-count=5", "HEAD"]) ?? 0) >= 5;
}

export async function readPast(ctx: LearnContext): Promise<PastRead> {
  const { worktree } = ctx;
  const notes: string[] = [];
  const env = readEnvFiles([ctx.root, worktree]);

  const list = commits(worktree);
  const count = Number(tryGit(worktree, ["rev-list", "--count", "--no-merges", "HEAD"]) ?? 0);
  if (count > COMMITS_MAX) notes.push(`Only the newest ${COMMITS_MAX} of ${count} commits were read.`);
  if (tryGit(worktree, ["rev-parse", "--is-shallow-repository"]) === "true") notes.push("This copy of the project has only part of its git history, so older work is missing.");

  const instructions = instructionFiles(worktree);
  const tracked = (tryGit(worktree, ["ls-files", "-z"]) ?? "").split("\0").filter((f) => /\.mdx?$/i.test(f) && !SKIP_DOCS.test(f) && !instructions.includes(f) && !isInstruction(f));
  const rank = (f: string) => (/^readme\./i.test(f) ? 0 : CHANGES.test(f) ? 2 : 1);
  const readable = tracked.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).filter((f) => textOf(worktree, f) !== null);
  const documents = readable.slice(0, FILES_MAX);
  if (readable.length > FILES_MAX) notes.push(`Only ${FILES_MAX} of ${readable.length} documents were read.`);

  const docs = documents.flatMap((f) => fileLines(worktree, f, "document"));
  if (!docs.some((l) => l.kind === "about")) docs.push(...fileLines(worktree, "package.json", "document"));
  const found = [
    ...docs.filter((l) => !isChanges(l)),
    ...gitLines(worktree, list),
    ...docs.filter(isChanges),
    ...instructions.flatMap((f) => fileLines(worktree, f, "instructions")),
  ];

  let conversations: PastReport["conversations"] = null;
  if (ctx.conversations && env.unreadable.length) {
    conversations = { files: 0, messages: 0, unreadable: 0, from: null, to: null };
    notes.push(`Your conversations were not read: ${env.unreadable.join(", ")} could not be read, so changehop could not recognise its values in them.`);
  } else if (ctx.conversations) {
    const said = await conversationLines(ctx);
    conversations = said.report;
    found.push(...said.lines);
    if (said.report.unreadable) notes.push(`${said.report.unreadable} conversation file${said.report.unreadable === 1 ? " has" : "s have"} a form changehop does not know, so ${said.report.unreadable === 1 ? "it was" : "they were"} not read.`);
  }
  markOvertaken(found.filter((l) => l.origin !== "conversation"), list);

  let leftOut = 0;
  const lines: FoundLine[] = [];
  const kept: Array<{ kind: PastKind; words: Set<string> }> = [];
  const keys = new Set<string>();
  // changehop's own note names a commit, and that name can be ten digits: no phone number.
  const commitNames = new Set(list.map((c) => short(c.sha)));
  for (const l of found) {
    const unsure = (l.unsure ?? "").replace(/\bcommit ([0-9a-f]{10})\b/g, (all, sha: string) => (commitNames.has(sha) ? "commit" : all));
    const all = [l.text, l.why ?? "", unsure].join("\n");
    if (EMAIL.test(all) || longNumber(all) || findSecret([{ field: "line", value: all }], env.values)) {
      leftOut++;
      continue;
    }
    const words = wordsOf(l.text);
    if (keys.has(l.key) || kept.some((k) => k.kind === l.kind && sameThing(k.words, words))) continue;
    keys.add(l.key);
    kept.push({ kind: l.kind, words });
    lines.push(l);
  }
  return {
    lines,
    origins: ["git", "document", "instructions", ...(ctx.conversations && !env.unreadable.length ? (["conversation"] as const) : [])],
    report: { commits: list.length, documents, instructions, conversations, leftOut, notes },
  };
}
