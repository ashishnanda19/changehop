/** The installed packages of a folder, for a new worktree that has none. */
import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { tryGit } from "./git.js";

const PACKAGES = new Set(["node_modules", ".venv", "venv"]);

/**
 * A new worktree has no installed packages, and an agent without network
 * cannot install them: without them the person's commands could not run
 * there. So link to the ones in their folder. Returns the links.
 */
export function linkPackages(from: string, worktree: string): string[] {
  const ignored = tryGit(from, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]) ?? "";
  return ignored.split("\n").flatMap((line) => {
    const dir = line.replace(/\/$/, "");
    const to = join(worktree, dir);
    if (!PACKAGES.has(basename(dir)) || !existsSync(dirname(to)) || lstatSync(to, { throwIfNoEntry: false })) return [];
    try {
      symlinkSync(join(from, dir), to);
      return [dir];
    } catch {
      return [];
    }
  });
}

const TEMPORARY = "changehop-code-";

/** Remove the temporary folders of processes that were cut off in the middle (a restart). */
export function clearTemporaryFolders(root: string): void {
  for (const line of (tryGit(root, ["worktree", "list", "--porcelain"]) ?? "").split("\n")) {
    const place = line.startsWith("worktree ") ? line.slice(9) : "";
    const pid = basename(dirname(place)).match(/^changehop-code-(\d+)-/)?.[1];
    if (!pid) continue;
    try {
      process.kill(Number(pid), 0);
    } catch {
      tryGit(root, ["worktree", "remove", "--force", place]);
      rmSync(dirname(place), { recursive: true, force: true });
    }
  }
  tryGit(root, ["worktree", "prune"]);
}

/** Do something with a commit's code in a temporary folder of its own; null when git could not make one. */
export function inTemporaryFolder<T>(cwd: string, commit: string, packages: string, run: (place: string) => T): T | null {
  const dir = mkdtempSync(join(tmpdir(), `${TEMPORARY}${process.pid}-`));
  const place = join(dir, "code");
  try {
    if (tryGit(cwd, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", place, commit]) === null) return null;
    linkPackages(packages, place);
    return run(place);
  } finally {
    tryGit(cwd, ["worktree", "remove", "--force", place]);
    rmSync(dir, { recursive: true, force: true });
    tryGit(cwd, ["worktree", "prune"]);
  }
}
