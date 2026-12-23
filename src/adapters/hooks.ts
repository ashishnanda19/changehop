import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { LaunchCommand } from "../core/self.js";
import type { FileChange } from "./types.js";

/** Seconds an agent waits for bridge's stop hook. Reading the backend takes well under a second in most projects. */
export const STOP_HOOK_TIMEOUT = 30;

/**
 * Quote one shell word. Agents run hook commands through a shell (sh on
 * macOS and Linux). Double quotes keep spaces in paths together; the
 * characters that stay special inside them are escaped.
 */
function quote(word: string): string {
  return `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** The command an agent's stop hook runs: `bridge hook stop` for this agent and worktree. */
export function stopHookCommand(launch: LaunchCommand, agentId: string, worktree: string): string {
  const bin = launch.args.slice(0, -1); // launch ends with "mcp"
  return [quote(launch.command), ...bin.map(quote), "hook", "stop", "--agent", agentId, "--worktree", quote(worktree)].join(" ");
}

/** A hook command that `bridge init` wrote, so it may be replaced. */
export function isBridgeHook(command: unknown): boolean {
  return typeof command === "string" && /bridge\.js"? hook stop\b/.test(command);
}

/**
 * Read a JSON object config file, change it, and write it back only if it
 * changed. Everything the change does not touch is kept. A file that is not
 * a JSON object is refused, never overwritten.
 */
export function updateJsonFile(file: string, worktree: string, change: (config: Record<string, unknown>, shown: string) => Record<string, unknown>): FileChange {
  const shown = relative(worktree, file) || file;
  const existed = existsSync(file);
  let config: Record<string, unknown> = {};
  const before = existed ? readFileSync(file, "utf8") : "";
  if (before.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(before);
    } catch {
      throw new BridgeError(`${shown} is not valid JSON, so bridge cannot add its hook to it.`, `Fix the JSON in ${shown}, then run \`bridge init\` again.`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new BridgeError(`${shown} does not contain a JSON object.`, `Make ${shown} a JSON object, then run \`bridge init\` again.`);
    }
    config = parsed as Record<string, unknown>;
  }
  const text = JSON.stringify(change(config, shown), null, 2) + "\n";
  if (existed && before === text) return { path: file, action: "unchanged" };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}

/** `value` as an object, or refuse with a message naming `what` in `shown`. */
export function objectAt(value: unknown, what: string, shown: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BridgeError(`${what} in ${shown} is not a JSON object.`, `Make ${what} in ${shown} an object, then run \`bridge init\` again.`);
  }
  return value as Record<string, unknown>;
}

/** `value` as a list, or refuse with a message naming `what` in `shown`. */
export function listAt(value: unknown, what: string, shown: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new BridgeError(`${what} in ${shown} is not a JSON list.`, `Make ${what} in ${shown} a list, then run \`bridge init\` again.`);
  }
  return value;
}
