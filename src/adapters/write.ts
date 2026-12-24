import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { BridgeError } from "../core/errors.js";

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

/** Where writing to `path` would really end up, through every link, also when it does not exist yet. */
function realTarget(path: string, depth = 0): string {
  try {
    return realpathSync(path);
  } catch {
    // Not there (yet), or a link to something that is not there.
  }
  const parent = dirname(path);
  if (parent === path || depth > 40) return path;
  let link: string | null = null;
  try {
    if (lstatSync(path).isSymbolicLink()) link = readlinkSync(path);
  } catch {
    // Nothing at this path.
  }
  const dir = realTarget(parent, depth + 1);
  return link === null ? join(dir, basename(path)) : realTarget(resolve(dir, link), depth + 1);
}

/** The checkout `path` is in: the nearest folder above it with a .git. */
function checkoutOf(path: string): string | null {
  for (let at = dirname(path); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * The file to write for `path`. A repository can contain links, and one
 * pointing out of the project would make changehop change a file the person
 * never meant (Phase 12), so that is refused.
 */
export function targetInProject(path: string): string {
  const target = realTarget(path);
  const project = checkoutOf(path);
  if (project && !target.startsWith(realpathSync(project) + sep)) {
    const shown = relative(project, path);
    let at = path;
    while (dirname(at) !== project && !lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) at = dirname(at);
    const what = at === path ? `${shown} is a link` : `${shown} is inside ${relative(project, at)}, which is a link`;
    throw new BridgeError(`${what} to ${target}, outside this project, so changehop did not write to it.`, `Replace the link with a normal file or folder in the project (or delete it if you do not know it), then run \`changehop init\` again.`);
  }
  return target;
}

/**
 * Write a file so that a crash leaves the old one or the new one, never half
 * of it: to a temporary file next to it, then renamed over it. A link inside
 * the project stays a link.
 */
export function writeText(path: string, text: string): void {
  const target = targetInProject(path);
  if (pending) {
    pending.set(path, text);
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  const mode = statSync(target, { throwIfNoEntry: false })?.mode;
  const temp = join(dirname(target), `.${basename(target)}.changehop-${process.pid}.tmp`);
  try {
    writeFileSync(temp, text, mode === undefined ? {} : { mode: mode & 0o777 });
    renameSync(temp, target);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export function deleteFile(path: string): void {
  targetInProject(path);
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
