/**
 * A whole job from the Mac app (SPEC.md, "A whole job from the app"): what
 * the form needs, the plan the person reads, and the start they sign. What a
 * plan may say and what it shows comes from core/jobplan.ts, as on the
 * command line.
 */
import { ALLOWABLE, OFF, type Allowed } from "../core/bounds.js";
import { BridgeError } from "../core/errors.js";
import { tryGit } from "../core/git.js";
import { acceptPrograms, ableAgents, checkCount, checkTask, foldersOf, JOB_STEPS_MAX, JOB_TRIES_MAX, programsFor, showPlan } from "../core/jobplan.js";
import { adapterOf, createJob, refuseSecondJob, type JobPlan, type PlannedStep } from "../core/jobrun.js";
import { JOB_MINUTES, JOB_MINUTES_MAX, JOB_STARTS_PER_HOUR, startJob } from "../core/jobs.js";
import { hashOf } from "../core/review.js";
import { runnerReady } from "../core/runs.js";
import { DEFAULT_TRIES } from "../core/tries.js";
import type { Prepared } from "./actions.js";
import type { Params, Read, Scope } from "./reads.js";

function form(s: Scope) {
  return {
    agents: ableAgents(s.db).map((a) => {
      const ready = adapterOf(a.id).wake ? null : runnerReady(adapterOf(a.id), s.env, s.db);
      return { id: a.id, name: a.displayName, why: ready && !ready.ok ? ready.short : null };
    }),
    folders: (tryGit(s.root, ["-c", "core.quotePath=false", "ls-tree", "-d", "--name-only", "HEAD"]) ?? "").split("\n").filter((f) => f && !f.startsWith(".")),
    minutes: JOB_MINUTES,
    tries: DEFAULT_TRIES,
    maxSteps: JOB_STEPS_MAX,
    allowable: ALLOWABLE.map((id) => ({ id, text: OFF[id] })),
  };
}

function whole(p: Params, key: string, name: string, max: number): number {
  const n = p[key];
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max) throw new BridgeError(`${name} takes a whole number from 1 to ${max}.`, "Choose another one.");
  return n;
}
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function read(s: Scope, p: Params): JobPlan {
  refuseSecondJob(s.db);
  const task = checkTask(typeof p.task === "string" ? p.task : "");
  const ids = new Set(ableAgents(s.db).map((a) => a.id));
  const steps = (Array.isArray(p.steps) ? p.steps : []).map((raw: unknown, i): PlannedStep => {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (typeof x.agent !== "string" || !ids.has(x.agent)) throw new BridgeError(`The agent of step ${i + 1} cannot do a step here.`, "Choose another agent.");
    const text = typeof x.task === "string" ? x.task.trim() : "";
    if (!text) throw new BridgeError(`Step ${i + 1} has no text.`, "Say what should be done in it, or remove it.");
    const after = Array.isArray(x.after) ? x.after : [];
    const wrong = after.find((n) => !Number.isInteger(n) || n < 1 || n > i);
    if (wrong !== undefined) throw new BridgeError(`Step ${i + 1} cannot come after step ${String(wrong).slice(0, 9)}.`, "Choose a step before it.");
    return { agentId: x.agent, task: checkTask(text), folders: foldersOf(texts(x.folders)), after: [...new Set(after as number[])] };
  });
  if (!steps.length) throw new BridgeError("A job needs at least one step.", "Say who should do what.");
  checkCount(steps);
  const allow = texts(p.allow);
  const unknown = allow.find((k) => !(ALLOWABLE as string[]).includes(k));
  if (unknown !== undefined) throw new BridgeError(`changehop does not know "${unknown.slice(0, 40)}" as something a job may do.`, "Update changehop to the newest version.");
  return { root: s.root, worktree: s.root, task, steps, minutes: whole(p, "minutes", "The time in minutes", JOB_MINUTES_MAX), tries: whole(p, "tries", "The number of tries", JOB_TRIES_MAX), perHour: JOB_STARTS_PER_HOUR, allow: allow as Allowed[] };
}

/** What the yes is about: every value of the plan and every sentence the person read. */
const seenOf = (s: Scope, plan: JobPlan) => hashOf([plan, showPlan(s.db, plan, true)]);

function planned(s: Scope, p: Params) {
  const plan = read(s, p);
  // Here and not only at the start, so that nobody signs a job that cannot begin.
  programsFor(s.db, plan.steps, s.env);
  const shown = showPlan(s.db, plan, true);
  return { ...shown, steps: shown.steps.map(({ id, name, ...x }) => ({ ...x, agent: { id, name } })), task: plan.task, seen: seenOf(s, plan) };
}

function start(s: Scope, p: Params): Prepared {
  const plan = read(s, p);
  const seen = String(p.seen ?? "");
  const { task, steps, minutes, tries, allow } = plan;
  return {
    params: { task, steps, minutes, tries, allow, agents: [...new Set(steps.map((x) => x.agentId))] },
    seen,
    say: "One yes for the whole job: the agents hand their work on without asking you again. Nothing is merged or pushed.",
    check: () => {
      if (seenOf(s, read(s, p)) !== seen) throw new BridgeError("The plan changed after you looked at it.", "Look at it again, then start it. Nothing was started.");
    },
    run: () => {
      const programs = programsFor(s.db, steps, s.env);
      acceptPrograms(s.db, programs);
      const made = createJob(s.db, plan, s.env);
      if (!process.env.CHANGEHOP_NO_BACKGROUND) startJob(s.root, made.seq, s.env);
      return { text: `Job ${made.seq} has begun. You get a notification when it is done or needs you.` };
    },
  };
}

export const JOB_READS: Readonly<Record<string, Read>> = { "job.form": { locked: false, run: form }, "job.plan": { locked: false, run: planned } };
export const JOB_ACTIONS: Readonly<Record<string, (s: Scope, p: Params) => Prepared>> = { "job.start": start };
