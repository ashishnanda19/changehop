/**
 * The person's own test, build and type-check commands (Phase 6 A). changehop
 * may suggest them, but it stores and runs only the ones the person
 * confirmed, and it says "could not verify" for changes they do not cover.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { clock } from "./awake.js";
import { now, type Db } from "./db.js";
import { EMPTY_TREE, snapshot } from "./diffcheck.js";
import { BridgeError } from "./errors.js";
import { changedBetween, currentBranch, currentCommit, tryGit, worktreeTree } from "./git.js";
import { languageOf, languagesOf, unreadableCode } from "./languages.js";
import { findMainRoot } from "./location.js";
import { findSecret, readEnvValues, redactSecrets } from "./secrets.js";

export const KINDS = ["test", "build", "typecheck"] as const;
export type CommandKind = (typeof KINDS)[number];
export const DEFAULT_TIMEOUT_SEC = 600;
const TAIL_LINES = 30;

export interface ProjectCommand {
  kind: CommandKind;
  /** Folder relative to the worktree, "" for the root. The command runs there and covers the files under it. */
  folder: string;
  command: string;
  timeoutSec: number;
  confirmedAt?: string;
  /** The person let it run by itself after an agent says it is done (core/receipt.ts). Without it, only `changehop verify` runs it. */
  afterAgent?: boolean;
}

export function isKind(value: string): value is CommandKind {
  return (KINDS as readonly string[]).includes(value);
}

/** "test in backend/" or "test". */
export function commandLabel(c: { kind: string; folder: string }): string {
  return c.folder ? `${c.kind} in ${c.folder}/` : c.kind;
}

export const seconds = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

/** "test in backend/: failed (exit code 1) after 2.1 s". */
export function resultText(r: CommandResult): string {
  const label = commandLabel(r);
  if (r.ok) return `${label}: passed in ${seconds(r.ms)}`;
  if (r.timedOut) return `${label}: failed (stopped after ${Math.round(r.ms / 1000)} s)`;
  if (r.error) return `${label}: could not run (${r.error})`;
  if (r.couldNotRun) return `${label}: could not run (exit code ${r.exitCode}: ${r.exitCode === 127 ? "a program it needs was not found" : "the shell may not run it"})`;
  return `${label}: failed (exit code ${r.exitCode}) after ${seconds(r.ms)}`;
}

/** A folder as the person typed it: relative, forward slashes, no trailing slash. */
export function normalizeFolder(folder: string | undefined): string {
  const f = (folder ?? "").trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (f === "." || f === "") return "";
  if (f.startsWith("/") || f.split("/").includes("..")) {
    throw new BridgeError(`The folder "${folder}" must be inside the repository, relative to its top.`, "For example: --in backend");
  }
  return f;
}

export function listCommands(db: Db): ProjectCommand[] {
  const rows = db.prepare("SELECT kind, folder, command, timeout_sec, confirmed_at, after_agent FROM project_commands").all() as Array<{ kind: CommandKind; folder: string; command: string; timeout_sec: number; confirmed_at: string; after_agent: number }>;
  const order = (k: string) => KINDS.indexOf(k as CommandKind);
  return rows
    .map((r) => ({ kind: r.kind, folder: r.folder, command: r.command, timeoutSec: r.timeout_sec, confirmedAt: r.confirmed_at, afterAgent: r.after_agent === 1 }))
    .sort((a, b) => a.folder.localeCompare(b.folder) || order(a.kind) - order(b.kind));
}

/** Store a command the person confirmed. The caller asks first. */
export function setCommand(db: Db, c: ProjectCommand): void {
  if (!c.command.trim()) throw new BridgeError("The command is empty.", 'For example: changehop commands set test "npm test"');
  const secret = findSecret([{ field: "command", value: c.command }]);
  if (secret) {
    throw new BridgeError(
      `The command contains what looks like a secret (${secret.kind}), and changehop stores commands in its database, which never holds secrets.`,
      "Have the command read the secret from your environment or a file instead (for example $API_KEY), then set it again.",
    );
  }
  db.prepare(
    `INSERT INTO project_commands (kind, folder, command, timeout_sec, confirmed_at, after_agent) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (kind, folder) DO UPDATE SET command = excluded.command, timeout_sec = excluded.timeout_sec, confirmed_at = excluded.confirmed_at, after_agent = excluded.after_agent`,
  ).run(c.kind, c.folder, c.command.trim(), c.timeoutSec, now(), c.afterAgent ? 1 : 0);
}

/** The person lets the commands already set run after an agent, too. */
export function allowAfterAgent(db: Db): void {
  db.exec("UPDATE project_commands SET after_agent = 1");
}

export function removeCommand(db: Db, kind: CommandKind, folder: string): boolean {
  return db.prepare("DELETE FROM project_commands WHERE kind = ? AND folder = ?").run(kind, folder).changes > 0;
}

// ---------- suggestions ----------

export interface Suggestion {
  kind: CommandKind;
  folder: string;
  command: string;
  /** Why changehop suggests it, e.g. "package.json script \"test\"". */
  from: string;
}

const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "target", "out", "coverage", "venv", ".venv", "__pycache__"]);
const NO_TEST_SCRIPT = /no test specified/;

function readJson(path: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function suggestIn(dir: string, folder: string): Suggestion[] {
  const out: Suggestion[] = [];
  const has = (name: string) => existsSync(join(dir, name));
  const add = (kind: CommandKind, command: string, from: string) => {
    if (!out.some((s) => s.kind === kind)) out.push({ kind, folder, command, from });
  };

  if (has("package.json")) {
    const scripts = (readJson(join(dir, "package.json"))?.scripts ?? {}) as Record<string, unknown>;
    const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun" : "npm";
    const run = (script: string) => (script === "test" && pm !== "bun" ? `${pm} test` : `${pm} run ${script}`);
    if (typeof scripts.test === "string" && !NO_TEST_SCRIPT.test(scripts.test)) add("test", run("test"), 'package.json script "test"');
    if (typeof scripts.build === "string") add("build", run("build"), 'package.json script "build"');
    const tc = ["typecheck", "type-check", "check-types", "tsc"].find((n) => typeof scripts[n] === "string");
    if (tc) add("typecheck", run(tc), `package.json script "${tc}"`);
    else if (has("tsconfig.json")) add("typecheck", "npx tsc --noEmit", "tsconfig.json");
  }
  const pyproject = readText(join(dir, "pyproject.toml"));
  if (has("pyproject.toml") || has("pytest.ini") || has("setup.cfg") || has("tox.ini")) {
    add("test", "python3 -m pytest", has("pytest.ini") ? "pytest.ini" : has("pyproject.toml") ? "pyproject.toml" : has("tox.ini") ? "tox.ini" : "setup.cfg");
  }
  if (has("mypy.ini") || /\[tool\.mypy\]/.test(pyproject)) add("typecheck", "mypy .", has("mypy.ini") ? "mypy.ini" : "pyproject.toml [tool.mypy]");
  if (has("go.mod")) {
    add("test", "go test ./...", "go.mod");
    add("build", "go build ./...", "go.mod");
    add("typecheck", "go vet ./...", "go.mod");
  }
  if (has("Cargo.toml")) {
    add("test", "cargo test", "Cargo.toml");
    add("build", "cargo build", "Cargo.toml");
    add("typecheck", "cargo check", "Cargo.toml");
  }
  if (has("Gemfile") && has("spec")) add("test", "bundle exec rspec", "Gemfile and spec/");
  if (has("pom.xml")) add("test", "mvn -q test", "pom.xml");
  if (has("build.gradle") || has("build.gradle.kts")) {
    const gradle = has("gradlew") ? "./gradlew" : "gradle";
    add("test", `${gradle} test`, "build.gradle");
    add("build", `${gradle} build`, "build.gradle");
  }
  if (has("Makefile")) {
    const make = readText(join(dir, "Makefile"));
    if (/^test:/m.test(make)) add("test", "make test", "Makefile target \"test\"");
    if (/^build:/m.test(make)) add("build", "make build", "Makefile target \"build\"");
  }
  return out;
}

/** Commands this project's files suggest, at the top and in each top-level folder. Nothing is run. */
export function detectCommands(worktree: string): Suggestion[] {
  const out = suggestIn(worktree, "");
  const dirs = readdirSync(worktree)
    .filter((d) => !d.startsWith(".") && !SKIP_DIRS.has(d))
    .filter((d) => {
      try {
        return statSync(join(worktree, d)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
  for (const d of dirs) out.push(...suggestIn(join(worktree, d), d));
  return out;
}

// ---------- verify ----------

export interface CommandResult {
  kind: CommandKind;
  folder: string;
  command: string;
  ok: boolean;
  /** Exit code, or null when it was stopped or could not start. */
  exitCode: number | null;
  timedOut: boolean;
  /** Why it could not start, if it could not. */
  error: string | null;
  ms: number;
  /** The shell did not find it, or may not run it: that says nothing about the code. */
  couldNotRun?: boolean;
  /** The last lines of its output, secrets removed. */
  tail: string;
  /** When it failed: the first lines that seem to say why, secrets removed. Empty when none does. */
  why?: string[];
}

export interface VerifyResult {
  commands: CommandResult[];
  /** Code files changed on this branch (or uncommitted on the main one). */
  changed: string[];
  /** Changed code files under no command's folder. */
  uncovered: string[];
  /** What the changes were compared with, in words. */
  base: string;
  ok: boolean;
  /** 0 all passed and covered, 1 a command failed, 2 nothing failed but something could not be verified. */
  exitCode: 0 | 1 | 2;
  /** The verify_runs row. */
  runId: number;
}

/** Does a command in `folder` cover `file`? */
export function covers(folder: string, file: string): boolean {
  return folder === "" || file === folder || file.startsWith(`${folder}/`);
}

/** The tree a change or a run was made on: the stash-style snapshot of the worktree, as a tree. */
export function codeTree(worktree: string): string | null {
  const snap = snapshot(worktree);
  return snap ? tryGit(worktree, ["rev-parse", "--verify", "--quiet", `${snap}^{tree}`]) : null;
}

/** Changed files on this worktree's branch: since the merge base with the main checkout's branch, or uncommitted on the main checkout. */
export function branchChanges(worktree: string, start?: { commit: string; label: string }): { files: string[]; base: string } {
  const current = worktreeTree(worktree);
  if (!current) return { files: [], base: "nothing (git could not read the worktree)" };
  const head = currentCommit(worktree);
  const root = findMainRoot(worktree);
  let from = head ? `${head}^{tree}` : EMPTY_TREE;
  let base = head ? "the last commit" : "an empty repository";
  if (start) {
    from = `${start.commit}^{tree}`;
    base = start.label;
  } else if (head && root !== worktree) {
    const mainBranch = currentBranch(root);
    const mb = tryGit(worktree, ["merge-base", "HEAD", mainBranch]);
    if (mb) {
      from = `${mb}^{tree}`;
      base = `where this branch left ${mainBranch}`;
    }
  }
  const files = changedBetween(worktree, from, current) ?? [];
  return { files, base };
}

function tail(text: string, envValues: string[]): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return redactSecrets(lines.slice(-TAIL_LINES).join("\n"), envValues).text;
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SAYS_WHY = /\b(error|errors|fail(ed|ure|s)?|not ok|expected|received|actual|assert\w*|exception|panic(ked)?|undefined|cannot|can't|unexpected)\b|[A-Z]\w*(Error|Exception)\b|[✗✘✕×❌]/i;
/** Counts ("# fail 1", "0 errors"), stack lines, and what npm adds about itself. */
const SAYS_NOTHING = /^(#|ℹ)?\s*(\d+\s+)?(tests?|test files|suites?|pass(ed)?|fail(ed|ures?)?|errors?|skipped|cancelled|todo|failing tests)\b[\s:]*[\d()|\s,.a-z]*$|^\s*at\s|^npm (err|error|warn)|^(code|failureType|type|location|duration_ms|stack|name):|^[\w ]{1,20}:\s*(\|-?)?$|^[-+] (expected|received|actual)$|^[-⎯=_ ]*(failed tests|failures|errors)[-⎯=_ \d]*$/i;
const WHY_LINES = 6;

/** The lines of a failed command's output that seem to say why. */
function whyLines(output: string, envValues: string[]): string[] {
  const out: string[] = [];
  for (const raw of output.split("\n")) {
    const l = raw.replace(ANSI, "").trim();
    if (!l || l.length > 1000 || !SAYS_WHY.test(l) || SAYS_NOTHING.test(l) || out.includes(l)) continue;
    out.push(l.length > 200 ? `${l.slice(0, 199)}…` : l);
    if (out.length === WHY_LINES) break;
  }
  return out.length ? redactSecrets(out.join("\n"), envValues).text.split("\n") : [];
}

function runOne(worktree: string, c: ProjectCommand, envValues: string[], env: NodeJS.ProcessEnv = process.env): CommandResult {
  const started = Date.now();
  const cwd = join(worktree, c.folder);
  if (!existsSync(cwd)) {
    return { kind: c.kind, folder: c.folder, command: c.command, ok: false, exitCode: null, timedOut: false, error: `the folder ${c.folder}/ does not exist in this worktree`, ms: 0, couldNotRun: true, tail: "" };
  }
  const r = spawnSync("sh", ["-c", c.command], { cwd, env, encoding: "utf8", timeout: c.timeoutSec * 1000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const ms = Date.now() - started;
  const output = `${r.stdout ?? ""}${r.stderr ? `${r.stdout ? "\n" : ""}${r.stderr}` : ""}`;
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || (r.signal !== null && ms >= c.timeoutSec * 1000);
  const error = r.error && !timedOut ? r.error.message : null;
  const ok = !timedOut && !error && r.status === 0;
  const couldNotRun = error !== null || r.status === 126 || r.status === 127;
  return { kind: c.kind, folder: c.folder, command: c.command, ...(couldNotRun ? { couldNotRun } : {}), ok, exitCode: timedOut ? null : r.status, timedOut, error, ms, tail: tail(output, envValues), ...(ok ? {} : { why: whyLines(output, envValues) }) };
}

/** A command that failed while the computer slept in the middle says nothing: once more. */
function runAwake(worktree: string, c: ProjectCommand, envValues: string[], env?: NodeJS.ProcessEnv): CommandResult {
  const slept = clock().slept();
  const r = runOne(worktree, c, envValues, env);
  return r.ok || clock().slept() === slept ? r : runOne(worktree, c, envValues, env);
}

/** Run these in a folder without keeping a record: for code nobody has, such as the old tests on the new code. */
export function runCommands(worktree: string, commands: ProjectCommand[], env?: NodeJS.ProcessEnv): CommandResult[] {
  const values = readEnvValues([worktree]);
  return commands.map((c) => runAwake(worktree, c, values, env));
}

export interface VerifyOptions {
  only?: CommandKind | undefined;
  /** Compare with this commit instead of where the branch began. */
  start?: { commit: string; label: string } | undefined;
  /** Only the commands the person let run after an agent. */
  afterAgent?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** Run every confirmed command in this worktree, record the run, and say what the commands do not cover. */
export function runVerify(db: Db, worktree: string, { only, start, afterAgent, env }: VerifyOptions = {}): VerifyResult {
  const commands = listCommands(db).filter((c) => (!only || c.kind === only) && (!afterAgent || c.afterAgent));
  const { files, base } = branchChanges(worktree, start);
  const changed = files.filter((f) => languageOf(f) !== null);
  const startedAt = now();
  const envValues = readEnvValues([worktree]);
  const results = commands.map((c) => runAwake(worktree, c, envValues, env));
  const uncovered = changed.filter((f) => !commands.some((c) => covers(c.folder, f)));
  const ok = results.every((r) => r.ok);
  const exitCode: 0 | 1 | 2 = !ok ? 1 : commands.length === 0 || uncovered.length ? 2 : 0;
  const row = db.prepare("INSERT INTO verify_runs (worktree, branch, git_commit, tree, started_at, finished_at, ok, results) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    worktree,
    currentBranch(worktree),
    currentCommit(worktree),
    codeTree(worktree),
    startedAt,
    now(),
    ok ? 1 : 0,
    JSON.stringify(results),
  );
  return { commands: results, changed, uncovered, base, ok, exitCode, runId: Number(row.lastInsertRowid) };
}

export interface VerifyRun {
  finishedAt: string;
  ok: boolean;
  results: CommandResult[];
}

/** The latest run on exactly this code. */
export function latestRunOn(db: Db, tree: string | null): VerifyRun | null {
  if (!tree) return null;
  const row = db.prepare("SELECT finished_at, ok, results FROM verify_runs WHERE tree = ? ORDER BY id DESC LIMIT 1").get(tree) as { finished_at: string; ok: number; results: string } | undefined;
  return row ? { finishedAt: row.finished_at, ok: row.ok === 1, results: JSON.parse(row.results) as CommandResult[] } : null;
}

export interface CodeCoverage {
  /** Files changehop cannot read. */
  files: string[];
  languages: string;
  /** Top folders of those files that no command covers ("" for the top of the repository). */
  uncoveredFolders: string[];
  /** Commands that cover at least one of the files. */
  covering: ProjectCommand[];
}

/** For files changehop cannot read: which of the person's commands cover them. Null when changehop reads them all. */
export function coverageOf(db: Db, files: string[]): CodeCoverage | null {
  const unread = files.filter(unreadableCode);
  if (!unread.length) return null;
  const commands = listCommands(db);
  const top = (f: string) => (f.includes("/") ? f.split("/")[0]! : "");
  const uncoveredFolders = [...new Set(unread.filter((f) => !commands.some((c) => covers(c.folder, f))).map(top))].sort();
  return { files: unread, languages: languagesOf(unread), uncoveredFolders, covering: commands.filter((c) => unread.some((f) => covers(c.folder, f))) };
}

/** "backend/" or "the top of the repository". */
export function folderText(folder: string): string {
  return folder ? `${folder}/` : "the top of the repository";
}

export interface VerifyNote {
  coverage: CodeCoverage;
  /** The latest run on exactly the code the change was published from, if any. */
  run: VerifyRun | null;
}

/** For a change with files changehop cannot read: which commands cover them, and whether they ran on its code. */
export function verifyNoteFor(db: Db, root: string, files: string[], gitSnapshot: string | null): VerifyNote | null {
  const coverage = coverageOf(db, files);
  if (!coverage) return null;
  const tree = gitSnapshot ? tryGit(root, ["rev-parse", "--verify", "--quiet", `${gitSnapshot}^{tree}`]) : null;
  return { coverage, run: latestRunOn(db, tree) };
}
