import { execFileSync } from "node:child_process";
import { BridgeError } from "./errors.js";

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
