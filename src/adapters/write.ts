import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Every file an adapter's install writes goes through here, so
 * `changehop doctor` can run the same steps as `changehop init` without
 * touching anything: inside `dryRun`, writes and deletions are kept in memory,
 * and later steps read them back (several steps edit the same hook file).
 */
let pending: Map<string, string | null> | null = null;

export function fileExists(path: string): boolean {
  if (pending?.has(path)) return pending.get(path) !== null;
  return existsSync(path);
}

export function readText(path: string): string {
  if (pending?.has(path)) {
    const text = pending.get(path);
    if (text === null || text === undefined) throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT", path });
    return text;
  }
  return readFileSync(path, "utf8");
}

export function writeText(path: string, text: string): void {
  if (pending) {
    pending.set(path, text);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function deleteFile(path: string): void {
  if (pending) {
    pending.set(path, null);
    return;
  }
  rmSync(path);
}

/** Run `fn` with every write kept in memory. Returns what each file would become (null: deleted). */
export function dryRun<T>(fn: () => T): { result: T; writes: Map<string, string | null> } {
  const before = pending;
  const writes = new Map<string, string | null>();
  pending = writes;
  try {
    return { result: fn(), writes };
  } finally {
    pending = before;
  }
}
