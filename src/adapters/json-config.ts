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

/** The MCP server name `bridge init` used, before the product was renamed changehop. */
export const LEGACY_SERVER = "bridge";

/**
 * True when an existing entry was written by `changehop init` (it runs
 * `.../bin/changehop.js mcp`), or by `bridge init` before the rename
 * (`.../bin/bridge.js mcp`), so refreshing it cannot destroy someone else's config.
 */
export function isBridgeEntry(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const args = (entry as { args?: unknown }).args;
  return (
    Array.isArray(args) &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    /(^|[\\/])(changehop|bridge)\.js$/.test(args[0]) &&
    args[1] === "mcp"
  );
}

/**
 * Add or refresh changehop's server in an `{ "mcpServers": { ... } }` config file,
 * keeping every other server and setting untouched. An existing entry with
 * the same name is only replaced if changehop wrote it.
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
          `${shown} is not valid JSON, so changehop cannot add itself to it.`,
          `Fix the JSON in ${shown} (or delete the file if you do not need it), then run \`changehop init\` again.`,
        );
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new BridgeError(
          `${shown} does not contain a JSON object.`,
          `Make ${shown} a JSON object such as {"mcpServers": {}}, then run \`changehop init\` again.`,
        );
      }
      config = parsed as Record<string, unknown>;
    }
  }

  const servers = config.mcpServers ?? {};
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw new BridgeError(
      `"mcpServers" in ${shown} is not a JSON object.`,
      `Make "mcpServers" in ${shown} an object, then run \`changehop init\` again.`,
    );
  }

  const existing = (servers as Record<string, unknown>)[serverName];
  if (existing !== undefined && !isBridgeEntry(existing)) {
    throw new BridgeError(
      `${shown} already has a server named "${serverName}" that does not run changehop, and changehop will not overwrite it.`,
      `Rename or remove that "${serverName}" entry in ${shown}, then run \`changehop init\` again.`,
    );
  }

  const kept = { ...(servers as Record<string, unknown>) };
  // The entry `bridge init` wrote under the old name goes: one server, not two.
  if (serverName !== LEGACY_SERVER && isBridgeEntry(kept[LEGACY_SERVER])) delete kept[LEGACY_SERVER];
  const next = { ...config, mcpServers: { ...kept, [serverName]: entry } };
  const text = JSON.stringify(next, null, 2) + "\n";

  if (existed && readFileSync(file, "utf8") === text) {
    return { path: file, action: "unchanged" };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}
