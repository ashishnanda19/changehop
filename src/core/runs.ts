/**
 * Phase 6 B: start the other agent's own command-line tool on an approved
 * change, on its own branch and worktree, then run the person's commands
 * and report. changehop never reads the agent's login, never merges and never
 * pushes. The agent-specific parts (command line, login check, output
 * format) are in the adapter's `runner`.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter, AgentRunner } from "../adapters/types.js";
import { formatUpdates } from "../mcp/format.js";
import { recordBrief } from "./briefs.js";
import { storedTargets } from "./affects.js";
import { loadChange, type Change } from "./changes.js";
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { currentBranch, tryGit } from "./git.js";
import { init } from "./init.js";
import { runVerify, type VerifyResult } from "./projectcmds.js";
import { defaultLaunch, type LaunchCommand } from "./self.js";
import { redactSecrets } from "./secrets.js";
import { readerView } from "./updates.js";

export const DEFAULT_RUN_TIMEOUT_SEC = 1200;
export const DEFAULT_RUN_BUDGET_USD = 2;
export const BRIEF_MAX = 8000;

export type RunStatus = "running" | "done" | "failed" | "timeout";

export interface RunRecord {
  seq: number;
  id: string;
  changeSeq: number;
  agentId: string;
  mode: "manual" | "automatic";
  branch: string;
  worktree: string;
  baseCommit: string;
  startedAt: string;
  finishedAt: string | null;
  status: RunStatus;
  exitCode: number | null;
  costUsd: number | null;
  summary: string | null;
  verifyRunId: number | null;
  verifyExit: number | null;
  commitHash: string | null;
  commitNote: string | null;
  cleanedAt: string | null;
}

export interface RunPlan {
  adapter: AgentAdapter;
  runner: AgentRunner;
  /** The CLI's full path. */
  program: string;
  change: Change;
  /** The update id the agent acknowledges (c1, or c1+c3 when merged). */
  updateId: string;
  branch: string;
  worktree: string;
  /** The commit the branch starts at, or null until it is made. */
  startCommit: string | null;
  /** How the branch start was chosen, in words. */
  startNote: string;
  brief: string;
  args: string[];
  timeoutSec: number;
  budgetUsd: number;
  /** The login kind the CLI reported, when it has a check. */
  login: string | null;
  firstRun: boolean;
}

export interface PlanOptions {
  root: string;
  env: Readonly<Record<string, string | undefined>>;
  adapter: AgentAdapter;
  /** Defaults to the newest approved change this agent has not applied. */
  changeSeq?: number | undefined;
  timeoutSec?: number | undefined;
  budgetUsd?: number | undefined;
}

function toRecord(r: Record<string, unknown>): RunRecord {
  return {
    seq: r.seq as number,
    id: `r${r.seq as number}`,
    changeSeq: r.change_seq as number,
    agentId: r.agent_id as string,
    mode: r.mode as "manual" | "automatic",
    branch: r.branch as string,
    worktree: r.worktree as string,
    baseCommit: r.base_commit as string,
    startedAt: r.started_at as string,
    finishedAt: (r.finished_at as string | null) ?? null,
    status: r.status as RunStatus,
    exitCode: (r.exit_code as number | null) ?? null,
    costUsd: (r.cost_usd as number | null) ?? null,
    summary: (r.summary as string | null) ?? null,
    verifyRunId: (r.verify_run_id as number | null) ?? null,
    verifyExit: (r.verify_exit as number | null) ?? null,
    commitHash: (r.commit_hash as string | null) ?? null,
    commitNote: (r.commit_note as string | null) ?? null,
    cleanedAt: (r.cleaned_at as string | null) ?? null,
  };
}

function alive(pid: number | null, program: string): boolean {
  if (!pid) return false;
  if (pid === process.pid) return true;
  // The system may have given a dead process's id to another program.
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 && r.stdout.includes(program);
}

/** A run whose changehop was killed (a crash, a closed laptop) never got its end written. Its branch is kept. */
function closeDeadRuns(db: Db): void {
  const running = db.prepare("SELECT seq, agent_id, branch, pid, owner_pid, started_at FROM agent_runs WHERE status = 'running'").all() as Array<{ seq: number; agent_id: string; branch: string; pid: number | null; owner_pid: number | null; started_at: string }>;
  for (const r of running) {
    // Before Phase 12 the owner was not recorded: only a run of more than a day is surely over.
    if (r.owner_pid === null ? Date.now() - Date.parse(r.started_at) < 86_400_000 : alive(r.owner_pid, "changehop")) continue;
    if (alive(r.pid, adapterProgram(r.agent_id))) continue;
    db.prepare("UPDATE agent_runs SET status = 'failed', finished_at = ?, summary = ? WHERE seq = ? AND status = 'running'").run(
      now(),
      `changehop stopped before this run ended (closed, or the computer went to sleep or restarted). What the agent did so far is in its worktree, on branch ${r.branch}.`,
      r.seq,
    );
  }
}

function adapterProgram(agentId: string): string {
  return ADAPTERS.find((a) => a.id === agentId)?.runner?.program ?? agentId;
}

export function listRuns(db: Db, limit = 50): RunRecord[] {
  closeDeadRuns(db);
  return (db.prepare("SELECT * FROM agent_runs ORDER BY seq DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>).map(toRecord);
}

export function loadRun(db: Db, seq: number): RunRecord | null {
  const r = db.prepare("SELECT * FROM agent_runs WHERE seq = ?").get(seq) as Record<string, unknown> | undefined;
  return r ? toRecord(r) : null;
}

/** Where changehop keeps its worktrees for this repository: outside it, so the person's tools never see them. */
export function worktreesHome(root: string, env: Readonly<Record<string, string | undefined>>, folder = ".changehop"): string {
  const given = env.HOME || homedir();
  // Resolved, so every path changehop hands out matches what the agent's CLI sees (macOS: /var is /private/var).
  const home = existsSync(given) ? realpathSync(given) : given;
  const hash = createHash("sha256").update(root).digest("hex").slice(0, 8);
  return join(home, folder, "worktrees", `${basename(root)}-${hash}`);
}

/** Where bridge, before the rename, made its run worktrees. */
export function legacyWorktreesHome(root: string, env: Readonly<Record<string, string | undefined>>): string {
  return worktreesHome(root, env, ".bridge");
}

function branchTaken(root: string, branch: string): boolean {
  return tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) !== null;
}

function freeBranch(root: string, agentId: string, changeId: string): string {
  const base = `changehop/${agentId}-${changeId}`;
  if (!branchTaken(root, base)) return base;
  for (let n = 2; ; n++) if (!branchTaken(root, `${base}-${n}`)) return `${base}-${n}`;
}

const termsKey = (agentId: string) => `run_terms_${agentId}`;

export function termsAccepted(db: Db, agentId: string): boolean {
  return db.prepare("SELECT 1 FROM settings WHERE key = ?").get(termsKey(agentId)) !== undefined;
}

export function acceptTerms(db: Db, agentId: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(termsKey(agentId), now());
}

/**
 * The environment the agent's CLI runs with: the person's own (runs start
 * only from a person's terminal), minus changehop's variables, so the agent's
 * MCP server takes its identity and worktree from its config.
 */
export function childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !k.startsWith("CHANGEHOP_") && !k.startsWith("BRIDGE_")) out[k] = v;
  return out;
}

/** The brief: the update exactly as get_updates gives it, and the rules of a run. */
function briefFor(text: string, change: Change, updateId: string, from: string, branch: string): string {
  const head = `The person approved ${change.id} from ${from} and asked changehop to have you apply it now, on your own branch.`;
  const rules = [
    `You are working in a separate git worktree on the branch ${branch}. Work only in this folder. Do not merge, push or switch branches; changehop commits your changes when you finish, and the person reviews them.`,
    `Change your code to match the update below, then call the changehop ack_update tool with id "${updateId}". If you also change an API, publish it with publish_change.`,
    "When you are done, say in one or two sentences what you changed.",
  ].join("\n");
  const room = BRIEF_MAX - head.length - rules.length - 10;
  const body = text.length > room ? `${text.slice(0, room - 80)}\n...(cut: call the changehop get_updates tool for the rest)` : text;
  return `${head}\n\n${rules}\n\n${body}`;
}

export type Readiness = { ok: true; runner: AgentRunner; program: string; login: string | null } | { ok: false; why: string; /** The reason in a few words. */ short: string; fix: string };

const programKey = (agentId: string) => `run_program_${agentId}`;

/**
 * Remember where the agent's CLI is, as found from the person's terminal:
 * an agent app may start changehop with a shorter PATH. A path, never a login.
 */
export function rememberProgram(db: Db, agentId: string, program: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(programKey(agentId), program);
}

function findProgram(name: string, env: Readonly<Record<string, string | undefined>>, db?: Db, agentId?: string): string | null {
  // The CLI the person confirmed comes first; then the one on PATH.
  const stored = db && agentId ? (db.prepare("SELECT value FROM settings WHERE key = ?").get(programKey(agentId)) as { value: string } | undefined)?.value : undefined;
  if (stored) {
    try {
      accessSync(stored, constants.X_OK);
      return stored;
    } catch {
      // Moved or removed: look on PATH.
    }
  }
  const found = spawnSync("sh", ["-c", 'command -v "$1"', "sh", name], { env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  const path = found.status === 0 ? found.stdout.trim() : "";
  return path.startsWith("/") ? path : null;
}

/** The agent CLI's environment, with its own folder first on PATH (a CLI that is a Node script finds the Node next to it). */
export function programEnv(env: Readonly<Record<string, string | undefined>>, program: string): Record<string, string> {
  const out = childEnv(env);
  const dir = dirname(program);
  out.PATH = out.PATH ? `${dir}:${out.PATH}` : dir;
  return out;
}

/** Can changehop start this agent's CLI now: does it have a runner, is the program there, is its login one changehop may use? */
export function runnerReady(adapter: AgentAdapter, env: Readonly<Record<string, string | undefined>>, db?: Db): Readiness {
  const runner = adapter.runner;
  if (!runner) {
    return {
      ok: false,
      why: `changehop cannot start ${adapter.displayName} by itself: there is no checked, allowed way to run its command-line tool non-interactively.`,
      short: "there is no allowed way to do that",
      fix: `Ask ${adapter.displayName} yourself to apply the update (it gets it from get_updates and its hooks).`,
    };
  }
  const program = findProgram(runner.program, env, db, adapter.id);
  if (!program) {
    return { ok: false, why: `${adapter.displayName}'s command-line tool \`${runner.program}\` is not on your PATH.`, short: `its command-line tool \`${runner.program}\` is not on your PATH`, fix: "Install it and sign in to it once yourself, then run this again." };
  }
  let login: string | null = null;
  if (runner.auth) {
    const result = runner.auth((args) => {
      const r = spawnSync(program, args, { env: programEnv(env, program), encoding: "utf8", timeout: 20_000 });
      return { status: r.status, stdout: r.stdout ?? "" };
    }, env);
    if (!result.ok) return { ok: false, why: result.why ?? `${adapter.displayName} is not signed in in a way changehop may use.`, short: result.kind.startsWith("no ") ? `it has ${result.kind}` : `it is signed in with ${result.kind}, which changehop may not use for this`, fix: "Fix the sign-in, then run this again." };
    login = result.kind;
  }
  return { ok: true, runner, program, login };
}

/** Everything changehop will do, worked out before anything starts. Throws with the reason when it cannot run. */
export function planRun(db: Db, opts: PlanOptions): RunPlan {
  const { adapter, root, env } = opts;
  const ready = runnerReady(adapter, env, db);
  if (!ready.ok) throw new BridgeError(ready.why, ready.fix);
  const runner = ready.runner;
  const login = ready.login;

  const view = readerView(db, adapter.id, true);
  const updates = view.items.filter((i) => i.kind === "update");
  const item = opts.changeSeq === undefined ? updates.at(-1) : updates.find((i) => i.members.some((m) => m.seq === opts.changeSeq));
  if (!item) {
    if (opts.changeSeq !== undefined) {
      const c = loadChange(db, opts.changeSeq);
      if (!c) throw new BridgeError(`There is no change c${opts.changeSeq}.`, "Run `changehop log` to see the changes.");
      if (c.fromAgent === adapter.id) throw new BridgeError(`${c.id} is ${adapter.displayName}'s own change, so there is nothing for it to apply.`, "Run it for one of the other agents.");
      if (c.status !== "approved") throw new BridgeError(`${c.id} is ${c.status}, not approved. changehop runs an agent only on a change you approved.`, `Approve it first with \`changehop approve ${c.id}\`.`);
      const notSent = storedTargets(db, c.seq).find((t) => t.agentId === adapter.id && !t.sent);
      if (notSent) throw new BridgeError(`${c.id} was not sent to ${adapter.displayName}: ${notSent.why}.`, `To send it anyway: \`changehop send ${c.id} ${adapter.id}\`, then run this again.`);
      throw new BridgeError(`${adapter.displayName} has already applied ${c.id}, or it was replaced by a newer change.`, `Run \`changehop show ${c.id}\` to see who handled it.`);
    }
    throw new BridgeError(`${adapter.displayName} has no approved update waiting.`, "Approve a change from another agent first.");
  }
  const change = loadChange(db, item.latest.seq)!;
  if (!change.gitCommit) throw new BridgeError(`${change.id} was published without a git commit, so changehop cannot tell what code to start the branch from.`, "Commit the code once, publish again, then run this.");

  const branch = freeBranch(root, adapter.id, change.id);
  const worktree = join(worktreesHome(root, env), branch.replace(/\//g, "-"));
  const startNote = change.gitDirty
    ? `the code ${change.id} was published from: commit ${change.gitCommit.slice(0, 7)} plus its uncommitted edits, as a new commit`
    : `commit ${change.gitCommit.slice(0, 7)}, where ${change.id} was published`;
  const names = (id: string) => db.prepare("SELECT display_name FROM agents WHERE id = ?").get(id) as { display_name: string } | undefined;
  const brief = briefFor(formatUpdates({ items: [item], dropped: [] }, adapter.id), change, item.id, names(change.fromAgent)?.display_name ?? change.fromAgent, branch);
  const timeoutSec = opts.timeoutSec ?? DEFAULT_RUN_TIMEOUT_SEC;
  const budgetUsd = opts.budgetUsd ?? DEFAULT_RUN_BUDGET_USD;
  const args = runner.args({ brief, worktree, timeoutSec, budgetUsd, outputFile: join(worktree, ".changehop-run-output.txt"), scratchDir: "(an empty folder made for the run)" });
  return { adapter, runner, program: ready.program, change, updateId: item.id, branch, worktree, startCommit: null, startNote, brief, args, timeoutSec, budgetUsd, login, firstRun: !termsAccepted(db, adapter.id) };
}

/** The commit the branch starts at: the publish commit, or a commit of exactly the published (dirty) tree on top of it. */
function startCommit(root: string, change: Change): string {
  if (!change.gitDirty || !change.gitSnapshot) return change.gitCommit!;
  const tree = tryGit(root, ["rev-parse", "--verify", "--quiet", `${change.gitSnapshot}^{tree}`]);
  if (!tree) return change.gitCommit!;
  const made = spawnSync("git", ["commit-tree", tree, "-p", change.gitCommit!, "-m", `changehop: ${change.id} as published`], { cwd: root, encoding: "utf8" });
  if (made.status !== 0) throw new BridgeError(`git could not make the start commit for the branch: ${made.stderr.trim()}`, "Check that git works in this repository, then run this again.");
  return made.stdout.trim();
}

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

export interface RunReport {
  run: RunRecord;
  agentOk: boolean;
  summary: string;
  /** Files the run changed on its branch. */
  files: string[];
  verify: VerifyResult | null;
  /** The last lines the agent wrote to stderr, when it failed. */
  stderrTail: string;
  /** True when `changehop stop` or `changehop undo` stopped it. */
  stopped?: boolean;
}

export interface StartOptions {
  root: string;
  env: Readonly<Record<string, string | undefined>>;
  mode?: "manual" | "automatic";
  launch?: LaunchCommand;
}

/**
 * Make the branch and worktree, start the agent's CLI there, wait for it
 * (killing it at the time limit), commit what it left, run the person's
 * commands, and record everything.
 */
export async function startRun(db: Db, plan: RunPlan, opts: StartOptions): Promise<RunReport> {
  const { root, env } = opts;
  const start = startCommit(root, plan.change);
  mkdirSync(join(plan.worktree, ".."), { recursive: true });
  const added = git(root, ["worktree", "add", "-b", plan.branch, plan.worktree, start]);
  if (!added.ok) throw new BridgeError(`git could not create the worktree: ${added.out}`, "Check `git worktree list`, then run this again.");
  // changehop's own setup for this agent in that worktree: its MCP server, rules and hooks.
  const setup = init({ cwd: plan.worktree, env: { ...env, CHANGEHOP_ROOT: root }, launch: opts.launch ?? defaultLaunch(), adapters: [plan.adapter], remember: false });
  // Paths relative to the worktree as init resolved it (on macOS /var is really /private/var).
  const setupFiles = setup.files.filter((f) => f.action !== "unchanged").map((f) => relative(setup.worktree, f.path));

  const inserted = db
    .prepare("INSERT INTO agent_runs (change_seq, agent_id, mode, branch, worktree, base_commit, started_at, status, owner_pid) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)")
    .run(plan.change.seq, plan.adapter.id, opts.mode ?? "manual", plan.branch, plan.worktree, start, now(), process.pid);
  const seq = Number(inserted.lastInsertRowid);
  recordBrief(db, { agentId: plan.adapter.id, worktree: plan.worktree, session: `r${seq}`, kind: "run", chars: plan.brief.length });

  const outputFile = join(plan.worktree, ".changehop-run-output.txt");
  // An empty folder outside the worktree for the CLI's own files (see RunContext.scratchDir); removed after the run.
  const scratchDir = mkdtempSync(join(tmpdir(), "changehop-run-"));
  const ctx = { brief: plan.brief, worktree: plan.worktree, timeoutSec: plan.timeoutSec, budgetUsd: plan.budgetUsd, outputFile, scratchDir };
  const args = plan.runner.args(ctx);
  let ran: ProcessResult;
  try {
    ran = await runProcess(plan.program, args, plan.worktree, { ...programEnv(env, plan.program), ...(plan.runner.env?.(ctx) ?? {}) }, plan.timeoutSec, (pid) => {
      // So `changehop stop` can find and stop it.
      db.prepare("UPDATE agent_runs SET pid = ? WHERE seq = ?").run(pid, seq);
    });
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
  // Stopped meanwhile by `changehop stop` or `changehop undo`, which recorded it: leave the record and the worktree as they are.
  const after = loadRun(db, seq)!;
  if (after.finishedAt) return { run: after, agentOk: false, summary: after.summary ?? "", files: [], verify: null, stderrTail: "", stopped: true };
  let outputFileText: string | null = null;
  if (existsSync(outputFile)) {
    outputFileText = readFileSync(outputFile, "utf8");
    rmSync(outputFile, { force: true });
  }
  const parsed = ran.timedOut ? { ok: false, summary: "", costUsd: null } : plan.runner.parse({ stdout: ran.stdout, exitCode: ran.exitCode, outputFileText });
  const status: RunStatus = ran.timedOut ? "timeout" : parsed.ok ? "done" : "failed";

  // Commit what the agent left, without changehop's own setup files.
  let commitHash: string | null = null;
  let commitNote: string | null = null;
  git(plan.worktree, ["add", "-A"]);
  if (setupFiles.length) git(plan.worktree, ["reset", "-q", "--", ...setupFiles]);
  const staged = git(plan.worktree, ["diff", "--cached", "--name-only"]).out;
  if (staged) {
    const committed = git(plan.worktree, ["commit", "-q", "-m", `changehop run r${seq}: ${plan.adapter.displayName} applied ${plan.change.id}`]);
    if (committed.ok) commitHash = tryGit(plan.worktree, ["rev-parse", "HEAD"]);
    else commitNote = `git could not commit the changes, so they are left uncommitted in the worktree: ${committed.out.split("\n").slice(-3).join(" ")}`;
  } else {
    const head = tryGit(plan.worktree, ["rev-parse", "HEAD"]);
    if (head && head !== start) commitHash = head;
    else commitNote = "The agent changed no files.";
  }

  const verify = runVerify(db, plan.worktree, undefined, { commit: start, label: `the start of ${plan.branch}` });
  const files = (tryGit(plan.worktree, ["diff", "--name-only", start]) ?? "").split("\n").filter((f) => f && !setupFiles.includes(f));
  const summary = redactSecrets(parsed.summary.trim().slice(0, 2000)).text;
  db.prepare("UPDATE agent_runs SET finished_at = ?, status = ?, exit_code = ?, cost_usd = ?, summary = ?, verify_run_id = ?, verify_exit = ?, commit_hash = ?, commit_note = ? WHERE seq = ?").run(
    now(),
    status,
    ran.exitCode,
    parsed.costUsd,
    summary,
    verify.runId,
    verify.exitCode,
    commitHash,
    commitNote,
    seq,
  );
  return { run: loadRun(db, seq)!, agentOk: parsed.ok, summary, files, verify, stderrTail: parsed.ok ? "" : redactSecrets(ran.stderr.trim().split("\n").slice(-15).join("\n")).text };
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

const OUTPUT_CAP = 4 * 1024 * 1024;

/** Run a program in its own process group; kill the whole group at the time limit. */
function runProcess(program: string, args: string[], cwd: string, env: Record<string, string>, timeoutSec: number, onSpawn: (pid: number) => void): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) onSpawn(child.pid);
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < OUTPUT_CAP) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < OUTPUT_CAP) stderr += d.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutSec * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: `${stderr}${e.message}`, exitCode: null, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: timedOut ? null : code, timedOut });
    });
  });
}

/** Has the branch been merged into the main checkout's branch? */
export function branchMerged(root: string, branch: string): boolean {
  const main = currentBranch(root);
  const merged = tryGit(root, ["branch", "--merged", main, "--list", branch]);
  return Boolean(merged && merged.trim());
}

/** Remove a run's worktree, and its branch unless it was merged. The caller asks first. */
export function cleanRun(db: Db, root: string, run: RunRecord): { worktreeRemoved: boolean; branchDeleted: boolean; branchKept: string | null } {
  let worktreeRemoved = false;
  if (existsSync(run.worktree)) worktreeRemoved = git(root, ["worktree", "remove", "--force", run.worktree]).ok;
  git(root, ["worktree", "prune"]);
  let branchDeleted = false;
  let branchKept: string | null = null;
  if (branchTaken(root, run.branch)) {
    if (branchMerged(root, run.branch)) branchKept = `${run.branch} is merged into ${currentBranch(root)}, so it was kept`;
    else branchDeleted = git(root, ["branch", "-D", run.branch]).ok;
  }
  db.prepare("UPDATE agent_runs SET cleaned_at = ? WHERE seq = ?").run(now(), run.seq);
  return { worktreeRemoved, branchDeleted, branchKept };
}
