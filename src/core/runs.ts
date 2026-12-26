/**
 * Phase 6 B: start the other agent's own command-line tool on an approved
 * change, on its own branch and worktree, then run the person's commands
 * and report. changehop never reads the agent's login, never merges and never
 * pushes. The agent-specific parts (command line, login check, output
 * format) are in the adapter's `runner`.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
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
import { clock } from "./awake.js";
import { currentBranch, tryGit } from "./git.js";
import { init } from "./init.js";
import { linkPackages } from "./packages.js";
import { runVerify, type VerifyResult } from "./projectcmds.js";
import { defaultLaunch, type LaunchCommand } from "./self.js";
import { isSecretFile, readEnvValues, redactSecrets } from "./secrets.js";
import { CHANGE_HEAD } from "./told.js";
import { takeSnapshot } from "./unpublished.js";
import { readerView } from "./updates.js";

export const DEFAULT_RUN_TIMEOUT_SEC = 1200;
export const DEFAULT_RUN_BUDGET_USD = 2;
export const BRIEF_MAX = 8000;

export const OUTPUT_FILE = ".changehop-run-output.txt";
export const NO_SCRATCH = "(an empty folder made for the run)";

export type RunStatus = "running" | "done" | "failed" | "timeout";

export interface RunRecord {
  seq: number;
  id: string;
  /** The change it was started on, or null for a next step (core/next.ts). */
  changeSeq: number | null;
  stepSeq: number | null;
  /** What it is called, when the numbers do not say it (a step of a job). */
  about: string | null;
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
  /** Why a step is not done, though its agent ended well (core/next.ts). */
  problem: string | null;
}

export interface RunPlan {
  adapter: AgentAdapter;
  runner: AgentRunner;
  /** The CLI's full path. */
  program: string;
  about: RunAbout;
  branch: string;
  worktree: string;
  /** The commit the branch starts at; made when the run starts. */
  start: () => string;
  /** How the branch start was chosen, in words. */
  startNote: string;
  brief: string;
  /** Makes the brief when the folder is there, for one that describes the code in it. */
  briefIn?: (worktree: string) => string;
  args: string[];
  timeoutSec: number;
  budgetUsd: number;
  /** The login kind the CLI reported, when it has a check. */
  login: string | null;
  firstRun: boolean;
  /** An earlier run that was cut off with changehop itself: go on in its folder and with its tries. */
  goOn?: { seq: number } | undefined;
}

/** What a run is for: an approved change, or the next step. */
export interface RunAbout {
  changeSeq: number | null;
  stepSeq: number | null;
  /** "c3", "step 1" or "job 1, step 2" */
  id: string;
  summary: string;
}

/** "c3", "step 1" or "job 1, step 2" */
export const runAbout = (r: Pick<RunRecord, "changeSeq" | "stepSeq" | "about">): string => r.about ?? (r.changeSeq === null ? `step ${r.stepSeq}` : `c${r.changeSeq}`);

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
    changeSeq: (r.change_seq as number | null) ?? null,
    stepSeq: (r.step_seq as number | null) ?? null,
    about: (r.about as string | null) ?? null,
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
    problem: (r.problem as string | null) ?? null,
  };
}

export function alive(pid: number | null, program: string): boolean {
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

export function branchTaken(root: string, branch: string): boolean {
  return tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) !== null;
}

export function freeBranch(root: string, agentId: string, changeId: string): string {
  return freeName(root, `changehop/${agentId}-${changeId}`);
}

/** This branch name, or the first free one after it. */
export function freeName(root: string, base: string): string {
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
  const head = `${CHANGE_HEAD}${change.seq} from ${from} and asked changehop to have you apply it now, on your own branch.`;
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
  const args = runner.args({ brief, worktree, timeoutSec, budgetUsd, outputFile: join(worktree, OUTPUT_FILE), scratchDir: NO_SCRATCH, launch: defaultLaunch(), env });
  return { adapter, runner, program: ready.program, about: { changeSeq: change.seq, stepSeq: null, id: change.id, summary: change.summary }, branch, worktree, start: () => startCommit(root, change), startNote, brief, args, timeoutSec, budgetUsd, login, firstRun: !termsAccepted(db, adapter.id) };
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
  /** What the agent's CLI said it did not let it do. */
  refused: string[];
  /** How often the agent was started, the first time included. */
  tries: number;
}

/** What a try left, for the code that judges it (core/next.ts). */
export interface TryResult {
  n: number;
  agentOk: boolean;
  /** This try changed files; `files` are all of them since the start. */
  changed: boolean;
  files: string[];
  verify: VerifyResult;
  start: string;
  /** The branch after it, or null when git could not commit. */
  commit: string | null;
}

export interface Verdict {
  /** Start the agent again with this. */
  again?: string | undefined;
  /** What failed, in a few words. */
  failed?: string | undefined;
  /** Why it is not done, for the run's record, when it ends here. */
  problem?: string | undefined;
}

export interface StartOptions {
  root: string;
  env: Readonly<Record<string, string | undefined>>;
  mode?: "manual" | "automatic";
  launch?: LaunchCommand;
  /** The folder whose installed packages the run may use. Defaults to root. */
  from?: string;
  /** Decides after each try whether there is another. Without it there is one try. */
  judge?: (t: TryResult) => Verdict;
  /**
   * The agent's program ended without finishing: is that try not to count?
   * "again" starts it once more; "leave" ends here and leaves the run open.
   * May take as long as a usage limit lasts.
   */
  interrupted?: (x: { slept: boolean; said: string }) => Promise<"again" | "leave" | null>;
  /** After each commit, before the commands: may change the branch (core/jobrun.ts takes in the other steps). */
  settle?: () => void;
}

/**
 * Make the branch and worktree, start the agent's CLI there, wait for it
 * (killing it at the time limit), commit what it left, run the person's
 * commands, start it again when `judge` says so, and record everything.
 */
export async function startRun(db: Db, plan: RunPlan, opts: StartOptions): Promise<RunReport> {
  const { root, env } = opts;
  const old = plan.goOn ? loadRun(db, plan.goOn.seq)! : null;
  if (old) await endLeftAgent(db, old);
  const start = old?.baseCommit ?? plan.start();
  mkdirSync(join(plan.worktree, ".."), { recursive: true });
  if (old) git(root, ["worktree", "prune"]);
  const added = old && existsSync(plan.worktree) ? { ok: true, out: "" } : git(root, ["worktree", "add", ...(old ? [plan.worktree, plan.branch] : ["-b", plan.branch, plan.worktree, start])]);
  if (!added.ok) throw new BridgeError(`git could not create the worktree: ${added.out}`, "Check `git worktree list`, then run this again.");
  // changehop's own setup for this agent in that worktree: its MCP server, rules and hooks.
  const setup = init({ cwd: plan.worktree, env: { ...env, CHANGEHOP_ROOT: root }, launch: opts.launch ?? defaultLaunch(), adapters: [plan.adapter], remember: false });
  // Paths relative to the worktree as init resolved it (on macOS /var is really /private/var).
  const setupFiles = setup.files.filter((f) => f.action !== "unchanged").map((f) => relative(setup.worktree, f.path));
  // `node_modules/` in .gitignore does not match a link, so these are left out by name, too.
  setupFiles.push(...linkPackages(opts.from ?? root, plan.worktree));
  const before = old ? (db.prepare("SELECT setup, conversation, (SELECT count(*) FROM run_tries WHERE run_seq = agent_runs.seq) AS tries FROM agent_runs WHERE seq = ?").get(old.seq) as { setup: string | null; conversation: string | null; tries: number }) : null;
  if (before?.setup) setupFiles.push(...(JSON.parse(before.setup) as string[]).filter((f) => !setupFiles.includes(f)));

  // The unpublished API it starts with is the first agent's: the stop hook must not ask this one to publish it.
  if (plan.about.stepSeq !== null && !old) takeSnapshot(db, plan.worktree, "first-look", null, undefined, true);

  if (old) db.prepare("UPDATE agent_runs SET status = 'running', finished_at = NULL, summary = NULL, pid = NULL, owner_pid = ? WHERE seq = ?").run(process.pid, old.seq);
  const seq =
    old?.seq ??
    Number(
      db
        .prepare("INSERT INTO agent_runs (change_seq, step_seq, about, agent_id, mode, branch, worktree, base_commit, started_at, status, owner_pid, setup) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)")
        .run(plan.about.changeSeq, plan.about.stepSeq, plan.about.id, plan.adapter.id, opts.mode ?? "manual", plan.branch, plan.worktree, start, now(), process.pid, JSON.stringify(setupFiles)).lastInsertRowid,
    );
  const first = plan.briefIn?.(plan.worktree) ?? plan.brief;
  recordBrief(db, { agentId: plan.adapter.id, worktree: plan.worktree, session: `r${seq}`, kind: "run", chars: first.length });

  const stoppedBy = (): RunReport | null => {
    // Stopped meanwhile by `changehop stop` or `changehop undo`, which recorded it: leave the record and the worktree as they are.
    const r = loadRun(db, seq)!;
    return r.finishedAt ? { run: r, agentOk: false, summary: r.summary ?? "", files: [], verify: null, stderrTail: "", stopped: true, refused: [], tries: n } : null;
  };
  const headNow = () => {
    const head = tryGit(plan.worktree, ["rev-parse", "HEAD"]);
    return head && head !== start ? head : null;
  };
  const outputFile = join(plan.worktree, OUTPUT_FILE);
  const secrets = readEnvValues([plan.worktree, opts.from ?? root]);
  const refused = new Set<string>();
  let n = before?.tries ?? 0;
  let brief = old ? `${first}\n\n${CUT_OFF}` : first;
  let resume = plan.runner.resumes ? (before?.conversation ?? undefined) : undefined;
  let costUsd: number | null = null;
  let commitHash: string | null = old ? headNow() : null;
  let commitNote: string | null = null;
  for (;;) {
    n++;
    // An empty folder outside the worktree for the CLI's own files (see RunContext.scratchDir); removed after the try.
    const scratchDir = mkdtempSync(join(tmpdir(), "changehop-run-"));
    const ctx = { brief, worktree: plan.worktree, timeoutSec: plan.timeoutSec, budgetUsd: plan.budgetUsd, outputFile, scratchDir, launch: opts.launch ?? defaultLaunch(), env, resume };
    let ran: ProcessResult;
    const sleptBefore = clock().slept();
    try {
      ran = await runProcess(plan.program, plan.runner.args(ctx), plan.worktree, { ...programEnv(env, plan.program), ...(plan.runner.env?.(ctx) ?? {}) }, plan.timeoutSec, (pid) => {
        // So `changehop stop` can find and stop it.
        db.prepare("UPDATE agent_runs SET pid = ? WHERE seq = ?").run(pid, seq);
      });
    } finally {
      rmSync(scratchDir, { recursive: true, force: true });
    }
    if (ran.interrupted) db.prepare("UPDATE agent_runs SET status = 'failed', finished_at = ?, summary = 'You stopped it.' WHERE seq = ? AND status = 'running'").run(now(), seq);
    let stopped = stoppedBy();
    if (stopped) return stopped;
    let outputFileText: string | null = null;
    if (existsSync(outputFile)) {
      outputFileText = readFileSync(outputFile, "utf8");
      rmSync(outputFile, { force: true });
    }
    const parsed: ReturnType<AgentRunner["parse"]> = ran.timedOut ? { ok: false, summary: "", costUsd: null } : plan.runner.parse({ stdout: ran.stdout, stderr: ran.stderr, exitCode: ran.exitCode, outputFileText });
    const status: RunStatus = ran.timedOut ? "timeout" : parsed.ok ? "done" : "failed";
    if (parsed.costUsd !== null) costUsd = (costUsd ?? 0) + parsed.costUsd;
    if (parsed.conversation) db.prepare("UPDATE agent_runs SET conversation = ? WHERE seq = ?").run(parsed.conversation, seq);
    if (!parsed.ok && !ran.timedOut && opts.interrupted) {
      const go = await opts.interrupted({ slept: clock().slept() > sleptBefore, said: `${parsed.summary}\n${ran.stderr.slice(-4000)}` });
      stopped = stoppedBy();
      if (stopped) return stopped;
      if (go === "leave") return { run: loadRun(db, seq)!, agentOk: false, summary: "", files: [], verify: null, stderrTail: "", stopped: true, refused: [], tries: n };
      if (go === "again") {
        n--;
        resume = (plan.runner.resumes && parsed.conversation) || resume;
        brief = `${first}\n\n${CUT_OFF}`;
        continue;
      }
    }
    for (const l of parsed.refused ?? []) refused.add(redactSecrets(l.slice(0, 300)).text);

    // Commit what the agent left, without changehop's own setup files.
    const headBefore = commitHash ?? start;
    const left = commitWork(plan.worktree, setupFiles, `changehop run r${seq}: ${plan.adapter.displayName}${plan.about.stepSeq === null ? " applied" : ","} ${plan.about.id}${n > 1 ? `, try ${n}` : ""}`);
    commitHash = headNow();
    const changed = left.staged || (commitHash ?? start) !== headBefore;
    commitNote = left.note ?? (commitHash ? null : "The agent changed no files.");
    if (opts.settle) {
      opts.settle();
      commitHash = headNow();
    }

    const verify = runVerify(db, plan.worktree, { start: { commit: start, label: `the start of ${plan.branch}` } });
    const files = (tryGit(plan.worktree, ["diff", "--name-only", start]) ?? "").split("\n").filter((f) => f && !setupFiles.includes(f));
    const verdict = opts.judge?.({ n, agentOk: parsed.ok, changed, files, verify, start, commit: left.note ? null : (commitHash ?? start) }) ?? null;
    db.prepare("INSERT INTO run_tries (run_seq, n, finished_at, commit_hash, verify_run_id, failed) VALUES (?, ?, ?, ?, ?, ?)").run(seq, n, now(), commitHash, verify.runId, verdict?.failed || null);
    stopped = stoppedBy();
    if (stopped) return stopped;
    if (verdict?.again && parsed.ok) {
      const message = redactSecrets(verdict.again, secrets).text;
      resume = plan.runner.resumes ? (parsed.conversation ?? undefined) : undefined;
      // A tool that cannot go on in its conversation has forgotten the brief.
      brief = resume ? message : `${first}\n\nYou have worked on this already; your changes are in this folder.\n${message}`;
      recordBrief(db, { agentId: plan.adapter.id, worktree: plan.worktree, session: `r${seq}`, kind: "run", chars: brief.length });
      continue;
    }
    const summary = redactSecrets(parsed.summary.trim().slice(0, 2000)).text;
    db.prepare("UPDATE agent_runs SET finished_at = ?, status = ?, exit_code = ?, cost_usd = ?, summary = ?, verify_run_id = ?, verify_exit = ?, commit_hash = ?, commit_note = ?, problem = ? WHERE seq = ?").run(
      now(),
      status,
      ran.exitCode,
      costUsd,
      summary,
      verify.runId,
      verify.exitCode,
      commitHash,
      commitNote,
      verdict?.problem ?? null,
      seq,
    );
    return { run: loadRun(db, seq)!, agentOk: parsed.ok, summary, files, verify, stderrTail: parsed.ok ? "" : redactSecrets(ran.stderr.trim().split("\n").slice(-15).join("\n")).text, refused: [...refused], tries: n };
  }
}

/** Commit what an agent left, without changehop's setup and without files that hold secrets. Ends a merge that was open for the agent. */
export function commitWork(worktree: string, setupFiles: string[], message: string): { staged: boolean; note: string | null; secrets: string[] } {
  git(worktree, ["add", "-A"]);
  const names = () => git(worktree, ["diff", "--cached", "--name-only"]).out.split("\n").filter(Boolean);
  const secrets = names().filter((f) => isSecretFile(f) && tryGit(worktree, ["cat-file", "-e", `HEAD:${f}`]) === null);
  const out = [...setupFiles, ...secrets];
  if (out.length) git(worktree, ["reset", "-q", "--", ...out]);
  const staged = names().length > 0;
  if (!staged && tryGit(worktree, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]) === null) return { staged, note: null, secrets };
  const committed = git(worktree, ["commit", "-q", "-m", message]);
  return { staged, note: committed.ok ? null : `git could not commit the changes, so they are left uncommitted in the worktree: ${committed.out.split("\n").slice(-3).join(" ")}`, secrets };
}

const CUT_OFF = "You were cut off while you worked on this (the computer slept or was restarted, or a usage limit was reached). What you had written is in this folder: look at it first (`git status`, `git diff`), then go on from there.";

/** The folder a process works in, or null when it is gone. */
function folderOf(pid: number): string | null {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
  const out = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" }).stdout ?? "";
  return out.split("\n").find((l) => l.startsWith("n"))?.slice(1) ?? null;
}

/** The agent's program may have outlived the changehop that started it. It is that one when it works in the run's own folder. */
async function endLeftAgent(db: Db, run: RunRecord): Promise<void> {
  const { pid } = db.prepare("SELECT pid FROM agent_runs WHERE seq = ?").get(run.seq) as { pid: number | null };
  const there = () => pid !== null && folderOf(pid) === run.worktree;
  for (let i = 0; i < 25 && there(); i++) {
    try {
      process.kill(-pid!, "SIGKILL");
    } catch {
      return; // Gone, or not a group of its own: then changehop did not start it.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  // git was perhaps cut off, too: nobody else works in this folder.
  const lock = tryGit(run.worktree, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"]);
  if (lock) rmSync(lock, { force: true });
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Ctrl-C, or the terminal was closed. */
  interrupted: boolean;
}

const OUTPUT_CAP = 4 * 1024 * 1024;

/** Run a program in its own process group; kill the whole group at the time limit, or when the person stops changehop. */
function runProcess(program: string, args: string[], cwd: string, env: Record<string, string>, timeoutSec: number, onSpawn: (pid: number) => void): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let interrupted = false;
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) onSpawn(child.pid);
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < OUTPUT_CAP) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < OUTPUT_CAP) stderr += d.toString("utf8");
    });
    const killAll = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    // Time in which the computer slept does not count.
    const began = Date.now();
    const awake = clock();
    const sleptBefore = awake.slept();
    const left = () => began + timeoutSec * 1000 + (awake.slept() - sleptBefore) - Date.now();
    const look = () => {
      if (left() > 0) return void (timer = setTimeout(look, left()));
      timedOut = true;
      killAll();
    };
    let timer = setTimeout(look, left());
    // Its own group does not get the terminal's Ctrl-C: without this the agent would work on alone.
    const interrupt = () => {
      interrupted = true;
      killAll();
    };
    const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const s of SIGNALS) process.on(s, interrupt);
    const over = () => {
      clearTimeout(timer);
      for (const s of SIGNALS) process.off(s, interrupt);
    };
    child.on("error", (e) => {
      over();
      resolve({ stdout, stderr: `${stderr}${e.message}`, exitCode: null, timedOut: false, interrupted });
    });
    child.on("close", (code) => {
      over();
      resolve({ stdout, stderr, exitCode: timedOut ? null : code, timedOut, interrupted });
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
