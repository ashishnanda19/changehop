import { isDataPath } from "./location.js";
/**
 * Compare what an agent says it changed with what git says it changed.
 * The result is a list of warnings, never an error: the check is heuristic,
 * and a wrong warning must not stop an agent from publishing. Warnings are
 * shown to the agent at once and to the human in `changehop pending`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";
import { currentBranch, currentCommit, fileAt, git, objectIds, once, tryGit } from "./git.js";
import { CODE_FILE, extractRoutes, looksLikeServerCode, sameRoute, type RouteDef } from "./routes.js";

export type WarningKind = "file-unchanged" | "unpublished-route" | "no-diff" | "lane-listed" | "lane-git" | "not-checked" | "unlisted";

export interface Warning {
  kind: WarningKind;
  message: string;
}

export interface ClaimedEndpoint {
  method: string;
  path: string;
}

/** git's well-known id for the empty tree: "diff against nothing". */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

interface Base {
  commit: string;
  label: string;
  /** The agent's previous publish this diff starts from, if any. */
  seq?: number;
  /** Endpoints this agent already published at this base; not "unpublished". */
  alreadyPublished: ClaimedEndpoint[];
}

export function isAncestor(worktree: string, maybeAncestor: string, commit: string): boolean {
  return once(`ancestor:${worktree}:${maybeAncestor}:${commit}`, () => askAncestor(worktree, maybeAncestor, commit));
}

function askAncestor(worktree: string, maybeAncestor: string, commit: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", maybeAncestor, commit], { cwd: worktree, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function short(commit: string): string {
  return commit.slice(0, 7);
}

/**
 * A commit holding the working tree as it is now, without touching it:
 * `git stash create` when there are uncommitted edits, else HEAD.
 */
export function snapshot(worktree: string): string | null {
  const head = currentCommit(worktree);
  if (!head) return null;
  return once(`snapshot:${worktree}`, () => tryGit(worktree, ["stash", "create"])) || head;
}

function exists(worktree: string, commit: string): boolean {
  return once(`exists:${worktree}:${commit}`, () => tryGit(worktree, ["cat-file", "-e", `${commit}^{commit}`]) !== null);
}

/**
 * What to diff against. Normally the snapshot taken at this agent's
 * previous publish on this branch, so the diff is exactly "everything since
 * you last published", committed or not. Without one: the last commit when
 * the listed files have uncommitted edits, otherwise the commit before HEAD.
 * But an agent often makes one set of edits and then publishes it
 * as several logical changes, one after another: an earlier publish made
 * from exactly the same files, for other endpoints, is a sibling, not a
 * starting point. Those are skipped (their endpoints count as published),
 * and the diff starts where they started.
 */
export function pickBase(
  db: Db,
  agentId: string,
  worktree: string,
  files: string[],
  endpoints: ReadonlyArray<{ method: string; path: string }> = [],
): Base {
  const head = currentCommit(worktree);
  if (!head) return { commit: EMPTY_TREE, label: "the start of the repository", alreadyPublished: [] };

  const branch = currentBranch(worktree);
  const earlier = db
    .prepare(
      `SELECT seq, git_commit, git_snapshot FROM changes
       WHERE from_agent = ? AND git_branch = ? AND git_commit IS NOT NULL ORDER BY seq DESC LIMIT 20`,
    )
    .all(agentId, branch) as Array<{ seq: number; git_commit: string; git_snapshot: string | null }>;
  const endpointsOf = (seq: number) =>
    db.prepare("SELECT method, path FROM change_endpoints WHERE change_seq = ?").all(seq) as unknown as ClaimedEndpoint[];
  // One git process for all of them, however many changes came before this one.
  const now = snapshot(worktree);
  const snapshots = earlier.flatMap((e) => e.git_snapshot ?? []);
  const ids = objectIds(worktree, [...snapshots.map((s) => `${s}^{commit}`), ...[now, ...snapshots].map((s) => `${s}^{tree}`)]);
  const nowTree = ids.get(`${now}^{tree}`);
  const siblings: ClaimedEndpoint[] = [];
  for (const prev of earlier) {
    if (prev.git_commit !== head && !isAncestor(worktree, prev.git_commit, head)) continue;
    // Snapshots are unreferenced commits; git may garbage-collect old ones.
    const precise = prev.git_snapshot && ids.get(`${prev.git_snapshot}^{commit}`) ? prev.git_snapshot : null;
    const commit = precise ?? prev.git_commit;
    const theirs = endpointsOf(prev.seq);
    const overlaps = theirs.some((t) => endpoints.some((e) => e.method === t.method && e.path === t.path));
    if (precise && nowTree && ids.get(`${precise}^{tree}`) === nowTree && !overlaps) {
      siblings.push(...theirs);
      continue;
    }
    const alreadyPublished = db
      .prepare(
        `SELECT e.method, e.path FROM change_endpoints e JOIN changes c ON c.seq = e.change_seq
         WHERE c.from_agent = ? AND (c.seq = ? OR c.git_snapshot = ? OR (? IS NULL AND c.git_commit = ?))`,
      )
      .all(agentId, prev.seq, commit, precise, commit) as unknown as ClaimedEndpoint[];
    return { commit, label: `your previous publish (c${prev.seq})`, seq: prev.seq, alreadyPublished: [...alreadyPublished, ...siblings] };
  }

  const dirty = tryGit(worktree, ["status", "--porcelain", "--untracked-files=all", "--", ...files]);
  if (dirty) return { commit: head, label: `commit ${short(head)} (your uncommitted edits)`, alreadyPublished: siblings };
  const parent = tryGit(worktree, ["rev-parse", "--verify", "--quiet", "HEAD~1"]);
  return parent
    ? { commit: parent, label: `commit ${short(parent)} (the commit before your latest)`, alreadyPublished: siblings }
    : { commit: EMPTY_TREE, label: "the start of the repository", alreadyPublished: siblings };
}

function lines(text: string | null): string[] {
  return text ? text.split("\n").filter((l) => l !== "") : [];
}

/** Changed line numbers on each side of a file's diff. */
function changedLines(worktree: string, base: string, file: string, untracked: boolean): { old: Set<number>; now: Set<number> } {
  const old = new Set<number>();
  const now = new Set<number>();
  if (untracked) {
    const count = readFileSync(join(worktree, file), "utf8").split("\n").length;
    for (let i = 1; i <= count; i++) now.add(i);
    return { old, now };
  }
  const diff = tryGit(worktree, ["diff", "-U0", "--no-renames", "--no-color", base, "--", file]) ?? "";
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = [Number(m[1]), m[2] === undefined ? 1 : Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    for (let i = 0; i < oldCount; i++) old.add(oldStart + i);
    for (let i = 0; i < newCount; i++) now.add(newStart + i);
  }
  return { old, now };
}

function touched(routes: RouteDef[], changed: Set<number>): RouteDef[] {
  return routes.filter((r) => [...changed].some((n) => n >= r.start && n <= r.end));
}

function key(r: { method: string; path: string }): string {
  return `${r.method} ${r.path}`;
}

/** Routes whose definition or handler changed in one file, on either side of the diff. */
function changedRoutes(worktree: string, base: string, file: string, untracked: boolean): RouteDef[] | null {
  const path = join(worktree, file);
  const nowText = existsSync(path) ? readFileSync(path, "utf8") : null;
  const oldText = base === EMPTY_TREE ? null : fileAt(worktree, base, file);
  if (!looksLikeServerCode(`${nowText ?? ""}\n${oldText ?? ""}`)) return null;

  const oldRoutes = oldText ? extractRoutes(oldText, file) : [];
  const nowRoutes = nowText ? extractRoutes(nowText, file) : [];
  const { old, now } = changedLines(worktree, base, file, untracked);
  // `@router.get("")` says nothing without the prefix, which another file of a FastAPI project gives.
  const bare = (r: RouteDef) => file.endsWith(".py") && r.path.length < 3;
  const result = new Map<string, RouteDef>();
  for (const r of [...touched(oldRoutes, old), ...touched(nowRoutes, now)]) if (!bare(r)) result.set(key(r), r);
  // Added or removed routes count even if the line numbers say otherwise.
  const oldKeys = new Set(oldRoutes.map(key));
  const nowKeys = new Set(nowRoutes.map(key));
  for (const r of nowRoutes) if (!oldKeys.has(key(r))) result.set(key(r), r);
  for (const r of oldRoutes) if (!nowKeys.has(key(r))) result.set(key(r), r);
  return [...result.values()];
}

export interface CheckInput {
  db: Db;
  agentId: string;
  worktree: string;
  files: string[];
  endpoints: ClaimedEndpoint[];
}

export interface GitCheck {
  warnings: Warning[];
  /** Every file git shows changed since the base, committed or not. */
  changed: string[];
  baseLabel: string;
  baseSeq: number | null;
  /** The commit the diff starts from; null when the check could not run. */
  baseCommit: string | null;
  /** Files git does not track yet (a subset of changed). */
  untracked: string[];
}

export function checkAgainstGit(input: CheckInput): Warning[] {
  return checkGit(input).warnings;
}

/** The git check, plus what it found changed (for the lane check). Never throws: if it cannot run, it says so. */
export function checkGit(input: CheckInput): GitCheck {
  try {
    return check(input);
  } catch (e) {
    const why = (e as Error).message.split("\n")[0];
    return {
      warnings: [{ kind: "not-checked", message: `changehop could not compare the listed files with git (${why}), so it did not check whether files or endpoints are missing from this change.` }],
      changed: [],
      baseLabel: "",
      baseSeq: null,
      baseCommit: null,
      untracked: [],
    };
  }
}

function check({ db, agentId, worktree, files, endpoints }: CheckInput): GitCheck {
  const base = pickBase(db, agentId, worktree, files, endpoints);
  const ours = (f: string) => !isDataPath(f);
  // git() throws when git fails, so a failure is reported, never read as "nothing changed".
  const tracked = lines(git(worktree, ["diff", "--name-only", "--no-renames", base.commit])).filter(ours);
  const untracked = new Set(lines(git(worktree, ["ls-files", "--others", "--exclude-standard"])).filter(ours));
  const changed = new Set([...tracked, ...untracked]);
  const found = { changed: [...changed].sort(), baseLabel: base.label, baseSeq: base.seq ?? null, baseCommit: base.commit, untracked: [...untracked].sort() };

  if (changed.size === 0) {
    return {
      ...found,
      warnings: [
        {
          kind: "no-diff",
          message: `git shows no changes since ${base.label}. If the change is on another branch or not saved yet, readers may not find it in the code.`,
        },
      ],
    };
  }

  const warnings: Warning[] = [];
  files.forEach((file, i) => {
    if (!changed.has(file)) {
      warnings.push({ kind: "file-unchanged", message: `files[${i}] "${file}" has no changes in git since ${base.label}.` });
    }
  });

  const claimed = [...endpoints, ...base.alreadyPublished];
  // In a shared folder the diff also holds what other agents changed. A route one of them
  // published is theirs, as long as its code is still what they published.
  const others = db
    .prepare(
      `SELECT e.method, e.path, c.git_snapshot AS snapshot FROM change_endpoints e JOIN changes c ON c.seq = e.change_seq
       WHERE c.from_agent != ? AND c.status != 'rejected' AND c.git_snapshot IS NOT NULL ORDER BY c.seq DESC LIMIT 200`,
    )
    .all(agentId) as unknown as Array<ClaimedEndpoint & { snapshot: string }>;
  const publishedByAnother = (file: string, route: RouteDef) =>
    others.some((o) => sameRoute(o, route) && exists(worktree, o.snapshot) && !(changedRoutes(worktree, o.snapshot, file, false) ?? []).some((r) => key(r) === key(route)));
  for (const file of [...changed].sort()) {
    if (!CODE_FILE.test(file) && !file.endsWith(".py")) continue;
    const routes = changedRoutes(worktree, base.commit, file, untracked.has(file));
    for (const route of routes ?? []) {
      if (claimed.some((e) => sameRoute(e, route)) || publishedByAnother(file, route)) continue;
      const unlisted = files.includes(file) ? "" : `, and ${file} is not in files`;
      warnings.push({
        kind: "unpublished-route",
        message: `${route.method} ${route.path} changed in ${file} (line ${route.start}) but is not in endpoints${unlisted}.`,
      });
    }
  }
  return { ...found, warnings };
}

/**
 * Does the reader's checkout have the files exactly as they were when the
 * change was published? Compared with the publish snapshot, so it also
 * works when the publisher had not committed yet. Without a snapshot, the
 * commit must be in the reader's history and the publish must have been
 * clean.
 */
export function readerHasFiles(worktree: string, change: { gitCommit: string | null; gitSnapshot: string | null; gitDirty: boolean; files: string[] }): boolean | null {
  try {
    if (change.gitSnapshot && exists(worktree, change.gitSnapshot)) {
      return tryGit(worktree, ["diff", "--quiet", change.gitSnapshot, "--", ...change.files]) !== null;
    }
    if (!change.gitCommit) return null; // nothing to compare with, so changehop cannot tell
    return isAncestor(worktree, change.gitCommit, "HEAD") && !change.gitDirty;
  } catch {
    return null;
  }
}

