import { isDataPath } from "./location.js";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { BridgeError } from "./errors.js";
import { isSecretFile } from "./secrets.js";

/** Run git in `cwd` and return trimmed stdout. Throws the raw error on failure. */
export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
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
  const branch = tryGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch) return branch;
  const commit = tryGit(worktree, ["rev-parse", "--short", "HEAD"]);
  return commit ? `detached at ${commit}` : "no branch";
}

/** Full hash of HEAD, or null when the repo has no commits yet. */
export function currentCommit(worktree: string): string | null {
  return tryGit(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]);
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
  const dir = mkdtempSync(join(tmpdir(), "changehop-index-"));
  try {
    const index = join(dir, "index");
    const real = tryGit(worktree, ["rev-parse", "--git-path", "index"]);
    const realPath = real ? (isAbsolute(real) ? real : join(worktree, real)) : null;
    if (realPath && existsSync(realPath)) copyFileSync(realPath, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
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

/** Files that differ between two trees, sorted. Null when git cannot compare them. */
export function changedBetween(worktree: string, from: string, to: string): string[] | null {
  if (from === to) return [];
  const out = tryGit(worktree, ["diff-tree", "-r", "--name-only", "--no-renames", from, to]);
  return out === null ? null : out.split("\n").filter((l) => l !== "" && !isDataPath(l)).sort();
}
