/**
 * What a project says about its own past (Phase 17): the lines `changehop
 * learn` found, or that an agent wrote when the person asked it to. A line
 * waits until the person lets it through. Nothing an agent can call says that
 * waiting lines exist, and no mode approves them.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, normalize, relative, sep } from "node:path";
import { z } from "zod";
import { listAgents } from "./agents.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { objectIds, tryGit } from "./git.js";
import { fileLines, lineKey, mainOnes, type FoundLine, type PastRead } from "./learn.js";
import { cleanText } from "./plaintext.js";
import { findSecret, isSecretFile, readEnvValues } from "./secrets.js";

export const PAST_KINDS = ["about", "feature", "decision", "rule"] as const;
export type PastKind = (typeof PAST_KINDS)[number];
export type PastOrigin = "git" | "document" | "instructions" | "conversation" | "agent" | "person";

export interface PastLine {
  /** "p3". */
  id: string;
  seq: number;
  key: string;
  kind: PastKind;
  text: string;
  why: string | null;
  origin: PastOrigin;
  /** Where it comes from, in words: "commit 1a2b3c4d5e", "docs/x.md:12", "you, to <agent> on 2026-11-03". */
  source: string;
  /** Why changehop cannot stand behind it, or null. */
  unsure: string | null;
  state: "waiting" | "approved";
  /** The person corrected it, or said that it is right. */
  confirmed: boolean;
  /** When it was approved, or found while it waits. */
  at: string;
}

const TEXT_MAX = 300;
const WHY_MAX = 300;

export const formatPastId = (seq: number) => `p${seq}`;

export function parsePastId(raw: string): number {
  const m = /^p?([1-9]\d{0,8})$/i.exec(raw.trim());
  if (!m) throw new BridgeError(`"${raw}" is not the number of a line, like p3.`, "Run `changehop learn show` to see the lines and their numbers.");
  return Number(m[1]);
}

type Row = Omit<PastLine, "id" | "confirmed"> & { confirmed: number };
const toLine = (r: Row): PastLine => ({ ...r, id: formatPastId(r.seq), confirmed: r.confirmed === 1 });

/** Lines still there (not deleted): about, features, decisions, rules, each in the order they were found. */
export function listPast(db: Db, state?: "waiting" | "approved"): PastLine[] {
  const rows = db
    .prepare(
      `SELECT seq, key, kind, text, why, origin, source, unsure, state, confirmed, coalesce(decided_at, found_at) AS at FROM past_lines
       WHERE state != 'deleted' ORDER BY CASE kind WHEN 'about' THEN 0 WHEN 'feature' THEN 1 WHEN 'decision' THEN 2 ELSE 3 END, seq`,
    )
    .all() as unknown as Row[];
  return rows.map(toLine).filter((l) => !state || l.state === state);
}

export function loadPast(db: Db, seq: number): PastLine {
  const line = listPast(db).find((l) => l.seq === seq);
  if (!line) throw new BridgeError(`There is no line ${formatPastId(seq)}.`, "Run `changehop learn show` to see the lines and their numbers.");
  return line;
}

/** How many new lines of a kind one reading adds, so that the person can really look at them all. */
const MOST: Record<PastKind, number> = { about: 1, feature: 25, decision: 25, rule: 15 };
const MOST_SAID = 20;

/**
 * Keep what was found as waiting lines. A line found before keeps its number
 * and what the person decided; a waiting one that is no longer found goes.
 */
export function storePast(db: Db, read: Pick<PastRead, "lines" | "origins">): { added: number; notShown: number } {
  return transaction(db, () => {
    const rows = new Map((db.prepare("SELECT seq, key, kind, origin, state, confirmed FROM past_lines").all() as unknown as Row[]).map((r) => [r.key, r]));
    const found = new Set(read.lines.map((l) => l.key));
    for (const r of rows.values()) {
      if ((r.state as string) === "waiting" && read.origins.includes(r.origin) && !found.has(r.key)) db.prepare("DELETE FROM past_lines WHERE seq = ?").run(r.seq);
    }
    let added = 0;
    let notShown = 0;
    // What the person said has its own limit; the numbers follow the order it is read in.
    const groups = [...PAST_KINDS.map((k) => read.lines.filter((l) => l.kind === k && l.origin !== "conversation")), read.lines.filter((l) => l.origin === "conversation")];
    for (const group of groups) {
      if (!group.length) continue;
      const fresh: FoundLine[] = [];
      let have = 0;
      for (const l of group) {
        const before = rows.get(l.key);
        if (!before) fresh.push(l);
        else if ((before.state as string) !== "deleted") {
          have++;
          if (!before.confirmed) db.prepare("UPDATE past_lines SET source = ?, unsure = ?, why = ? WHERE seq = ?").run(l.source, l.unsure, l.why, before.seq);
        }
      }
      const most = group[0]!.origin === "conversation" ? MOST_SAID : MOST[group[0]!.kind];
      const picked = mainOnes(fresh, Math.max(0, most - have));
      for (const l of picked) insert(db, l);
      added += picked.length;
      notShown += fresh.length - picked.length;
    }
    return { added, notShown };
  });
}

function insert(db: Db, l: FoundLine): void {
  db.prepare("INSERT INTO past_lines (key, kind, text, why, origin, source, unsure, state, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)").run(l.key, l.kind, l.text, l.why, l.origin, l.source, l.unsure, now());
}

function check(what: string, value: string, max: number, env: string[]): string {
  const text = cleanText(value).replace(/\s+/g, " ").trim();
  if (!text) throw new BridgeError(`${what} is empty.`, "Write one short sentence.");
  if (text.length > max) throw new BridgeError(`${what} has ${text.length} characters; the most is ${max}.`, "Make it one short sentence.");
  const secret = findSecret([{ field: what, value: text }], env);
  if (secret) throw new BridgeError(`${what} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`, "Say it without the value.");
  return text;
}

// ---------------------------------------------------------------------------
// The person's decisions. Only a person's interface calls these.
// ---------------------------------------------------------------------------

/** Correct a line. The person wrote it, so it is approved and no longer unsure. */
export function editPast(db: Db, seq: number, text: string, why: string | undefined, worktree: string): PastLine {
  loadPast(db, seq);
  const env = readEnvValues([worktree]);
  const newText = check("The line", text, TEXT_MAX, env);
  const newWhy = why === undefined ? null : check("The reason", why, WHY_MAX, env);
  db.prepare("UPDATE past_lines SET text = ?, why = ?, unsure = NULL, confirmed = 1, state = 'approved', decided_at = ? WHERE seq = ?").run(newText, newWhy, now(), seq);
  return loadPast(db, seq);
}

const byYou = () => `you, on ${now().slice(0, 10)}`;

/**
 * The person says that this line is right: approved, and no longer unsure. If
 * its source does not say it any more, it rests on the person's word from now on.
 */
export function keepPast(db: Db, seq: number, worktree?: string): PastLine {
  loadPast(db, seq);
  db.prepare("UPDATE past_lines SET unsure = NULL, confirmed = 1, state = 'approved', decided_at = ? WHERE seq = ?").run(now(), seq);
  const line = worktree === undefined ? undefined : approvedPast(db, worktree).find((l) => l.seq === seq);
  if (line?.mark) db.prepare("UPDATE past_lines SET origin = 'person', source = ? WHERE seq = ?").run(`${byYou()} (it was in ${line.source})`, seq);
  return loadPast(db, seq);
}

/** A line of the person's own. */
export function addPast(db: Db, kind: PastKind, text: string, why: string | undefined, worktree: string): PastLine {
  const env = readEnvValues([worktree]);
  const line = check("The line", text, TEXT_MAX, env);
  const reason = why === undefined ? null : check("The reason", why, WHY_MAX, env);
  const key = lineKey(kind, line);
  // The same words may be there already, also as a waiting or a deleted line.
  db.prepare(
    `INSERT INTO past_lines (key, kind, text, why, origin, source, unsure, state, confirmed, found_at, decided_at) VALUES (?, ?, ?, ?, 'person', ?, NULL, 'approved', 1, ?, ?)
     ON CONFLICT (key) DO UPDATE SET text = excluded.text, why = excluded.why, origin = 'person', source = excluded.source, unsure = NULL, state = 'approved', confirmed = 1, decided_at = excluded.decided_at`,
  ).run(key, kind, line, reason, byYou(), now(), now());
  return listPast(db).find((l) => l.key === key)!;
}

/** Take a line away for good. Its words are erased; the fingerprint keeps it from coming back. */
export function deletePast(db: Db, seq: number): void {
  loadPast(db, seq);
  db.prepare("UPDATE past_lines SET text = '', why = NULL, source = '', unsure = NULL, state = 'deleted', decided_at = ? WHERE seq = ?").run(now(), seq);
}

/** Let the waiting lines through: exactly those the person was shown. Unsure ones stay marked. */
export function approvePast(db: Db, seqs: number[] = listPast(db, "waiting").map((l) => l.seq)): number {
  return transaction(db, () => {
    let n = 0;
    for (const seq of seqs) n += Number(db.prepare("UPDATE past_lines SET state = 'approved', decided_at = ? WHERE seq = ? AND state = 'waiting'").run(now(), seq).changes);
    return n;
  });
}

// ---------------------------------------------------------------------------
// What agents get, as part of the project's story (core/projectstory.ts)
// ---------------------------------------------------------------------------

/** Of these commits, the ones none of whose files is there any more. */
function commitsGone(worktree: string, commits: string[]): Set<string> {
  const gone = new Set<string>();
  if (!commits.length) return gone;
  // A commit git no longer has would make it refuse them all.
  const known = [...objectIds(worktree, commits.map((c) => `${c}^{commit}`)).entries()].filter(([, id]) => id).map(([name]) => name.replace(/\^\{commit\}$/, ""));
  if (!known.length) return gone;
  const out = tryGit(worktree, ["-c", "core.quotePath=false", "log", "--no-walk=unsorted", "--name-only", "--format=%x00%H", ...known]) ?? "";
  for (const part of out.split("\0").filter(Boolean)) {
    const [sha, ...files] = part.split("\n").filter(Boolean) as [string, ...string[]];
    if (files.length && files.every((f) => !existsSync(join(worktree, f)))) for (const c of known) if (sha.startsWith(c)) gone.add(c);
  }
  return gone;
}

const commitOf = (l: PastLine) => (l.origin === "git" ? /^commit ([0-9a-f]+)/.exec(l.source)?.[1] ?? null : null);

/** What agents get: approved lines only, with a mark when their file no longer says it or their code is gone. */
export function approvedPast(db: Db, worktree: string): Array<PastLine & { mark: string | null }> {
  const lines = listPast(db, "approved");
  const files = new Map<string, Set<string>>();
  // A corrected line is the person's own, whatever the source says.
  const own = (l: PastLine) => l.origin === "person" || (l.confirmed && lineKey(l.kind, l.text) !== l.key);
  const gone = commitsGone(worktree, [...new Set(lines.filter((l) => !own(l)).map(commitOf).filter((c) => c !== null))]);
  const mark = (l: PastLine) => {
    if (own(l)) return null;
    const commit = commitOf(l);
    // Said already, in its unsure mark.
    if (commit) return gone.has(commit) && !/files are gone/.test(l.unsure ?? "") ? "its files are gone" : null;
    if (l.origin !== "document" && l.origin !== "instructions") return null;
    const file = l.source.replace(/:\d+$/, "");
    if (!files.has(file)) files.set(file, new Set(fileLines(worktree, file, l.origin).map((x) => x.key)));
    return files.get(file)!.has(l.key) ? null : "its source has changed";
  };
  return lines.map((l) => ({ ...l, mark: mark(l) }));
}

// ---------------------------------------------------------------------------
// suggest_past: the person's own agent writes lines, in a session they opened
// ---------------------------------------------------------------------------

const ASKED = "past_asked_at";
const OPEN_FOR_MS = 24 * 3600_000;
const MOST_SUGGESTED = 40;

/** The person asked an agent for lines; suggest_past works for a day. */
export function allowSuggestions(db: Db, at = new Date()): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(ASKED, at.toISOString());
}

export const suggestInputSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            kind: z.enum(PAST_KINDS),
            text: z.string().describe("One short sentence."),
            why: z.string().optional().describe("The reason, if the source gives one."),
            source: z.string().describe('Where it says so: "path/file.md:12" or a commit id.'),
          })
          .strict(),
      )
      .min(1)
      .max(MOST_SUGGESTED),
  })
  .strict();

/** The source as changehop writes it, or null when there is no such thing in the project. */
function realSource(worktree: string, raw: string): string | null {
  const source = cleanText(raw).trim();
  if (/^(commit )?[0-9a-f]{7,40}$/i.test(source)) {
    const id = objectIds(worktree, [`${source.replace(/^commit /i, "")}^{commit}`]);
    const full = [...id.values()][0];
    return full ? `commit ${full.slice(0, 10)}` : null;
  }
  const m = /^(.+?)(?::(\d+)(?:-\d+)?)?$/.exec(source);
  if (!m) return null;
  const file = normalize(m[1]!);
  if (isAbsolute(file) || file === ".." || file.startsWith(`..${sep}`) || isSecretFile(basename(file))) return null;
  try {
    const path = join(worktree, file);
    if (!lstatSync(path).isFile() || relative(realpathSync(worktree), realpathSync(path)).startsWith("..")) return null;
    // Only what git tracks: an ignored file may hold anything.
    if (!tryGit(worktree, ["ls-files", "--", file])) return null;
    if (m[2] === undefined) return file;
    const lines = readFileSync(path, "utf8").split("\n").length;
    return Number(m[2]) >= 1 && Number(m[2]) <= lines ? `${file}:${Number(m[2])}` : null;
  } catch {
    return null;
  }
}

export function suggestPast(ctx: { db: Db; agentId: string; root: string; worktree: string }, raw: unknown): { saved: number; known: number } {
  const { db, agentId, worktree, root } = ctx;
  const asked = db.prepare("SELECT value FROM settings WHERE key = ?").get(ASKED) as { value: string } | undefined;
  if (!asked || Date.now() - Date.parse(asked.value) > OPEN_FOR_MS) {
    throw new BridgeError("suggest_past was not saved: the person has not asked for it.", "Only after the person ran `changehop learn ask` in their terminal. Use save_progress for your own notes.");
  }
  const parsed = suggestInputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new BridgeError(`suggest_past was not saved: ${issues}.`, `Send up to ${MOST_SUGGESTED} lines, each with kind (${PAST_KINDS.join(", ")}), text and source. Nothing was stored.`);
  }
  const env = readEnvValues([root, worktree]);
  const who = listAgents(db).find((a) => a.id === agentId)?.displayName ?? agentId;
  const lines = parsed.data.lines.map((l, i): FoundLine => {
    const text = check(`lines[${i}].text`, l.text, TEXT_MAX, env);
    const why = l.why === undefined ? null : check(`lines[${i}].why`, l.why, WHY_MAX, env);
    const source = realSource(worktree, l.source);
    if (!source) {
      throw new BridgeError(`suggest_past was not saved: lines[${i}].source "${l.source.slice(0, 100)}" is not a line of a file git tracks here, or a commit of this project.`, 'Give each line a real source, like "README.md:12" or a commit id, and send them all again. Nothing was stored.');
    }
    return { key: lineKey(l.kind, text), kind: l.kind, text, why, origin: "agent", source, unsure: `${who} wrote it from this source; nobody has checked it` };
  });
  return transaction(db, () => {
    let saved = 0;
    for (const l of lines) {
      if (db.prepare("SELECT 1 FROM past_lines WHERE key = ?").get(l.key)) continue;
      insert(db, l);
      saved++;
    }
    return { saved, known: lines.length - saved };
  });
}

