import { deleteFile, fileExists, readText, writeText } from "./write.js";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { LaunchCommand } from "../core/self.js";
import type { FileChange } from "./types.js";

/** Seconds an agent waits for changehop's stop hook. Reading the backend takes well under a second in most projects. */
export const STOP_HOOK_TIMEOUT = 30;

/**
 * Quote one shell word. Agents run hook commands through a shell (sh on
 * macOS and Linux). Double quotes keep spaces in paths together; the
 * characters that stay special inside them are escaped.
 */
function quote(word: string): string {
  return `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

export type HookEvent = "stop" | "prompt" | "edit" | "deliver" | "checkpoint" | "guard" | "wait";

/** The command an agent's hook runs: `changehop hook <event>` for this agent (and one of its other programs) and worktree. */
export function hookCommand(launch: LaunchCommand, event: HookEvent, agentId: string, worktree: string, surface?: string): string {
  const bin = launch.args.slice(0, -1); // launch ends with "mcp"
  return [quote(launch.command), ...bin.map(quote), "hook", event, "--agent", agentId, ...(surface ? ["--surface", surface] : []), "--worktree", quote(worktree)].join(" ");
}

export function stopHookCommand(launch: LaunchCommand, agentId: string, worktree: string): string {
  return hookCommand(launch, "stop", agentId, worktree);
}

/** A hook command that changehop wrote (for `event`, or any), so it may be replaced or removed. */
export function isBridgeHook(command: unknown, event: HookEvent | "any" = "stop"): boolean {
  if (typeof command !== "string") return false;
  // bridge.js: hooks written by `bridge init`, before the rename.
  const m = command.match(/(?:changehop|bridge)\.js"? hook (stop|prompt|edit|deliver|checkpoint|guard|wait)\b/);
  return m !== null && (event === "any" || m[1] === event);
}

/**
 * Claude Code style: a list of groups `{matcher?, hooks: [{command}]}`.
 * Drops changehop's own `event` commands, then appends `group` (if any).
 * Returns undefined when nothing is left, so the key can be dropped.
 */
export function withGroup(list: unknown[], event: HookEvent, group: Record<string, unknown> | null): unknown[] | undefined {
  const kept = list.flatMap((g) => {
    const inner = (g as { hooks?: unknown }).hooks;
    if (!Array.isArray(inner)) return [g];
    const left = inner.filter((h) => !isBridgeHook((h as { command?: unknown }).command, event));
    if (left.length === inner.length) return [g];
    return left.length ? [{ ...(g as object), hooks: left }] : [];
  });
  const next = group ? [...kept, group] : kept;
  return next.length ? next : undefined;
}

/** Grok Build desktop style (Cursor's format): a flat list of `{command}`. Same rules as withGroup. */
export function withEntry(list: unknown[], event: HookEvent, entry: Record<string, unknown> | null): unknown[] | undefined {
  const kept = list.filter((h) => !isBridgeHook((h as { command?: unknown }).command, event));
  const next = entry ? [...kept, entry] : kept;
  return next.length ? next : undefined;
}

/** Set `key` in `obj` to `value`, or drop the key when value is undefined. */
export function setKey(obj: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const out = { ...obj };
  if (value === undefined) delete out[key];
  else out[key] = value;
  return out;
}

/** The answer Claude Code and Codex take before a tool runs: a refusal with its reason, or nothing to let it run. */
export const denyReply = (reason: string | null): string =>
  reason ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) : "";

/** Seconds an agent waits for a prompt or edit hook. They only write a row, and must never hold up the person. */
export const CAPTURE_HOOK_TIMEOUT = 10;

export const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * Read a JSON object config file, change it, and write it back only if it
 * changed. Everything the change does not touch is kept. A file that is not
 * a JSON object is refused, never overwritten.
 */
export function updateJsonFile(file: string, worktree: string, change: (config: Record<string, unknown>, shown: string) => Record<string, unknown>): FileChange {
  const shown = relative(worktree, file) || file;
  const existed = fileExists(file);
  let config: Record<string, unknown> = {};
  const before = existed ? readText(file) : "";
  if (before.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(before);
    } catch {
      throw new BridgeError(`${shown} is not valid JSON, so changehop cannot add its hook to it.`, `Fix the JSON in ${shown}, then run \`changehop init\` again.`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new BridgeError(`${shown} does not contain a JSON object.`, `Make ${shown} a JSON object, then run \`changehop init\` again.`);
    }
    config = parsed as Record<string, unknown>;
  }
  const text = JSON.stringify(change(config, shown), null, 2) + "\n";
  if (existed && before === text) return { path: file, action: "unchanged" };
  writeText(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}

/** `value` as an object, or refuse with a message naming `what` in `shown`. */
export function objectAt(value: unknown, what: string, shown: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BridgeError(`${what} in ${shown} is not a JSON object.`, `Make ${what} in ${shown} an object, then run \`changehop init\` again.`);
  }
  return value as Record<string, unknown>;
}

/** `value` as a list, or refuse with a message naming `what` in `shown`. */
export function listAt(value: unknown, what: string, shown: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new BridgeError(`${what} in ${shown} is not a JSON list.`, `Make ${what} in ${shown} a list, then run \`changehop init\` again.`);
  }
  return value;
}
