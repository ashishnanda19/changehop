/** A file's fingerprint when something was written down about it, to say later whether it is different now. */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSecretFile } from "./secrets.js";

const HASH_MAX_BYTES = 4 * 1024 * 1024;

/** The file's git blob hash, computed here (no git process), or "missing". Large and secret files are never read: size and time stand in. */
export function fileHash(worktree: string, path: string): string {
  try {
    const abs = join(worktree, path);
    const { size, mtimeMs } = statSync(abs);
    if (size > HASH_MAX_BYTES || isSecretFile(path)) return `unread:${size}:${mtimeMs}`;
    const body = readFileSync(abs);
    return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
  } catch {
    return "missing";
  }
}

/** The fingerprints of several files as stored: {"path": "hash"}. Null when there is no folder to read them in. */
export function hashesOf(worktree: string | undefined, files: readonly string[]): string | null {
  return worktree === undefined ? null : JSON.stringify(Object.fromEntries(files.map((f) => [f, fileHash(worktree, f)])));
}
