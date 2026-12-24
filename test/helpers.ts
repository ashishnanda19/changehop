import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";

const made: string[] = [];

afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

/**
 * Wait until something another process does has happened. The limit only
 * catches a hang: how fast this computer is, is not what is tested.
 *
 * Tests that ask a local server give each request a connection of its own
 * (`agent: false`): while a test publishes, nothing else runs in its process,
 * and after 5 seconds the server has closed a shared one.
 */
export async function until(ok: () => boolean, what: string | (() => string)): Promise<void> {
  const end = Date.now() + 120_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Waited too long for ${typeof what === "string" ? what : what()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A new empty temp folder, removed after the test. */
export function tempDir(prefix = "changehop-test-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A temp git repo with one commit on `main`. */
export function makeRepo(): string {
  const dir = tempDir("changehop-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# test repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

/** Add a linked worktree on a new branch; returns its path. */
export function addWorktree(repo: string, branch: string): string {
  const parent = tempDir("changehop-wt-");
  const path = join(parent, branch);
  git(repo, "worktree", "add", "-q", "-b", branch, path);
  return realpathSync(path);
}

export function writeFile(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}
