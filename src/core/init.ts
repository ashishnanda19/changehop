import { existsSync, readFileSync } from "node:fs";
import { dryRun, writeText } from "../adapters/write.js";
import { captureEnabled } from "./work.js";
import { deliveryEnabled } from "./delivery.js";
import { fixOn } from "./fix.js";
import { basename, join } from "node:path";
import { ADAPTERS, type AgentAdapter } from "../adapters/index.js";
import { upsertSection } from "../adapters/text-files.js";
import type { FileChange } from "../adapters/types.js";
import { BridgeError } from "./errors.js";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "./guidance.js";
import { listAgents, registerAgent } from "./agents.js";
import { soloEnabled } from "./memory.js";
import { openDatabase } from "./db.js";
import { CHANGEHOP_DIR, dataDirOf, findMainRoot, findWorktree, refuseTrackedData, type LocationEnv } from "./location.js";
import { defaultLaunch, type LaunchCommand } from "./self.js";
import { hasFullSnapshot, takeSnapshot } from "./unpublished.js";
import { rememberProject } from "./install.js";

export interface InitOptions {
  cwd: string;
  env?: LocationEnv;
  launch?: LaunchCommand;
  adapters?: readonly AgentAdapter[];
  /** These are the agents the person chose: a later plain init refreshes only them. */
  chosen?: boolean;
  /** Add the folder to the list `changehop uninstall` works through (default true; runs' worktrees are not). */
  remember?: boolean;
}

export interface InitResult {
  root: string;
  worktree: string;
  dbPath: string;
  databaseCreated: boolean;
  gitignore: FileChange;
  files: FileChange[];
  adapters: readonly AgentAdapter[];
  /** Two agents or more, and they do not share what they know. */
  sharingOff: boolean;
}

/** Make sure the root .gitignore ignores the data folder (.changehop, or .bridge in a project bridge set up). */
export function ensureGitignored(root: string, dirName: string = CHANGEHOP_DIR): FileChange {
  const IGNORE_LINE = `${dirName}/`;
  const CHANGEHOP_DIR_NAME = dirName;
  const file = join(root, ".gitignore");
  if (!existsSync(file)) {
    writeText(file, `# changehop (local agent updates database)\n${IGNORE_LINE}\n`);
    return { path: file, action: "created" };
  }
  const text = readFileSync(file, "utf8");
  const already = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => l === IGNORE_LINE || l === CHANGEHOP_DIR_NAME || l === `/${CHANGEHOP_DIR_NAME}` || l === `/${IGNORE_LINE}`);
  if (already) return { path: file, action: "unchanged" };
  const sep = text === "" || text.endsWith("\n") ? "" : "\n";
  writeText(file, `${text}${sep}\n# changehop (local agent updates database)\n${IGNORE_LINE}\n`);
  return { path: file, action: "updated" };
}

/**
 * Set changehop up for the repository that contains `cwd`. Safe to run again:
 * it keeps existing data and only rewrites changehop's own config entries.
 */
export function init(options: InitOptions): InitResult {
  const env = options.env ?? process.env;
  const launch = options.launch ?? defaultLaunch();

  const worktree = findWorktree(options.cwd);
  const root = env.CHANGEHOP_ROOT ? env.CHANGEHOP_ROOT : findMainRoot(worktree);
  refuseTrackedData(root);
  // A project bridge set up keeps its data in .bridge (see location.ts).
  const data = dataDirOf(root);
  const dbPath = data.dbPath;

  // Every file is tried first without writing: a link out of the project or a
  // broken config stops the setup before it has changed anything.
  dryRun(() => {
    ensureGitignored(root, basename(data.dir));
    for (const adapter of options.adapters ?? ADAPTERS.filter((a) => !a.optIn)) agentSteps(adapter, { worktree, launch }, { capture: true, deliver: true });
  });

  // Ignore the folder before creating it, so it never shows up in git status.
  const gitignore = ensureGitignored(root, basename(data.dir));

  const databaseCreated = !existsSync(dbPath);
  let capture = false;
  let deliver = true;
  let fix = false;
  let sharingOff = false;
  const db = openDatabase(dbPath, { create: true });
  let adapters: readonly AgentAdapter[] = options.adapters ?? [];
  try {
    // Opt-in agents are set up once listed, and refreshed after that.
    const registered = new Set(listAgents(db).map((a) => a.id));
    const chosen = db.prepare("SELECT 1 FROM settings WHERE key = 'agents_chosen'").get() !== undefined;
    adapters = options.adapters ?? ADAPTERS.filter((a) => (!a.optIn && !chosen) || registered.has(a.id));
    if (options.chosen) db.prepare("INSERT INTO settings (key, value) VALUES ('agents_chosen', 'yes') ON CONFLICT (key) DO NOTHING").run();
    for (const adapter of adapters) registerAgent(db, adapter.id, adapter.displayName);
    // The API as the code has it now, to find changes nobody publishes later.
    // Only once per branch: running init again must not hide those changes.
    if (!hasFullSnapshot(db, worktree)) takeSnapshot(db, worktree, "init");
    capture = captureEnabled(db);
    deliver = deliveryEnabled(db);
    fix = fixOn(db);
    sharingOff = listAgents(db).length > 1 && !soloEnabled(db);
  } finally {
    db.close();
  }

  const files = adapters.flatMap((adapter) => agentSteps(adapter, { worktree, launch }, { capture, deliver, fix }));
  // So `changehop uninstall` can find every folder it set up.
  if (options.remember !== false) rememberProject({ ...process.env, ...(options.env as Record<string, string | undefined>) }, worktree, root);
  return { root, worktree, dbPath, databaseCreated, gitignore, files: oncePerFile(files).filter((f) => f.action !== "unchanged" || existsSync(f.path)), adapters, sharingOff };
}

/**
 * Everything `init` writes for one agent: its config, rules and stop hook;
 * its prompt and edit hooks only once the person said yes (`changehop capture
 * on`); its delivery hooks unless the person turned delivery off.
 * `changehop doctor` runs the same steps as a dry run.
 */
export function agentSteps(adapter: AgentAdapter, ctx: { worktree: string; launch: LaunchCommand }, opts: { capture: boolean; deliver: boolean; fix?: boolean }): FileChange[] {
  const files = adapter.install(ctx);
  if (opts.capture) files.push(...(adapter.capture?.install(ctx) ?? []));
  if (opts.fix) files.push(...(adapter.wake?.install(ctx) ?? []));
  if (opts.deliver) files.push(...(adapter.deliver?.install(ctx) ?? []));
  return files;
}

/** True when the root .gitignore already ignores the data folder (what ensureGitignored checks, without writing). */
export function isGitignored(root: string, dirName: string = CHANGEHOP_DIR): boolean {
  const file = join(root, ".gitignore");
  if (!existsSync(file)) return false;
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => l === `${dirName}/` || l === dirName || l === `/${dirName}` || l === `/${dirName}/`);
}

/** One line per file: several hooks may write the same file ("created" wins, then "updated"). */
function oncePerFile(files: FileChange[]): FileChange[] {
  const rank = { created: 3, removed: 2, updated: 1, unchanged: 0 } as const;
  const byPath = new Map<string, FileChange>();
  for (const f of files) {
    const at = byPath.get(f.path);
    if (!at || rank[f.action] > rank[at.action]) byPath.set(f.path, at ? { path: f.path, action: f.action } : f);
  }
  return [...byPath.values()];
}


const AGENT_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

export interface ConnectOptions {
  cwd: string;
  env?: LocationEnv;
  launch?: LaunchCommand;
  id: string;
  name?: string | undefined;
  /** Write changehop's rules into AGENTS.md (default true). */
  rules?: boolean;
}

export interface ConnectResult {
  id: string;
  name: string;
  worktree: string;
  launch: LaunchCommand;
  files: FileChange[];
  init: InitResult;
}

/**
 * Set up an MCP agent that has no adapter: register its id and write the
 * rules to AGENTS.md. Its MCP settings are the person's to paste, since
 * changehop does not know where they live; the caller prints them.
 */
export function connectAgent(options: ConnectOptions): ConnectResult {
  const id = options.id;
  if (!AGENT_ID.test(id)) {
    throw new BridgeError(
      `"${id}" cannot be an agent id: use 2 to 32 lowercase letters, digits and dashes, starting with a letter or digit.`,
      "For example: changehop connect my-agent --name \"My Agent\".",
    );
  }
  if (ADAPTERS.some((a) => a.id === id)) {
    throw new BridgeError(`changehop has an adapter for "${id}", which sets up more than \`changehop connect\` can (its hooks, for example).`, `Use \`changehop init --agents ${id}\`.`);
  }
  const name = options.name?.trim() || id;
  if (name.length > 40 || /[\r\n]/.test(name)) throw new BridgeError("The name must be one line of at most 40 characters.", `For example: changehop connect ${id} --name "My Agent".`);
  const launch = options.launch ?? defaultLaunch();
  const base = init({ cwd: options.cwd, ...(options.env ? { env: options.env } : {}), launch, adapters: [] });
  const db = openDatabase(base.dbPath);
  try {
    registerAgent(db, id, name);
  } finally {
    db.close();
  }
  const files = options.rules === false ? [] : [upsertSection(join(base.worktree, "AGENTS.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, base.worktree)];
  return { id, name, worktree: base.worktree, launch, files, init: base };
}
