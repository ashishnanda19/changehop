/**
 * Read commits, and merges of them, without touching the project: nothing is
 * checked out, and what git writes (a merged tree, a commit of uncommitted
 * work) goes to a temporary folder that is removed again.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { BridgeError } from "../errors.js";
import { readTree } from "../git.js";
import { MAX_SPEC_BYTES, maybeSpec } from "../openapi.js";

interface Blob {
  id: string;
  size: number;
}

/** Larger than this is generated or data. */
export const MAX_BYTES = 1024 * 1024;

export const limitOf = (file: string): number => (maybeSpec(file) ? MAX_SPEC_BYTES : MAX_BYTES);

/** The files of one commit. */
export class Tree {
  constructor(
    readonly id: string,
    readonly files: Map<string, Blob>,
    private repo: Repo,
    private unknown: Set<string> = new Set(),
  ) {}

  has(file: string): boolean {
    return this.files.has(file);
  }

  blob(file: string): string | null {
    return this.files.get(file)?.id ?? null;
  }

  /** The text, or null when it is not there, too large, not text or full of conflict marks. */
  text(file: string): string | null {
    const b = this.unknown.has(file) ? undefined : this.files.get(file);
    return b && b.size <= limitOf(file) ? this.repo.blob(b.id) : null;
  }

  /** Read many files with one git process. */
  load(files: Iterable<string>): void {
    const ids = [];
    for (const f of files) {
      const b = this.files.get(f);
      if (b && b.size <= limitOf(f)) ids.push(b.id);
    }
    this.repo.load(ids);
  }
}

export interface Conflict {
  file: string;
  /** git's own name for it: "contents", "modify/delete". */
  type: string;
}

export interface Merge {
  tree: string;
  conflicts: Conflict[];
}

export class Repo {
  readonly top: string;
  private env: NodeJS.ProcessEnv;
  private temp: string;
  private trees = new Map<string, Tree>();
  private blobs = new Map<string, string | null>();

  constructor(cwd: string) {
    this.env = { ...process.env };
    this.temp = "";
    // A bare clone, with only worktrees beside it, has no folder of its own.
    const top = this.try(["rev-parse", "--show-toplevel"], cwd) || this.try(["rev-parse", "--absolute-git-dir"], cwd);
    if (!top) throw new BridgeError(`${cwd} is not in a git project, so there are no branches to compare.`, "Run `changehop fit` in the folder of a project that uses git.");
    this.top = top;
    const [major = 0, minor = 0] = (this.try(["version"])?.match(/(\d+)\.(\d+)/)?.slice(1) ?? []).map(Number);
    if (major < 2 || (major === 2 && minor < 38)) throw new BridgeError(`This needs git 2.38 or later to merge without touching your files, and here is git ${major}.${minor}.`, "Update git, then run `changehop fit` again.");
    const objects = this.try(["rev-parse", "--git-path", "objects"])!;
    const real = isAbsolute(objects) ? objects : resolve(top, objects);
    this.temp = mkdtempSync(join(tmpdir(), "changehop-fit-"));
    const mine = join(this.temp, "objects");
    mkdirSync(mine);
    this.env = {
      ...process.env,
      GIT_OBJECT_DIRECTORY: mine,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [quoted(real), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(":"),
      // A clone that left objects out would fetch them now: changehop does not use the network.
      GIT_NO_LAZY_FETCH: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "changehop", GIT_AUTHOR_EMAIL: "changehop@localhost", GIT_COMMITTER_NAME: "changehop", GIT_COMMITTER_EMAIL: "changehop@localhost",
    };
  }

  close(): void {
    if (this.temp) rmSync(this.temp, { recursive: true, force: true });
  }

  private spawn(args: string[], cwd = this.top, input?: string) {
    // As a file, not through a pipe: on macOS 27 some git commands now and then miss the end of a pipe and wait for ever.
    let fd: number | null = null;
    if (input) {
      const file = join(this.temp, "input");
      writeFileSync(file, input);
      fd = openSync(file, "r");
    }
    try {
      return spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, env: this.env, stdio: [fd ?? "ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 });
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  /** Trimmed output, or null when git says no. */
  try(args: string[], cwd = this.top): string | null {
    const r = this.spawn(args, cwd);
    if (r.error) throw r.error;
    return r.status === 0 ? r.stdout.toString("utf8").trim() : null;
  }

  commitOf(name: string): string | null {
    return name.startsWith("-") ? null : this.try(["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]);
  }

  /** The worktree as it is now: its last commit, or a commit of the uncommitted work on top, which the project never gets. */
  worktree(folder: string): { commit: string; uncommitted: number } | null {
    const head = this.try(["rev-parse", "--verify", "--quiet", "HEAD"], folder);
    if (!head) return null;
    const tree = readTree(folder, this.env);
    if (!tree || tree === this.try(["rev-parse", `${head}^{tree}`])) return { commit: head, uncommitted: 0 };
    const commit = this.try(["commit-tree", "--no-gpg-sign", tree, "-p", head, "-m", "uncommitted work"]);
    return commit ? { commit, uncommitted: this.changed(head, commit).length } : { commit: head, uncommitted: 0 };
  }

  changed(from: string, to: string): string[] {
    const out = this.spawn(["diff-tree", "-r", "-z", "--name-only", "--no-renames", from, to]);
    return out.status === 0 ? out.stdout.toString("utf8").split("\0").filter(Boolean) : [];
  }

  base(a: string, b: string): string | null {
    return this.try(["merge-base", a, b]);
  }

  /** Is everything in `a` in `b` already? */
  contains(b: string, a: string): boolean {
    return this.spawn(["merge-base", "--is-ancestor", a, b]).status === 0;
  }

  merge(a: string, b: string): Merge | null {
    const r = this.spawn(["merge-tree", "--write-tree", "-z", "--name-only", "--messages", a, b]);
    if (r.status !== 0 && r.status !== 1) return null;
    const parts = r.stdout.toString("utf8").split("\0");
    const tree = parts.shift()!.trim();
    const files: string[] = [];
    if (r.status === 1) for (let f = parts.shift(); f; f = parts.shift()) files.push(f);
    else parts.shift();
    const types = new Map<string, string>();
    while (parts.length > 1) {
      const n = Number(parts.shift());
      if (!Number.isInteger(n)) break;
      const paths = parts.splice(0, n);
      const type = parts.shift() ?? "";
      parts.shift();
      const conflict = type.match(/^CONFLICT \((.+)\)$/)?.[1];
      if (conflict) for (const p of paths) if (!types.has(p)) types.set(p, conflict);
    }
    return { tree, conflicts: files.map((file) => ({ file, type: types.get(file) ?? "contents" })) };
  }

  tree(id: string, unknown?: Set<string>): Tree {
    const hit = this.trees.get(id);
    if (hit) return hit;
    const files = new Map<string, Blob>();
    const out = this.spawn(["ls-tree", "-r", "-l", "-z", "--full-tree", id]).stdout.toString("utf8");
    for (const line of out.split("\0")) {
      // Links and submodules are not files to read.
      const m = line.match(/^100\d+ blob ([0-9a-f]+)\s+(\d+)\t([\s\S]+)$/);
      if (m) files.set(m[3]!, { id: m[1]!, size: Number(m[2]) });
    }
    const tree = new Tree(id, files, this, unknown);
    this.trees.set(id, tree);
    return tree;
  }

  drop(which: (tree: Tree) => boolean): Tree[] {
    const gone = [...this.trees].filter(([, tree]) => which(tree));
    for (const [id] of gone) this.trees.delete(id);
    return gone.map(([, tree]) => tree);
  }

  load(ids: string[]): void {
    const wanted = [...new Set(ids)].filter((id) => !this.blobs.has(id));
    if (!wanted.length) return;
    const out = this.spawn(["cat-file", "--batch"], this.top, `${wanted.join("\n")}\n`).stdout;
    let at = 0;
    for (const id of wanted) {
      const end = out.indexOf(10, at);
      const size = end < 0 ? NaN : Number(out.toString("latin1", at, end).split(" ")[2]);
      if (Number.isNaN(size)) {
        this.blobs.set(id, null); // not here (a clone without it)
        if (end >= 0) at = end + 1;
        continue;
      }
      const body = out.subarray(end + 1, end + 1 + size);
      this.blobs.set(id, body.includes(0) ? null : body.toString("utf8"));
      at = end + 1 + size + 1;
    }
  }

  blob(id: string): string | null {
    if (!this.blobs.has(id)) this.load([id]);
    return this.blobs.get(id) ?? null;
  }

  /** Added and removed lines of each file, with their numbers. */
  diff(from: string, to: string): Map<string, Lines> {
    const out = new Map<string, Lines>();
    const text = this.spawn(["diff-tree", "-r", "-p", "-U0", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, to]).stdout.toString("utf8");
    let now: Lines | null = null;
    let old = "";
    let head = true;
    let minus = 0;
    let plus = 0;
    const path = (l: string) => l.slice(6).replace(/\t$/, "");
    for (const l of text.split("\n")) {
      if (l.startsWith("diff --git ")) (now = null), (head = true), (old = "");
      else if (head && l.startsWith("--- ")) old = l === "--- /dev/null" ? "" : path(l);
      else if (head && l.startsWith("+++ ")) out.set(l === "+++ /dev/null" ? old : path(l), (now = { added: [], removed: [] }));
      else if (head && l.startsWith("Binary files ")) {
        const m = l.match(/^Binary files (.+) and (.+) differ$/);
        if (m) out.set((m[2] === "/dev/null" ? m[1]! : m[2]!).slice(2), { added: [], removed: [] });
      } else if (l.startsWith("@@")) {
        const m = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
        (head = false), (minus = Number(m?.[1] ?? 0)), (plus = Number(m?.[2] ?? 0));
      } else if (!head && now && l[0] === "+") now.added.push({ line: plus++, text: l.slice(1) });
      else if (!head && now && l[0] === "-") now.removed.push({ line: minus++, text: l.slice(1) });
    }
    return out;
  }
}

export interface Lines {
  added: Array<{ line: number; text: string }>;
  removed: Array<{ line: number; text: string }>;
}

/** git separates these folders with ":", and takes one in quotes as it is. */
function quoted(path: string): string {
  return /[:"]/.test(path) ? JSON.stringify(path) : path;
}
