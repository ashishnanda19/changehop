import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BridgeError } from "./errors.js";
import { assertGitAvailable, hasOwnGitFolder, tryGit } from "./git.js";

/**
 * Where changehop lives for one agent:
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
  CHANGEHOP_ROOT?: string | undefined;
  CHANGEHOP_WORKTREE?: string | undefined;
}

export const CHANGEHOP_DIR = ".changehop";
export const DB_FILE = "changehop.db";
/** Where bridge, changehop's old name, kept its data. A project set up by bridge keeps using it. */
export const LEGACY_DIR = ".bridge";
export const LEGACY_DB_FILE = "bridge.db";

/**
 * Agent configs written by bridge, before the rename, set BRIDGE_AGENT,
 * BRIDGE_WORKTREE and so on. Each CHANGEHOP_X that is not set takes BRIDGE_X.
 * Changes `env` in place and returns it.
 */
export function withLegacyEnv<T extends Record<string, string | undefined>>(env: T): T {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("BRIDGE_") || value === undefined) continue;
    const now = `CHANGEHOP_${key.slice("BRIDGE_".length)}`;
    if (env[now] === undefined) (env as Record<string, string | undefined>)[now] = value;
  }
  return env;
}

/** Is this repository path changehop's own data (either folder)? */
export function isDataPath(path: string): boolean {
  return path.startsWith(`${CHANGEHOP_DIR}/`) || path.startsWith(`${LEGACY_DIR}/`);
}

/** A file the computer makes by itself (Finder, Explorer): nobody's work. git quotes the name of a folder's icon. */
export function isSystemFile(path: string): boolean {
  return /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$|^"?(.*\/)?Icon(\r|\\r)"?$/.test(path);
}

/**
 * The data folder of a repository: .changehop, or .bridge when only that has
 * a database. The old one is never moved, because agents' MCP servers may
 * have it open.
 */
export function dataDirOf(root: string): { dir: string; dbPath: string; legacy: boolean } {
  const dir = join(root, CHANGEHOP_DIR);
  const old = join(root, LEGACY_DIR);
  if (!existsSync(join(dir, DB_FILE)) && existsSync(join(old, LEGACY_DB_FILE))) return { dir: old, dbPath: join(old, LEGACY_DB_FILE), legacy: true };
  return { dir, dbPath: join(dir, DB_FILE), legacy: false };
}

/**
 * The database holds the commands `changehop verify` runs, approvals and the
 * mode, so it must be this person's own. One that git tracks came with the
 * repository, or would travel with it: refuse it. `icase`, because on a Mac
 * `.Changehop` is the same folder.
 */
export function refuseTrackedData(root: string): void {
  const tracked = tryGit(root, ["ls-files", "--", `:(icase)${CHANGEHOP_DIR}`, `:(icase)${LEGACY_DIR}`])?.split("\n")[0];
  if (!tracked) return;
  const folder = tracked.split("/")[0]!;
  throw new BridgeError(
    `${join(root, tracked)} is tracked by git, so it came with the repository or would be shared with it. changehop's data holds commands it runs and what you approved, so it only uses a database that never left this computer.`,
    `If you did not make it, delete the ${folder} folder. If it is yours, run \`git rm -r --cached ${folder}\` and commit that. Then run \`changehop init\`.`,
  );
}

function real(path: string): string {
  return realpathSync(path);
}

/** Top level of the checkout that contains `dir`. */
export function findWorktree(dir: string): string {
  const top = tryGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!top) {
    assertGitAvailable();
    const why = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).stderr ?? "";
    if (/dubious ownership/.test(why)) {
      throw new BridgeError(
        `git refuses to work in ${dir}, because another user owns it.`,
        `If you trust this folder, run \`git config --global --add safe.directory "${dir}"\` (git's own setting for this), or make the folder yours. Then run the command again.`,
      );
    }
    throw new BridgeError(
      `${dir} is not inside a git repository.`,
      "Run changehop from inside your project's git repository, or run `git init` there first.",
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
  if (hasOwnGitFolder(worktree)) return worktree;
  const list = tryGit(worktree, ["worktree", "list", "--porcelain"]);
  const lines = list?.split("\n") ?? [];
  const first = lines[0];
  if (!first?.startsWith("worktree ")) {
    throw new BridgeError(
      `Could not work out the main checkout for ${worktree}.`,
      "Check that `git worktree list` works in this folder, or set CHANGEHOP_ROOT to the repo's main folder.",
    );
  }
  if (lines[1] === "bare") {
    throw new BridgeError(
      "This repository is bare, so it has no main checkout to hold the changehop database.",
      "Set CHANGEHOP_ROOT to a folder that all your agents can reach, for example one of the worktrees.",
    );
  }
  const main = first.slice("worktree ".length);
  return existsSync(main) ? real(main) : main;
}

/**
 * The linked worktree that holds `folder`, and its main checkout; null in a
 * main checkout or outside a repository. Reads git's own `.git` file instead
 * of starting git: a hook asks this every time.
 */
export function linkedWorktree(folder: string): { worktree: string; root: string } | null {
  for (let dir = real(folder); ; dir = dirname(dir)) {
    const mark = join(dir, ".git");
    if (existsSync(mark)) {
      if (statSync(mark).isDirectory()) return null;
      const main = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/.exec(readFileSync(mark, "utf8"))?.[1];
      return main ? { worktree: dir, root: real(resolve(dir, main)) } : null;
    }
    if (dirname(dir) === dir) return null;
  }
}

function requireDir(path: string, name: string): string {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new BridgeError(
      `${name} points to ${path}, which is not a folder.`,
      `Run \`changehop init\` again in your project so the agent configs are rewritten, or fix ${name}.`,
    );
  }
  return real(path);
}

/**
 * Work out the location. The agent's checkout comes from CHANGEHOP_WORKTREE
 * (written by `changehop init`), then the first existing folder in `hints`
 * (folders the agent itself names; see the adapters), then `cwd`.
 */
export function resolveLocation(cwd: string, env: LocationEnv = process.env, hints: string[] = []): Location {
  const hinted = hints.find((dir) => existsSync(dir));
  const worktree = env.CHANGEHOP_WORKTREE
    ? findWorktree(requireDir(env.CHANGEHOP_WORKTREE, "CHANGEHOP_WORKTREE"))
    : hinted
      ? findWorktree(hinted)
      : findWorktree(cwd);
  const root = env.CHANGEHOP_ROOT ? requireDir(env.CHANGEHOP_ROOT, "CHANGEHOP_ROOT") : findMainRoot(worktree);
  refuseTrackedData(root);
  const data = dataDirOf(root);
  return { worktree, root, bridgeDir: data.dir, dbPath: data.dbPath };
}
