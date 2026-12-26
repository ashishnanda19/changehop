import { ADAPTERS, adaptersFor } from "../adapters/index.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { planStep, startStep, type StepPlan, type StepReport } from "../core/next.js";
import { receiptsOn } from "../core/receipt.js";
import { acceptTerms, rememberProgram, runnerReady } from "../core/runs.js";
import { dropStep, openStep, setStep, takeYes, workingHere, type Step } from "../core/steps.js";
import { withoutOwn } from "../core/background.js";
import { ago, andList } from "../core/words.js";
import { requirePerson, type CommandIo } from "./commands.js";
import { formatVerify } from "./verify.js";
import { makeStyle, type Style } from "./format.js";

const nameOf = (id: string) => ADAPTERS.find((a) => a.id === id)?.displayName ?? id;
const oneLine = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const minutes = (plan: StepPlan) => {
  const n = Math.ceil(plan.timeoutSec / 60);
  return n === 1 ? "1 minute" : `${n} minutes`;
};
const some = (files: string[]) => (files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : andList(files));

/** Where, from what and with whose means it runs. `isWarning`: worth a look before the yes. */
export function howItRuns(plan: StepPlan, working: string | null): Array<{ text: string; isWarning: boolean }> {
  const { since } = plan;
  const name = plan.adapter.displayName;
  const line = (text: string) => ({ text, isWarning: false });
  const warning = (text: string) => ({ text, isWarning: true });
  return [
    line(`On the branch ${plan.branch}, in a folder of its own${plan.tries === 1 ? `, for at most ${minutes(plan)}` : ""}.`),
    ...(plan.tries > 1 ? [line(`If your commands fail there, it gets the error and tries again: at most ${plan.tries} tries, ${minutes(plan)} each.`)] : []),
    line("It starts from the code as it is in this folder now, uncommitted work included."),
    ...(since?.length ? [warning(`${some(since)} changed after the receipt was made.`)] : []),
    ...(working ? [warning(`${nameOf(working)} is working in this folder again. What it has not finished would go along.`)] : []),
    line(plan.runner.powersNote),
    line(plan.runner.costNote({ budgetUsd: plan.budgetUsd })),
    ...(plan.firstRun ? [line(plan.runner.termsNote)] : []),
    ...(plan.runner.untested ? [line(`Untested: changehop has not started a real ${name} yet; tell me what fails.`)] : []),
    line("Then changehop runs your commands on the branch. It never merges or pushes."),
  ];
}

export function formatStep(plan: StepPlan, s: Style, working: string | null): string {
  const { data, receipt } = plan;
  const name = plan.adapter.displayName;
  const lines = [s.bold(`${name} can go on from ${receipt.agentName}`) + s.dim(`  receipt ${receipt.seq}, ${ago(receipt.createdAt)}`), ""];
  const part = (title: string, text: string[]) => {
    if (text.length) lines.push(s.bold(title), ...text.map((t) => `  ${t}`), "");
  };
  part("You asked", data.asked.map((q) => `"${oneLine(q.text, 200)}"`));
  part(`${receipt.agentName} says`, data.says.length ? data.says.map((x) => x.did) : data.message ? [`"${oneLine(data.message, 300)}"`] : []);
  part("Look at this", data.look.map((t) => `${s.red("!")} ${t}`));
  part("Proven", data.proven.map((t) => `${s.green("✓")} ${t}`));
  part(`${name} will do`, [plan.step.task ?? `What ${receipt.agentName}'s work needs on its side. In your own words: changehop next ${plan.step.to} "..."`]);
  part("How", howItRuns(plan, working).map((x) => (x.isWarning ? `${s.red("!")} ${x.text}` : x.text)));
  return lines.join("\n");
}

export function formatStepReport(r: StepReport, plan: StepPlan, s: Style): string {
  const name = plan.adapter.displayName;
  const { run } = r;
  if (r.stopped) return `${name} was stopped (${run.id}). ${run.summary ?? ""} What it did so far is in ${run.worktree}. Start it again with \`changehop next\`.\n`;
  const lines = [r.missing.length ? s.red(s.bold("Not done")) + `  ${run.id}, branch ${run.branch}` : s.green(s.bold(`${name} is done`)) + `  ${run.id}, branch ${run.branch}${r.tries > 1 ? `, ${r.tries} tries` : ""}`, ""];
  const part = (title: string, text: string[]) => {
    if (text.length) lines.push(s.bold(title), ...text.map((t) => `  ${t}`), "");
  };
  part("Why", r.missing);
  if (r.agentOk) part(`${name} says`, [r.summary || "Nothing."]);
  part("Changed on the branch", r.files);
  if (r.verify?.commands.length) lines.push(formatVerify(r.verify).trimEnd(), "");
  part("Does not fit together", r.contract.map((p) => `${p.file}:${p.line} ${p.message}`));
  part("It was not allowed to", r.refused);
  if (run.commitNote && r.files.length) part("The commit", [run.commitNote]);
  part("Not proven", r.notProven);
  if (r.stderrTail) part(`${name}'s last lines`, r.stderrTail.split("\n"));
  if (r.files.length) lines.push(`See it: git diff ${run.baseCommit.slice(0, 7)}..${run.branch}`, "To take it over: commit what is uncommitted in this folder, then `git merge --no-edit " + run.branch + "`.");
  if (r.missing.length) lines.push("Try again with `changehop next`: it starts on a new branch.");
  lines.push(`Nothing was merged. \`changehop run --clean ${run.id}\` removes the branch and its folder.`);
  return `${lines.join("\n")}\n`;
}

const USAGE = 'Use `changehop next <agent> ["what it should do"]`, `changehop next` or `changehop next off`.';

/** `changehop next [<agent> ["task"] | off] [--tries n] [--timeout s]`. Returns the exit code. */
export async function next(io: CommandIo, args: string[], opts: { timeout?: string | undefined; tries?: string | undefined }): Promise<number> {
  const [what, task, ...extra] = args;
  if (extra.length || (what === "off" && task !== undefined)) throw new BridgeError(`Too many words for \`changehop next\`.`, `Put the task in quotes. ${USAGE}`);
  const timeoutSec = opts.timeout === undefined ? undefined : Number(opts.timeout);
  const tries = opts.tries === undefined ? undefined : Number(opts.tries);
  if (tries !== undefined && (!Number.isInteger(tries) || tries < 1 || tries > 10)) throw new BridgeError("--tries takes a whole number from 1 to 10.", "For example: --tries 2");
  if (timeoutSec !== undefined && (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 6 * 3600)) throw new BridgeError("--timeout takes whole seconds, from 1 to 21600.", "For example: --timeout 900");
  requirePerson(io, "next", "say which agent goes on, and start it");
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    let step = openStep(db, location.worktree);
    if (what === "off") {
      if (step) dropStep(db, step.seq);
      io.out(step ? `${nameOf(step.to)} is no longer the next step here.\n` : "No next step was set here.\n");
      return 0;
    }
    if (what !== undefined) {
      const [adapter] = adaptersFor([what]);
      const words = task?.trim() || null;
      if (words && words.length > 4000) throw new BridgeError("The task is too long (at most 4000 characters).", "Put the details in a file of the project and name it in the task.");
      step = setStep(db, { worktree: location.worktree, to: adapter!.id, task: words });
      if (step.status === "waiting") {
        const ready = runnerReady(adapter!, io.env, db);
        io.out(`${adapter!.displayName} is the next step here. ${WAITING}\n${receiptsOn(db) ? "" : "Receipts are off, and without them changehop does not know when: `changehop receipt on`.\n"}${ready.ok ? "" : `changehop cannot start it yet: ${ready.why} ${ready.fix}\n`}`);
        return 0;
      }
    }
    if (!step) {
      io.out(`No next step is set in this folder. ${USAGE}\n`);
      return 0;
    }
    if (step.status === "waiting") {
      io.out(`${nameOf(step.to)} is the next step here${step.task ? `: "${oneLine(step.task, 200)}"` : ""}. ${WAITING}\n`);
      return 0;
    }
    return await start(io, db, step, location, { timeoutSec, tries });
  } finally {
    db.close();
  }
}

/** `changehop next-run <step>`: the background process after a yes from the phone. */
export async function nextRun(io: CommandIo, args: string[]): Promise<number> {
  const { root, dbPath } = resolveLocation(io.cwd, io.env);
  const db = openDatabase(dbPath);
  try {
    const yes = args.length === 1 && /^\d+$/.test(args[0]!) ? takeYes(db, Number(args[0])) : null;
    if (!yes) throw new BridgeError("Nobody said yes to this step, so changehop starts nothing.", "See it and say yes with `changehop next`.");
    const plan = planStep(db, yes.step, { root, worktree: yes.step.worktree, env: withoutOwn(io.env), adapter: adaptersFor([yes.step.to])[0]!, from: yes.commit });
    const report = await startStep(db, plan, { root, env: withoutOwn(io.env), say: (line) => io.out(`${line}\n`) });
    io.out(formatStepReport(report, plan, makeStyle(false)));
    return report.missing.length ? 1 : 0;
  } finally {
    db.close();
  }
}

const WAITING = "When another agent says it is done here and files changed, changehop tells you; then `changehop next` shows everything and asks before it starts.";

async function start(io: CommandIo, db: Db, step: Step, { root, worktree }: { root: string; worktree: string }, limits: { timeoutSec: number | undefined; tries: number | undefined }): Promise<number> {
  const s = makeStyle(io.color);
  const [adapter] = adaptersFor([step.to]);
  const plan = planStep(db, step, { root, worktree, env: io.env, adapter: adapter!, ...limits });
  io.out(formatStep(plan, s, workingHere(db, worktree)));
  let answer = (await io.ask(`Start ${adapter!.displayName} now? [y/N, b: show the whole brief first] `)).trim().toLowerCase();
  if (answer === "b") {
    io.out(`\n${plan.brief}\n\n`);
    answer = (await io.ask(`Start ${adapter!.displayName} now? [y/N] `)).trim().toLowerCase();
  }
  if (answer !== "y" && answer !== "yes") {
    io.out("Nothing was started. It stays ready: `changehop next`.\n");
    return 0;
  }
  acceptTerms(db, step.to);
  rememberProgram(db, step.to, plan.program);
  io.out(`${adapter!.displayName} is working. You can use this folder meanwhile. Ctrl-C ends it.\n`);
  const report = await startStep(db, plan, { root, env: io.env, say: (line) => io.out(`${line}\n`) });
  io.out(`\n${formatStepReport(report, plan, s)}`);
  if (report.nothing) return 2;
  if (report.missing.length) return 1;
  return report.verify?.exitCode === 0 ? 0 : 2;
}
