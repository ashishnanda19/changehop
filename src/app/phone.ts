/**
 * What the phone sees and may do (SPEC.md, Phase 26), as plain data from the
 * functions the command line uses. The phone comes through the same session
 * as the Mac app and the browser (serve.ts), with a list of its own: what is
 * not named in PHONE_CALLS and PHONE_ACTIONS stays on the computer.
 */
import { existsSync } from "node:fs";
import { ADAPTERS } from "../adapters/index.js";
import { howItRuns } from "../cli/next.js";
import { startInBackground } from "../core/background.js";
import { BridgeError } from "../core/errors.js";
import { adapterOf, openSession } from "../core/jobrun.js";
import { allowedText, allowStep, canAllow, jobFolders, jobSteps, loadJob, resumeJob, sessionWaits, startJob, type Job } from "../core/jobs.js";
import { codeNow, planStep } from "../core/next.js";
import { commandLabel, resultText } from "../core/projectcmds.js";
import { inShort, listReceipts, receiptNow } from "../core/receipt.js";
import { hashOf } from "../core/review.js";
import { acceptTerms, listRuns, rememberProgram, runAbout } from "../core/runs.js";
import { openStep, sayYes, workingHere, type Step } from "../core/steps.js";
import { runProblem } from "../core/status.js";
import * as model from "../dashboard/model.js";
import type { Prepared } from "./actions.js";
import { JOB_ACTIONS, JOB_READS } from "./newjob.js";
import type { Params, Read, Scope } from "./reads.js";

/** The calls of serve.ts and reads.ts the phone may make, once it is unlocked. */
export const PHONE_CALLS: ReadonlySet<string> = new Set(["projects", "changes", "change", "code", "stop", "job.continue", "phone.home", "phone.next", "phone.job"]);
/** What the phone may do, each time with its owner's face, finger or passcode. */
export const PHONE_ACTIONS: ReadonlySet<string> = new Set(["unlock", "approve", "reject", "next.start", "job.allow"]);

const nameIn = (s: Scope) => model.names(s.db);
const here = (s: Scope) => s.worktrees.filter((w) => existsSync(w));

/** The next step that is ready in any folder of this project, and nobody works on yet. */
function readyStep(s: Scope): Step | null {
  const busy = new Set(listRuns(s.db, 50).filter((r) => r.status === "running").map((r) => r.stepSeq));
  return here(s).map((w) => openStep(s.db, w)).find((x): x is Step => x?.status === "ready" && !busy.has(x.seq)) ?? null;
}

/** What a yes to this step is about: the step, the work it goes on from, and the code as it is now. */
const stepSeen = (step: Step) => hashOf([step.seq, step.to, step.task, step.receiptSeq, codeNow(step.worktree)]);

const planOf = (s: Scope, step: Step) => planStep(s.db, step, { root: s.root, worktree: step.worktree, env: s.env, adapter: ADAPTERS.find((a) => a.id === step.to)! });
const NO_STEP = new BridgeError("No next step is ready here.", "It may have been started already, or the agent before it went on.");

function nextView(s: Scope) {
  const step = readyStep(s);
  if (!step) throw NO_STEP;
  const seen = stepSeen(step);
  const plan = planOf(s, step);
  const { data, receipt } = plan;
  return {
    seq: step.seq,
    seen,
    to: { id: step.to, name: plan.adapter.displayName },
    from: { id: receipt.agentId, name: receipt.agentName },
    at: receipt.createdAt,
    asked: data.asked.map((q) => q.text),
    says: data.says.length ? data.says.map((x) => x.did) : data.message ? [data.message] : [],
    look: data.look,
    proven: data.proven,
    task: step.task ?? `What ${receipt.agentName}'s work needs on its side.`,
    how: howItRuns(plan, workingHere(s.db, step.worktree)),
  };
}

const TITLE: Record<Job["status"], string> = { running: "is running", paused: "is paused", done: "is finished", incomplete: "ended, and not everything is done", stopped: "was stopped" };

function jobRow(s: Scope, job: Job) {
  const steps = jobSteps(s.db, job.seq);
  return {
    seq: job.seq,
    status: job.status,
    title: `Job ${job.seq} ${TITLE[job.status]}`,
    task: job.task,
    at: job.finishedAt ?? job.createdAt,
    done: steps.filter((x) => x.status === "done").length,
    steps: steps.length,
    /** Steps that wait for the person's permission. */
    asks: job.status === "stopped" ? 0 : steps.filter(canAllow).length,
  };
}

/** What "Allow" on the phone is about. */
const allowSeen = (job: Job, n: number) => {
  const x = (step: ReturnType<typeof jobSteps>[number] | undefined) => step && [step.n, step.status, step.commitHash, step.why, step.files];
  return (steps: ReturnType<typeof jobSteps>) => hashOf([job.seq, x(steps.find((s) => s.n === n))]);
};

function phoneJob(s: Scope) {
  const job = loadJob(s.db);
  if (!job) throw new BridgeError("There is no job in this project.", "Start one on the computer with `changehop job`.");
  return jobView(s, job);
}

/** The latest job for the Mac app's Home. */
function macJob(s: Scope) {
  const job = loadJob(s.db);
  return { job: job ? { ...jobView(s, job, true), windows: windowsToOpen(s, job) } : null };
}

/** Agents whose own session the job still needs and does not have, with the line that opens it. */
function windowsToOpen(s: Scope, job: Job) {
  if (job.status !== "running" && job.status !== "paused") return [];
  const steps = jobSteps(s.db, job.seq);
  return jobFolders(s.db, job.seq)
    .filter((f) => steps.some((x) => x.agentId === f.agentId && (x.status === "waiting" || (x.status === "running" && !hasItsTurn(s, job, x.n)))) && !steps.some((x) => x.agentId === f.agentId && x.status === "running" && hasItsTurn(s, job, x.n)) && !sessionWaits(s.db, f))
    .map((f) => ({ agent: { id: f.agentId, name: nameIn(s)(f.agentId) }, command: openSession(f) }));
}

/** The agent's session has taken what this step gave it, and works. */
const hasItsTurn = (s: Scope, job: Job, n: number) => s.db.prepare("SELECT 1 FROM job_turns WHERE job_seq = ? AND n = ? AND taken_at IS NULL").get(job.seq, n) === undefined;

/** `here`: the person sits at this computer, where a closed window has a line of its own (windowsToOpen). */
function jobView(s: Scope, job: Job, here = false) {
  const names = nameIn(s);
  const steps = jobSteps(s.db, job.seq);
  const f = job.final;
  const folders = jobFolders(s.db, job.seq);
  return {
    ...jobRow(s, job),
    why: job.why,
    branch: job.branch,
    startedAt: job.createdAt,
    finishedAt: job.finishedAt,
    list: steps.map((x) => {
      const folder = job.status === "running" && x.status === "running" ? folders.find((w) => w.agentId === x.agentId) : undefined;
      const closed = !here && folder && !hasItsTurn(s, job, x.n) && !sessionWaits(s.db, folder);
      const name = adapterOf(x.agentId).displayName;
      return {
        n: x.n,
        agent: { id: x.agentId, name: names(x.agentId) },
        task: x.task,
        status: x.status,
        tries: x.tries,
        says: x.says,
        files: x.files,
        questions: x.questions,
        notes: [
          ...(x.why ? [x.why] : []),
          ...(x.status === "running" && x.waitsWhy ? [`${x.waitsWhy}.`] : []),
          ...(closed ? [`It waits for ${name}'s window on your computer, which is not open. \`changehop job\` there shows how to open it.`] : []),
          ...x.look,
        ],
        ...(here ? { see: canAllow(x) ? `git diff ${job.branch}...${x.branch}` : null } : {}),
        allow: job.status !== "stopped" && canAllow(x) ? allowSeen(job, x.n)(steps) : null,
      };
    }),
    checked: f
      ? {
          commands: f.commands.map((r) => ({ text: resultText(r), ok: r.couldNotRun ? null : r.ok })),
          contract: f.contract.map((p) => `${p.file}:${p.line} ${p.message}`),
          notAll: f.notAllChecked,
        }
      : null,
  };
}

/** Everything of one project that is worth a look away from the computer. */
function home(s: Scope) {
  const names = nameIn(s);
  const step = readyStep(s);
  const job = loadJob(s.db);
  const running = listRuns(s.db, 50).filter((r) => r.status === "running");
  // The receipts of a job's folders belong to the job.
  const receipts = listReceipts(s.db, undefined, 20).filter((r) => here(s).includes(r.worktree)).slice(0, 3);
  return {
    next: step ? { seq: step.seq, to: { id: step.to, name: names(step.to) }, task: step.task } : null,
    job: job ? jobRow(s, job) : null,
    runs: running.filter((r) => !/^job /.test(runAbout(r))).map((r) => ({ id: r.id, agent: { id: r.agentId, name: names(r.agentId) }, about: runAbout(r) })),
    ended: listRuns(s.db, 5).filter((r) => r.status !== "running" && r.stepSeq !== null && !/^job /.test(runAbout(r))).slice(0, 1).map((r) => ({ id: r.id, agent: { id: r.agentId, name: names(r.agentId) }, at: r.finishedAt, branch: r.branch, problem: runProblem(r), says: r.summary })),
    receipts: receipts.map((r) => {
      const d = receiptNow(s.db, r);
      return { seq: r.seq, agent: { id: r.agentId, name: r.agentName }, at: r.createdAt, running: r.status === "waiting" || r.status === "running", asked: d.asked.map((q) => q.text), message: d.says.length ? d.says.map((x) => x.did).join(" ") : d.message, short: inShort(d), look: d.look, proven: d.proven, notProven: d.notProven, commands: d.commands.map((c) => ({ text: commandLabel(c), ok: c.couldNotRun ? null : c.ok })) };
    }),
  };
}

export const PHONE_READS: Readonly<Record<string, Read>> = {
  "phone.home": { locked: false, run: home },
  "phone.next": { locked: false, run: nextView },
  "phone.job": { locked: false, run: phoneJob },
};

const CHANGED = "Look at it again, then decide. Nothing was done.";

function startNext(s: Scope, p: Params): Prepared {
  const step = readyStep(s);
  if (!step || step.seq !== p.seq) throw NO_STEP;
  const name = nameIn(s)(step.to);
  const seen = String(p.seen ?? "");
  return {
    params: { seq: step.seq, to: step.to, task: step.task },
    seen,
    say: `Start ${name} on the next step.`,
    check: () => {
      const now = readyStep(s);
      if (now?.seq !== step.seq) throw NO_STEP;
      if (stepSeen(now) !== seen) throw new BridgeError("The code or the step changed after you looked at it.", CHANGED);
    },
    run: () => {
      const plan = planOf(s, step);
      acceptTerms(s.db, step.to);
      rememberProgram(s.db, step.to, plan.program);
      sayYes(s.db, step.seq, plan.start());
      if (!process.env.CHANGEHOP_NO_BACKGROUND) startInBackground({ args: ["next-run", String(step.seq)], cwd: s.root, root: s.root, env: s.env, log: "next.log" });
      return { text: `${name} is starting. You get an alert when it is finished.` };
    },
  };
}

function allow(s: Scope, p: Params): Prepared {
  const job = loadJob(s.db);
  const n = Number(p.step);
  if (!job || job.seq !== p.job) throw new BridgeError("There is a newer job now.", CHANGED);
  const now = allowSeen(job, n);
  const seen = String(p.seen ?? "");
  return {
    params: { job: job.seq, step: n },
    seen,
    say: `Allow the work of step ${n}. changehop checks it once more, and only then puts it on the job's branch.`,
    check: () => {
      if (now(jobSteps(s.db, job.seq)) !== seen) throw new BridgeError(`Step ${n} changed after you looked at it.`, CHANGED);
    },
    run: () => {
      if (allowStep(s.db, job, n) && !process.env.CHANGEHOP_NO_BACKGROUND) startJob(s.root, job.seq, s.env);
      return { text: allowedText(job, "a page") };
    },
  };
}

export const PHONE_ONLY_ACTIONS: Readonly<Record<string, (s: Scope, p: Params) => Prepared>> = { "next.start": startNext, "job.allow": allow };
/** What only the Mac app has besides the common reads and actions (SPEC.md, "The Mac app, simpler and like the website"). */
export const MAC_READS: Readonly<Record<string, Read>> = { job: { locked: false, run: macJob }, ...JOB_READS };
export const MAC_ACTIONS: Readonly<Record<string, (s: Scope, p: Params) => Prepared>> = { "job.allow": allow, ...JOB_ACTIONS };

/** Let a paused job go on: as on the command line, that needs no new yes. */
export function continueJob(s: Scope): { text: string } {
  const job = loadJob(s.db);
  if (job?.status !== "paused" || !resumeJob(s.db, job.seq)) throw new BridgeError("No job is paused here.", "It may be going on already.");
  if (!process.env.CHANGEHOP_NO_BACKGROUND) startJob(s.root, job.seq, s.env);
  return { text: `Job ${job.seq} goes on where it was.` };
}
