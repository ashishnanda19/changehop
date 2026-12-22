import { existsSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { BridgeError } from "./errors.js";
import { assertGitAvailable, tryGit } from "./git.js";

/**
 * Where bridge lives for one agent:
 * - worktree: the checkout this agent edits (may be a linked git worktree)
 * - root: the main checkout of the repo; every worktree shares its database
 */
export interface Location {
  worktree: string;
  root: string;
  bridgeDir: string;
  dbPath: string;
}

export interface LocationEnv {
  BRIDGE_ROOT?: string | undefined;
  BRIDGE_WORKTREE?: string | undefined;
  /** Set by Claude Code for the MCP servers it starts (per its docs). */
  CLAUDE_PROJECT_DIR?: string | undefined;
}

export const BRIDGE_DIR = ".bridge";
export const DB_FILE = "bridge.db";

function real(path: string): string {
  return realpathSync(path);
}

/** Top level of the checkout that contains `dir`. */
export function findWorktree(dir: string): string {
  assertGitAvailable();
  const top = tryGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!top) {
    throw new BridgeError(
      `${dir} is not inside a git repository.`,
      "Run bridge from inside your project's git repository, or run `git init` there first.",
    );
  }
  return real(top);
}

/**
 * The main checkout of the repo that `worktree` belongs to. For a plain
 * clone this is the worktree itself; for a linked worktree it is the
 * original checkout, so all worktrees share one database.
 */
export function findMainRoot(worktree: string): string {
  const list = tryGit(worktree, ["worktree", "list", "--porcelain"]);
  const lines = list?.split("\n") ?? [];
  const first = lines[0];
  if (!first?.startsWith("worktree ")) {
    throw new BridgeError(
      `Could not work out the main checkout for ${worktree}.`,
      "Check that `git worktree list` works in this folder, or set BRIDGE_ROOT to the repo's main folder.",
    );
  }
  if (lines[1] === "bare") {
    throw new BridgeError(
      "This repository is bare, so it has no main checkout to hold the bridge database.",
      "Set BRIDGE_ROOT to a folder that all your agents can reach, for example one of the worktrees.",
    );
  }
  const main = first.slice("worktree ".length);
  return existsSync(main) ? real(main) : main;
}

function requireDir(path: string, name: string): string {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new BridgeError(
      `${name} points to ${path}, which is not a folder.`,
      `Run \`bridge init\` again in your project so the agent configs are rewritten, or fix ${name}.`,
    );
  }
  return real(path);
}

/**
 * Work out the location. The agent's checkout comes from BRIDGE_WORKTREE
 * (written by `bridge init`), then CLAUDE_PROJECT_DIR, then `cwd`.
 */
export function resolveLocation(cwd: string, env: LocationEnv = process.env): Location {
  const worktree = env.BRIDGE_WORKTREE
    ? findWorktree(requireDir(env.BRIDGE_WORKTREE, "BRIDGE_WORKTREE"))
    : env.CLAUDE_PROJECT_DIR && existsSync(env.CLAUDE_PROJECT_DIR)
      ? findWorktree(env.CLAUDE_PROJECT_DIR)
      : findWorktree(cwd);
  const root = env.BRIDGE_ROOT ? requireDir(env.BRIDGE_ROOT, "BRIDGE_ROOT") : findMainRoot(worktree);
  const bridgeDir = join(root, BRIDGE_DIR);
  return { worktree, root, bridgeDir, dbPath: join(bridgeDir, DB_FILE) };
}
