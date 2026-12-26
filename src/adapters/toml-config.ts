import { deleteFile, fileExists, readText, writeText } from "./write.js";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { McpServerEntry } from "./json-config.js";
import type { FileChange } from "./types.js";

export const TOML_START = "# changehop:start (managed by `changehop init`; edits inside are replaced)";
export const TOML_END = "# changehop:end";
// The bridge markers are the same block from before the rename; it is replaced on the next init.
const START_RE = /^# (?:changehop|bridge):start\b.*$/m;
const END_RE = /^# (?:changehop|bridge):end[ \t]*$/m;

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

const tomlTable = (values: Record<string, string>) => `{ ${Object.entries(values).map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`).join(", ")} }`;

/** The same server on one line, for a program that takes settings on its command line. */
export function tomlMcpServer(entry: McpServerEntry): string {
  return `{ command = ${tomlString(entry.command)}, args = [${entry.args.map(tomlString).join(", ")}], env = ${tomlTable(entry.env)} }`;
}

/**
 * Add or refresh `[mcp_servers.<name>]` in a TOML config such as
 * `.codex/config.toml`. changehop writes only between its comment markers, at
 * the end of the file the first time. Everything else is the person's and is
 * kept byte for byte. A server of that name outside the markers is refused.
 */
export function upsertTomlMcpServer(file: string, serverName: string, entry: McpServerEntry, worktree: string): FileChange {
  const shown = relative(worktree, file) || file;
  const block = [
    TOML_START,
    `[mcp_servers.${tomlKey(serverName)}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
    `env = ${tomlTable(entry.env)}`,
    ...(entry.cwd ? [`cwd = ${tomlString(entry.cwd)}`] : []),
    TOML_END,
  ].join("\n");

  const existed = fileExists(file);
  const text = existed ? readText(file) : "";
  const start = text.search(START_RE);
  const endMatch = END_RE.exec(text);
  const end = endMatch ? endMatch.index : -1;
  if ((start === -1) !== (end === -1) || (start !== -1 && end < start)) {
    throw new BridgeError(
      `${shown} has only one of changehop's marker lines (# changehop:start / # changehop:end), so changehop cannot tell which part is its own.`,
      `Delete the leftover changehop marker line from ${shown} (or the whole changehop part), then run \`changehop init\` again.`,
    );
  }
  const outside = start === -1 ? text : text.slice(0, start) + text.slice(end + endMatch![0].length);
  const name = serverName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const taken = new RegExp(`^\\s*(\\[\\s*mcp_servers\\s*\\.\\s*"?${name}"?\\s*[\\].]|mcp_servers\\s*\\.\\s*"?${name}"?\\s*[.=])`, "m");
  if (taken.test(outside)) {
    throw new BridgeError(
      `${shown} already has an MCP server named "${serverName}" that changehop did not write, and changehop will not overwrite it.`,
      `Rename or remove that [mcp_servers.${serverName}] table in ${shown}, then run \`changehop init\` again.`,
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
  writeText(file, next);
  return { path: file, action: existed ? "updated" : "created" };
}

/** Take changehop's marked block out of a TOML file; a file left with nothing in it is deleted. */
export function removeTomlBlock(file: string): FileChange {
  if (!fileExists(file)) return { path: file, action: "unchanged" };
  const text = readText(file);
  const start = text.search(START_RE);
  const endMatch = END_RE.exec(text);
  if (start === -1 || !endMatch || endMatch.index < start) return { path: file, action: "unchanged" };
  const left = (text.slice(0, start).replace(/\n+$/, "\n") + text.slice(endMatch.index + endMatch[0].length).replace(/^\n+/, "")).replace(/^\n+/, "");
  if (left.trim() === "") {
    deleteFile(file);
    return { path: file, action: "removed" };
  }
  writeText(file, left);
  return { path: file, action: "updated" };
}
