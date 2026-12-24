import { isDataPath } from "./location.js";
/**
 * Lanes: which folders belong to which agent, from `changehop.config.json` in
 * the main checkout. changehop only warns when a change touches another
 * agent's lane; it never blocks anything.
 *
 *   { "lanes": { "<agent id>": ["backend"], "<another agent id>": ["frontend"] } }
 *
 * A file belongs to the agent whose folder is the most specific match.
 * Files in no lane are shared.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";
import type { Warning } from "./diffcheck.js";
import { tryGit } from "./git.js";
import { andList } from "./words.js";

export const LANES_FILE = "changehop.config.json";

/** An example config for these agents (the first gets "backend", the second "frontend"). */
export function lanesExample(agentIds: string[]): string {
  const [a = "agent-one", b = "agent-two"] = agentIds;
  return `{
  "lanes": {
    ${JSON.stringify(a)}: ["backend"],
    ${JSON.stringify(b)}: ["frontend"]
  }
}`;
}

export interface Lane {
  agent: string;
  folder: string;
}

export interface LanesConfig {
  /** Most specific folder first. */
  lanes: Lane[];
  path: string;
}

/** No file: lanes are off. A broken file: lanes are off and `error` says how to fix it. */
export type LoadedLanes = { config: LanesConfig; error: null } | { config: null; error: string | null };

function normalize(folder: string): string | null {
  const f = folder.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (f === "" || f === "." || f.startsWith("/") || /^[a-z]:/i.test(f) || f.split("/").includes("..")) return null;
  return f;
}

/** A folder as lanes use it, or null when it is not one inside the repository. */
export const laneFolder = normalize;

export function loadLanes(root: string, agentIds: string[]): LoadedLanes {
  const path = join(root, LANES_FILE);
  if (!existsSync(path)) return { config: null, error: null };
  const fail = (what: string) => ({ config: null, error: `${LANES_FILE} ${what} Lanes are not checked until it is fixed. Example:\n${lanesExample(agentIds)}` });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return fail(`is not valid JSON (${(e as Error).message}).`);
  }
  const lanesValue = (raw as { lanes?: unknown } | null)?.lanes;
  if (typeof lanesValue !== "object" || lanesValue === null || Array.isArray(lanesValue)) {
    return fail('needs a "lanes" object that maps each agent to a list of folders.');
  }
  const lanes: Lane[] = [];
  const owner = new Map<string, string>();
  for (const [agent, folders] of Object.entries(lanesValue)) {
    if (!agentIds.includes(agent)) return fail(`names an agent changehop does not know: "${agent}". Use one of: ${agentIds.join(", ")}.`);
    if (!Array.isArray(folders) || folders.some((f) => typeof f !== "string")) return fail(`must give "${agent}" a list of folder names, like ["backend"].`);
    for (const f of folders as string[]) {
      const folder = normalize(f);
      if (!folder) return fail(`has "${f}" for "${agent}". Use a folder inside the repository, like "backend" (not "/", ".", or "..").`);
      const other = owner.get(folder);
      if (other && other !== agent) return fail(`gives "${folder}" to both "${other}" and "${agent}". A folder can have only one owner; give one of them a subfolder instead.`);
      owner.set(folder, agent);
      lanes.push({ agent, folder });
    }
  }
  lanes.sort((a, b) => b.folder.length - a.folder.length);
  return { config: { lanes, path }, error: null };
}

/** The lane a file is in, or null when it is shared. */
export function laneOf(config: LanesConfig, file: string): Lane | null {
  const f = file.replace(/^\.\/+/, "");
  return config.lanes.find((l) => f === l.folder || f.startsWith(`${l.folder}/`)) ?? null;
}

export interface LaneCheckInput {
  db: Db;
  config: LanesConfig;
  publisher: string;
  names: (agentId: string) => string;
  branch: string;
  /** Files the change lists. */
  listed: string[];
  /** Files git shows changed since the publisher's previous publish. */
  gitChanged: string[];
  /** Where that diff starts, in words, and the publish it starts from. */
  baseLabel: string;
  baseSeq: number | null;
}

/**
 * Warnings for files in another agent's lane.
 * - Listed by the change: the publisher says it touched them.
 * - Only seen in git: changehop cannot tell who edited them, unless the lane's
 *   owner has published a change listing that file on the same branch
 *   since then, in which case the owner is taken to be the author.
 */
export function laneWarnings(input: LaneCheckInput): Warning[] {
  const { config, publisher, names } = input;
  const warnings: Warning[] = [];
  const foreign = (file: string) => {
    const lane = laneOf(config, file);
    return lane && lane.agent !== publisher ? lane : null;
  };
  for (const file of input.listed) {
    const lane = foreign(file);
    if (lane) warnings.push({ kind: "lane-listed", message: `${file} is in ${names(lane.agent)}'s lane (${lane.folder}/), and this change lists it.` });
  }
  const claimedByOwner = (file: string, owner: string) =>
    input.db
      .prepare(
        `SELECT 1 FROM changes c JOIN change_files f ON f.change_seq = c.seq
         WHERE c.from_agent = ? AND c.git_branch = ? AND f.path = ? AND c.seq > ? LIMIT 1`,
      )
      .get(owner, input.branch, file, input.baseSeq ?? 0) !== undefined;
  for (const file of input.gitChanged) {
    if (input.listed.includes(file)) continue;
    const lane = foreign(file);
    if (!lane || claimedByOwner(file, lane.agent)) continue;
    warnings.push({
      kind: "lane-git",
      message: `git shows ${file} changed since ${input.baseLabel}, and it is in ${names(lane.agent)}'s lane (${lane.folder}/). This change does not list it, and changehop cannot tell who edited it.`,
    });
  }
  return warnings;
}

// ---------------------------------------------------------------- edits not published yet

export interface WorktreeEdits {
  path: string;
  branch: string;
  /** Agents that have published from this branch. */
  agents: string[];
  /** Uncommitted files, by lane owner (null = shared). */
  byLane: Array<{ lane: Lane | null; files: string[] }>;
  /** Plain-English warnings about edits in a lane whose owner does not work here. */
  warnings: string[];
  /** Plain English: who could have made these edits. */
  authorNote: string;
}

/** Every worktree of the repository, with its uncommitted edits sorted into lanes. */
export function uncommittedByWorktree(db: Db, root: string, config: LanesConfig, names: (id: string) => string): WorktreeEdits[] {
  const list = tryGit(root, ["worktree", "list", "--porcelain"]) ?? "";
  const trees: Array<{ path: string; branch: string }> = [];
  for (const block of list.split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? "(detached)";
    trees.push({ path, branch });
  }
  return trees.map(({ path, branch }) => {
    // Tracked files that differ from HEAD (staged or not), then new files.
    const tracked = tryGit(path, ["-c", "core.quotePath=false", "diff", "--name-only", "HEAD"]) ?? "";
    const untracked = tryGit(path, ["-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"]) ?? "";
    const files = [...new Set(`${tracked}\n${untracked}`.split("\n").filter(Boolean))].filter((f) => !isDataPath(f)).sort();
    const agents = (db.prepare("SELECT DISTINCT from_agent FROM changes WHERE git_branch = ? ORDER BY from_agent").all(branch) as Array<{ from_agent: string }>).map((r) => r.from_agent);
    const groups = new Map<string, { lane: Lane | null; files: string[] }>();
    for (const f of files) {
      const lane = laneOf(config, f);
      const key = lane ? `${lane.agent}:${lane.folder}` : "";
      const g = groups.get(key) ?? { lane, files: [] };
      g.files.push(f);
      groups.set(key, g);
    }
    const byLane = [...groups.values()];
    const warnings: string[] = [];
    if (agents.length) {
      for (const g of byLane) {
        if (g.lane && !agents.includes(g.lane.agent)) {
          warnings.push(
            `${g.files.length === 1 ? "1 uncommitted file" : `${g.files.length} uncommitted files`} in ${g.lane.folder}/ (${names(g.lane.agent)}'s lane), on branch ${branch}, where only ${andList(agents.map(names))} ${agents.length === 1 ? "has" : "have"} published.`,
          );
        }
      }
    }
    const authorNote = !files.length
      ? "No uncommitted edits."
      : agents.length === 0
        ? "No agent has published from this branch, so changehop cannot tell who made these edits."
        : agents.length === 1
          ? `Only ${names(agents[0]!)} has published from this branch, but a person or another tool could have made these edits; changehop cannot tell.`
          : `${andList(agents.map(names))} all publish from this branch, so changehop cannot tell which of them (or you) made these edits.`;
    return { path, branch, agents, byLane, warnings, authorNote };
  });
}
