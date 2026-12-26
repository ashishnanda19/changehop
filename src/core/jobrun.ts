/**
 * Running a whole job (Phase 24). Each step works on a branch of its own and
 * gets on the job's branch only in a state that was checked exactly so: the
 * work of the other steps is taken in first, then the commands run, then the
 * branch moves forward, all without anything between. So steps that run at
 * the same time cannot spoil each other's result.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter } from "../adapters/types.js";
import { listAgents } from "./agents.js";
import { clock, keepAwake, type AwakeClock } from "./awake.js";
import { withoutOwn } from "./background.js";
import { OFF, ALLOWABLE, outOfBounds, type Allowed } from "./bounds.js";
import { projectBrief, projectMap } from "./context.js";
import { runCheck } from "./contract/check.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { changedBetween, tryGit } from "./git.js";
import { init } from "./init.js";
import { endJob, giveTurn, isRunning, jobFolders, jobSteps, loadJob, readTurn, unfinishedJob, SESSION_BRIEF_MAX, SESSION_PROMPT, sessionWaits, setJobStep, startsInLastHour, withdrawTurn, forgetSessionsBeforeStart, lastTurn, pauseJob, type Job, type JobBefore, type JobFinal, type JobFolder, type JobStep } from "./jobs.js";
import { createJudge, type Judge } from "./judge.js";
import { loadLanes } from "./lanes.js";
import { codeNow, commitOf, STEP_BRIEF_MAX } from "./next.js";
import { sendNotification } from "./notify.js";
import { alertPhone, type AlertKind } from "./phone.js";
import { clearTemporaryFolders, inTemporaryFolder, linkPackages } from "./packages.js";
import { commandLabel, listCommands, runCommands, runVerify } from "./projectcmds.js";
import { branchTaken, cleanRun, commitWork, DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, freeName, loadRun, NO_SCRATCH, OUTPUT_FILE, programEnv, runnerReady, startRun, worktreesHome, type RunPlan, type TryResult, type Verdict } from "./runs.js";
import { defaultLaunch } from "./self.js";
import { isSecretFile, readEnvValues, redactSecrets } from "./secrets.js";
import { contractKey, failures, failureText } from "./tries.js";
import { andList } from "./words.js";

type Env = Readonly<Record<string, string | undefined>>;

/** Agents that changehop starts, at the same time. */
const AT_ONCE = 2;
/** An open session has this long to come before the person is told that it is missing. */
const SESSION_GRACE_MS = 120_000;
/** Between two looks at a session, at `changehop stop` and at what can start. */
const TICK_MS = 300;
/** Not worth starting an agent for. */
const LEAST_MS = 30_000;
/** So often the job writes that it is there: what came after does not count when it goes on later. */
const BEAT_MS = 3000;
/** An agent's program may be cut off by sleep so often in one step. */
const CUTS = 5;
/** After waking up the network needs a moment. */
const AFTER_WAKE_MS = 15_000;
/** Before a failed program is taken for a failure. */
const BEFORE_FAILED_MS = 5000;
/** So long after waking up a program that failed is taken for one the sleep cut off. */
const WAKE_TROUBLE_MS = 180_000;
/** A limit that says no time is looked at again after this. */
const LOOK_AGAIN_MS = 30 * 60_000;
/** The process does not stay for a limit that lasts longer. */
const LONGEST_WAIT_MS = 24 * 3_600_000;

export interface PlannedStep {
  agentId: string;
  task: string;
  folders: string[];
  after: number[];
}

export interface JobPlan {
  root: string;
  worktree: string;
  task: string;
  steps: PlannedStep[];
  minutes: number;
  tries: number;
  perHour: number;
  allow: Allowed[];
}

export const adapterOf = (id: string): AgentAdapter => ADAPTERS.find((a) => a.id === id)!;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What the person types to open a session in a job's folder. */
export const openSession = (folder: JobFolder): string => `cd ${/^[\w./-]+$/.test(folder.worktree) ? folder.worktree : `'${folder.worktree.replaceAll("'", `'\\''`)}'`} && ${adapterOf(folder.agentId).wake!.program} "${SESSION_PROMPT}"`;

export function refuseSecondJob(db: Db): void {
  const going = unfinishedJob(db);
  if (going?.status === "paused") throw new BridgeError(`Job ${going.seq} is paused.`, "Let it go on with `changehop job continue`, or end it with `changehop job stop`.");
  if (going) throw new BridgeError(`Job ${going.seq} is still running.`, "See it with `changehop job`, or end it with `changehop job stop`.");
}

/** The person said yes: the branch, the folder of each open session, and the records. Nothing runs yet. */
export function createJob(db: Db, plan: JobPlan, env: Env): Job {
  refuseSecondJob(db);
  const start = commitOf(plan.worktree, codeNow(plan.worktree), "changehop: the code as the job began with it");
  const seq = ((db.prepare("SELECT max(seq) AS n FROM jobs").get() as { n: number | null }).n ?? 0) + 1;
  const branch = freeName(plan.root, `changehop/job${seq}`);
  if (tryGit(plan.root, ["branch", branch, start]) === null) throw new BridgeError(`git could not make the branch ${branch}.`, "Check that git works in this repository, then run this again.");
  const folders: JobFolder[] = [];
  try {
    for (const id of new Set(plan.steps.map((s) => s.agentId))) {
      const adapter = adapterOf(id);
      if (!adapter.wake) continue;
      const worktree = join(worktreesHome(plan.root, env), `${branch.replace(/\//g, "-")}-${id}`);
      mkdirSync(dirname(worktree), { recursive: true });
      if (tryGit(plan.root, ["worktree", "add", "--detach", worktree, start]) === null) throw new BridgeError(`git could not make a folder for ${adapter.displayName}.`, "Check `git worktree list`, then run this again.");
      const launch = defaultLaunch();
      const setup = init({ cwd: worktree, env: { ...env, CHANGEHOP_ROOT: plan.root }, launch, adapters: [adapter], remember: false });
      const files = [...setup.files, ...adapter.wake.install({ worktree: setup.worktree, launch })].filter((f) => f.action !== "unchanged").map((f) => relative(setup.worktree, f.path));
      folders.push({ jobSeq: seq, agentId: id, worktree: setup.worktree, setup: [...new Set([...files, ...linkPackages(plan.worktree, setup.worktree)])], session: null, joinedAt: null });
    }
    transaction(db, () => {
      db.prepare("INSERT INTO jobs (seq, worktree, task, branch, base_commit, created_at, status, minutes, tries, per_hour, allow) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)").run(seq, plan.worktree, plan.task, branch, start, now(), plan.minutes, plan.tries, plan.perHour, JSON.stringify(plan.allow));
      plan.steps.forEach((s, i) => db.prepare("INSERT INTO job_steps (job_seq, n, agent_id, task, folders, after, status) VALUES (?, ?, ?, ?, ?, ?, 'waiting')").run(seq, i + 1, s.agentId, s.task, JSON.stringify(s.folders), JSON.stringify(s.after)));
      for (const f of folders) db.prepare("INSERT INTO job_folders (job_seq, agent_id, worktree, setup) VALUES (?, ?, ?, ?)").run(seq, f.agentId, f.worktree, JSON.stringify(f.setup));
    });
  } catch (e) {
    for (const f of folders) tryGit(plan.root, ["worktree", "remove", "--force", f.worktree]);
    tryGit(plan.root, ["branch", "-D", branch]);
    throw e;
  }
  return loadJob(db, seq)!;
}

// ---------------------------------------------------------------- the process

interface Context {
  db: Db;
  root: string;
  env: Env;
  job: Job;
  say: (line: string) => void;
  clock: AwakeClock;
  /** What of the clock is in job.pausedMs already, and when that was written. */
  slept: number;
  beatAt: number;
  /** Steps that are being worked on, and those of them that wait for a usage limit. */
  going: Map<number, Promise<void>>;
  limited: Set<number>;
  /** A step could start, but the starts of this hour are used up. */
  full: boolean;
}

/** What is left of the job's time. Sleep and waiting for a limit do not count. */
const timeLeft = (c: Context) => Date.parse(c.job.createdAt) + c.job.minutes * 60_000 + c.job.pausedMs + (c.clock.slept() - c.slept) - Date.now();
const timeOver = (c: Context) => `the time you gave the job (${c.job.minutes} minutes) was over`;

/** Everything that is going waits for a limit. */
const allLimited = (c: Context) => c.limited.size > 0 && c.limited.size === c.going.size;

function beat(c: Context): void {
  const at = Date.now();
  if (at - c.beatAt < BEAT_MS) return;
  const slept = c.clock.slept();
  c.job.pausedMs += allLimited(c) ? at - c.beatAt : slept - c.slept;
  c.slept = slept;
  c.beatAt = at;
  c.db.prepare("UPDATE jobs SET paused_ms = ?, beat_at = ? WHERE seq = ? AND owner_pid = ?").run(Math.round(c.job.pausedMs), new Date(at).toISOString(), c.job.seq, process.pid);
}

const headOf = (c: Context) => tryGit(c.root, ["rev-parse", `refs/heads/${c.job.branch}`])!;
const nameOf = (c: Context, id: string) => listAgents(c.db).find((a) => a.id === id)?.displayName ?? id;
const lanesOf = (c: Context) => loadLanes(c.root, listAgents(c.db).map((a) => a.id)).config;

/** `changehop job-run <n>`: until every step is done or cannot be. */
export async function runJob(db: Db, seq: number, { root, env, say = () => {}, time = clock() }: { root: string; env: Env; say?: (line: string) => void; time?: AwakeClock }): Promise<void> {
  // Two processes for one job would do everything twice.
  if (!db.prepare("UPDATE jobs SET owner_pid = ? WHERE seq = ? AND status = 'running' AND paused_at IS NULL AND owner_pid IS NULL").run(process.pid, seq).changes) return;
  const c: Context = { db, root, env: withoutOwn(env), job: loadJob(db, seq)!, say, clock: time, slept: time.slept(), beatAt: Date.now(), going: new Map(), limited: new Set(), full: false };
  const awake = keepAwake(c.env);
  const look = setInterval(() => (beat(c), awake(allLimited(c) ? "wait" : "work")), TICK_MS);
  awake("work");
  // A restart asks every process to end first. Nothing may be written down as failed because of that.
  const leave = () => {
    pauseJob(db, seq, "changehop's process was asked to end: the computer was restarted, or you ended it.");
    for (const r of db.prepare("SELECT pid FROM agent_runs WHERE status = 'running' AND owner_pid = ? AND pid IS NOT NULL").all(process.pid) as Array<{ pid: number }>) {
      try {
        process.kill(-r.pid, "SIGKILL");
      } catch {
        // It has ended.
      }
    }
    process.exit(1);
  };
  const SIGNALS = ["SIGTERM", "SIGHUP", "SIGINT"] as const;
  // Before those of a run (core/runs.ts), which would note that the person stopped the agent.
  for (const s of SIGNALS) process.prependListener(s, leave);
  try {
    forgetSessionsBeforeStart(db, seq);
    clearTemporaryFolders(root);
    if (!c.job.before) {
      c.job.before = whatFailsBefore(c);
      db.prepare("UPDATE jobs SET before = ? WHERE seq = ?").run(JSON.stringify(c.job.before), seq);
    }
    // A step can be allowed while the end is being checked.
    do await runSteps(c);
    while (isRunning(db, seq) && !finish(c));
  } catch (e) {
    say(`${now()} job ${seq}: ${(e as Error).stack ?? (e as Error).message}\n`);
    if (pauseJob(db, seq, `changehop itself failed: ${(e as Error).message.split("\n")[0]}`)) tell(c, `job ${seq} is paused`, "changehop itself failed. `changehop job` says more.", "needs");
  } finally {
    clearInterval(look);
    awake(null);
    for (const s of SIGNALS) process.off(s, leave);
  }
}

function whatFailsBefore(c: Context): JobBefore {
  return (
    inTemporaryFolder(c.root, c.job.baseCommit, c.job.worktree, (place) => ({
      failed: failures(runCommands(place, listCommands(c.db), c.env as NodeJS.ProcessEnv)),
      contract: runCheck(c.db, place, { lanes: lanesOf(c) }).problems.map(contractKey),
    })) ?? { failed: [], contract: [] }
  );
}

async function runSteps(c: Context): Promise<void> {
  const { db, job, going } = c;
  const start = (s: JobStep, again: boolean) => {
    going.set(s.n, (s.allowedAt ? allowedStep(c, s) : adapterOf(s.agentId).wake ? sessionStep(c, s, again) : startedStep(c, s, again)).catch((e: Error) => {
      c.say(`${now()} job ${job.seq}, step ${s.n}: ${e.stack ?? e.message}\n`);
      end(c, s, { status: "failed", why: e.message.split("\n")[0]! });
    }).finally(() => going.delete(s.n)));
  };
  // Cut off in the middle when the process before this one ended.
  for (const s of jobSteps(db, job.seq)) if (s.status === "running") start(s, true);
  while (isRunning(db, job.seq)) {
    const steps = jobSteps(db, job.seq);
    const by = new Map(steps.map((s) => [s.n, s]));
    let waits = false;
    c.full = false;
    for (const s of steps.filter((x) => x.status === "waiting")) {
      const before = s.after.map((n) => by.get(n)!);
      const lost = before.find((b) => !["waiting", "running", "done"].includes(b.status));
      if (lost) {
        skip(c, s, `It goes on from step ${lost.n}, whose work is not on the branch.`);
        by.set(s.n, { ...s, status: "skipped" });
        waits = true;
      } else if (before.every((b) => b.status === "done")) {
        const running = [...going.keys()].map((n) => by.get(n)!);
        const session = adapterOf(s.agentId).wake !== undefined;
        if (timeLeft(c) < LEAST_MS) skip(c, s, `${sentence(timeOver(c))}.`);
        else if (s.allowedAt) {
          setJobStep(db, job.seq, s.n, { status: "running" });
          by.set(s.n, { ...s, status: "running" });
          start(s, false);
        } else if (session ? running.some((r) => r.agentId === s.agentId) : running.filter((r) => !adapterOf(r.agentId).wake).length >= AT_ONCE) continue;
        else if (startsInLastHour(db) >= job.perHour) waits = c.full = true;
        else {
          setJobStep(db, job.seq, s.n, { status: "running", startedAt: now() });
          by.set(s.n, { ...s, status: "running" });
          start(s, false);
        }
      }
    }
    if (!going.size && !waits && !jobSteps(db, job.seq).some((s) => s.status === "waiting")) return;
    await Promise.race([pause(TICK_MS), ...going.values()]);
  }
  // Stopped: the agents were ended, and what they still write is not taken. Or paused, when nobody was working.
  await Promise.all(going.values());
}

const sentence = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const skip = (c: Context, s: JobStep, why: string) => setJobStep(c.db, c.job.seq, s.n, { status: "skipped", why, finishedAt: now() });

/** Write how a step ended, unless `changehop stop` did. */
function end(c: Context, s: JobStep, what: Parameters<typeof setJobStep>[3]): void {
  if (!isRunning(c.db, c.job.seq)) return;
  setJobStep(c.db, c.job.seq, s.n, { ...what, finishedAt: now(), waitsWhy: null, waitsUntil: null });
  if (what.status === "question") alertPhone(c.db, "needs");
}

/** Wait until a usage limit is over; the clock of the job stands still when nobody else works. "leave": the job was stopped or paused meanwhile. */
async function waitForLimit(c: Context, s: JobStep, name: string, until: string | null): Promise<"go" | "leave"> {
  const { db, job } = c;
  const began = Date.now();
  // A minute later, since the clocks of two computers differ.
  const at = until ? Date.parse(until) + 60_000 : began + LOOK_AGAIN_MS;
  const why = `${name} has reached its usage limit`;
  setJobStep(db, job.seq, s.n, { waitsWhy: why, waitsUntil: new Date(at).toISOString() });
  tell(c, `job ${job.seq} waits`, `${why}. It goes on by itself ${until ? `when the limit is over, ${clockTime(until)}` : "when the limit is over"}.`);
  c.limited.add(s.n);
  try {
    for (;;) {
      if (!isRunning(db, job.seq)) return "leave";
      if (Date.now() >= at) break;
      if (leaveFor(c, began, at, `${why}${until ? `, until ${clockTime(until)}` : ""}.`)) return "leave";
      await pause(TICK_MS);
    }
  } finally {
    c.limited.delete(s.n);
  }
  setJobStep(db, job.seq, s.n, { waitsWhy: null, waitsUntil: null });
  return "go";
}

const clockTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Pause the whole job when a limit lasts too long to wait for, and nothing else can be done meanwhile. */
function leaveFor(c: Context, began: number, at: number, why: string): boolean {
  // A moment, for steps that can start now.
  if (Date.now() - began < 3000 || !allLimited(c) || c.full || at - began < LONGEST_WAIT_MS) return false;
  if (!pauseJob(c.db, c.job.seq, why)) return true;
  tell(c, `job ${c.job.seq} is paused`, `${why} When it is over: \`changehop job continue\`.`, "needs");
  return true;
}

/** Was this step's work put on the job's branch just before the process ended? */
function landedBefore(c: Context, s: JobStep): boolean {
  if (!s.commitHash || !s.files.length || tryGit(c.root, ["merge-base", "--is-ancestor", s.commitHash, headOf(c)]) === null) return false;
  end(c, s, { status: "done", says: s.says ?? lastTurn(c.db, c.job.seq, s.n)?.said ?? null });
  return true;
}

// ---------------------------------------------------------------- one step

const QUESTION = /^[\s>*_-]*QUESTION:[*_\s]*(.+)$/gim;
export const questionsIn = (says: string): string[] => [...says.matchAll(QUESTION)].map((m) => m[1]!.trim()).slice(0, 5);

/** Everything that decides whether a step's work gets on the job's branch. */
function stepJudge(c: Context, s: JobStep, worktree: string, secrets: () => string[], again: string | null, allowed = false): { j: Judge; judge: (t: TryResult) => Verdict; settle: () => void; landed: () => string | null } {
  const { db, job } = c;
  // `again`: where a step began that was cut off. A conflict may be open from then.
  let conflicts: string[] = again ? (tryGit(worktree, ["diff", "--name-only", again]) ?? "").split("\n").filter(Boolean) : [];
  let open: string[] = [];
  let landed: string | null = null;
  const others = () => jobSteps(db, job.seq).some((x) => x.n !== s.n && (x.status === "waiting" || x.status === "running"));
  const known = new Set(job.before!.failed.map(commandLabel));

  /** Take in what other steps put on the job's branch meanwhile. */
  const settle = () => {
    const marked = conflicts.filter((f) => /^(<{7}|>{7}) /m.test(textOf(worktree, f)));
    conflicts = marked;
    open = marked;
    const head = headOf(c);
    if (tryGit(worktree, ["merge-base", "--is-ancestor", head, "HEAD"]) !== null) return;
    if (tryGit(worktree, ["-c", "core.hooksPath=/dev/null", "merge", "--no-edit", "-m", `changehop: job ${job.seq}, step ${s.n}, with the other steps so far`, head]) !== null) return;
    conflicts = (tryGit(worktree, ["diff", "--name-only", "--diff-filter=U"]) ?? "").split("\n").filter(Boolean);
    if (!conflicts.length) throw new BridgeError("git could not put this step's work together with that of the other steps.", "Look at the step's branch.");
    open = conflicts;
  };
  const base = () => {
    const head = headOf(c);
    return tryGit(worktree, ["merge-base", "--is-ancestor", head, "HEAD"]) !== null ? head : (tryGit(worktree, ["merge-base", head, "HEAD"]) ?? job.baseCommit);
  };
  const j = createJudge({
    db, name: nameOf(c, s.agentId), worktree, packages: job.worktree, lanes: lanesOf(c), tries: job.tries, env: c.env,
    contractBefore: new Set(job.before!.contract), base,
    contractLater: others,
    excused: (r) => others() && known.has(commandLabel(r)),
    more: (files, from) => [
      ...(open.length ? [`${andList(open)}: another step changed the same lines. Both versions are in the file, between the marks <<<<<<< and >>>>>>>. Put them together so that both do what they should, and remove the marks.`] : []),
      ...(allowed ? [] : outOfBounds(worktree, from, "HEAD", files, { folders: s.folders, allow: job.allow }, secrets())).map((x) => `${x} Take it back, and go on with what does not need it. If it is needed, say so with a QUESTION line.`),
    ],
    limit: () => (timeLeft(c) < LEAST_MS ? timeOver(c) : startsInLastHour(db) >= job.perHour ? `changehop may start agents only ${job.perHour} times in an hour` : null),
  });
  const judge = (t: TryResult): Verdict => {
    const v = j.judge(t);
    setJobStep(db, job.seq, s.n, { tries: t.n, files: j.files, commitHash: t.commit });
    if (v.failed) c.say(`${now()} job ${job.seq}, step ${s.n}, try ${t.n}: ${v.failed}\n`);
    if (!v.failed && t.agentOk && t.commit && j.files.length && isRunning(db, job.seq)) {
      const head = headOf(c);
      if (tryGit(worktree, ["merge-base", "--is-ancestor", head, t.commit]) !== null && tryGit(c.root, ["update-ref", `refs/heads/${job.branch}`, t.commit, head]) !== null) landed = t.commit;
      else return { failed: "its work could not be put on the job's branch", problem: "its work could not be put on the job's branch" };
    }
    return v;
  };
  return { j, judge, settle, landed: () => landed };
}

function textOf(worktree: string, file: string): string {
  try {
    return readFileSync(join(worktree, file), "utf8");
  } catch {
    return "";
  }
}

/** How a step ended, from what the judge saw. */
function conclude(c: Context, s: JobStep, r: { j: Judge; landed: string | null; ok: boolean; says: string; why: string | null; commandsRun: number }): void {
  const { j } = r;
  const questions = questionsIn(r.says);
  const says = r.says.replace(QUESTION, "").trim() || null;
  const look: string[] = [];
  if (r.landed) {
    if (j.excused.length) look.push(`${andList(j.excused.map(commandLabel))} failed before the job, and still did after this step.`);
    if (!j.contractCounts && j.contract.length) look.push(`Calls that did not fit yet: ${j.contract.length}.`);
    if (!r.commandsRun) look.push("No command of yours checked it: you have set none.");
    return end(c, s, { status: "done", says, questions, look, commitHash: r.landed });
  }
  const bounds = j.more.map((m) => m.replace(/ Take it back, and go on.*$/, ""));
  const why = r.why ?? ([...j.weakened, ...bounds, ...(j.failed.length ? [`${andList(j.failed.map(commandLabel))} failed.`] : []), ...(j.contractCounts && j.contract.length ? ["The frontend and the backend do not fit together."] : []), ...(j.ended ? [`${j.ended[0]!.toUpperCase()}${j.ended.slice(1).replace(/\.?$/, ".")}`] : [])].join(" ") || null);
  if (r.ok && !why && !j.files.length) {
    // Changing nothing can be right, for a step that only looks at the work.
    if (questions.length) return end(c, s, { status: "question", says, questions, why: "It changed nothing and asks you something." });
    return end(c, s, { status: "done", says, look: ["It changed no files. See what it says."] });
  }
  const asks = r.ok && !j.weakened.length && bounds.some((b) => b.includes("did not allow"));
  end(c, s, { status: asks ? "question" : "failed", says, questions, why: why ?? "Its work did not get on the branch." });
}

const branchFor = (c: Context, s: JobStep) => freeName(c.root, `${c.job.branch}-step${s.n}`);
const aboutOf = (c: Context, s: JobStep) => `job ${c.job.seq}, step ${s.n}`;

/** A step of an agent whose command-line tool changehop starts. */
async function startedStep(c: Context, s: JobStep, again: boolean): Promise<void> {
  const { db, job, root } = c;
  const adapter = adapterOf(s.agentId);
  if (again && landedBefore(c, s)) return;
  const ready = runnerReady(adapter, c.env, db);
  if (!ready.ok) return end(c, s, { status: "failed", why: `${ready.why} ${ready.fix}` });
  const old = again && s.worktree && s.branch && branchTaken(root, s.branch) ? (db.prepare("SELECT seq, step_seq AS row, base_commit AS base FROM agent_runs WHERE worktree = ? AND branch = ? ORDER BY seq DESC LIMIT 1").get(s.worktree, s.branch) as { seq: number; row: number; base: string } | undefined) : undefined;
  const branch = old ? s.branch! : branchFor(c, s);
  const worktree = old ? s.worktree! : join(worktreesHome(root, c.env), branch.replace(/\//g, "-"));
  setJobStep(db, job.seq, s.n, { branch, worktree });
  // A run belongs to a next step; this one was never open for the person to start.
  const row = old?.row ?? Number(db.prepare("INSERT INTO next_steps (worktree, to_agent, task, created_at, status) VALUES (?, ?, ?, ?, 'off')").run(worktree, s.agentId, s.task, now()).lastInsertRowid);
  const judged = stepJudge(c, s, worktree, () => (tryGit(worktree, ["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n").filter(isSecretFile), old?.base ?? null);
  const timeoutSec = Math.max(1, Math.min(DEFAULT_RUN_TIMEOUT_SEC, Math.floor(timeLeft(c) / 1000)));
  const plan: RunPlan = {
    adapter, runner: ready.runner, program: ready.program, login: ready.login, branch, worktree, brief: "", briefIn: (place) => jobBrief(c, s, place, STEP_BRIEF_MAX),
    about: { changeSeq: null, stepSeq: row, id: aboutOf(c, s), summary: s.task },
    start: () => headOf(c), startNote: `the job's branch ${job.branch}`, args: ready.runner.args({ brief: "", worktree, timeoutSec, budgetUsd: DEFAULT_RUN_BUDGET_USD, outputFile: join(worktree, OUTPUT_FILE), scratchDir: NO_SCRATCH, launch: defaultLaunch(), env: c.env }),
    timeoutSec, budgetUsd: DEFAULT_RUN_BUDGET_USD, firstRun: false, goOn: old && { seq: old.seq },
  };
  const started = () => giveTurn(db, { jobSeq: job.seq, n: s.n, agentId: s.agentId, message: null });
  started();
  let commandsRun = 0;
  let cuts = 0;
  const askAgent = (args: string[]) => {
    const r = spawnSync(ready.program, args, { env: programEnv(c.env, ready.program), encoding: "utf8", timeout: 20_000 });
    return { status: r.status, stdout: r.stdout ?? "" };
  };
  const report = await startRun(db, plan, {
    root, env: c.env, mode: "automatic", from: job.worktree, settle: judged.settle,
    interrupted: async ({ slept, said }) => {
      const limit = ready.runner.limit?.(askAgent, said) ?? null;
      if (limit) {
        if ((await waitForLimit(c, s, adapter.displayName, limit.until)) === "leave") return "leave";
      } else if ((slept || c.clock.sinceWake() < WAKE_TROUBLE_MS) && ++cuts <= CUTS) {
        c.say(`${now()} job ${job.seq}, step ${s.n}: cut off by sleep, goes on\n`);
        await pause(AFTER_WAKE_MS);
      } else {
        // A restart may end the agent a moment before it ends this process: then the try is not over, but cut off.
        await pause(BEFORE_FAILED_MS);
        return isRunning(db, job.seq) ? null : "leave";
      }
      while (isRunning(db, job.seq) && startsInLastHour(db) >= job.perHour && timeLeft(c) > LEAST_MS) await pause(TICK_MS);
      if (!isRunning(db, job.seq)) return "leave";
      if (timeLeft(c) < LEAST_MS) return null;
      started();
      return "again";
    },
    judge: (t) => {
      commandsRun = t.verify.commands.length;
      const v = judged.judge(t);
      if (v.again) started();
      return v;
    },
  });
  db.prepare("UPDATE job_steps SET run_seq = ? WHERE job_seq = ? AND n = ?").run(report.run.seq, job.seq, s.n);
  if (report.stopped) return end(c, s, { status: "failed", why: `${adapter.displayName} was stopped.` });
  const name = adapter.displayName;
  const why = report.run.status === "timeout" ? `${name} did not finish in ${Math.ceil(timeoutSec / 60)} minutes.` : !report.agentOk ? `${name} did not finish${report.summary ? `: ${report.summary.split("\n")[0]}` : "."}` : null;
  conclude(c, s, { j: judged.j, landed: judged.landed(), ok: report.agentOk, says: report.summary, why, commandsRun });
}

/** A step of an agent in a session the person opened: its hooks take the brief, and wake it when a check fails. */
async function sessionStep(c: Context, s: JobStep, again: boolean): Promise<void> {
  const { db, job } = c;
  const name = nameOf(c, s.agentId);
  const folder = () => jobFolders(db, job.seq).find((f) => f.agentId === s.agentId)!;
  const { worktree, setup } = folder();
  const busy = db.prepare("SELECT n FROM job_turns WHERE job_seq = ? AND agent_id = ? AND taken_at IS NOT NULL AND ended_at IS NULL AND n <> ?").get(job.seq, s.agentId, s.n) as { n: number } | undefined;
  if (busy) return end(c, s, { status: "failed", why: `${name} had not finished step ${busy.n}.` });
  if (!existsSync(worktree)) return end(c, s, { status: "failed", why: `${name}'s folder is gone: ${worktree}.` });
  if (again && landedBefore(c, s)) return;
  const goOn = again && s.branch !== null && s.startCommit !== null && tryGit(worktree, ["branch", "--show-current"]) === s.branch;
  let start = s.startCommit!;
  let branch = s.branch!;
  if (goOn) {
    // git was perhaps cut off with changehop.
    const lock = tryGit(worktree, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"]);
    if (lock) rmSync(lock, { force: true });
  } else {
    // What an earlier step left behind stays on that step's branch.
    commitWork(worktree, setup, `changehop job ${job.seq}: left over`);
    start = headOf(c);
    branch = branchFor(c, s);
    setJobStep(db, job.seq, s.n, { branch, startCommit: start });
    if (tryGit(worktree, ["switch", "-c", branch, start]) === null) return end(c, s, { status: "failed", why: `git could not bring ${name}'s folder to the job's branch. See \`git status\` in ${worktree}.` });
  }
  let secrets: string[] = [];
  const judged = stepJudge(c, s, worktree, () => secrets, goOn ? start : null);
  let message = jobBrief(c, s, worktree, SESSION_BRIEF_MAX);
  let open = goOn ? lastTurn(db, job.seq, s.n) : null;
  let says = "";
  let verify = { commands: 0 };
  for (let n = open?.try ?? 1; ; n++) {
    const turn = open?.seq ?? giveTurn(db, { jobSeq: job.seq, n: s.n, agentId: s.agentId, message, try: n });
    open = null;
    const until = await turnEnded(c, s, turn, folder);
    if (until === "stopped") return;
    if (until !== "ended") return conclude(c, s, { j: judged.j, landed: null, ok: false, says, why: until, commandsRun: verify.commands });
    const { said } = readTurn(db, turn);
    says = said ?? says;
    const headBefore = tryGit(worktree, ["rev-parse", "HEAD"])!;
    const left = commitWork(worktree, setup, `changehop ${aboutOf(c, s)}: ${name}${n > 1 ? `, try ${n}` : ""}`);
    secrets = left.secrets;
    const changed = left.staged || tryGit(worktree, ["rev-parse", "HEAD"]) !== headBefore;
    judged.settle();
    const head = tryGit(worktree, ["rev-parse", "HEAD"])!;
    const v = runVerify(db, worktree, { start: { commit: start, label: `the start of ${branch}` }, env: c.env as NodeJS.ProcessEnv });
    verify = { commands: v.commands.length };
    const verdict = judged.judge({ n, agentOk: true, changed, files: changedBetween(worktree, start, head) ?? [], verify: v, start, commit: left.note ? null : head });
    if (!verdict.again) return conclude(c, s, { j: judged.j, landed: judged.landed(), ok: true, says, why: left.note, commandsRun: verify.commands });
    message = `changehop ${aboutOf(c, s)}, try ${n + 1} of ${job.tries}.\n\n${redactSecrets(verdict.again, readEnvValues([worktree, job.worktree])).text}`.slice(0, SESSION_BRIEF_MAX);
  }
}

/** A step whose work the person allowed: no agent, only the check, on the job's branch as it is now. */
async function allowedStep(c: Context, s: JobStep): Promise<void> {
  const { db, job } = c;
  const no = (why: string) => end(c, s, { status: "question", allowedAt: null, why: `${(s.why ?? "").replace(/ ?You allowed it, but[\s\S]*$/, "")} You allowed it, but ${why} So it is not on the job's branch.`.trim() });
  const result = inTemporaryFolder(c.root, s.commitHash!, job.worktree, (place) => {
    const judged = stepJudge(c, s, place, () => [], null, true);
    judged.settle();
    const commit = tryGit(place, ["rev-parse", "HEAD"])!;
    const start = tryGit(place, ["merge-base", headOf(c), commit]) ?? job.baseCommit;
    if (tryGit(place, ["diff", "--name-only", "--diff-filter=U"])) return { why: "it changed the same lines as another step.", landed: null, look: [] };
    const verify = runVerify(db, place, { start: { commit: start, label: "the job's branch" }, env: c.env as NodeJS.ProcessEnv });
    // The last try: nobody is there to repair it.
    const v = judged.judge({ n: Math.max(job.tries, 1), agentOk: true, changed: true, files: changedBetween(place, start, commit) ?? [], verify, start, commit });
    return { why: judged.landed() ? null : `${v.failed ?? "its work could not be put there"}.`, landed: judged.landed(), look: verify.commands.length ? [] : ["No command of yours checked it: you have set none."] };
  });
  if (!result) return no("git could not make a folder to check it in.");
  if (!result.landed) return no(result.why!);
  end(c, s, { status: "done", why: null, commitHash: result.landed, look: [`You allowed this: ${(s.why ?? "its work").replace(/\s+/g, " ")}`, ...result.look] });
}

/** Waits for a session to take its turn and to end it. Returns "ended", "stopped", or why not. */
async function turnEnded(c: Context, s: JobStep, turn: number, folder: () => JobFolder): Promise<string> {
  const { db, job } = c;
  const name = nameOf(c, s.agentId);
  let told = false;
  let cut = null as { why: string; at: number } | null;
  // Time it had for this turn: awake, and not cut short.
  let used = 0;
  let taken: string | null = null;
  let last = Date.now() - c.clock.slept();
  try {
    for (;;) {
      if (!isRunning(db, job.seq)) return "stopped";
      const t = readTurn(db, turn);
      if (t.endedAt) return "ended";
      const awake = Date.now() - c.clock.slept();
      if (t.takenAt !== taken) used = 0;
      else if (t.takenAt && !t.cut) used += Math.max(0, awake - last);
      taken = t.takenAt;
      last = awake;
      if (t.cut !== (cut?.why ?? null)) {
        cut = t.cut === null ? null : { why: t.cut, at: Date.now() };
        setJobStep(db, job.seq, s.n, { waitsWhy: t.cut && (t.limit ? `${name} has reached its usage limit (${t.cut})` : `${name} was cut short (${t.cut})`), waitsUntil: null });
        if (t.cut && t.limit) {
          c.limited.add(s.n);
          tell(c, `job ${job.seq} waits`, `${name} has reached its usage limit: ${t.cut}. It goes on by itself after the reset if you leave its window open. Otherwise type "go on" there.`);
        } else {
          c.limited.delete(s.n);
          if (t.cut) tell(c, `job ${job.seq} needs you`, `${name} was cut short: ${t.cut}. Type "go on" in its window.`, "needs");
        }
      }
      // An agent waits at most a day for its limit; a session cannot be asked how long it lasts.
      if (cut && t.limit && leaveFor(c, cut.at, Date.now(), `${name} has reached its usage limit (${cut.why}).`)) return "stopped";
      if (t.takenAt && !(cut && t.limit)) {
        if (timeLeft(c) < 0) return `${sentence(timeOver(c))}.`;
        if (used > DEFAULT_RUN_TIMEOUT_SEC * 1000) return `${name} did not finish in ${DEFAULT_RUN_TIMEOUT_SEC / 60} minutes.`;
      } else if (!t.takenAt) {
        if (timeLeft(c) < 0) {
          withdrawTurn(db, turn);
          return `${name}'s session was not open in the job's folder until the time was over.`;
        }
        const f = folder();
        // A new session needs a moment; one that was there and is gone is told at once.
        const patience = f.joinedAt ? 10_000 : SESSION_GRACE_MS;
        const since = f.joinedAt ? Date.parse((db.prepare("SELECT at FROM job_turns WHERE seq = ?").get(turn) as { at: string }).at) : Date.parse(job.createdAt);
        if (!told && Date.now() - since > patience && !sessionWaits(db, f)) {
          told = true;
          tell(c, `job ${job.seq} needs you`, `It is ${name}'s turn, and its session is not open. \`changehop job\` shows how to open it.`, "needs");
        }
      }
      await pause(TICK_MS);
    }
  } finally {
    c.limited.delete(s.n);
  }
}

// ---------------------------------------------------------------- what an agent is told

function jobBrief(c: Context, s: JobStep, worktree: string, max: number): string {
  const { db, job, root } = c;
  const steps = jobSteps(db, job.seq);
  const commands = listCommands(db);
  const before = steps.filter((x) => x.status === "done" && x.files.length);
  const off = ALLOWABLE.filter((k) => !job.allow.includes(k)).map((k) => OFF[k]);
  const last = !steps.some((x) => x.n !== s.n && (x.status === "waiting" || x.status === "running"));
  const contract = last ? runCheck(db, worktree, { lanes: lanesOf(c) }).problems.filter((p) => !job.before!.contract.includes(contractKey(p))) : [];
  const head = [
    `changehop ${aboutOf(c, s)} of ${steps.length}. The person gave this job to several coding agents, said yes to it once, and is not there to answer.`,
    "",
    "The whole job",
    job.task,
    "",
    "The steps",
    ...steps.map((x) => `${x.n}. ${x.n === s.n ? "You" : nameOf(c, x.agentId)}: ${x.task}${x.n === s.n ? "" : x.status === "done" ? " (done)" : x.status === "running" ? " (at the same time as you, in another folder)" : " (not done)"}`),
    "",
    "Your step",
    s.task,
    "",
    "How to work",
    `- Work only in this folder, ${worktree}. It has the work of the steps that are done. Do only your step. Do not commit, merge, push or switch branches: changehop commits your work when you end your turn.`,
    ...(s.folders.length ? [`- Change files only in ${andList(s.folders.map((f) => `${f}/`))}.`] : []),
    ...(off.length ? [`- The person did not allow: ${off.join(", ")}. Do nothing of that. changehop reads your changes and does not take such work.`] : []),
    '- When only the person can decide something, or something not allowed is needed, do not guess: do the rest, and end your answer with a line "QUESTION: ..." for each.',
    ...(commands.length ? [`- When you end your turn changehop runs: ${commands.map((x) => `${commandLabel(x)} (${x.command})`).join(", ")}. If something fails you get it back.`, "- Do not change, skip or remove tests that are there, or what these commands run: changehop checks your work with the old ones too. New tests are fine."] : []),
    "- You need no changehop tools for this. End with one or two sentences about what you changed.",
    ...(before.length ? ["", "What the steps before did", ...before.map((x) => `${x.n}. ${nameOf(c, x.agentId)}: ${(x.says ?? "").replace(/\s+/g, " ").slice(0, 600)} (${x.files.slice(0, 12).join(", ")}${x.files.length > 12 ? ", ..." : ""})`)] : []),
    ...(contract.length ? ["", "These calls do not fit the backend. You do the last step, so repair them too:", ...contract.map((p) => `- ${p.file}:${p.line} ${p.message}`)] : []),
    ...(job.before!.failed.length ? ["", last ? "This failed before the job. You do the last step, so it must pass when you are done:" : "This failed before the job. It need not pass before the last step:", failureText(job.before!.failed, [], 800)] : []),
  ].join("\n");
  const project = projectBrief({ db, root, worktree, agentId: s.agentId, task: `${s.task} ${job.task}`.slice(0, 1000), elsewhere: true }, { ...projectMap(worktree), uncommitted: [], setupFiles: 0 });
  const text = redactSecrets(`${head}\n\n${project}`, readEnvValues([worktree, job.worktree])).text;
  return text.length > max ? `${text.slice(0, max - 60).trimEnd()}\n... (cut here: read the code for the rest)` : text;
}

// ---------------------------------------------------------------- the end

/** False when a step can go on after all: the person allowed its work meanwhile. */
function finish(c: Context): boolean {
  const { db, job, root } = c;
  const steps = jobSteps(db, job.seq);
  const head = headOf(c);
  const done = steps.filter((s) => s.status === "done").length;
  // Once more on the finished branch: a step may have been excused from something nobody repaired later.
  const final: JobFinal | null =
    head === job.baseCommit
      ? null
      : inTemporaryFolder(root, head, job.worktree, (place) => {
          const commands = runCommands(place, listCommands(db), c.env as NodeJS.ProcessEnv);
          const check = runCheck(db, place, { lanes: lanesOf(c) });
          return { commands, contract: check.problems.filter((p) => !job.before!.contract.includes(contractKey(p))), notAllChecked: check.notChecked.length > 0 && (check.calls > 0 || check.notChecked.some((x) => x.file)) };
        });
  const right = final !== null && !failures(final.commands).length && !final.contract.length;
  const all = done === steps.length && (right || final === null);
  if (jobSteps(db, job.seq).some((s) => s.status === "waiting")) return false;
  tidy(c, steps);
  if (!endJob(db, job.seq, all ? "done" : "incomplete", null, final)) return true;
  const asks = jobSteps(db, job.seq).reduce((n, s) => n + s.questions.length + (s.status === "question" && !s.questions.length ? 1 : 0), 0);
  tell(c, all ? `job ${job.seq} is finished` : `job ${job.seq} ended, not everything is done`, `${done} of ${steps.length} steps are on the branch ${job.branch}.${asks ? ` ${asks === 1 ? "One question waits" : `${asks} questions wait`} for you.` : ""} \`changehop job\` shows everything.`, asks ? "needs" : "ended");
  return true;
}

/** Remove what is on the job's branch anyway: the folders and branches of steps that got there. */
function tidy(c: Context, steps: JobStep[]): void {
  const { db, job, root } = c;
  for (const f of jobFolders(db, job.seq)) if (steps.filter((s) => s.agentId === f.agentId).at(-1)?.status === "done") tryGit(f.worktree, ["switch", "--detach", job.branch]);
  for (const s of steps.filter((x) => x.status === "done" && x.branch)) {
    const run = (db.prepare("SELECT run_seq AS seq FROM job_steps WHERE job_seq = ? AND n = ?").get(job.seq, s.n) as { seq: number | null }).seq;
    if (tryGit(root, ["merge-base", "--is-ancestor", s.branch!, job.branch]) === null) continue;
    if (run !== null) cleanRun(db, root, loadRun(db, run)!);
    else tryGit(root, ["branch", "-D", s.branch!]);
  }
}

export interface Leftovers {
  folders: string[];
  branches: string[];
}

/** What `changehop job clean` would remove. The job's own branch stays. */
export function leftovers(db: Db, root: string, job: Job): Leftovers {
  const steps = jobSteps(db, job.seq);
  const all = new Set((tryGit(root, ["worktree", "list", "--porcelain"]) ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)));
  return {
    folders: [...new Set([...jobFolders(db, job.seq).map((f) => f.worktree), ...steps.flatMap((s) => s.worktree ?? [])])].filter((f) => all.has(f)),
    branches: steps.flatMap((s) => s.branch ?? []).filter((b) => branchTaken(root, b)),
  };
}

export function cleanJob(db: Db, root: string, job: Job): void {
  const left = leftovers(db, root, job);
  for (const f of left.folders) tryGit(root, ["worktree", "remove", "--force", f]);
  for (const b of left.branches) tryGit(root, ["branch", "-D", b]);
  db.prepare("UPDATE agent_runs SET cleaned_at = ? WHERE cleaned_at IS NULL AND seq IN (SELECT run_seq FROM job_steps WHERE job_seq = ?)").run(now(), job.seq);
}

function tell(c: Context, title: string, text: string, phone?: AlertKind): void {
  if (phone) alertPhone(c.db, phone);
  try {
    sendNotification(c.db, `changehop: ${title}`, text, c.env);
  } catch {
    // `changehop job` has it either way.
  }
}
