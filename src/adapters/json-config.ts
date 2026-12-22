import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { FileChange } from "./types.js";

/**
 * A local stdio server entry in an `mcpServers` config. Each agent documents
 * its own optional fields (Claude Code and Cursor want `type`, Antigravity
 * takes `cwd`); the adapter decides which to write.
 */
export interface McpServerEntry {
  type?: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
}

/**
 * True when an existing entry was written by `bridge init` (it runs
 * `.../bin/bridge.js mcp`), so refreshing it cannot destroy someone else's config.
 */
export function isBridgeEntry(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const args = (entry as { args?: unknown }).args;
  return (
    Array.isArray(args) &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    /(^|[\\/])bridge\.js$/.test(args[0]) &&
    args[1] === "mcp"
  );
}

/**
 * Add or refresh bridge's server in an `{ "mcpServers": { ... } }` config file,
 * keeping every other server and setting untouched. An existing entry with
 * the same name is only replaced if bridge wrote it.
 */
export function upsertMcpServer(
  file: string,
  serverName: string,
  entry: McpServerEntry,
  worktree: string,
): FileChange {
  const shown = relative(worktree, file) || file;
  let config: Record<string, unknown> = {};
  const existed = existsSync(file);

  if (existed) {
    const text = readFileSync(file, "utf8");
    if (text.trim() !== "") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new BridgeError(
          `${shown} is not valid JSON, so bridge cannot add itself to it.`,
          `Fix the JSON in ${shown} (or delete the file if you do not need it), then run \`bridge init\` again.`,
        );
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new BridgeError(
          `${shown} does not contain a JSON object.`,
          `Make ${shown} a JSON object such as {"mcpServers": {}}, then run \`bridge init\` again.`,
        );
      }
      config = parsed as Record<string, unknown>;
    }
  }

  const servers = config.mcpServers ?? {};
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw new BridgeError(
      `"mcpServers" in ${shown} is not a JSON object.`,
      `Make "mcpServers" in ${shown} an object, then run \`bridge init\` again.`,
    );
  }

  const existing = (servers as Record<string, unknown>)[serverName];
  if (existing !== undefined && !isBridgeEntry(existing)) {
    throw new BridgeError(
      `${shown} already has a server named "${serverName}" that does not run bridge, and bridge will not overwrite it.`,
      `Rename or remove that "${serverName}" entry in ${shown}, then run \`bridge init\` again.`,
    );
  }

  const next = { ...config, mcpServers: { ...(servers as object), [serverName]: entry } };
  const text = JSON.stringify(next, null, 2) + "\n";

  if (existed && readFileSync(file, "utf8") === text) {
    return { path: file, action: "unchanged" };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}
