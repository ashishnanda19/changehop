import { isDataPath, isSystemFile } from "./location.js";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { BridgeError } from "./errors.js";
import { isSecretFile } from "./secrets.js";

/**
 * What one short piece of work (a hook, one publish) already learned from
 * git. Asking git for the same thing three times was half of what a stop hook
 * cost. It lives for well under a second, and nothing that work does changes
 * the files. Long-lived programs (the MCP server, the dashboard) ask again
 * for the next piece.
 */
let known: Map<string, unknown> | null = null;

export async function askingGitOnce<T>(fn: () => Promise<T>): Promise<T> {
  const before = known;
  known = new Map();
  try {
    return await fn();
  } finally {
    known = before;
  }
}

/** The same for work that does not wait for anything: one publish in a running MCP server. */
export function askingGitOnceSync<T>(fn: () => T): T {
  const before = known;
  known = new Map();
  try {
    return fn();
  } finally {
    known = before;
  }
}

export function once<T>(key: string, compute: () => T): T {
  if (!known) return compute();
  if (!known.has(key)) known.set(key, compute());
  return known.get(key) as T;
}

/** Run git in `cwd` and return trimmed stdout. Throws the raw error on failure. File names come as they are, never quoted. */
export function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Like git(), but returns null instead of throwing. */
export function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

/**
 * The ids behind many names (`<commit>^{tree}`), from one git process. Null
 * for what git does not have, and for everything when git cannot answer.
 */
export function objectIds(cwd: string, names: string[]): Map<string, string | null> {
  const ids = new Map<string, string | null>(names.map((n) => [n, null]));
  const asked = [...ids.keys()];
  if (!asked.length) return ids;
  const r = spawnSync("git", ["cat-file", "--batch-check=%(objectname)"], { cwd, input: `${asked.join("\n")}\n`, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const lines = r.status === 0 ? r.stdout.split("\n") : [];
  asked.forEach((name, i) => {
    if (/^[0-9a-f]{40,64}$/.test(lines[i] ?? "")) ids.set(name, lines[i]!);
  });
  return ids;
}

/** A file as it was in a commit, or null when it was not there. */
export function fileAt(worktree: string, commit: string, file: string): string | null {
  return once(`show:${worktree}:${commit}:${file}`, () => tryGit(worktree, ["show", `${commit}:${file}`]));
}

/** Every file git knows about or would add, ignored files left out. Throws when git fails. */
export function listFiles(worktree: string): string[] {
  return once(`files:${worktree}`, () => [...new Set(git(worktree, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean))]);
}

export function assertGitAvailable(): void {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    throw new BridgeError(
      "git is not installed or not on PATH.",
      "Install git, then run the command again.",
    );
  }
}

/** Current branch name, or a short description when HEAD is detached or unborn. */
export function currentBranch(worktree: string): string {
  return once(`branch:${worktree}`, () => readBranch(worktree));
}

function readBranch(worktree: string): string {
  const branch = tryGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch) return branch;
  const commit = tryGit(worktree, ["rev-parse", "--short", "HEAD"]);
  return commit ? `detached at ${commit}` : "no branch";
}

/** Full hash of HEAD, or null when the repo has no commits yet. */
export function currentCommit(worktree: string): string | null {
  return once(`head:${worktree}`, () => tryGit(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]));
}

/**
 * A git tree of the whole worktree as it is now, untracked files included
 * (ignored files left out). Written with a temporary copy of the index, so
 * the real index and the person's staging are never touched. Null when git
 * cannot do it.
 *
 * Adding a file copies its contents into .git/objects, so .env and key files
 * that are not ignored are left out: a new one is not in the tree, and one
 * the person tracks stays as it is in their index.
 */
export function worktreeTree(worktree: string): string | null {
  return once(`tree:${worktree}`, () => readTree(worktree));
}

/** The same, not remembered, with extra settings for git: where to write objects, for one (fit/repo.ts). */
export function readTree(worktree: string, more: NodeJS.ProcessEnv = {}): string | null {
  const dir = mkdtempSync(join(tmpdir(), "changehop-index-"));
  try {
    const index = join(dir, "index");
    const real = hasOwnGitFolder(worktree) ? ".git/index" : tryGit(worktree, ["rev-parse", "--git-path", "index"]);
    const realPath = real ? (isAbsolute(real) ? real : join(worktree, real)) : null;
    if (realPath && existsSync(realPath)) copyFileSync(realPath, index);
    const env = { ...process.env, ...more, GIT_INDEX_FILE: index };
    const candidates = execFileSync("git", ["ls-files", "-z", "--others", "--modified", "--exclude-standard"], { cwd: worktree, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    const secret = [...new Set(candidates.split("\0").filter((f) => f && isSecretFile(f)))].map((f) => `:(exclude,literal)${f}`);
    execFileSync("git", ["add", "-A", "--", ".", ...secret], { cwd: worktree, env, stdio: ["ignore", "ignore", "pipe"] });
    return execFileSync("git", ["write-tree"], { cwd: worktree, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Is this a plain checkout, with its own .git folder? Then some things need no git process (a linked worktree has a .git file). */
export function hasOwnGitFolder(worktree: string): boolean {
  if (process.env.GIT_DIR || process.env.GIT_INDEX_FILE || process.env.GIT_COMMON_DIR) return false;
  return statSync(join(worktree, ".git"), { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** `git diff-tree --numstat` between two trees: lines added, removed and the path. Null when git cannot compare them. */
export function numstat(worktree: string, from: string, to: string): string[] | null {
  return once(`numstat:${worktree}:${from}:${to}`, () => tryGit(worktree, ["diff-tree", "-r", "--numstat", "--no-renames", from, to])?.split("\n").filter(Boolean) ?? null);
}

const isWork = (path: string) => !isDataPath(path) && !isSystemFile(path);

/** Files that differ between two trees, sorted. Null when git cannot compare them. */
export function changedBetween(worktree: string, from: string, to: string): string[] | null {
  if (from === to) return [];
  const counted = known?.get(`numstat:${worktree}:${from}:${to}`) as string[] | undefined;
  if (counted) return counted.map((l) => l.split("\t").slice(2).join("\t")).filter(isWork).sort();
  const out = once(`diff:${worktree}:${from}:${to}`, () => tryGit(worktree, ["diff-tree", "-r", "--name-only", "--no-renames", from, to]));
  return out === null ? null : out.split("\n").filter((l) => l !== "" && isWork(l)).sort();
}
