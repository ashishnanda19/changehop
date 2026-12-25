/**
 * One story per project (Phase 18): what it is, what is built, decisions and
 * why, what did not work, what is left. It is put together each time from
 * where these things are kept (the person's decisions, approved changes, the
 * agents' notes, the lines about the past, and of sessions without notes what
 * changehop saw: core/observed.ts), so there is no second store that
 * could disagree. Its short form starts every session (core/memory.ts).
 */
import { basename } from "node:path";
import { listAgents } from "./agents.js";
import { trustFilter } from "./approval.js";
import { formatId } from "./changes.js";
import type { Db } from "./db.js";
import { addDecision, deleteDecision, editDecision, keepDecision, listDecisions } from "./decisions.js";
import { BridgeError } from "./errors.js";
import { fileHash } from "./filehash.js";
import { deleteMemory, editMemory, keepMemory, listMemories, refreshOutdated, type Memory, type MemoryKind } from "./memory.js";
import { addPast, approvedPast, deletePast, editPast, formatPastId, keepPast, type PastKind } from "./past.js";
import { seenLines } from "./observed.js";
import { matchesWords, taskWords } from "./words.js";

export const STORY_PARTS = ["about", "built", "decision", "failed", "left", "rule"] as const;
export type StoryPart = (typeof STORY_PARTS)[number];

export const STORY_TITLES: Record<StoryPart, string> = {
  about: "What it is",
  built: "What is built",
  decision: "Decisions",
  failed: "What did not work",
  left: "What is left",
  rule: "Rules",
};

export interface StoryLine {
  /** Its number, for the person to correct it: d2 a decision, c5 a change, m7 a note, p3 the past, s4 a session without notes, q12 a request in one. */
  id: string;
  part: StoryPart;
  text: string;
  why: string | null;
  /** Where it is kept. The order is also whose word comes first. */
  from: "person" | "change" | "note" | "past" | "seen";
  /** Where it comes from, in words. */
  source: string;
  /** Why it may not be true, or null. */
  unsure: string | null;
  /** What is different in the code since it was written down, or null. */
  mark: string | null;
  files: string[];
  pinned: boolean;
  /** When it was written down. */
  at: string;
  /** The agent it is from, for a note and for what changehop saw: without solo mode only that one gets it. */
  agent: string | null;
  /** Only for a note. */
  note: { seq: number; kind: MemoryKind; goalSeq: number | null; session: string | null; finished: boolean; elsewhere: boolean } | null;
}

export interface StoryScope {
  db: Db;
  worktree: string;
  /** Whose notes: the reading agent's (see visibleAgents), or undefined for all of them. */
  agents?: string[] | undefined;
}

const FROM = ["person", "change", "note", "past", "seen"] as const;
const day = (iso: string) => iso.slice(0, 10);
const same = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const PART: Record<PastKind, StoryPart> = { about: "about", feature: "built", decision: "decision", rule: "rule" };
const NOTE_PART: Record<MemoryKind, StoryPart> = { goal: "left", next: "left", question: "left", done: "built", decision: "decision", failed: "failed" };

interface Marks {
  pinned: Set<string>;
  hidden: Set<string>;
  kept: Set<string>;
}

function marksOf(db: Db): Marks {
  const rows = db.prepare("SELECT line, pinned, hidden, kept FROM story_marks").all() as Array<{ line: string; pinned: number; hidden: number; kept: number }>;
  const of = (mark: "pinned" | "hidden" | "kept") => new Set(rows.filter((r) => r[mark]).map((r) => r.line));
  return { pinned: of("pinned"), hidden: of("hidden"), kept: of("kept") };
}

function setMark(db: Db, line: string, what: "pinned" | "hidden" | "kept", on: boolean): void {
  db.prepare(`INSERT INTO story_marks (line, ${what}) VALUES (?, ?) ON CONFLICT (line) DO UPDATE SET ${what} = excluded.${what}`).run(line, on ? 1 : 0);
}

/** Every line, part by part; in a part the newest first, what is known from the past last. */
export function projectStory({ db, worktree, agents }: StoryScope): StoryLine[] {
  const marks = marksOf(db);
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const hashes = new Map<string, string>();
  const hashNow = (file: string) => {
    if (!hashes.has(file)) hashes.set(file, fileHash(worktree, file));
    return hashes.get(file)!;
  };
  /** Against the reader's own folder; a file without a fingerprint says nothing. */
  const different = (stored: Array<[file: string, hash: string | null]>): string | null => {
    const changed = stored.filter(([f, h]) => h !== null && hashNow(f) !== h).map(([f]) => f);
    if (!changed.length) return null;
    const gone = changed.filter((f) => hashNow(f) === "missing");
    const rest = changed.filter((f) => !gone.includes(f));
    const say = (list: string[], one: string, many: string) => (list.length ? [`${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""} ${list.length === 1 ? one : many}`] : []);
    return [...say(rest, "is different now", "are different now"), ...say(gone, "is gone", "are gone")].join("; ");
  };
  const outdated = (text: string | null) => (text ? `may be outdated: ${text}` : null);

  const lines: StoryLine[] = [];
  const add = (l: Omit<StoryLine, "pinned" | "note" | "agent"> & Partial<Pick<StoryLine, "note" | "agent">>) => {
    if (!marks.hidden.has(l.id)) lines.push({ note: null, agent: null, ...l, pinned: marks.pinned.has(l.id) });
  };

  const trusted = trustFilter(db);
  const changes = (db.prepare("SELECT seq, from_agent, summary, reason, approved_at FROM changes WHERE status = 'approved' ORDER BY seq DESC").all() as Array<{ seq: number; from_agent: string; summary: string; reason: string; approved_at: string }>).filter((c) => trusted(c.seq));
  const publisher = new Map((db.prepare("SELECT seq, from_agent FROM changes").all() as Array<{ seq: number; from_agent: string }>).map((c) => [formatId(c.seq), nameOf(c.from_agent)]));

  const stored = new Map((db.prepare("SELECT seq, hashes FROM decisions WHERE hashes IS NOT NULL").all() as Array<{ seq: number; hashes: string }>).map((r) => [r.seq, JSON.parse(r.hashes) as Record<string, string>]));
  for (const d of listDecisions(db)) {
    const mine = d.by === "person";
    add({
      id: `d${d.seq}`,
      part: "decision",
      text: d.decision,
      why: d.why,
      from: mine ? "person" : "change",
      source: mine ? `you, on ${day(d.createdAt)}` : `change ${d.by} by ${publisher.get(d.by) ?? "an agent"}`,
      unsure: null,
      mark: outdated(different(Object.entries(stored.get(d.seq) ?? {}))),
      files: d.files,
      at: d.createdAt,
    });
  }

  const files = db.prepare("SELECT path, hash FROM change_files WHERE change_seq = ? ORDER BY path");
  for (const c of changes) {
    const of = files.all(c.seq) as Array<{ path: string; hash: string | null }>;
    add({
      id: formatId(c.seq),
      part: "built",
      text: c.summary,
      why: c.reason,
      from: "change",
      source: `change ${formatId(c.seq)} by ${nameOf(c.from_agent)}, approved on ${day(c.approved_at)}`,
      unsure: null,
      mark: different(of.map((f) => [f.path, f.hash])),
      files: of.map((f) => f.path),
      at: c.approved_at,
    });
  }

  refreshOutdated(db);
  for (const m of listMemories(db, { agents })) {
    const finished = m.kind === "goal" && m.finished;
    // Closed: a step that is done, an answered question, a goal that was replaced.
    if (m.closedAt && !finished && m.kind !== "done") continue;
    add(noteLine(m, finished, m.worktree !== worktree));
  }
  function noteLine(m: Memory, finished: boolean, elsewhere: boolean): Omit<StoryLine, "pinned"> {
    const who = nameOf(m.agentId);
    const part = finished ? "built" : NOTE_PART[m.kind];
    const code = m.outdated ? `${m.outdated.join(", ")} changed since` : null;
    return {
      id: m.id,
      part,
      text: m.text,
      why: m.why,
      from: "note",
      source: `${finished ? `${who} said that it finished this, on ${day(m.closedAt ?? m.updatedAt)}` : `${who}'s note, on ${day(m.createdAt)}`}${m.edited ? ", corrected by you" : ""}${elsewhere ? `, in the folder ${basename(m.worktree)}` : ""}`,
      unsure: null,
      // Steps and goals keep no lasting mark; compare them now, where they were written.
      mark: part === "built" ? (elsewhere ? null : different(m.files.map((f) => [f.path, f.hash]))) : outdated(code),
      files: m.files.map((f) => f.path),
      at: m.updatedAt,
      agent: m.agentId,
      note: { seq: m.seq, kind: m.kind, goalSeq: m.goalSeq, session: m.session, finished, elsewhere },
    };
  }

  for (const p of approvedPast(db, worktree)) {
    add({ id: p.id, part: PART[p.kind], text: p.text, why: p.why, from: p.origin === "person" ? "person" : "past", source: `${p.source}${p.confirmed && p.origin !== "person" ? ", checked by you" : ""}`, unsure: p.unsure, mark: p.mark, files: [], at: p.at });
  }

  for (const l of seenLines({ db, worktree, agents, nameOf, kept: marks.kept })) add(l);

  // Said twice: once is enough, in the words of whoever comes first.
  const first = new Map<string, StoryLine>();
  const ordered = [...lines].sort((a, b) => FROM.indexOf(a.from) - FROM.indexOf(b.from));
  for (const l of ordered) {
    const key = `${l.part} ${same(l.text)}`;
    const have = first.get(key);
    if (!have) first.set(key, l);
    else have.pinned ||= l.pinned;
  }
  const kept = new Set(first.values());
  // What it is: the person's own words before what a document says. The rest as it was read.
  const about = ordered.filter((l) => l.part === "about");
  return STORY_PARTS.flatMap((part) => (part === "about" ? about : lines.filter((l) => l.part === part))).filter((l) => kept.has(l));
}

// ---------------------------------------------------------------------------
// The short form
// ---------------------------------------------------------------------------

/** First, last, second, last but one, and so on. */
function bothEnds<T>(list: T[]): T[] {
  return list.map((_, i) => list[i % 2 ? list.length - (i + 1) / 2 : i / 2]!);
}

/**
 * The lines worth a place when there is room for a few: the pinned ones, those
 * about the task, then the others in turns from the five sources, so that many
 * notes cannot push out the person's decisions or the project's past. Of each
 * source the newest and the oldest in turns: what was decided first is often
 * what everything else stands on.
 */
export function mainLines(lines: StoryLine[], hit: (l: StoryLine) => boolean, most: { hits: number; others: number }): StoryLine[] {
  const pinned = lines.filter((l) => l.pinned);
  const hits = lines.filter((l) => !l.pinned && hit(l)).slice(0, most.hits);
  const rest = lines.filter((l) => !pinned.includes(l) && !hits.includes(l));
  const doubt = (l: StoryLine) => (l.unsure ? 4 : 0) + (l.mark ? 2 : 0) + (l.why ? 0 : 1);
  const queues = FROM.map((f) => {
    const levels = new Map<number, StoryLine[]>();
    for (const l of rest) if (l.from === f) levels.set(doubt(l), [...(levels.get(doubt(l)) ?? []), l]);
    return [...levels].sort(([a], [b]) => a - b).flatMap(([, of]) => bothEnds(of));
  });
  const others: StoryLine[] = [];
  while (others.length < most.others && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && others.length < most.others) others.push(q.shift()!);
  }
  return [...pinned, ...hits, ...others];
}

/** Lines that have words of the query, those with most of them first. A line's number finds that line. */
export function searchStory(lines: StoryLine[], query: string): StoryLine[] {
  const id = query.trim().toLowerCase();
  if (/^[mdpcsq]\d+$/.test(id)) return lines.filter((l) => l.id === id);
  const all = (l: StoryLine) => `${l.text} ${l.why ?? ""} ${l.files.join(" ")} ${l.source}`;
  const words = taskWords(query);
  // Only small words, like "api": look for them as they are.
  if (!words.length) return id ? lines.filter((l) => all(l).toLowerCase().includes(id)) : [];
  const score = new Map(lines.map((l) => [l, words.filter((w) => matchesWords(all(l), [w])).length]));
  return lines.filter((l) => score.get(l)! > 0).sort((a, b) => score.get(b)! - score.get(a)!);
}

const MOST: Record<StoryPart, number> = { about: 3, built: 40, decision: 40, failed: 20, left: 30, rule: 20 };
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** For get_context section "story": the whole of it, or what matches the task. */
export function storyText(scope: StoryScope, task: string | null | undefined): string {
  const all = projectStory(scope);
  if (!all.length) return "Nothing is recorded about this project yet. Read its README and git log.";
  const lines = task ? searchStory(all, task) : all;
  if (!lines.length) return `Nothing in this project's story matches "${task}". Without a task, section "story" gives all ${all.length} lines.`;
  const out = [`This project's story${task ? `, what matches "${task}"` : ""}. Each line ends with its number and where it comes from. Where one says unsure or may be outdated, check it before you rely on it.`];
  for (const part of STORY_PARTS) {
    const of = lines.filter((l) => l.part === part);
    if (!of.length) continue;
    // Pinned ones first, so that they are never among those cut.
    const shown = [...of].sort((a, b) => Number(b.pinned) - Number(a.pinned)).slice(0, MOST[part]);
    out.push("", STORY_TITLES[part]);
    for (const l of shown) out.push(`- ${sentence(l.text)}${l.why ? ` Why: ${sentence(l.why)}` : ""} (${[l.id, l.source, l.unsure ? `unsure: ${l.unsure}` : null, l.mark].filter(Boolean).join("; ")})`);
    if (of.length > shown.length) out.push(`- … and ${of.length - shown.length} more: ask again with task and the words you look for.`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// The person's control. Only a person's interface calls these.
// ---------------------------------------------------------------------------

const MOST_PINNED = 8;

/** A line in the story as the person sees it: all agents' notes. */
function lineOf(db: Db, raw: string, worktree: string): StoryLine {
  const id = raw.trim().toLowerCase();
  if (!/^[mdpcsq][1-9]\d{0,8}$/.test(id)) throw new BridgeError(`"${raw}" is not the number of a line, like d3.`, "Run `changehop story` to see the lines and their numbers.");
  const line = projectStory({ db, worktree }).find((l) => l.id === id);
  if (!line) throw new BridgeError(`There is no line ${id} in the story.`, "Run `changehop story` to see the lines and their numbers.");
  return line;
}

const numberOf = (l: StoryLine) => Number(l.id.slice(1));

export function storyLine(db: Db, raw: string, worktree: string): StoryLine {
  return lineOf(db, raw, worktree);
}

export function editStory(db: Db, raw: string, text: string, why: string | undefined, worktree: string): StoryLine {
  const l = lineOf(db, raw, worktree);
  if (!text.trim()) throw new BridgeError("The corrected text is missing.", `For example: changehop story edit ${l.id} "Money is whole cents".`);
  switch (l.id[0]) {
    case "c":
      throw new BridgeError(`${l.id} is a change you approved, and it stays as you approved it.`, `Take it out of the story with \`changehop story delete ${l.id}\`, then add your own line with \`changehop story add built "text"\`.`);
    case "s":
    case "q":
      throw new BridgeError(`${l.id} is what changehop saw, so it has no words of an agent to correct.`, `Take it out with \`changehop story delete ${l.id}\`, then add your own line with \`changehop story add ${l.part} "text"\`.`);
    case "d": {
      // A decision that came with a change gets a new number; its pin goes along.
      const now = `d${editDecision(db, numberOf(l), { decision: text, why }, worktree).seq}`;
      if (l.pinned) setMark(db, now, "pinned", true);
      return lineOf(db, now, worktree);
    }
    case "m":
      editMemory(db, numberOf(l), text, why);
      break;
    default:
      editPast(db, numberOf(l), text, why ?? l.why ?? undefined, worktree);
  }
  return lineOf(db, l.id, worktree);
}

/** Still right: its files are compared with what they are now from here on. A change, or what changehop saw, that was taken out comes back. */
export function keepInStory(db: Db, raw: string, worktree: string): StoryLine {
  const id = raw.trim().toLowerCase();
  if (marksOf(db).hidden.has(id)) setMark(db, id, "hidden", false);
  const l = lineOf(db, raw, worktree);
  switch (l.id[0]) {
    case "c": {
      const seq = numberOf(l);
      const set = db.prepare("UPDATE change_files SET hash = ? WHERE change_seq = ? AND path = ?");
      for (const f of l.files) set.run(fileHash(worktree, f), seq, f);
      break;
    }
    case "s":
    case "q":
      setMark(db, l.id, "kept", true);
      break;
    case "d":
      keepDecision(db, numberOf(l), worktree);
      break;
    case "m":
      keepMemory(db, numberOf(l));
      break;
    default:
      keepPast(db, numberOf(l), worktree);
  }
  return lineOf(db, l.id, worktree);
}

/** Take a line out. Notes and the person's decisions are deleted; an approved change, and what changehop saw, is only hidden. */
export function deleteFromStory(db: Db, raw: string, worktree: string): StoryLine {
  const l = lineOf(db, raw, worktree);
  switch (l.id[0]) {
    case "c":
    case "s":
    case "q":
      setMark(db, l.id, "hidden", true);
      return l;
    case "d":
      deleteDecision(db, numberOf(l));
      break;
    case "m":
      deleteMemory(db, numberOf(l));
      break;
    default:
      deletePast(db, numberOf(l));
  }
  return l;
}

export function pinStory(db: Db, raw: string, worktree: string): StoryLine {
  const l = lineOf(db, raw, worktree);
  if (!l.pinned && projectStory({ db, worktree }).filter((x) => x.pinned).length >= MOST_PINNED) {
    throw new BridgeError(`${MOST_PINNED} lines are pinned already, and every session starts with them.`, "Take one away first: `changehop story unpin <id>`.");
  }
  setMark(db, l.id, "pinned", true);
  return { ...l, pinned: true };
}

export function unpinStory(db: Db, raw: string, worktree: string): StoryLine {
  const l = lineOf(db, raw, worktree);
  setMark(db, l.id, "pinned", false);
  return { ...l, pinned: false };
}

/** A line of the person's own. */
export function addToStory(db: Db, part: string, text: string, why: string | undefined, worktree: string): StoryLine {
  const id =
    part === "decision"
      ? addDecision(db, { decision: text, why: why ?? null }, worktree).id
      : part === "about" || part === "built"
        ? formatPastId(addPast(db, part === "about" ? "about" : "feature", text, why, worktree).seq)
        : null;
  if (!id) throw new BridgeError(`You can add a line of the kind about, built or decision, not "${part}".`, 'For example: changehop story add about "A shop for bakers".');
  // The number may be hidden by the same words from an earlier line; the person's come first, so it is there.
  return lineOf(db, id, worktree);
}
