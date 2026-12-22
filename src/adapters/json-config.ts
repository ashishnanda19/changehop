import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { FileChange } from "./types.js";

export interface McpServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * Add or replace one server in an `{ "mcpServers": { ... } }` config file,
 * keeping every other server and setting untouched.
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

  const next = { ...config, mcpServers: { ...(servers as object), [serverName]: entry } };
  const text = JSON.stringify(next, null, 2) + "\n";

  if (existed && readFileSync(file, "utf8") === text) {
    return { path: file, action: "unchanged" };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}
