/**
 * A job before it starts: who can take part, what a plan may say, and what
 * the person reads before their one yes. The command line (src/cli/job.ts)
 * and the Mac app (src/app/newjob.ts) use the same.
 */
import { basename } from "node:path";
import { listAgents, type AgentRecord } from "./agents.js";
import { ALLOWABLE, OFF } from "./bounds.js";
import type { Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { adapterOf, type JobPlan, type PlannedStep } from "./jobrun.js";
import { commandLabel, listCommands } from "./projectcmds.js";
import { acceptTerms, DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, rememberProgram, runnerReady, termsAccepted } from "./runs.js";
import { andList } from "./words.js";

export const JOB_STEPS_MAX = 12;
export const JOB_TRIES_MAX = 10;
const TASK_MAX = 4000;

/** Agents of this project that can take part in a job. */
export const ableAgents = (db: Db): AgentRecord[] => listAgents(db).filter((a) => adapterOf(a.id)?.wake || adapterOf(a.id)?.runner);

export function foldersOf(names: string[]): string[] {
  return names.map((f) => {
    const folder = f.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!folder || folder.startsWith("/") || folder.split("/").includes("..")) throw new BridgeError(`"${f}" is not a folder of this project.`, "Give folders as they are written from the top of the project, such as web or src/api.");
    return folder;
  });
}

export function checkTask(text: string): string {
  const task = text.trim();
  if (!task || task.length > TASK_MAX) throw new BridgeError(`The task needs 1 to ${TASK_MAX} characters.`, "Put details in a file of the project and name it in the task.");
  return task;
}

export function checkCount(steps: PlannedStep[]): void {
  if (steps.length > JOB_STEPS_MAX) throw new BridgeError(`A job has at most ${JOB_STEPS_MAX} steps.`, "Give the rest as a second job.");
}

/** The program of each agent changehop starts itself. Throws when one cannot be started. */
export function programsFor(db: Db, steps: PlannedStep[], env: NodeJS.ProcessEnv): Map<string, string> {
  const programs = new Map<string, string>();
  for (const id of new Set(steps.map((x) => x.agentId))) {
    if (adapterOf(id).wake) continue;
    const ready = runnerReady(adapterOf(id), env, db);
    if (!ready.ok) throw new BridgeError(ready.why, ready.fix);
    programs.set(id, ready.program);
  }
  return programs;
}

/** The person's yes covers these. */
export function acceptPrograms(db: Db, programs: Map<string, string>): void {
  for (const [id, program] of programs) {
    acceptTerms(db, id);
    rememberProgram(db, id, program);
  }
}

export interface PlanShown {
  steps: Array<{ n: number; id: string; name: string; when: string; where: string | null; task: string }>;
  how: string[];
  /** What runs after each try, or null: then nothing shows whether the work runs. */
  checks: string | null;
  limits: string[];
  uses: Array<{ id: string; name: string; text: string; more: string[] }>;
}

const when = (s: PlannedStep) => (s.after.length ? `after step${s.after.length > 1 ? "s" : ""} ${andList(s.after.map(String))}` : "starts at once");

/** Everything a yes to the job covers. `app`: the person reads it in the Mac app and not in their terminal. */
export function showPlan(db: Db, plan: JobPlan, app = false): PlanShown {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const commands = listCommands(db);
  return {
    steps: plan.steps.map((x, i) => ({ n: i + 1, id: x.agentId, name: names.get(x.agentId)!, when: when(x), where: x.folders.length ? `only in ${andList(x.folders.map((f) => `${f}/`))}` : null, task: x.task })),
    how: [
      `On a branch of its own, from the code as it is in ${app ? basename(plan.worktree) : "this folder"} now, uncommitted work included. Your folder and branches stay as they are.`,
      "What an agent did goes to the next agent without asking you again. That is what your yes is for.",
      "Nothing is merged or pushed.",
      ...(process.platform === "darwin" ? ["This Mac stays awake until the job ends. Closing the lid still puts it to sleep, unless it has power and an external screen."] : []),
      `If the computer sleeps, or an agent reaches its usage limit, the job pauses and goes on where it was. After a restart you let it go on with ${app ? "Continue" : "`changehop job continue`"}.`,
    ],
    checks: commands.length ? `After each try changehop runs ${andList(commands.map((c) => `${commandLabel(c)} (${c.command})`))}. If something fails, the agent gets it back.` : null,
    limits: [
      `The whole job: at most ${plan.minutes} minutes. Each step: at most ${plan.tries === 1 ? "1 try" : `${plan.tries} tries`}, ${DEFAULT_RUN_TIMEOUT_SEC / 60} minutes each.`,
      `At most ${plan.perHour} starts in an hour, all agents together.`,
      ...(plan.allow.length ? [`You allow for this job: ${plan.allow.map((k) => OFF[k]).join(", ")}.`] : []),
      ...(plan.allow.length < ALLOWABLE.length ? [`Off for this job: ${ALLOWABLE.filter((k) => !plan.allow.includes(k)).map((k) => OFF[k]).join(", ")}. A step that needs it does the rest and leaves you a question.`] : []),
    ],
    uses: [...new Set(plan.steps.map((x) => x.agentId))].map((id) => {
      const a = adapterOf(id);
      const most = plan.steps.filter((x) => x.agentId === id).length * plan.tries;
      if (a.wake) return { id, name: a.displayName, text: `your own session, which you open once in the job's folder. It uses your plan like messages you type, at most ${most} of them.`, more: [] };
      const r = a.runner!;
      return { id, name: a.displayName, text: `changehop starts it, at most ${most} times. ${r.costNote({ budgetUsd: DEFAULT_RUN_BUDGET_USD })}`, more: [r.powersNote, ...(termsAccepted(db, id) ? [] : [r.termsNote]), ...(r.untested ? [`Untested: changehop has not started a real ${a.displayName} yet.`] : [])] };
    }),
  };
}
