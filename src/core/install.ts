/**
 * Phase 7: install and remove. `changehop init` remembers each folder it set
 * up, so `changehop uninstall` can take changehop out of all of them. Setup
 * files are removed without asking (they are changehop's); data is deleted
 * only when the person says so, by the caller.
 */
import { writeText } from "../adapters/write.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { ADAPTERS } from "../adapters/index.js";
import { removeSection } from "../adapters/text-files.js";
import type { FileChange } from "../adapters/types.js";
import { openDatabase } from "./db.js";
import { CHANGEHOP_DIR, DB_FILE, LEGACY_DB_FILE, LEGACY_DIR } from "./location.js";
import { cleanRun, listRuns, type RunRecord } from "./runs.js";
import { bridgeBinPath } from "./self.js";
import { now } from "./db.js";

type Env = Readonly<Record<string, string | undefined>>;

/** changehop's own folder in the person's home: the project list and run worktrees. */
export function stateDir(env: Env = process.env): string {
  return env.CHANGEHOP_STATE_DIR || join(env.HOME || homedir(), ".changehop");
}

export interface ProjectRecord {
  worktree: string;
  root: string;
  at: string;
}

const projectsFile = (env: Env) => join(stateDir(env), "projects.json");

export function listProjects(env: Env = process.env): ProjectRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(projectsFile(env), "utf8")) as { projects?: ProjectRecord[] };
    return Array.isArray(parsed.projects) ? parsed.projects.filter((p) => typeof p.worktree === "string" && typeof p.root === "string") : [];
  } catch {
    return [];
  }
}

function saveProjects(env: Env, projects: ProjectRecord[]): void {
  const file = projectsFile(env);
  if (!projects.length) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ projects }, null, 2) + "\n");
}

/** Called by `changehop init`: remember this folder (paths only). Never fails init. */
export function rememberProject(env: Env, worktree: string, root: string): void {
  try {
    const list = listProjects(env).filter((p) => p.worktree !== worktree);
    saveProjects(env, [...list, { worktree, root, at: now() }]);
  } catch {
    // A home folder changehop cannot write to must not stop the setup.
  }
}

export function forgetProject(env: Env, worktree: string): void {
  saveProjects(env, listProjects(env).filter((p) => p.worktree !== worktree));
}

export interface RemoveResult {
  worktree: string;
  /** Files changed or deleted (unchanged ones left out). */
  files: FileChange[];
  /** Agents whose adapter has no remove step, so their files were left. */
  left: string[];
}

/** Take changehop's setup out of one folder: every agent's config entries, hooks and rules. */
export function removeSetup(worktree: string): RemoveResult {
  const files: FileChange[] = [];
  const left: string[] = [];
  for (const adapter of ADAPTERS) {
    if (typeof adapter.remove === "function") files.push(...adapter.remove(worktree));
    else left.push(adapter.displayName);
  }
  // AGENTS.md also holds the rules for agents set up with `changehop connect`.
  files.push(removeSection(join(worktree, "AGENTS.md"), worktree));
  const byPath = new Map<string, FileChange>();
  for (const f of files) if (f.action !== "unchanged" && (!byPath.has(f.path) || f.action === "removed")) byPath.set(f.path, f);
  return { worktree, files: [...byPath.values()], left };
}

/** The data folders of a repository that exist (.changehop, and .bridge from before the rename). */
export function dataFolders(root: string): string[] {
  return [join(root, CHANGEHOP_DIR), join(root, LEGACY_DIR)].filter((d) => existsSync(join(d, DB_FILE)) || existsSync(join(d, LEGACY_DB_FILE)) || existsSync(d));
}

/** Runs whose worktree is still there, from every data folder of the repository. */
export function openRuns(root: string): RunRecord[] {
  const out: RunRecord[] = [];
  for (const dir of dataFolders(root)) {
    const dbPath = existsSync(join(dir, DB_FILE)) ? join(dir, DB_FILE) : join(dir, LEGACY_DB_FILE);
    if (!existsSync(dbPath)) continue;
    const db = openDatabase(dbPath);
    try {
      out.push(...listRuns(db, 10_000).filter((r) => !r.cleanedAt && existsSync(r.worktree)));
    } finally {
      db.close();
    }
  }
  return out;
}

/** Remove a repository's run worktrees, and their branches unless merged. */
export function removeRuns(root: string): Array<{ run: RunRecord; branchKept: string | null }> {
  const out: Array<{ run: RunRecord; branchKept: string | null }> = [];
  for (const dir of dataFolders(root)) {
    const dbPath = existsSync(join(dir, DB_FILE)) ? join(dir, DB_FILE) : join(dir, LEGACY_DB_FILE);
    if (!existsSync(dbPath)) continue;
    const db = openDatabase(dbPath);
    try {
      for (const r of listRuns(db, 10_000).filter((x) => !x.cleanedAt)) out.push({ run: r, branchKept: cleanRun(db, root, r).branchKept });
    } finally {
      db.close();
    }
  }
  return out;
}

const IGNORE_LINES = new Set(["# changehop (local agent updates database)", "# bridge (local agent updates database)", ".changehop/", ".bridge/"]);

/** Delete a repository's data folders, and the .gitignore lines changehop added for them. Only after the person said yes. */
export function deleteData(root: string): { folders: string[]; gitignore: FileChange | null } {
  const folders = dataFolders(root);
  for (const d of folders) rmSync(d, { recursive: true, force: true });
  const file = join(root, ".gitignore");
  let gitignore: FileChange | null = null;
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    const lines = text.split("\n");
    const kept = lines.filter((l) => !IGNORE_LINES.has(l.trim()));
    if (kept.length !== lines.length) {
      const next = kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
      if (next.trim() === "") {
        rmSync(file);
        gitignore = { path: file, action: "removed" };
      } else {
        writeText(file, next.endsWith("\n") ? next : `${next}\n`);
        gitignore = { path: file, action: "updated" };
      }
    }
  }
  return { folders, gitignore };
}

/** Delete changehop's home folders (~/.changehop and ~/.bridge from before the rename) when nothing is left in them. */
export function pruneStateDirs(env: Env = process.env): string[] {
  const home = env.HOME || homedir();
  const removed: string[] = [];
  for (const dir of [stateDir(env), join(home, ".bridge")]) {
    for (const sub of [join(dir, "worktrees")]) {
      if (!existsSync(sub)) continue;
      for (const child of readdirSync(sub)) {
        const at = join(sub, child);
        if (existsSync(at) && readdirSync(at).length === 0) rmdirSync(at);
      }
      if (readdirSync(sub).length === 0) rmdirSync(sub);
    }
    if (existsSync(dir) && readdirSync(dir).length === 0) {
      rmdirSync(dir);
      removed.push(dir);
    }
  }
  return removed;
}

/** The approval key folders that exist. */
export function keyFolders(env: Env = process.env): string[] {
  const home = env.HOME || homedir();
  return [env.CHANGEHOP_KEYS_DIR || join(home, ".config", "changehop"), join(home, ".config", "bridge")].filter((d) => existsSync(d));
}

/** Was this changehop installed with `npm install -g`? Then uninstall can remove the package too. */
export function globalPackage(env: Env = process.env): { installed: boolean; where: string } {
  const bin = realpathSync(bridgeBinPath());
  const here = dirname(dirname(bin));
  const npm = spawnSync("npm", ["root", "-g"], { encoding: "utf8", env: env as NodeJS.ProcessEnv });
  const root = npm.status === 0 ? npm.stdout.trim() : "";
  if (!root) return { installed: false, where: here };
  const real = existsSync(root) ? realpathSync(root) : root;
  return { installed: here === join(real, "changehop") || here.startsWith(join(real, "changehop") + sep), where: here };
}

/** `npm uninstall -g changehop`. Runs last: this process keeps going on what it already loaded. */
export function uninstallPackage(env: Env = process.env): { ok: boolean; output: string } {
  const r = spawnSync("npm", ["uninstall", "-g", "changehop"], { encoding: "utf8", env: env as NodeJS.ProcessEnv });
  return { ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}
