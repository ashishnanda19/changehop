/**
 * Backend changes nobody published, found from the code itself.
 *
 * changehop records what the API looked like in the code (routes, response
 * and request shapes, and a hash of every backend file) at set-up, at each
 * publish, and when the person accepts the code as it is. An endpoint has
 * an unpublished change when the code now differs from the newest snapshot
 * that covers it. A publish covers only the endpoints it lists, and a
 * rejected change covers nothing.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readBackend, type Unread } from "./backend.js";
import { formatId } from "./changes.js";
import { sourceFiles } from "./contract/check.js";
import type { Db } from "./db.js";
import { now } from "./db.js";
import { isAncestor } from "./diffcheck.js";
import { currentBranch, currentCommit, tryGit } from "./git.js";
import { languageOf, languagesOf, otherCodeHashes } from "./languages.js";
import { routeKey } from "./routes.js";
import { describeDiffPlain, diffShapes } from "./shapes.js";

export interface SnapEndpoint {
  method: string;
  path: string;
  file: string;
  line: number;
  response: string | null;
  request: string | null;
  why: string | null;
  deps: string[];
}

export interface CodeApi {
  endpoints: Record<string, SnapEndpoint>;
  /** Backend file to a hash of its text. */
  files: Record<string, string>;
  unread: Unread[];
  /**
   * API-looking code files in languages changehop cannot read, to a hash of
   * their text. Missing in snapshots taken before Phase 6.
   */
  other?: Record<string, string>;
  /** FastAPI routes are among the endpoints. Snapshots from before Phase 27 only have the files' hashes. */
  python?: true;
}

export type SnapshotReason = "init" | "publish" | "accept" | "first-look";

export type UnpublishedKind = "added" | "removed" | "response" | "request" | "unknown";

export interface UnpublishedItem {
  kind: UnpublishedKind;
  /** "GET /api/users", or a file for a change changehop cannot place. */
  endpoint: string;
  message: string;
}

export interface WorktreeUnpublished {
  worktree: string;
  branch: string;
  items: UnpublishedItem[];
  /** Endpoints whose response shape the code does not let changehop read. */
  unreadable: string[];
  /** What the code was compared with, in words. */
  base: string;
  /** Said once, when changehop had nothing to compare with yet. */
  note: string | null;
  /** Set when the code could not be read at all. */
  error: string | null;
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** Read the API from the backend code in a worktree. */
export function codeApi(worktree: string): CodeApi {
  const found = sourceFiles(worktree);
  const texts = found.backend.map((file) => ({ file, text: found.texts?.get(file) ?? readFileSync(join(worktree, file), "utf8") }));
  const api = readBackend(texts);
  const endpoints: Record<string, SnapEndpoint> = {};
  for (const e of api.endpoints) {
    endpoints[routeKey(e.method, e.path)] = { method: e.method, path: e.path, file: e.file, line: e.line, response: e.response, request: e.request, why: e.why, deps: e.deps };
  }
  return { endpoints, files: Object.fromEntries(texts.map((t) => [t.file, hash(t.text)])), unread: api.unread, other: otherCodeHashes(worktree), python: true };
}

/** The API as a changehop saw it that could not read Python yet. */
function withoutPython(api: CodeApi): CodeApi {
  const js = (file: string) => !file.endsWith(".py");
  const { python: _, ...rest } = api;
  return {
    ...rest,
    endpoints: Object.fromEntries(Object.entries(api.endpoints).filter(([, e]) => js(e.file))),
    files: Object.fromEntries(Object.entries(api.files).filter(([f]) => js(f))),
    unread: api.unread.filter((u) => js(u.file)),
  };
}

/**
 * Record the API as the code has it now. Returns true, or why the code could not be read.
 * `branchOnly`: it holds for this branch alone, also after the branch is merged.
 */
export function takeSnapshot(db: Db, worktree: string, reason: SnapshotReason, changeSeq: number | null = null, api?: CodeApi, branchOnly = false): true | string {
  let read: CodeApi;
  try {
    read = api ?? codeApi(worktree);
  } catch (e) {
    return (e as Error).message.split("\n")[0]!;
  }
  db.prepare("INSERT INTO api_snapshots (branch, git_commit, taken_at, reason, change_seq, api) VALUES (?, ?, ?, ?, ?, ?)").run(
    currentBranch(worktree),
    branchOnly ? null : currentCommit(worktree),
    now(),
    reason,
    changeSeq,
    JSON.stringify(read),
  );
  return true;
}

interface SnapRow {
  id: number;
  branch: string;
  git_commit: string | null;
  taken_at: string;
  reason: SnapshotReason;
  change_seq: number | null;
  api: string;
  status: string | null;
}

/** Snapshots that apply to this worktree, newest first: its branch, or a commit in its history. Rejected changes cover nothing. */
function snapshotsFor(db: Db, worktree: string): Array<SnapRow & { data: CodeApi }> {
  const branch = currentBranch(worktree);
  const head = currentCommit(worktree);
  const rows = db
    .prepare(
      `SELECT s.id, s.branch, s.git_commit, s.taken_at, s.reason, s.change_seq, s.api, c.status FROM api_snapshots s
       LEFT JOIN changes c ON c.seq = s.change_seq ORDER BY s.id DESC LIMIT 300`,
    )
    .all() as unknown as SnapRow[];
  const ancestors = new Map<string, boolean>();
  const inHistory = (commit: string | null) => {
    if (!commit || !head) return false;
    if (commit === head) return true;
    if (!ancestors.has(commit)) ancestors.set(commit, isAncestor(worktree, commit, head));
    return ancestors.get(commit)!;
  };
  return rows
    .filter((r) => r.status !== "rejected" && (r.branch === branch || inHistory(r.git_commit)))
    .map((r) => ({ ...r, data: JSON.parse(r.api) as CodeApi }));
}

/** Does this worktree's branch have a full snapshot yet? (`changehop init` takes one only if not.) */
export function hasFullSnapshot(db: Db, worktree: string): boolean {
  return snapshotsFor(db, worktree).some((s) => s.reason !== "publish");
}

function covered(db: Db, changeSeq: number): Set<string> {
  const rows = db.prepare("SELECT route_key FROM change_endpoints WHERE change_seq = ?").all(changeSeq) as Array<{ route_key: string }>;
  return new Set(rows.map((r) => r.route_key));
}

function baseLabel(s: SnapRow): string {
  const at = s.git_commit ? ` (commit ${s.git_commit.slice(0, 7)})` : "";
  if (s.reason === "init") return `the API as it was when changehop was set up${at}`;
  if (s.reason === "accept") return `the API as it was when you last ran \`changehop accept\`${at}`;
  return `the API as it was when changehop first looked at this branch${at}`;
}

const show = (e: SnapEndpoint) => `${e.method} ${e.path}`;
const and = (d: string) => d.replace(/; /g, " and ").replace(/^removes (.*) and adds/, "removes $1 and adds");

/** Compare one worktree's code with the snapshots that cover it. */
export function findUnpublished(db: Db, root: string, worktree: string): WorktreeUnpublished {
  const branch = currentBranch(worktree);
  const empty = { worktree, branch, items: [], unreadable: [], base: "", note: null, error: null };
  let api: CodeApi;
  try {
    api = codeApi(worktree);
  } catch (e) {
    return { ...empty, error: `changehop could not read the backend code in ${worktree} (${(e as Error).message.split("\n")[0]}), so it cannot tell whether anything changed without being published.` };
  }
  let snaps = snapshotsFor(db, worktree);
  const fullIndex = snaps.findIndex((s) => s.reason !== "publish");
  if (fullIndex === -1) {
    takeSnapshot(db, worktree, "first-look", null, api);
    return { ...empty, base: "the API as it is now", note: `changehop started watching branch ${branch} now; changes made before were not seen.`, unreadable: unreadableOf(api) };
  }
  void root;
  // Compared with an old snapshot, every FastAPI route would be new.
  const old = !snaps[fullIndex]!.data.python;
  const hadPython = Object.values(api.endpoints).some((e) => e.file.endsWith(".py"));
  if (old && hadPython) {
    api = withoutPython(api);
    snaps = snaps.map((s) => ({ ...s, data: withoutPython(s.data) }));
  }
  const full = snaps[fullIndex]!;
  const later = snaps.slice(0, fullIndex).filter((s) => s.change_seq !== null);
  const coverage = new Map(later.map((s) => [s.id, covered(db, s.change_seq!)]));
  /** The newest snapshot that covers an endpoint: a later publish listing it, or the full one. */
  const baseFor = (key: string) => later.find((s) => coverage.get(s.id)!.has(key)) ?? full;

  const items: UnpublishedItem[] = [];
  const keys = [...new Set([...Object.keys(api.endpoints), ...Object.keys(full.data.endpoints), ...later.flatMap((s) => [...coverage.get(s.id)!])])];
  const reached = new Set<string>();
  for (const key of keys) {
    const base = baseFor(key);
    const before = base.data.endpoints[key];
    const after = api.endpoints[key];
    for (const d of [...(before?.deps ?? []), ...(after?.deps ?? [])]) reached.add(d);
    if (!before && !after) continue;
    const since = base.change_seq !== null ? ` after ${formatId(base.change_seq)} was published` : "";
    if (!before) {
      items.push({ kind: "added", endpoint: show(after!), message: `${show(after!)} is new in the code${since} (${after!.file} line ${after!.line}). No published change says so.` });
      continue;
    }
    if (!after) {
      items.push({ kind: "removed", endpoint: show(before), message: `${show(before)} is gone from the code${since} (it was in ${before.file} line ${before.line}): removed or renamed. No published change says so.` });
      continue;
    }
    const changedDeps = [...new Set([...before.deps, ...after.deps])].filter((f) => base.data.files[f] !== api.files[f]).sort();
    const where = changedDeps.length ? ` (${changedDeps.join(", ")})` : "";
    const parts: string[] = [];
    let unknown: string | null = null;
    if (before.response !== null && after.response !== null) {
      if (before.response !== after.response) {
        const d = diffShapes(before.response, after.response);
        parts.push(d ? `its response ${and(describeDiffPlain(d))}` : `its response changed shape (from ${before.response} to ${after.response})`);
      }
    } else if (changedDeps.length) {
      unknown = after.why ?? before.why ?? "it cannot be read";
    }
    if (before.request !== null && after.request !== null && before.request !== after.request) {
      const d = diffShapes(before.request, after.request);
      parts.push(d ? `its request ${and(describeDiffPlain(d))}` : "its request changed");
    }
    if (parts.length) {
      items.push({ kind: parts.some((p) => p.startsWith("its response")) ? "response" : "request", endpoint: show(after), message: `${show(after)} changed in the code${since}${where}: ${parts.join("; ")}. No published change says so.` });
    } else if (unknown) {
      items.push({ kind: "unknown", endpoint: show(after), message: `${show(after)}: ${changedDeps.join(", ")} changed, and changehop cannot read this route's response (${unknown}), so it cannot tell whether the API changed.` });
    }
  }

  // Backend files that changed but feed no route changehop could follow.
  const unreadable = unreadableOf(api);
  const unreadFiles = new Set(api.unread.map((u) => u.file));
  const changedFiles = [...new Set([...Object.keys(api.files), ...Object.keys(full.data.files)])].filter((f) => full.data.files[f] !== api.files[f]);
  for (const file of changedFiles.sort()) {
    if (reached.has(file)) continue;
    if (later.some((s) => s.data.files[file] === api.files[file] && s.data.files[file] !== undefined)) continue;
    if (unreadFiles.has(file)) {
      items.push({ kind: "unknown", endpoint: file, message: `${file} changed, and changehop cannot read all of its routes (${api.unread.find((u) => u.file === file)!.reason.replace(/\.$/, "")}), so it cannot tell whether the API changed.` });
    } else if (unreadable.length) {
      items.push({ kind: "unknown", endpoint: file, message: `${file} changed. It feeds no route changehop could follow, but changehop cannot read the responses of ${unreadable.join(", ")}, so it cannot tell whether this changes the API.` });
    }
  }
  items.sort((a, b) => a.endpoint.replace(/^[A-Z]+ /, "").localeCompare(b.endpoint.replace(/^[A-Z]+ /, "")) || a.endpoint.localeCompare(b.endpoint));
  items.push(...otherLanguageItems(full, later, api, old && hadPython));
  return { worktree, branch, items, unreadable, base: baseLabel(full), note: null, error: null };
}

const NAMED_FILES = 10;

/**
 * Code in languages changehop cannot read that changed since the snapshot: it
 * cannot tell whether the API changed, so it says so. A later publish with
 * the same text covers a file. Old snapshots have no hashes: nothing to say.
 */
function otherLanguageItems(full: { data: CodeApi }, later: Array<{ data: CodeApi }>, api: CodeApi, beforePython: boolean): UnpublishedItem[] {
  const before = full.data.other;
  if (!before) return [];
  const nowHashes = api.other ?? {};
  // Python that feeds a FastAPI route was compared as routes. What else there is only counts when an answer could not be read, as with JavaScript.
  const python = api.python && full.data.python && Object.values({ ...full.data.endpoints, ...api.endpoints }).some((e) => e.file.endsWith(".py"));
  const sure = !unreadableOf(api).length && !api.unread.some((u) => u.file.endsWith(".py"));
  const changed = [...new Set([...Object.keys(before), ...Object.keys(nowHashes)])]
    .filter((f) => before[f] !== nowHashes[f])
    .filter((f) => !(python && f.endsWith(".py") && (sure || api.files[f] !== undefined || full.data.files[f] !== undefined)))
    .filter((f) => !later.some((s) => s.data.other?.[f] !== undefined && s.data.other[f] === nowHashes[f]))
    .sort();
  const items: UnpublishedItem[] = changed.slice(0, NAMED_FILES).map((file) => {
    const language = languageOf(file)!;
    const what = nowHashes[file] === undefined ? "was deleted" : "changed";
    const why = beforePython && language === "Python" ? "The last full look at this project was before changehop could read FastAPI" : python && language === "Python" ? "It feeds no FastAPI route that changehop could follow, but some answers could not be read" : `changehop cannot read ${language}`;
    return { kind: "unknown", endpoint: file, message: `${file} ${what} (${language}). ${why}, so it cannot tell whether the API changed. If it did, publish it; if not, run \`changehop accept\`.` };
  });
  const rest = changed.slice(NAMED_FILES);
  if (rest.length) {
    items.push({ kind: "unknown", endpoint: "", message: `${rest.length} more ${rest.length === 1 ? "file" : "files"} in languages changehop cannot read changed (${languagesOf(rest)}). Run \`git status\` to see them.` });
  }
  return items;
}

function unreadableOf(api: CodeApi): string[] {
  return Object.values(api.endpoints)
    .filter((e) => e.response === null)
    .map(show)
    .sort();
}

/** Every worktree of the repository. */
export function worktreesOf(root: string): Array<{ path: string; branch: string }> {
  const list = tryGit(root, ["worktree", "list", "--porcelain"]) ?? "";
  const out: Array<{ path: string; branch: string }> = [];
  for (const block of list.split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path || /^prunable/m.test(block)) continue;
    out.push({ path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? "(detached)" });
  }
  return out.length ? out : [{ path: root, branch: "" }];
}

/** The same check for every worktree of the repository. */
export function findUnpublishedAll(db: Db, root: string): WorktreeUnpublished[] {
  return worktreesOf(root).map((w) => findUnpublished(db, root, w.path));
}
