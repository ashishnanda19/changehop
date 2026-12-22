import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { FileChange } from "./types.js";

export const SECTION_START = "<!-- bridge:start (managed by `bridge init`; edits inside are replaced) -->";
export const SECTION_END = "<!-- bridge:end -->";
const START_RE = /<!-- bridge:start[^>]*-->/;

function write(file: string, text: string, existed: boolean): FileChange {
  if (existed && readFileSync(file, "utf8") === text) return { path: file, action: "unchanged" };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}

/**
 * Put `body` between bridge's markers in a shared file such as CLAUDE.md.
 * Everything outside the markers is the user's and is kept as is.
 */
export function upsertSection(file: string, body: string, worktree: string): FileChange {
  const block = `${SECTION_START}\n${body.trim()}\n${SECTION_END}`;
  if (!existsSync(file)) return write(file, `${block}\n`, false);

  const text = readFileSync(file, "utf8");
  const start = text.search(START_RE);
  const end = text.indexOf(SECTION_END);
  if (start === -1 && end === -1) {
    const sep = text === "" ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return write(file, `${text}${sep}${block}\n`, true);
  }
  if (start === -1 || end === -1 || end < start) {
    const shown = relative(worktree, file) || file;
    throw new BridgeError(
      `${shown} has only one of bridge's markers (bridge:start / bridge:end), so bridge cannot tell which part is its own.`,
      `Delete the leftover bridge marker line from ${shown} (or the whole bridge section), then run \`bridge init\` again.`,
    );
  }
  return write(file, text.slice(0, start) + block + text.slice(end + SECTION_END.length), true);
}

/**
 * Write a file that bridge owns completely. If the file exists but bridge
 * did not write it (no `marker` inside), refuse instead of overwriting.
 */
export function writeOwnedFile(file: string, text: string, marker: string, worktree: string): FileChange {
  if (!existsSync(file)) return write(file, text, false);
  if (!readFileSync(file, "utf8").includes(marker)) {
    const shown = relative(worktree, file) || file;
    throw new BridgeError(
      `${shown} already exists and was not written by bridge, so bridge will not overwrite it.`,
      `Rename or move ${shown}, then run \`bridge init\` again.`,
    );
  }
  return write(file, text, true);
}
