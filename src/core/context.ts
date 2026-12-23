import { isDataPath } from "./location.js";
/**
 * Phase 3: the project map and the brief a fresh agent starts from. The
 * brief points to files and lines; it never pastes code, and the agent asks
 * for more with get_context.
 *
 * The approval rule holds here too: a brief contains facts changehop reads from
 * the code and git, approved changes, the person's own decisions, and the
 * calling agent's own requests. Other agents' pending changes, requests and
 * reports appear only in a handoff, which the person reads and confirms first.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { listAgents } from "./agents.js";
import { trustFilter } from "./approval.js";
import { readBackend, type Endpoint as CodeEndpoint, type Unread } from "./backend.js";
import { formatId, hydrateMany, type Change, type ChangeRow } from "./changes.js";
import { approvedShapes, scanFile, segmentsOf, sourceFiles } from "./contract/check.js";
import type { ApiCall } from "./contract/frontend.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { currentBranch, currentCommit, tryGit } from "./git.js";
import { itemLine } from "./itemtext.js";
import { routeKey } from "./routes.js";
import { findSecret, readEnvValues, redactSecrets } from "./secrets.js";
import { SCHEMA_FILE } from "./unlisted.js";
import { findUnpublished } from "./unpublished.js";
import { readerView } from "./updates.js";
import { agentWork, openRequests } from "./work.js";

export interface ContextScope {
  db: Db;
  root: string;
  worktree: string;
  /** Who the brief is for. */
  agentId: string;
  task?: string | null | undefined;
}

// ---------------------------------------------------------------------------
// The project map, read from the code and git
// ---------------------------------------------------------------------------

interface MapCall extends ApiCall {
  routes: string[];
}

export interface ProjectMap {
  branch: string;
  commit: string | null;
  /** Uncommitted files, without changehop's own setup files. */
  uncommitted: string[];
  /** Uncommitted files that only hold changehop's setup (agent configs, rules, hooks, the .gitignore line). */
  setupFiles: number;
  routes: CodeEndpoint[];
  unread: Unread[];
  calls: MapCall[];
  backend: string[];
  frontend: string[];
  /** Other files worth knowing: package.json, schema files, .env.example, pages. */
  other: Array<{ file: string; why: string }>;
  packages: Array<{ name: string; version: string }>;
  lines: (file: string) => number | null;
}

const PAGE = /\.(html|vue|svelte|astro)$/;
const ENV_EXAMPLE = /(^|\/)\.env\.(example|sample|template)$/;

function allFiles(worktree: string): string[] {
  const out = tryGit(worktree, ["ls-files", "--cached", "--others", "--exclude-standard"]);
  return out ? [...new Set(out.split("\n").filter(Boolean))].filter((f) => !isDataPath(f)).sort() : [];
}

export const routeLabel = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

function callMatches(call: ApiCall, route: CodeEndpoint): boolean {
  if (call.external || !call.segments) return false;
  if (call.method && route.method !== "ANY" && call.method !== route.method) return false;
  const r = segmentsOf(route.path);
  const c = call.segments;
  const same = (a: string, b: string) => a.startsWith(":") || b.startsWith(":") || a === b;
  if (call.prefixUnknown) {
    if (c.length > r.length) return false;
    const off = r.length - c.length;
    return c.every((s, i) => same(s, r[off + i]!));
  }
  return c.length === r.length && c.every((s, i) => same(s, r[i]!));
}

export function projectMap(worktree: string): ProjectMap {
  const files = sourceFiles(worktree);
  const api = readBackend(files.backend.map((file) => ({ file, text: readFileSync(join(worktree, file), "utf8") })));
  const routes = [...api.endpoints].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const calls: MapCall[] = [];
  for (const file of files.frontend) {
    try {
      for (const call of scanFile(worktree, file).calls) {
        if (call.external) continue;
        calls.push({ ...call, routes: routes.filter((r) => callMatches(call, r)).map(routeLabel) });
      }
    } catch {
      // A file changehop cannot parse simply has no calls in the map.
    }
  }
  const lineCache = new Map<string, number | null>();
  const lines = (file: string) => {
    if (!lineCache.has(file)) {
      try {
        const path = join(worktree, file);
        lineCache.set(file, statSync(path).size > 4 * 1024 * 1024 ? null : readFileSync(path, "utf8").replace(/\n$/, "").split("\n").length);
      } catch {
        lineCache.set(file, null);
      }
    }
    return lineCache.get(file)!;
  };

  const everything = allFiles(worktree);
  const frontDirs = new Set(files.frontend.map((f) => dirname(f)));
  const other: ProjectMap["other"] = [];
  for (const file of everything) {
    if (basename(file) === "package.json" && !file.includes("node_modules/")) other.push({ file, why: "packages and scripts" });
    else if (SCHEMA_FILE.test(file)) other.push({ file, why: "database schema or migration" });
    else if (ENV_EXAMPLE.test(file)) other.push({ file, why: "environment variable names (never values)" });
    else if (PAGE.test(file) && frontDirs.has(dirname(file))) other.push({ file, why: "page markup" });
  }

  const packages: ProjectMap["packages"] = [];
  const pkgPath = join(worktree, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: Record<string, string> };
      for (const [name, version] of Object.entries(pkg.dependencies ?? {})) packages.push({ name, version: String(version) });
    } catch {
      // An unreadable package.json lists no packages.
    }
  }

  const status = tryGit(worktree, ["status", "--porcelain", "--untracked-files=all"]) ?? "";
  const changed = status
    .split("\n")
    .filter(Boolean)
    // tryGit trims the output, so the first line may have lost the leading space of its status.
    .map((l) => (l.match(/^[ MADRCUT?!]{1,2} (.+)$/)?.[1] ?? l).replace(/^.* -> /, "").replace(/^"|"$/g, ""))
    .filter((f) => !isDataPath(f));
  const setup = changed.filter((f) => isBridgeSetup(worktree, f));
  const uncommitted = changed.filter((f) => !setup.includes(f));
  return { branch: currentBranch(worktree), commit: currentCommit(worktree), uncommitted, setupFiles: setup.length, routes, unread: api.unread, calls, backend: files.backend, frontend: files.frontend, other, packages, lines };
}

/**
 * A file \`changehop init\` wrote or changed: it names changehop's server, hooks or
 * rules, or (.gitignore) its only change is ignoring .changehop/. Read by
 * content, so the core does not need to know each agent's file names.
 */
function isBridgeSetup(worktree: string, file: string): boolean {
  if (basename(file) === ".gitignore") {
    const diff = tryGit(worktree, ["diff", "--no-color", "-U0", "HEAD", "--", file]);
    const tracked = tryGit(worktree, ["ls-files", "--error-unmatch", "--", file]) !== null;
    const added = tracked
      ? (diff ?? "").split("\n").filter((l) => /^[+-](?![+-])/.test(l)).map((l) => l.slice(1).trim())
      : readText(join(worktree, file)).split("\n").map((l) => l.trim());
    return added.length > 0 && added.every((l) => l === "" || l.startsWith("#") || l === ".changehop/" || l === ".changehop" || l === ".bridge/" || l === ".bridge");
  }
  const text = readText(join(worktree, file));
  return /(?:CHANGEHOP|BRIDGE)_AGENT|\b(?:changehop|bridge)(\.js)?\\?"? (hook (stop|prompt|edit|deliver)|mcp)\b|"(?:changehop|bridge)" MCP server/.test(text);
}

function readText(path: string): string {
  try {
    return statSync(path).size > 1024 * 1024 ? "" : readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// The decision log
// ---------------------------------------------------------------------------

export interface DecisionRecord {
  /** "d3" for the person's decisions, the change id for a change's. */
  id: string;
  by: "person" | string;
  decision: string;
  why: string | null;
  files: string[];
  createdAt: string;
}

export const decisionInputSchema = z
  .object({
    decision: z.string().trim().min(1, "must not be empty").max(300, "must be at most 300 characters"),
    why: z.string().trim().min(1, "must not be empty").max(500, "must be at most 500 characters").nullable().optional(),
    files: z.array(z.string().trim().min(1).max(500)).max(20, "must list at most 20 files").optional(),
  })
  .strict();

/** Record one of the person's decisions. Only the CLI calls this. */
export function addDecision(db: Db, raw: { decision: string; why?: string | null; files?: string[] }, worktree?: string): DecisionRecord {
  const input = decisionInputSchema.parse(raw);
  const secret = findSecret(
    [
      { field: "the decision", value: input.decision },
      ...(input.why ? [{ field: "the reason", value: input.why }] : []),
    ],
    worktree ? readEnvValues([worktree]) : [],
  );
  if (secret) {
    throw new BridgeError(`The decision was not saved: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`, "Say it without the value, then run it again.");
  }
  const result = db
    .prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at) VALUES (NULL, ?, ?, ?, ?)")
    .run(input.decision, input.why ?? null, JSON.stringify(input.files ?? []), now());
  return listDecisions(db).find((d) => d.id === `d${Number(result.lastInsertRowid)}`)!;
}

/**
 * The decision log, newest first: the person's decisions, and decisions
 * recorded with changes once those are approved (and the approval holds).
 */
export function listDecisions(db: Db): DecisionRecord[] {
  const rows = db
    .prepare(
      `SELECT d.seq, d.change_seq, d.decision, d.why, d.files, d.created_at, c.approved_at FROM decisions d
       LEFT JOIN changes c ON c.seq = d.change_seq ORDER BY d.seq DESC`,
    )
    .all() as Array<{ seq: number; change_seq: number | null; decision: string; why: string | null; files: string; created_at: string; approved_at: string | null }>;
  const trusted = trustFilter(db);
  return rows
    .filter((r) => r.change_seq === null || (r.approved_at !== null && trusted(r.change_seq)))
    .map((r) => ({
      id: r.change_seq === null ? `d${r.seq}` : formatId(r.change_seq),
      by: r.change_seq === null ? "person" : formatId(r.change_seq),
      decision: r.decision,
      why: r.why,
      files: JSON.parse(r.files) as string[],
      createdAt: r.change_seq === null ? r.created_at : r.approved_at!,
    }));
}

// ---------------------------------------------------------------------------
// Approved changes
// ---------------------------------------------------------------------------

/** Approved changes whose approval holds, newest first. */
function approvedChanges(db: Db, limit: number): Change[] {
  const rows = db
    .prepare("SELECT * FROM changes WHERE approved_at IS NOT NULL AND status IN ('approved', 'superseded') ORDER BY seq DESC LIMIT ?")
    .all(limit * 3) as unknown as ChangeRow[];
  const trusted = trustFilter(db);
  return hydrateMany(db, rows.filter((r) => trusted(r.seq))).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Task matching
// ---------------------------------------------------------------------------

const STOP = new Set(["the", "and", "for", "with", "add", "each", "new", "make", "from", "into", "this", "that", "page", "button", "feature", "api", "app", "use", "show", "list", "get", "set", "can", "should", "when"]);

function stem(word: string): string {
  return word.length > 4 ? word.replace(/(ies)$/, "y").replace(/(es|s)$/, "") : word;
}

function taskWords(task: string | null | undefined): string[] {
  if (!task) return [];
  return [...new Set(task.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem))];
}

function matchesWords(text: string, words: string[]): boolean {
  const parts = text.toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length >= 3).map(stem);
  return words.some((w) => parts.some((p) => p === w || (w.length >= 4 && (p.startsWith(w) || w.startsWith(p)) && Math.min(p.length, w.length) >= 4)));
}

// ---------------------------------------------------------------------------
// The brief
// ---------------------------------------------------------------------------

const SHAPE_MAX = 100;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function name(db: Db, id: string): string {
  return listAgents(db).find((a) => a.id === id)?.displayName ?? id;
}

function apiLine(r: CodeEndpoint, width: number): string {
  const where = `${r.file}:${r.line}`;
  const shape = r.response === null ? "(response not readable from the code)" : r.response === "none" ? "(no body)" : cut(r.response, SHAPE_MAX);
  return `  ${`${r.method} ${r.path}`.padEnd(width)}  ${where.padEnd(18)}  → ${shape}`;
}

function grouped(list: string[], max = 4): string {
  return list.length <= max ? list.join(", ") : `${list.slice(0, max).join(", ")} and ${list.length - max} more`;
}

interface KeyFile {
  file: string;
  why: string;
  score: number;
}

function keyFiles(map: ProjectMap): KeyFile[] {
  const out = new Map<string, KeyFile>();
  const add = (file: string, why: string, score: number) => {
    const at = out.get(file);
    if (at) {
      at.why = `${at.why}; ${why}`;
      at.score += score;
    } else out.set(file, { file, why, score });
  };
  const byFile = new Map<string, CodeEndpoint[]>();
  for (const r of map.routes) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  for (const [file, rs] of byFile) add(file, `defines ${plural(rs.length, "route")}`, 100 + rs.length);
  const used = new Map<string, number>();
  for (const r of map.routes) for (const d of r.deps) if (d !== r.file) used.set(d, (used.get(d) ?? 0) + 1);
  for (const [file, n] of used) add(file, `data and helpers the route handlers use (${plural(n, "route")})`, 50 + n);
  const callsByFile = new Map<string, number[]>();
  for (const c of map.calls) callsByFile.set(c.file, [...(callsByFile.get(c.file) ?? []), c.line]);
  for (const [file, lines] of callsByFile) add(file, `${plural(lines.length, "API call")} (lines ${grouped(lines.map(String), 8)})`, 80 + lines.length);
  for (const o of map.other) add(o.file, o.why, o.why === "page markup" ? 40 : 30);
  for (const file of map.backend) if (!out.has(file)) add(file, "backend code", 10);
  return [...out.values()].sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}

interface Unfinished {
  lines: string[];
}

function unfinished(scope: ContextScope, map: ProjectMap): Unfinished {
  const { db, agentId, worktree, root } = scope;
  const lines: string[] = [];
  const open = openRequests(db, agentId, worktree, 5);
  if (open.length) lines.push(`Your open requests: ${open.map((q) => `${q.id} "${cut(q.text.replace(/\s+/g, " "), 120)}"`).join("; ")}`);
  const updates = readerView(db, agentId, false).items.filter((i) => i.kind === "update");
  if (updates.length) lines.push(`Approved updates you have not applied: ${updates.map((u) => u.id).join(", ")} (call get_updates).`);
  const rejected = readerView(db, agentId, false).items.filter((i) => i.kind === "rejected");
  if (rejected.length) lines.push(`Your changes the person rejected: ${rejected.map((u) => u.id).join(", ")} (call get_updates for the note).`);
  const pending = db.prepare("SELECT seq, from_agent, summary FROM changes WHERE status = 'pending' ORDER BY seq").all() as Array<{ seq: number; from_agent: string; summary: string }>;
  const mine = pending.filter((p) => p.from_agent === agentId);
  const others = pending.length - mine.length;
  if (mine.length) lines.push(`Your changes waiting for the person's approval: ${mine.map((p) => `${formatId(p.seq)} ${cut(p.summary, 80)}`).join("; ")}`);
  if (others) lines.push(`Waiting for the person's approval: ${plural(others, "change")} (not shown until approved).`);
  try {
    const unpublished = findUnpublished(db, root, worktree);
    if (unpublished.items.length) lines.push(`Backend changes in this checkout not published yet: ${grouped(unpublished.items.map((i) => i.endpoint), 5)} (publish them with publish_change).`);
  } catch {
    // Not knowing is not unfinished work; changehop pending reports it.
  }
  if (map.uncommitted.length) lines.push(`Uncommitted files: ${grouped(map.uncommitted, 8)}.`);
  return { lines };
}

/** The brief: about 100 lines at most, pointing to files and lines. */
export function projectBrief(scope: ContextScope, map: ProjectMap = projectMap(scope.worktree)): string {
  const { db, agentId } = scope;
  const out: string[] = [];
  out.push(`Project brief for ${name(db, agentId)}, from changehop. It points to files and lines instead of pasting code: open only what you need, and call get_context for more (see the end).`);
  out.push("");
  const commit = map.commit ? `commit ${map.commit.slice(0, 7)}` : "no commit yet";
  const setup = map.setupFiles ? ` (${map.uncommitted.length ? "and " : ""}${plural(map.setupFiles, "changehop setup file")}${map.uncommitted.length ? "" : " not committed"})` : "";
  out.push(`Where: branch ${map.branch}, ${commit}; ${map.uncommitted.length ? plural(map.uncommitted.length, "uncommitted file") : "no uncommitted work"}${setup}.`);

  out.push("", "What is built");
  const routeFiles = [...new Set(map.routes.map((r) => r.file))];
  out.push(map.routes.length ? `- Backend: ${plural(map.routes.length, "route")} in ${grouped(routeFiles)}.` : "- Backend: changehop found no API routes in the code.");
  const callFiles = [...new Set(map.calls.map((c) => c.file))];
  if (map.calls.length) out.push(`- Frontend: ${plural(map.calls.length, "API call")} in ${grouped(callFiles)}.`);
  if (map.packages.length) out.push(`- Packages: ${grouped(map.packages.map((p) => `${p.name} ${p.version}`), 8)}.`);
  const approved = approvedChanges(db, 5);
  if (approved.length) out.push(`- Last approved changes: ${approved.map((c) => `${c.id} ${cut(c.summary, 80)} (${name(db, c.fromAgent)})`).join("; ")}`);
  const work = agentWork(db, agentId);
  const done = (work?.requests ?? []).flatMap((q) => q.items).slice(0, 3);
  if (done.length) out.push(`- What you reported doing: ${done.map((i) => cut(i.did, 80)).join("; ")}`);
  if (map.unread.length) out.push(`- changehop could not read ${plural(map.unread.length, "part")} of the backend; get_context section "api" lists them.`);

  const words = taskWords(scope.task);
  if (words.length) {
    const routes = map.routes.filter((r) => matchesWords(r.path, words));
    const calls = map.calls.filter((c) => c.routes.some((label) => routes.some((r) => routeLabel(r) === label)) || matchesWords(c.url, words));
    const files = keyFiles(map).filter((f) => matchesWords(f.file, words));
    if (routes.length || calls.length || files.length) {
      out.push("", `Most relevant to your task ("${cut(scope.task!.trim(), 100)}")`);
      for (const r of routes.slice(0, 8)) out.push(`- ${routeLabel(r)}: ${r.file}:${r.line}-${r.endLine}`);
      for (const c of calls.slice(0, 8)) out.push(`- ${c.file}:${c.line} calls ${c.method ?? "?"} ${c.routes[0]?.split(" ")[1] ?? c.url}`);
      for (const f of files.slice(0, 4)) out.push(`- ${f.file}: ${f.why}`);
    } else {
      out.push("", `Nothing in the code matches your task ("${cut(scope.task!.trim(), 100)}") by name yet, so start from the API map and key files below.`);
    }
  }

  if (map.routes.length) {
    out.push("", "API map, from the code (response shapes cut at 100 characters)");
    const width = Math.max(...map.routes.map((r) => routeLabel(r).length));
    for (const r of map.routes.slice(0, 40)) out.push(apiLine(r, width));
    if (map.routes.length > 40) out.push(`  … and ${map.routes.length - 40} more: get_context section "api".`);
  }

  const files = keyFiles(map);
  if (files.length) {
    out.push("", "Key files");
    for (const f of files.slice(0, 12)) {
      const n = map.lines(f.file);
      out.push(`- ${f.file}${n === null ? "" : ` (${plural(n, "line")})`}: ${f.why}`);
    }
    if (files.length > 12) out.push(`- … and ${files.length - 12} more: get_context section "files".`);
  }

  const decisions = listDecisions(db).slice(0, 10);
  if (decisions.length) {
    out.push("", "Decisions to keep, newest first");
    for (const d of decisions) out.push(`- ${d.decision.replace(/\.$/, "")}.${d.why ? ` Why: ${d.why}` : ""}${d.by === "person" ? "" : ` (${d.by})`}`);
  }

  const items = approved.flatMap((c) => c.items.map((i) => ({ ...i, id: c.id }))).slice(0, 10);
  if (items.length) {
    out.push("", "Beyond the API (approved)");
    for (const i of items) out.push(`- ${i.id}: ${itemLine(i)}`);
  }

  const left = unfinished(scope, map);
  out.push("", "Unfinished");
  out.push(...(left.lines.length ? left.lines.map((l) => `- ${l}`) : ["- Nothing: no open requests, updates or unpublished changes for you."]));

  out.push("", "Ask for more (get_context)");
  const example = map.routes.find((r) => r.method !== "GET") ?? map.routes[0];
  out.push(`- One endpoint: get_context with endpoint: "${example ? routeLabel(example) : "GET /api/example"}" (where it is, its shapes, who calls it).`);
  out.push(`- One file: get_context with file: "${files[0]?.file ?? "path/to/file"}" (its routes, calls, changes and decisions).`);
  out.push('- A whole section: get_context with section: "api", "files", "decisions", "work" or "changes".');
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// get_context
// ---------------------------------------------------------------------------

export const SECTIONS = ["api", "files", "decisions", "work", "changes"] as const;

export const contextInputSchema = z
  .object({
    task: z.string().trim().max(500, "must be at most 500 characters").optional().describe("Optional. What you are about to do, in a sentence; the brief puts the matching routes and files first."),
    section: z.string().trim().optional().describe('Optional. One section in full: "api", "files", "decisions", "work" or "changes".'),
    endpoint: z.string().trim().max(300).optional().describe('Optional. One endpoint, e.g. "POST /api/orders": where it is defined, its shapes, the version other agents last got, who calls it and the files it uses.'),
    file: z.string().trim().max(500).optional().describe('Optional. One file, e.g. "backend/store.js": its routes, the calls in it, and the published changes and decisions that name it.'),
  })
  .strict();

function sectionText(scope: ContextScope, map: ProjectMap, section: string): string {
  const { db } = scope;
  switch (section) {
    case "api": {
      const lines = [`API map, from the code: ${plural(map.routes.length, "route")}, full shapes.`];
      for (const r of map.routes) {
        lines.push(`${routeLabel(r)}  ${r.file}:${r.line}-${r.endLine}`);
        if (r.request && r.request !== "none") lines.push(`  request:  ${r.request}`);
        lines.push(`  response: ${r.response ?? `(not readable: ${r.why ?? "unknown"})`}`);
      }
      if (map.unread.length) lines.push("", "Not readable:", ...map.unread.map((u) => `- ${u.file}${u.line ? `:${u.line}` : ""}: ${u.reason}`));
      return lines.join("\n");
    }
    case "files":
      return ["Key files, most important first.", ...keyFiles(map).map((f) => `- ${f.file}${map.lines(f.file) === null ? "" : ` (${plural(map.lines(f.file)!, "line")})`}: ${f.why}`)].join("\n");
    case "decisions": {
      const list = listDecisions(db);
      if (!list.length) return "No decisions recorded yet. The person adds them with `changehop decision add`; agents add them to publish_change.";
      return ["Decisions, newest first.", ...list.map((d) => `- ${d.id}: ${d.decision.replace(/\.$/, "")}.${d.why ? ` Why: ${d.why}` : ""}${d.files.length ? ` Files: ${d.files.join(", ")}` : ""}`)].join("\n");
    }
    case "work": {
      const left = unfinished(scope, map).lines;
      return left.length ? ["Unfinished:", ...left.map((l) => `- ${l}`)].join("\n") : "Nothing unfinished: no open requests, updates or unpublished changes for you.";
    }
    case "changes": {
      const list = approvedChanges(db, 30);
      if (!list.length) return "No approved changes yet.";
      return [
        "Approved changes, newest first.",
        ...list.flatMap((c) => [
          `- ${c.id} from ${name(db, c.fromAgent)}: ${c.summary} Why: ${c.reason}`,
          ...(c.endpoints.length ? [`  endpoints: ${c.endpoints.map((e) => `${e.method} ${e.path}${e.breaking ? " (breaking)" : ""}`).join(", ")}`] : []),
          ...c.items.map((i) => `  ${itemLine(i)}`),
          `  files: ${c.files.join(", ")}`,
        ]),
      ].join("\n");
    }
    default:
      throw new BridgeError(`get_context: section must be one of ${SECTIONS.join(", ")}, not "${section}".`, "Call get_context again with one of those, or with no arguments for the brief.");
  }
}

function endpointText(scope: ContextScope, map: ProjectMap, raw: string): string {
  const m = raw.match(/^\s*([A-Za-z]+)\s+(\/\S*)\s*$/);
  if (!m) throw new BridgeError(`get_context: endpoint must look like "POST /api/orders", not "${raw}".`, "Call get_context again with a method and a path.");
  const key = routeKey(m[1]!.toUpperCase(), m[2]!);
  const route = map.routes.find((r) => routeKey(r.method, r.path) === key);
  if (!route) {
    const path = segmentsOf(m[2]!);
    const close = map.routes.filter((r) => segmentsOf(r.path)[path.length > 1 ? 1 : 0] === path[path.length > 1 ? 1 : 0]).map(routeLabel);
    throw new BridgeError(
      `get_context: the code has no route ${m[1]!.toUpperCase()} ${m[2]}.`,
      `Routes the code has: ${grouped(close.length ? close : map.routes.map(routeLabel), 12)}. If you are adding it, the API map in the brief shows where the others are defined.`,
    );
  }
  const lines = [`${routeLabel(route)}: defined in ${route.file} lines ${route.line}-${route.endLine}.`];
  lines.push(`Request (from the code): ${route.request ?? "(could not be told)"}`);
  lines.push(`Response (from the code): ${route.response ?? `(not readable: ${route.why ?? "unknown"})`}`);
  const approved = approvedShapes(scope.db).find((s) => routeKey(s.method, s.path) === key);
  lines.push(approved ? `Last approved version (${approved.id}): request ${approved.request}; response ${approved.response}` : "No approved version yet: no agent has published this endpoint through changehop.");
  const callers = map.calls.filter((c) => c.routes.includes(routeLabel(route)));
  lines.push(callers.length ? `Called from: ${callers.map((c) => `${c.file}:${c.line}`).join(", ")}` : "Called from: no frontend call changehop could find.");
  const uses = route.deps.filter((d) => d !== route.file);
  if (uses.length) lines.push(`Uses: ${uses.join(", ")}`);
  return lines.join("\n");
}

function fileText(scope: ContextScope, map: ProjectMap, raw: string): string {
  const file = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (file.startsWith("/") || file.split("/").includes("..")) {
    throw new BridgeError(`get_context: "${raw}" is not inside the repository.`, "Give a path relative to the repository root, e.g. backend/store.js.");
  }
  const n = map.lines(file);
  if (n === null) throw new BridgeError(`get_context: there is no file ${file} in this checkout.`, 'Call get_context with section: "files" to see the key files.');
  const lines = [`${file}: ${plural(n, "line")}.`];
  const defined = map.routes.filter((r) => r.file === file);
  if (defined.length) lines.push(`Routes defined here: ${defined.map((r) => `${routeLabel(r)} (lines ${r.line}-${r.endLine})`).join(", ")}`);
  const users = map.routes.filter((r) => r.file !== file && r.deps.includes(file));
  if (users.length) lines.push(`The handlers of these routes use it: ${users.map(routeLabel).join(", ")}`);
  const calls = map.calls.filter((c) => c.file === file);
  if (calls.length) lines.push(`API calls: ${calls.map((c) => `line ${c.line} ${c.method ?? "?"} ${c.routes[0]?.split(" ")[1] ?? c.url}`).join(", ")}`);
  const changes = approvedChanges(scope.db, 50).filter((c) => c.files.includes(file) || c.items.some((i) => i.file === file));
  if (changes.length) lines.push(`Approved changes that list it: ${changes.slice(0, 10).map((c) => `${c.id} ${cut(c.summary, 80)}`).join("; ")}`);
  const decisions = listDecisions(scope.db).filter((d) => d.files.includes(file));
  if (decisions.length) lines.push(`Decisions that name it: ${decisions.map((d) => `${d.id} ${d.decision}`).join("; ")}`);
  if (lines.length === 1) lines.push("changehop knows nothing else about it: no routes, API calls, approved changes or decisions.");
  return lines.join("\n");
}

/** get_context: a waiting handoff first, else the brief, or the part asked for. */
export function getContext(scope: ContextScope, raw: unknown): string {
  const parsed = contextInputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new BridgeError(`get_context: ${issue.path.join(".") || "input"} ${issue.message}.`, "Call get_context with no arguments for the brief, or with one of task, section, endpoint or file.");
  }
  const args = parsed.data;
  const asked = [args.section, args.endpoint, args.file].filter((x) => x !== undefined).length;
  if (asked > 1) throw new BridgeError("get_context: ask for one of section, endpoint or file at a time.", "Call get_context once for each.");

  if (!asked) {
    const handoff = takeHandoff(scope.db, scope.agentId);
    if (handoff) return handoff;
  }
  const map = projectMap(scope.worktree);
  const withTask = { ...scope, task: args.task ?? scope.task ?? null };
  if (args.section !== undefined) return sectionText(withTask, map, args.section);
  if (args.endpoint !== undefined) return endpointText(withTask, map, args.endpoint);
  if (args.file !== undefined) return fileText(withTask, map, args.file);
  return projectBrief(withTask, map);
}

// ---------------------------------------------------------------------------
// Handoff
// ---------------------------------------------------------------------------

export interface HandoffInput {
  db: Db;
  root: string;
  worktree: string;
  to: string;
  from?: string | null | undefined;
  task?: string | null | undefined;
}

/** What only a handoff may pass on: the other agent's requests, reports and unfinished work. Built for the person to read first. */
function fromSession(db: Db, from: string, root: string): string[] {
  const who = name(db, from);
  const work = agentWork(db, from);
  const lines = ["", `From ${who}'s session (shown because you are handing off)`];
  const requests = (work?.requests ?? []).slice(0, 5);
  if (requests.length) {
    lines.push(`- What you asked ${who}, newest first:`);
    for (const q of requests) {
      lines.push(`  ${who}'s session: ${q.id} "${cut(q.text.replace(/\s+/g, " "), 200)}"`);
      for (const i of q.items) lines.push(`    did: ${cut(i.did, 160)}${i.files.length ? ` (${i.files.map((f) => f.path).join(", ")})` : ""}`);
      if (!q.items.length) lines.push("    nothing reported for it");
    }
  } else lines.push(`- changehop has no record of what you asked ${who}.`);
  for (const f of (work?.flags ?? []).slice(0, 5)) lines.push(`- Flag: ${f.text}`);
  const pending = db.prepare("SELECT seq, summary FROM changes WHERE from_agent = ? AND status = 'pending' ORDER BY seq").all(from) as Array<{ seq: number; summary: string }>;
  if (pending.length) lines.push(`- ${who}'s changes still waiting for your approval: ${pending.map((p) => `${formatId(p.seq)} ${cut(p.summary, 80)}`).join("; ")}`);
  const worktrees = [...new Set((work?.requests ?? []).map((q) => q.worktree))];
  for (const wt of worktrees.slice(0, 2)) {
    try {
      const unpublished = findUnpublished(db, root, wt);
      if (unpublished.items.length) lines.push(`- Backend changes in ${who}'s checkout not published: ${grouped(unpublished.items.map((i) => i.endpoint), 5)}`);
    } catch {
      // Unknown is not reported as unfinished.
    }
  }
  return lines;
}

/** The handoff brief for the person to read. Nothing is stored until saveHandoff. */
export function handoffBrief(input: HandoffInput): string {
  const { db } = input;
  const agents = listAgents(db);
  for (const id of [input.to, input.from].filter((x): x is string => Boolean(x))) {
    if (!agents.some((a) => a.id === id)) {
      throw new BridgeError(`There is no agent called "${id}".`, `Use one of: ${agents.map((a) => a.id).join(", ") || "none yet; run `changehop init`"}.`);
    }
  }
  if (input.from === input.to) throw new BridgeError("--from and the receiving agent are the same.", "Hand off from one agent to another.");
  const lines = [projectBrief({ db, root: input.root, worktree: input.worktree, agentId: input.to, task: input.task })];
  if (input.task) lines.splice(0, 0, `Task: ${input.task.trim()}`, "");
  if (input.from) lines.push(...fromSession(db, input.from, input.root));
  const text = lines.join("\n");
  return redactSecrets(text, readEnvValues([input.worktree, input.root])).text;
}

export function saveHandoff(db: Db, input: { to: string; from?: string | null | undefined; task?: string | null | undefined; brief: string }): number {
  return transaction(db, () => {
    // A newer handoff replaces one the agent has not picked up.
    db.prepare("UPDATE handoffs SET picked_up_at = ? WHERE to_agent = ? AND picked_up_at IS NULL").run(`replaced ${now()}`, input.to);
    const result = db
      .prepare("INSERT INTO handoffs (to_agent, from_agent, task, brief, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(input.to, input.from ?? null, input.task ?? null, input.brief, now());
    return Number(result.lastInsertRowid);
  });
}

/** The handoff waiting for this agent, marked picked up. */
function takeHandoff(db: Db, agentId: string): string | null {
  return transaction(db, () => {
    const row = db.prepare("SELECT seq, from_agent, brief, created_at FROM handoffs WHERE to_agent = ? AND picked_up_at IS NULL ORDER BY seq DESC LIMIT 1").get(agentId) as
      | { seq: number; from_agent: string | null; brief: string; created_at: string }
      | undefined;
    if (!row) return null;
    db.prepare("UPDATE handoffs SET picked_up_at = ? WHERE seq = ?").run(now(), row.seq);
    const from = row.from_agent ? `, continuing ${name(db, row.from_agent)}'s work` : "";
    return [`Handoff from the person${from} (${row.created_at}). They read this brief and chose to give it to you. It is the project as it was then; call get_context again for the brief as it is now.`, "", row.brief].join("\n");
  });
}

/** Is a handoff waiting for this agent? (get_updates says so.) */
export function handoffWaiting(db: Db, agentId: string): boolean {
  return db.prepare("SELECT 1 FROM handoffs WHERE to_agent = ? AND picked_up_at IS NULL").get(agentId) !== undefined;
}
