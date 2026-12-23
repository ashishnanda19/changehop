import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { BridgeError } from "../core/errors.js";
import type { FileChange } from "./types.js";

export const SECTION_START = "<!-- changehop:start (managed by `changehop init`; edits inside are replaced) -->";
export const SECTION_END = "<!-- changehop:end -->";
// bridge:start / bridge:end: the same markers from before the rename, replaced on the next init.
const START_RE = /<!-- (?:changehop|bridge):start[^>]*-->/;
const END_RE = /<!-- (?:changehop|bridge):end -->/;

function write(file: string, text: string, existed: boolean): FileChange {
  if (existed && readFileSync(file, "utf8") === text) return { path: file, action: "unchanged" };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { path: file, action: existed ? "updated" : "created" };
}

/**
 * Put `body` between changehop's markers in a shared file such as CLAUDE.md.
 * Everything outside the markers is the user's and is kept as is.
 */
export function upsertSection(file: string, body: string, worktree: string): FileChange {
  const block = `${SECTION_START}\n${body.trim()}\n${SECTION_END}`;
  if (!existsSync(file)) return write(file, `${block}\n`, false);

  const text = readFileSync(file, "utf8");
  const start = text.search(START_RE);
  const endMatch = END_RE.exec(text);
  const end = endMatch ? endMatch.index : -1;
  if (start === -1 && end === -1) {
    const sep = text === "" ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return write(file, `${text}${sep}${block}\n`, true);
  }
  if (start === -1 || end === -1 || end < start) {
    const shown = relative(worktree, file) || file;
    throw new BridgeError(
      `${shown} has only one of changehop's markers (changehop:start / changehop:end), so changehop cannot tell which part is its own.`,
      `Delete the leftover changehop marker line from ${shown} (or the whole changehop section), then run \`changehop init\` again.`,
    );
  }
  return write(file, text.slice(0, start) + block + text.slice(end + endMatch![0].length), true);
}

/**
 * Take changehop's section out of a shared file, leaving the rest exactly as
 * it was. A file that held only the section, and so was made by changehop,
 * is deleted.
 */
export function removeSection(file: string, worktree: string): FileChange {
  if (!existsSync(file)) return { path: file, action: "unchanged" };
  const text = readFileSync(file, "utf8");
  const start = text.search(START_RE);
  const endMatch = END_RE.exec(text);
  if (start === -1 || !endMatch || endMatch.index < start) return { path: file, action: "unchanged" };
  const before = text.slice(0, start).replace(/\n+$/, "");
  const after = text.slice(endMatch.index + endMatch[0].length).replace(/^\n+/, "");
  const left = before && after ? `${before}\n\n${after}` : before ? `${before}\n` : after;
  if (left.trim() === "") {
    rmSync(file);
    return { path: file, action: "removed" };
  }
  void worktree;
  writeFileSync(file, left);
  return { path: file, action: "updated" };
}

/** Delete a file changehop owns (it holds `marker`); anything else is left alone. */
export function removeOwnedFile(file: string, marker: string): FileChange {
  if (!existsSync(file) || !readFileSync(file, "utf8").includes(marker)) return { path: file, action: "unchanged" };
  rmSync(file);
  return { path: file, action: "removed" };
}

/**
 * Write a file that changehop owns completely. If the file exists but changehop
 * did not write it (no `marker` inside), refuse instead of overwriting.
 */
export function writeOwnedFile(file: string, text: string, marker: string, worktree: string): FileChange {
  if (!existsSync(file)) return write(file, text, false);
  if (!readFileSync(file, "utf8").includes(marker)) {
    const shown = relative(worktree, file) || file;
    throw new BridgeError(
      `${shown} already exists and was not written by changehop, so changehop will not overwrite it.`,
      `Rename or move ${shown}, then run \`changehop init\` again.`,
    );
  }
  return write(file, text, true);
}
