import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTERS, agentIdFor, typedNameOf } from "../adapters/index.js";
import { changehopThere, fetchJob, lacksPackages, lookAt, parseAway, rememberAway, sendCode, words } from "../core/away.js";
import { listAgents } from "../core/agents.js";
import { ALLOWABLE, OFF, type Allowed } from "../core/bounds.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { adapterOf, cleanJob, createJob, leftovers, openSession, refuseSecondJob, runJob, type JobPlan, type PlannedStep } from "../core/jobrun.js";
import { allowStep, canAllow, isRunning, JOB_MINUTES, JOB_MINUTES_MAX, JOB_STARTS_PER_HOUR, jobFolders, jobSteps, loadJob, resumeJob, sessionWaits, startJob, unfinishedJob, type Job, type JobStep } from "../core/jobs.js";
import { stopAutomatic } from "../core/auto.js";
import { resolveLocation } from "../core/location.js";
import { codeNow, commitOf } from "../core/next.js";
import { commandLabel, listCommands, resultText } from "../core/projectcmds.js";
import { acceptTerms, DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, rememberProgram, runnerReady, termsAccepted } from "../core/runs.js";
import { DEFAULT_TRIES } from "../core/tries.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import { ago, andList } from "../core/words.js";
import { ensurePhone } from "../core/phoneprocess.js";
import { requirePerson, type CommandIo } from "./commands.js";
import { makeStyle, type Style } from "./format.js";

export interface JobValues {
  step?: string[] | undefined;
  minutes?: string | undefined;
  tries?: string | undefined;
  "per-hour"?: string | undefined;
  allow?: string | undefined;
  /** Another computer of the person's (core/away.ts). */
  on?: string | undefined;
}

const STEP_FORM = '--step "<agent> [in <folder>] [after <step>]: <what to do>"';
const EXAMPLE = `For example: changehop job "Customers can see their orders" --step "${ADAPTERS.find((a) => a.wake)!.id}: Build the orders API" --step "${ADAPTERS.find((a) => a.runner?.resumes)!.id} in web: Build the orders page"`;
const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);
const list = (text: string) => text.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

function whole(name: string, value: string | undefined, max: number, usual: number): number {
  if (value === undefined) return usual;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new BridgeError(`--${name} takes a whole number from 1 to ${max}.`, `Without it, it is ${usual}.`);
  return n;
}

function foldersOf(names: string[]): string[] {
  return names.map((f) => {
    const folder = f.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!folder || folder.startsWith("/") || folder.split("/").includes("..")) throw new BridgeError(`"${f}" is not a folder of this project.`, "Give folders as they are written from the top of the project, such as web or src/api.");
    return folder;
  });
}

function afterOf(names: string[], n: number): number[] {
  const steps = names.map(Number);
  const wrong = steps.find((x) => !Number.isInteger(x) || x < 0 || x >= n);
  if (wrong !== undefined) throw new BridgeError(`Step ${n} cannot come after step ${Number.isNaN(wrong) ? names[0] : wrong}: only after one before it, or 0 for at once.`, STEP_FORM);
  return [...new Set(steps.filter((x) => x > 0))];
}

/** Agents of this project that can take part in a job. */
const able = (db: Db) => listAgents(db).filter((a) => adapterOf(a.id)?.wake || adapterOf(a.id)?.runner);

export function parseStep(text: string, n: number, agents: string[]): PlannedStep {
  const m = text.match(/^\s*(\S+?)((?:\s+(?:in|after)\s+[^\s:]+(?:\s*,\s*[^\s:]+)*)*)\s*:\s*([\s\S]*\S)\s*$/);
  if (!m) throw new BridgeError(`changehop cannot read this step: "${text}".`, `Write it as ${STEP_FORM}. ${EXAMPLE}`);
  const agentId = agentIdFor(m[1]!);
  if (!agents.includes(agentId)) throw new BridgeError(`"${m[1]}" cannot do a step here.`, agents.length ? `Agents of this project that can: ${agents.map(typedNameOf).join(", ")}.` : "Set up an agent first: `changehop init`.");
  const words = { in: null as string[] | null, after: null as string[] | null };
  for (const p of m[2]!.matchAll(/\b(in|after)\s+([^\s:]+(?:\s*,\s*[^\s:]+)*)/g)) words[p[1] as "in" | "after"] = list(p[2]!);
  return { agentId, task: m[3]!, folders: foldersOf(words.in ?? []), after: words.after ? afterOf(words.after, n) : n > 1 ? [n - 1] : [] };
}

async function askSteps(io: CommandIo, db: Db): Promise<PlannedStep[]> {
  const agents = able(db);
  if (!agents.length) throw new BridgeError("No agent of this project can do a step of a job.", "Set one up with `changehop init`.");
  const cannot = new Map(agents.flatMap((a) => {
    const ready = adapterOf(a.id).wake ? null : runnerReady(adapterOf(a.id), io.env, db);
    return ready && !ready.ok ? [[a.id, ` (cannot do one now: ${ready.short})`] as const] : [];
  }));
  const out: PlannedStep[] = [];
  io.out("One step after another. Press Enter without a text when that was the last one.\n");
  for (let n = 1; ; n++) {
    const task = (await io.ask(`\nStep ${n}, what should be done? `)).trim();
    if (!task) return out;
    agents.forEach((a, i) => io.out(`  ${i + 1}. ${a.displayName}${cannot.get(a.id) ?? ""}\n`));
    const agent = agents[Number((await io.ask("Who does it? ")).trim()) - 1];
    if (!agent || cannot.has(agent.id)) throw new BridgeError(agent ? `${agent.displayName}${cannot.get(agent.id)}.` : "That is not one of the numbers.", "Start again: nothing was saved.");
    const folders = foldersOf(list(await io.ask("Only in these folders (Enter: anywhere): ")));
    const after = n === 1 ? [] : list(await io.ask(`After which steps? (Enter: after step ${n - 1}; 0: at once) `));
    out.push({ agentId: agent.id, task, folders, after: n === 1 ? [] : after.length ? afterOf(after, n) : [n - 1] });
  }
}

const when = (s: PlannedStep) => (s.after.length ? `after step${s.after.length > 1 ? "s" : ""} ${andList(s.after.map(String))}` : "starts at once");
const where = (s: { folders: string[] }) => (s.folders.length ? `, only in ${andList(s.folders.map((f) => `${f}/`))}` : "");

function formatPlan(db: Db, plan: JobPlan, s: Style): string {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const commands = listCommands(db);
  const ids = [...new Set(plan.steps.map((x) => x.agentId))];
  const lines = [s.bold(`The job: ${plan.task}`), ""];
  const part = (title: string, text: string[]) => lines.push(s.bold(title), ...text.map((t) => `  ${t}`), "");
  part("Steps", plan.steps.flatMap((x, i) => [`${i + 1}. ${names.get(x.agentId)}, ${when(x)}${where(x)}`, `   ${x.task}`]));
  part("How it goes", [
    "On a branch of its own, from the code as it is in this folder now, uncommitted work included. Your folder and branches stay as they are.",
    commands.length ? `After each try changehop runs ${andList(commands.map((c) => `${commandLabel(c)} (${c.command})`))}. If something fails, the agent gets it back.` : `${s.red("!")} You have set no commands, so nothing will show whether the work runs. \`changehop commands detect\` suggests some.`,
    "What an agent did goes to the next agent without asking you again. That is what your yes is for.",
    "Nothing is merged or pushed.",
    ...(process.platform === "darwin" ? ["This Mac stays awake until the job ends. Closing the lid still puts it to sleep, unless it has power and an external screen."] : []),
    "If the computer sleeps, or an agent reaches its usage limit, the job pauses and goes on where it was. After a restart you let it go on with `changehop job continue`.",
  ]);
  part("Limits", [
    `The whole job: at most ${plan.minutes} minutes. Each step: at most ${plan.tries === 1 ? "1 try" : `${plan.tries} tries`}, ${DEFAULT_RUN_TIMEOUT_SEC / 60} minutes each.`,
    `At most ${plan.perHour} starts in an hour, all agents together.`,
    ...(plan.allow.length ? [`You allow for this job: ${plan.allow.map((k) => OFF[k]).join(", ")}.`] : []),
    ...(plan.allow.length < ALLOWABLE.length ? [`Off for this job: ${ALLOWABLE.filter((k) => !plan.allow.includes(k)).map((k) => OFF[k]).join(", ")}. A step that needs it does the rest and leaves you a question.`] : []),
  ]);
  part("What it uses", ids.flatMap((id) => {
    const a = adapterOf(id);
    const most = plan.steps.filter((x) => x.agentId === id).length * plan.tries;
    if (a.wake) return [`${a.displayName}: your own session, which you open once in the job's folder. It uses your plan like messages you type, at most ${most} of them.`];
    const r = a.runner!;
    return [`${a.displayName}: changehop starts it, at most ${most} times. ${r.costNote({ budgetUsd: DEFAULT_RUN_BUDGET_USD })}`, `  ${r.powersNote}`, ...(termsAccepted(db, id) ? [] : [`  ${r.termsNote}`]), ...(r.untested ? [`  Untested: changehop has not started a real ${a.displayName} yet.`] : [])];
  }));
  return lines.join("\n");
}

const MARK: Record<JobStep["status"], (s: Style) => string> = {
  done: (s) => s.green("✓"), question: (s) => s.yellow("?"), failed: (s) => s.red("✗"), stopped: (s) => s.red("✗"), skipped: (s) => s.dim("–"), running: () => "…", waiting: (s) => s.dim("·"),
};
const STATE: Record<JobStep["status"], string> = { done: "done", question: "waits for you", failed: "not done", stopped: "stopped", skipped: "not started", running: "working", waiting: "waits for its turn" };
const took = (a: string, b: string) => {
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} minutes`;
};

/** The one page: what was asked, what each agent did, what was checked, what could not be, what waits for the person. */
export function formatJob(db: Db, job: Job, s: Style): string {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const steps = jobSteps(db, job.seq);
  const over = job.status !== "running" && job.status !== "paused";
  const title = { running: `Job ${job.seq} is running`, paused: `Job ${job.seq} is paused`, done: `Job ${job.seq} is finished`, incomplete: `Job ${job.seq} ended, and not everything is done`, stopped: `Job ${job.seq} was stopped` }[job.status];
  const lines = [(job.status === "done" ? s.green : over ? s.red : (x: string) => x)(s.bold(title)) + s.dim(`  ${over ? `${ago(job.finishedAt!)}, after ${took(job.createdAt, job.finishedAt!)}` : `began ${ago(job.createdAt)}`}, branch ${job.branch}`), ""];
  const part = (head: string, text: string[]) => {
    if (text.length) lines.push(s.bold(head), ...text.map((t) => `  ${t}`), "");
  };
  part("You asked", [job.task]);
  if (job.why) part(over ? "Why it stopped" : "Why it is paused", [job.why]);

  const text: string[] = [];
  for (const x of steps) {
    const tries = x.tries > 1 ? `, ${x.tries} tries` : "";
    const time = x.startedAt && x.finishedAt ? `, ${took(x.startedAt, x.finishedAt)}` : "";
    text.push(`${MARK[x.status](s)} ${x.n}. ${names.get(x.agentId) ?? x.agentId}: ${STATE[x.status]}${tries}${time}`, `     ${x.task.replace(/\s+/g, " ").slice(0, 200)}`);
    if (x.says) text.push(...x.says.split("\n").filter((l) => l.trim()).slice(0, 6).map((l) => s.dim(`     "${l.trim().slice(0, 300)}"`)));
    if (x.files.length && x.status === "done") text.push(`     Changed: ${x.files.slice(0, 8).join(", ")}${x.files.length > 8 ? ` and ${x.files.length - 8} more` : ""}`);
    if (x.why) text.push(`     ${x.why}`);
    if (x.status === "running" && x.waitsWhy) text.push(`     ${x.waitsWhy}.${x.waitsUntil ? ` It goes on by itself at ${new Date(x.waitsUntil).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}.` : ""}`);
  }
  part("Steps", text);

  if (job.status === "paused") {
    lines.push("Nothing is lost. `changehop job continue` goes on where it was, and `changehop job stop` ends it.");
    return `${lines.join("\n")}\n`;
  }
  if (!over) {
    const now = steps.find((x) => x.status === "running" && adapterOf(x.agentId).wake);
    const folder = now && jobFolders(db, job.seq).find((f) => f.agentId === now.agentId)!;
    const taken = now && db.prepare("SELECT 1 FROM job_turns WHERE job_seq = ? AND n = ? AND taken_at IS NULL").get(job.seq, now.n) === undefined;
    if (folder && !taken && !sessionWaits(db, folder)) part(`Step ${now.n} waits for its session`, [`Open ${names.get(now.agentId)} in a terminal of yours:`, openSession(folder)]);
    lines.push("`changehop job stop` ends it. This page changes as it goes on.");
    return `${lines.join("\n")}\n`;
  }

  const f = job.final;
  if (f) {
    const ran = f.commands.filter((r) => !r.couldNotRun);
    part("Checked on the finished branch", [
      ...ran.map((r) => `${r.ok ? s.green("✓") : s.red("✗")} ${resultText(r)}`),
      ...f.contract.map((p) => `${s.red("✗")} ${p.file}:${p.line} ${p.message}`),
      `${s.green("✓")} No test that was there before was removed, skipped or weakened.`,
    ]);
    part("Not checked", [
      ...f.commands.filter((r) => r.couldNotRun).map((r) => resultText(r)),
      ...(f.commands.length ? [] : ["Whether it runs: you have set no commands."]),
      ...(f.notAllChecked ? ["Whether every call of the frontend fits the backend: changehop could not read all of them."] : []),
      "That this is what you wanted. Only you can say.",
    ]);
  }
  part("Waits for you", steps.flatMap((x) => [
    ...x.questions.map((q) => `Step ${x.n} asks: ${q}`),
    ...(x.status === "question" && x.why && !x.questions.length ? [`Step ${x.n}: ${x.why}`] : []),
    ...(canAllow(x) && job.status !== "stopped" ? [`Step ${x.n}: \`changehop job allow ${x.n}\` takes its work as it is, after checking it once more.`] : []),
    ...x.look.map((l) => `Step ${x.n}: ${l}`),
    ...(["question", "failed", "stopped"].includes(x.status) && x.branch ? [`Step ${x.n}: its work so far is on the branch ${x.branch}.`] : []),
  ]));
  if (f) lines.push(`See it: git diff ${job.baseCommit.slice(0, 7)}..${job.branch}`, `To take it over: commit what is uncommitted in this folder, then \`git merge --no-edit ${job.branch}\`.`);
  lines.push(`Nothing was merged. \`changehop job clean ${job.seq}\` removes the folders of the job; the branch ${job.branch} stays.`);
  return `${lines.join("\n")}\n`;
}

/** What the person does in the window of each session a job still needs. */
function sayOpen(io: CommandIo, db: Db, seq: number, s: Style): void {
  const left = jobSteps(db, seq).filter((x) => x.status === "waiting" || x.status === "running");
  for (const f of jobFolders(db, seq)) {
    if (!left.some((x) => x.agentId === f.agentId) || sessionWaits(db, f)) continue;
    const name = adapterOf(f.agentId).displayName;
    io.out(`\n${s.bold(`${name} is needed`)}. If its window in the job's folder is closed, open it again and leave it open:\n\n  ${openSession(f)}\n\n`);
  }
}

/** `changehop job ["task" --step ... | stop | continue | clean <n> | <n>]`. */
export async function job(io: CommandIo, args: string[], values: JobValues): Promise<number> {
  const location = resolveLocation(io.cwd, io.env);
  const { root, worktree } = location;
  const db = openDatabase(location.dbPath);
  const s = makeStyle(io.color);
  try {
    if (values.on !== undefined) return await jobAway(io, db, root, worktree, args, values);
    const [first, second, ...extra] = args;
    if (extra.length || (second !== undefined && first !== "clean" && first !== "allow")) throw new BridgeError("Too many words for `changehop job`.", `Put the task in quotes. ${EXAMPLE}`);
    if (first === undefined || /^\d+$/.test(first)) {
      if (values.step) throw new BridgeError("The job has no task.", EXAMPLE);
      const found = loadJob(db, first === undefined ? undefined : Number(first));
      io.out(found ? formatJob(db, found, s) : first ? `There is no job ${first}.\n` : `No job yet. ${EXAMPLE}\nWithout --step changehop asks for each step.\n`);
      return found || !first ? 0 : 1;
    }
    if (first === "stop") {
      const going = unfinishedJob(db);
      if (!going) io.out("No job is running.\n");
      else {
        stopAutomatic(db);
        io.out(`Stopped job ${going.seq}. ${afterStop(db, going)}\n`);
      }
      return 0;
    }
    if (first === "continue") {
      const paused = unfinishedJob(db);
      if (!paused) io.out("No job is paused.\n");
      else if (paused.status !== "paused" || !resumeJob(db, paused.seq)) io.out(`Job ${paused.seq} is running already.\n`);
      else {
        if (!process.env.CHANGEHOP_NO_BACKGROUND) startJob(root, paused.seq, io.env);
        io.out(`Job ${paused.seq} goes on where it was.\n`);
        sayOpen(io, db, paused.seq, s);
      }
      return 0;
    }
    if (first === "allow") {
      const last = loadJob(db);
      const n = Number(second);
      if (!last || !Number.isInteger(n)) throw new BridgeError("Say which step: `changehop job allow <step>`.", "`changehop job` shows which one waits.");
      const step = jobSteps(db, last.seq).find((x) => x.n === n);
      if (!step) throw new BridgeError(`Job ${last.seq} has no step ${n}.`, "`changehop job` shows its steps.");
      if (!canAllow(step)) throw new BridgeError(`Step ${n} of job ${last.seq} does not wait for your permission.`, "`changehop job` shows what waits.");
      requirePerson(io, "job allow", "take work your yes to the job did not cover");
      io.out(`Step ${n}: ${step.task}\n${step.why ?? ""}\nChanged: ${step.files.join(", ")}\nSee it: git diff ${last.branch}...${step.branch}\n\nchangehop checks it once more together with the job's branch. Only if that is right does it go there, and the steps that waited for it start.\n`);
      if (!yes(await io.ask("Allow this work? [y/N] "))) return io.out("Nothing was allowed.\n"), 0;
      if (allowStep(db, last, n) && !process.env.CHANGEHOP_NO_BACKGROUND) startJob(root, last.seq, io.env);
      io.out(`Allowed. Job ${last.seq} goes on.\n`);
      sayOpen(io, db, last.seq, s);
      return 0;
    }
    if (first === "clean") {
      const n = Number(second);
      const old = Number.isInteger(n) ? loadJob(db, n) : null;
      if (!old) throw new BridgeError("Say which job: `changehop job clean <number>`.", "`changehop job` shows the latest one.");
      if (old.status === "running" || old.status === "paused") throw new BridgeError(`Job ${n} has not ended.`, "End it first: `changehop job stop`.");
      requirePerson(io, "job clean", "remove the folders of a job");
      const left = leftovers(db, root, old);
      if (!left.folders.length && !left.branches.length) return io.out("Nothing is left to remove.\n"), 0;
      io.out([`Folders: ${left.folders.join(", ") || "none"}`, `Branches of steps, some with work that is not on ${old.branch}: ${left.branches.join(", ") || "none"}`, `The branch ${old.branch} stays.`, ""].join("\n"));
      if (!yes(await io.ask("Remove them? Close agents that are open in these folders first. [y/N] "))) return io.out("Nothing was removed.\n"), 0;
      cleanJob(db, root, old);
      io.out("Removed.\n");
      return 0;
    }

    requirePerson(io, "job", "give agents a whole job");
    refuseSecondJob(db);
    const allow = list(values.allow ?? "");
    const unknown = allow.find((k) => !(ALLOWABLE as string[]).includes(k));
    if (unknown) throw new BridgeError(`"${unknown}" is nothing --allow knows.`, `It takes, separated by commas: ${ALLOWABLE.join(", ")}.`);
    const task = first.trim();
    if (!task || task.length > 4000) throw new BridgeError("The task needs 1 to 4000 characters.", "Put details in a file of the project and name it in the task.");
    const limits = { minutes: whole("minutes", values.minutes, JOB_MINUTES_MAX, JOB_MINUTES), tries: whole("tries", values.tries, 10, DEFAULT_TRIES), perHour: whole("per-hour", values["per-hour"], 60, JOB_STARTS_PER_HOUR) };
    const ids = able(db).map((a) => a.id);
    const steps = values.step ? values.step.map((t, i) => parseStep(t, i + 1, ids)) : await askSteps(io, db);
    if (!steps.length) return io.out("A job needs at least one step. Nothing was started.\n"), 0;
    if (steps.length > 12) throw new BridgeError("A job has at most 12 steps.", "Give the rest as a second job.");
    const programs = new Map<string, string>();
    for (const id of new Set(steps.map((x) => x.agentId))) {
      if (adapterOf(id).wake) continue;
      const ready = runnerReady(adapterOf(id), io.env, db);
      if (!ready.ok) throw new BridgeError(ready.why, ready.fix);
      programs.set(id, ready.program);
    }
    const plan: JobPlan = { root, worktree, task, steps, ...limits, allow: allow as Allowed[] };
    io.out(`${formatPlan(db, plan, s)}\n`);
    if (!yes(await io.ask("Start this job? You are not asked again until it ends. [y/N] "))) return io.out("Nothing was started.\n"), 0;
    for (const [id, program] of programs) {
      acceptTerms(db, id);
      rememberProgram(db, id, program);
    }
    const made = createJob(db, plan, io.env);
    if (!process.env.CHANGEHOP_NO_BACKGROUND) startJob(root, made.seq, io.env);
    const folders = jobFolders(db, made.seq);
    io.out(`\nJob ${made.seq} has begun, on the branch ${made.branch}.\n`);
    for (const f of folders) {
      const name = adapterOf(f.agentId).displayName;
      io.out(`\n${s.bold(`One thing is left for you: open ${name}`)} in a new terminal window, and leave it open:\n\n  ${openSession(f)}\n\nSay yes if it asks about the folder or the "changehop" server. If it asks before each edit, press Shift+Tab until it no longer does: otherwise it waits for you.\n`);
    }
    if (folders.length && !process.env.CHANGEHOP_NO_BACKGROUND) {
      io.out("\nWaiting for it. (Ctrl-C ends only this message, not the job.)\n");
      while (isRunning(db, made.seq) && jobFolders(db, made.seq).some((f) => !f.joinedAt)) await new Promise((r) => setTimeout(r, 500));
      if (isRunning(db, made.seq)) io.out(`${andList(folders.map((f) => adapterOf(f.agentId).displayName))} is there.\n`);
    }
    io.out("\nYou can leave now. You get a notification at the end, and `changehop job` shows how far it is.\n");
    return 0;
  } finally {
    db.close();
  }
}

/** `changehop job --on <computer> …`: the same command there. */
async function jobAway(io: CommandIo, db: Db, root: string, worktree: string, args: string[], values: JobValues): Promise<number> {
  const a = parseAway(db, root, values.on!);
  const [first, second, ...extra] = args;
  if (extra.length || (second !== undefined && !["clean", "allow", "fetch"].includes(first!))) throw new BridgeError("Too many words for `changehop job`.", `Put the task in quotes. ${EXAMPLE}`);
  if (first === "fetch") {
    if (second !== undefined && !/^\d+$/.test(second)) throw new BridgeError("Say which job by its number.", `For example: changehop job --on ${a.host} fetch 1`);
    const got = fetchJob(a, io.env, root, second === undefined ? null : Number(second));
    io.out(`The job's branch is here as ${got.branch}. Nothing was merged.\nSee it: git diff HEAD...${got.branch}\nTo take it over: commit what is uncommitted in this folder, then \`git merge --no-edit ${got.branch}\`.\n`);
    return 0;
  }
  if (first === undefined || /^\d+$/.test(first) || ["stop", "continue", "clean", "allow"].includes(first)) return changehopThere(a, io.env, [["job", ...args]]);

  requirePerson(io, "job", "give agents a whole job");
  if (!values.step) throw new BridgeError("For another computer, give the steps in the command.", EXAMPLE);
  const ids = able(db).map((x) => x.id);
  const agents = [...new Set(values.step.map((t, i) => parseStep(t, i + 1, ids).agentId))];
  const programs = new Map(agents.map((id) => [adapterOf(id).wake?.program ?? adapterOf(id).runner!.program, adapterOf(id).displayName]));
  io.out(`Looking at ${a.host} ...\n`);
  const seen = lookAt(a, io.env, [...programs.keys()]);
  const [major = 0, minor = 0] = seen.node.replace(/^v/, "").split(".").map(Number);
  const lacks = [
    ...(seen.git ? [] : ["git"]),
    ...(major > 22 || (major === 22 && minor >= 13) ? [] : [`Node 22.13 or newer${seen.node ? ` (it has ${seen.node})` : ""}`]),
    ...(seen.changehop.includes(CHANGEHOP_VERSION) ? [] : [`changehop ${CHANGEHOP_VERSION}, the version you have here${seen.changehop ? ` (it has ${seen.changehop})` : ""}: npm install -g changehop@${CHANGEHOP_VERSION}`]),
    ...[...programs].filter(([p]) => !seen.programs[p]).map(([p, name]) => `${name}'s \`${p}\`, signed in by you`),
  ];
  if (lacks.length) throw new BridgeError(`${a.host} lacks: ${lacks.join("; ")}.`, "Install that there yourself, then run this again. changehop installs nothing on other computers.");
  if (seen.place === "other") throw new BridgeError(`${a.folder} on ${a.host} is there already, and changehop did not make it.`, `Name a folder of its own: --on ${a.host}:<folder>.`);

  const commands = listCommands(db);
  io.out([
    "", `The job runs on ${a.host}, in the folder ${a.folder}. This computer may sleep or be off meanwhile.`,
    `  Sent there: your code as it is in this folder now, with its git history. Not what git ignores, and no uncommitted .env or key files.`,
    ...(seen.place === "ours" ? [`  The code in that folder is replaced. It is changehop's own folder; branches of earlier jobs stay.`] : []),
    ...(commands.length ? [`  Your commands are set there, too, and it asks you about each: ${commands.map((c) => `${commandLabel(c)} (${c.command})`).join(", ")}.`] : []),
    `  Then it shows you the plan there and asks for your yes.`, "", "",
  ].join("\n"));
  if (!yes(await io.ask(`Send the code to ${a.host}? [y/N] `))) return io.out("Nothing was sent.\n"), 0;
  sendCode(a, io.env, root, commitOf(worktree, codeNow(worktree), "changehop: the code as it was sent"), seen.place);
  rememberAway(db, a);
  if (needsPackages(worktree) && lacksPackages(a, io.env)) {
    io.out(`\nThe code is there. Its packages are not installed, and without them your commands fail. Install them once:\n\n  ssh -t ${a.host} ${words([`cd ${words([a.folder])} && npm install`])}\n\nThen run this again.\n`);
    return 1;
  }
  const options = (["minutes", "tries", "per-hour", "allow"] as const).flatMap((k) => (values[k] === undefined ? [] : [`--${k}`, values[k]!]));
  const code = changehopThere(a, io.env, [
    ["init", "--agents", agents.join(",")],
    ...commands.map((c) => ["commands", "set", c.kind, c.command, ...(c.folder ? ["--in", c.folder] : []), "--timeout", String(c.timeoutSec)]),
    ["job", first, ...values.step.flatMap((t) => ["--step", t]), ...options],
  ]);
  const opens = agents.filter((id) => adapterOf(id).wake).map((id) => adapterOf(id).displayName);
  io.out(`\n${opens.length ? `To open ${andList(opens)} there so that it stays open: \`ssh -t ${a.host}\`, then ${seen.tmux ? "`tmux`" : "`tmux` (not installed there yet; without it the session ends with your connection)"}, then the line shown above.\n` : ""}See it: changehop job --on ${a.host}\nBring the result here at the end: changehop job --on ${a.host} fetch\n`);
  return code;
}

/** Does this project use installed packages (npm)? */
function needsPackages(worktree: string): boolean {
  try {
    const p = JSON.parse(readFileSync(join(worktree, "package.json"), "utf8")) as Record<string, object | undefined>;
    return Object.keys({ ...p.dependencies, ...p.devDependencies }).length > 0;
  } catch {
    return false;
  }
}

/** What a stop cannot do. */
export function afterStop(db: Db, stopped: Job): string {
  const open = jobFolders(db, stopped.seq).filter((f) => f.joinedAt);
  return `Nothing more is started.${open.length ? ` changehop cannot end your own session of ${andList(open.map((f) => adapterOf(f.agentId).displayName))}: if it is working, it finishes its turn, or press Esc there.` : ""} \`changehop job\` shows what was done.`;
}

/** `changehop job-run <n>`: the background process. */
export async function jobRun(io: CommandIo, args: string[]): Promise<void> {
  const seq = Number(args[0]);
  if (args.length !== 1 || !Number.isInteger(seq)) throw new BridgeError("Usage: changehop job-run <n>.", "changehop starts this itself after your yes to a job.");
  const { root, dbPath } = resolveLocation(io.cwd, io.env);
  const db = openDatabase(dbPath);
  ensurePhone(io.env, root);
  try {
    await runJob(db, seq, { root, env: io.env, say: (line) => process.stderr.write(line) });
  } finally {
    db.close();
  }
}
