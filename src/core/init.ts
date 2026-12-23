import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { captureEnabled } from "./work.js";
import { deliveryEnabled } from "./delivery.js";
import { join } from "node:path";
import { ADAPTERS, type AgentAdapter } from "../adapters/index.js";
import { upsertSection } from "../adapters/text-files.js";
import type { FileChange } from "../adapters/types.js";
import { BridgeError } from "./errors.js";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "./guidance.js";
import { listAgents, registerAgent } from "./agents.js";
import { openDatabase } from "./db.js";
import { findMainRoot, findWorktree, BRIDGE_DIR, DB_FILE, type LocationEnv } from "./location.js";
import { defaultLaunch, type LaunchCommand } from "./self.js";
import { hasFullSnapshot, takeSnapshot } from "./unpublished.js";

export interface InitOptions {
  cwd: string;
  env?: LocationEnv;
  launch?: LaunchCommand;
  adapters?: readonly AgentAdapter[];
}

export interface InitResult {
  root: string;
  worktree: string;
  dbPath: string;
  databaseCreated: boolean;
  gitignore: FileChange;
  files: FileChange[];
  adapters: readonly AgentAdapter[];
}

const IGNORE_LINE = `${BRIDGE_DIR}/`;

/** Make sure the root .gitignore ignores the .bridge folder. */
export function ensureGitignored(root: string): FileChange {
  const file = join(root, ".gitignore");
  if (!existsSync(file)) {
    writeFileSync(file, `# bridge (local agent updates database)\n${IGNORE_LINE}\n`);
    return { path: file, action: "created" };
  }
  const text = readFileSync(file, "utf8");
  const already = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => l === IGNORE_LINE || l === BRIDGE_DIR || l === `/${BRIDGE_DIR}` || l === `/${IGNORE_LINE}`);
  if (already) return { path: file, action: "unchanged" };
  const sep = text === "" || text.endsWith("\n") ? "" : "\n";
  writeFileSync(file, `${text}${sep}\n# bridge (local agent updates database)\n${IGNORE_LINE}\n`);
  return { path: file, action: "updated" };
}

/**
 * Set bridge up for the repository that contains `cwd`. Safe to run again:
 * it keeps existing data and only rewrites bridge's own config entries.
 */
export function init(options: InitOptions): InitResult {
  const env = options.env ?? process.env;
  const launch = options.launch ?? defaultLaunch();

  const worktree = findWorktree(options.cwd);
  const root = env.BRIDGE_ROOT ? env.BRIDGE_ROOT : findMainRoot(worktree);
  const dbPath = join(root, BRIDGE_DIR, DB_FILE);

  // Ignore the folder before creating it, so it never shows up in git status.
  const gitignore = ensureGitignored(root);

  const databaseCreated = !existsSync(dbPath);
  let capture = false;
  let deliver = true;
  const db = openDatabase(dbPath, { create: true });
  let adapters: readonly AgentAdapter[] = options.adapters ?? [];
  try {
    // Opt-in agents are set up once listed, and refreshed after that.
    const registered = new Set(listAgents(db).map((a) => a.id));
    adapters = options.adapters ?? ADAPTERS.filter((a) => !a.optIn || registered.has(a.id));
    for (const adapter of adapters) registerAgent(db, adapter.id, adapter.displayName);
    // The API as the code has it now, to find changes nobody publishes later.
    // Only once per branch: running init again must not hide those changes.
    if (!hasFullSnapshot(db, worktree)) takeSnapshot(db, worktree, "init");
    capture = captureEnabled(db);
    deliver = deliveryEnabled(db);
  } finally {
    db.close();
  }

  const files = adapters.flatMap((adapter) => adapter.install({ worktree, launch }));
  // Prompt and edit hooks only once the person said yes (`bridge capture on`), for example in a new worktree.
  if (capture) for (const adapter of adapters) files.push(...(adapter.capture?.install({ worktree, launch }) ?? []));
  // Approved updates handed to each agent at session and task start, unless the person turned delivery off.
  if (deliver) for (const adapter of adapters) files.push(...(adapter.deliver?.install({ worktree, launch }) ?? []));
  return { root, worktree, dbPath, databaseCreated, gitignore, files: oncePerFile(files), adapters };
}

/** One line per file: several hooks may write the same file ("created" wins, then "updated"). */
function oncePerFile(files: FileChange[]): FileChange[] {
  const rank = { created: 2, updated: 1, unchanged: 0 } as const;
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
  /** Write bridge's rules into AGENTS.md (default true). */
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
 * bridge does not know where they live; the caller prints them.
 */
export function connectAgent(options: ConnectOptions): ConnectResult {
  const id = options.id;
  if (!AGENT_ID.test(id)) {
    throw new BridgeError(
      `"${id}" cannot be an agent id: use 2 to 32 lowercase letters, digits and dashes, starting with a letter or digit.`,
      "For example: bridge connect my-agent --name \"My Agent\".",
    );
  }
  if (ADAPTERS.some((a) => a.id === id)) {
    throw new BridgeError(`bridge has an adapter for "${id}", which sets up more than \`bridge connect\` can (its hooks, for example).`, `Use \`bridge init --agents ${id}\`.`);
  }
  const name = options.name?.trim() || id;
  if (name.length > 40 || /[\r\n]/.test(name)) throw new BridgeError("The name must be one line of at most 40 characters.", `For example: bridge connect ${id} --name "My Agent".`);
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
