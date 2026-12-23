import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { McpServerEntry } from "./json-config.js";
import type { FileChange } from "./types.js";

export const TOML_START = "# bridge:start (managed by `bridge init`; edits inside are replaced)";
export const TOML_END = "# bridge:end";
const START_RE = /^# bridge:start\b.*$/m;
const END_RE = /^# bridge:end[ \t]*$/m;

/**
 * A TOML basic string. JSON's escapes are all valid TOML escapes; TOML also
 * forbids a raw DEL, which JSON leaves as is.
 */
export function tomlString(value: string): string {
  return JSON.stringify(value).replace(/\x7f/g, "\\u007f");
}

/** A TOML key: bare when it can be, quoted otherwise. */
function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/**
 * Add or refresh `[mcp_servers.<name>]` in a TOML config such as
 * `.codex/config.toml`. bridge writes only between its comment markers, at
 * the end of the file the first time. Everything else is the person's and is
 * kept byte for byte. A server of that name outside the markers is refused.
 */
export function upsertTomlMcpServer(file: string, serverName: string, entry: McpServerEntry, worktree: string): FileChange {
  const shown = relative(worktree, file) || file;
  const env = Object.entries(entry.env).map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`).join(", ");
  const block = [
    TOML_START,
    `[mcp_servers.${tomlKey(serverName)}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
    `env = { ${env} }`,
    ...(entry.cwd ? [`cwd = ${tomlString(entry.cwd)}`] : []),
    TOML_END,
  ].join("\n");

  const existed = existsSync(file);
  const text = existed ? readFileSync(file, "utf8") : "";
  const start = text.search(START_RE);
  const endMatch = END_RE.exec(text);
  const end = endMatch ? endMatch.index : -1;
  if ((start === -1) !== (end === -1) || (start !== -1 && end < start)) {
    throw new BridgeError(
      `${shown} has only one of bridge's marker lines (# bridge:start / # bridge:end), so bridge cannot tell which part is its own.`,
      `Delete the leftover bridge marker line from ${shown} (or the whole bridge part), then run \`bridge init\` again.`,
    );
  }
  const outside = start === -1 ? text : text.slice(0, start) + text.slice(end + endMatch![0].length);
  const name = serverName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const taken = new RegExp(`^\\s*(\\[\\s*mcp_servers\\s*\\.\\s*"?${name}"?\\s*[\\].]|mcp_servers\\s*\\.\\s*"?${name}"?\\s*[.=])`, "m");
  if (taken.test(outside)) {
    throw new BridgeError(
      `${shown} already has an MCP server named "${serverName}" that bridge did not write, and bridge will not overwrite it.`,
      `Rename or remove that [mcp_servers.${serverName}] table in ${shown}, then run \`bridge init\` again.`,
    );
  }

  let next: string;
  if (start === -1) {
    const sep = text === "" ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    next = `${text}${sep}${block}\n`;
  } else {
    next = text.slice(0, start) + block + text.slice(end + endMatch![0].length);
  }
  if (existed && next === text) return { path: file, action: "unchanged" };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next);
  return { path: file, action: existed ? "updated" : "created" };
}
