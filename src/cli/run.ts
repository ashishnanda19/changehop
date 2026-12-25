import { ADAPTERS, adaptersFor } from "../adapters/index.js";
import { parseId } from "../core/changes.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { acceptTerms, cleanRun, rememberProgram, listRuns, loadRun, planRun, runAbout, startRun, type RunPlan, type RunRecord, type RunReport } from "../core/runs.js";
import { ago } from "../core/words.js";
import { requirePerson, type CommandIo } from "./commands.js";
import { formatVerify } from "./verify.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function indent(text: string, by = "    "): string {
  return text
    .split("\n")
    .map((l) => (l ? by + l : l))
    .join("\n");
}

function shownArgs(plan: RunPlan): string {
  const words = [plan.runner.program, ...plan.args.map((a) => (a === plan.brief ? `<the brief below, ${plan.brief.length} characters>` : /[\s"'$]/.test(a) ? JSON.stringify(a) : a))];
  return words.join(" ");
}

export function formatPlan(plan: RunPlan): string {
  const name = plan.adapter.displayName;
  const lines = [
    `changehop will start ${name} on ${plan.about.id} (${plan.about.summary}):`,
    `  Branch: ${plan.branch}, starting at ${plan.startNote}`,
    `  Worktree: ${plan.worktree}`,
    ...(plan.login ? [`  Login: ${plan.login}`] : []),
    `  Time limit: ${plan.timeoutSec} s`,
    `  Command: ${shownArgs(plan)}`,
    `  Cost: ${plan.runner.costNote({ budgetUsd: plan.budgetUsd })}`,
    `  What it may do: ${plan.runner.powersNote}`,
    ...(plan.runner.untested ? [`  Untested: changehop has not been run with the real ${name} CLI yet; tell me what fails.`] : []),
    "  Afterwards changehop commits its changes to that branch and runs your commands there. It never merges or pushes.",
    "",
    "The brief it gets:",
    indent(plan.brief),
    "",
  ];
  return lines.join("\n");
}

export function formatReport(report: RunReport, plan: RunPlan): string {
  const name = plan.adapter.displayName;
  const r = report.run;
  const lines = [`Run ${r.id} (${r.branch}):`];
  if (r.status === "timeout") lines.push(`  ${name} was stopped after ${plan.timeoutSec} s (the time limit).`);
  else if (report.agentOk) lines.push(`  ${name} finished: ${report.summary || "(it said nothing)"}`);
  else lines.push(`  ${name} failed${report.summary ? `: ${report.summary}` : "."}`, ...(report.stderrTail ? [indent(report.stderrTail, "      ")] : []));
  if (r.costUsd !== null) lines.push(`  Cost reported by ${name}: $${r.costUsd.toFixed(2)}`);
  if (report.refused.length) lines.push("  It was not allowed to:", ...report.refused.map((l) => `    ${l}`));
  if (r.commitNote) lines.push(`  ${r.commitNote}`);
  if (report.files.length) lines.push(`  Changed on the branch: ${report.files.join(", ")}`);
  if (report.verify) lines.push("", indent(formatVerify(report.verify).trimEnd(), "  "));
  lines.push("");
  const failed = r.status !== "done" || (report.verify?.exitCode ?? 0) === 1;
  if (failed) {
    lines.push(`Your commands failed on ${r.branch}${r.status !== "done" ? `, or ${name} did not finish` : ""}. The branch and worktree are kept for you to look at: ${r.worktree}`);
  } else {
    lines.push(`Review it with \`git diff ${r.baseCommit.slice(0, 7)}..${r.branch}\` and merge it yourself if you want it.`);
  }
  lines.push(`changehop did not merge anything. Remove the worktree and branch with \`changehop run --clean ${r.id}\`.`);
  return lines.join("\n") + "\n";
}

function runId(raw: string | undefined): number {
  const m = raw?.match(/^r?(\d+)$/);
  if (!m) throw new BridgeError("`changehop run --clean` needs a run id, like r3.", "Run `changehop runs` to see them.");
  return Number(m[1]);
}

/** `changehop run <agent> [<change>] [--timeout s] [--budget usd]`, or `changehop run --clean <run>`. Returns the exit code. */
export async function run(io: CommandIo, args: string[]): Promise<number> {
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    if (args[0] === "--clean") {
      requirePerson(io, "run --clean", "remove a run's worktree and branch");
      const record = loadRun(db, runId(args[1]));
      if (!record) throw new BridgeError(`There is no run ${args[1]}.`, "Run `changehop runs` to see them.");
      if (!yes(await io.ask(`Remove the worktree ${record.worktree} and the branch ${record.branch} (kept if you merged it)? [y/N] `))) {
        io.out("Nothing was removed.\n");
        return 0;
      }
      const done = cleanRun(db, location.root, record);
      io.out(
        [
          done.worktreeRemoved ? `Removed the worktree ${record.worktree}.` : "The worktree was already gone.",
          done.branchDeleted ? `Deleted the branch ${record.branch}.` : done.branchKept ? `${done.branchKept}.` : "The branch was already gone.",
        ].join(" ") + "\n",
      );
      return 0;
    }

    const positionals: string[] = [];
    let timeoutSec: number | undefined;
    let budgetUsd: number | undefined;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--timeout") {
        timeoutSec = Number(args[++i]);
        if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 6 * 3600) throw new BridgeError("--timeout takes whole seconds, from 1 to 21600.", "For example: --timeout 900");
      } else if (a === "--budget") {
        budgetUsd = Number(args[++i]);
        if (!(budgetUsd > 0 && budgetUsd <= 100)) throw new BridgeError("--budget takes US dollars, more than 0 and at most 100.", "For example: --budget 1.50");
      } else if (a.startsWith("--")) throw new BridgeError(`Unknown option ${a}.`, "Run `changehop help` to see the options.");
      else positionals.push(a);
    }
    const [agentId, changeRaw, ...extra] = positionals;
    if (!agentId || extra.length) throw new BridgeError("`changehop run` needs an agent id, and optionally a change id.", `For example: changehop run ${ADAPTERS.find((x) => x.runner)?.id ?? "<agent>"} c3`);
    requirePerson(io, "run", "start an agent");
    const [adapter] = adaptersFor([agentId]);
    const changeSeq = changeRaw === undefined ? undefined : parseId(changeRaw, "changehop run", "Run `changehop log` to see the ids.");
    const plan = planRun(db, { root: location.root, env: io.env, adapter: adapter!, changeSeq, timeoutSec, budgetUsd });
    io.out(formatPlan(plan));
    rememberProgram(db, adapter!.id, plan.program);
    if (plan.firstRun) {
      io.out(`This is the first time changehop would start ${adapter!.displayName} in this project. ${plan.runner.termsNote}\n`);
      if ((await io.ask("Type yes to go on: ")).trim().toLowerCase() !== "yes") {
        io.out("Nothing was started.\n");
        return 0;
      }
      acceptTerms(db, adapter!.id);
    } else if (!yes(await io.ask(`Start ${adapter!.displayName} now? [y/N] `))) {
      io.out("Nothing was started.\n");
      return 0;
    }
    io.out(`Started ${adapter!.displayName}. This can take a while (up to ${plan.timeoutSec} s)...\n`);
    const report = await startRun(db, plan, { root: location.root, env: io.env });
    io.out(formatReport(report, plan));
    if (report.run.status !== "done" || report.verify?.exitCode === 1) return 1;
    return report.verify?.exitCode === 2 ? 2 : 0;
  } finally {
    db.close();
  }
}

function verifyWords(r: RunRecord): string {
  if (r.status === "running") return "still running";
  if (r.verifyExit === 0) return "your commands passed";
  if (r.verifyExit === 1) return "your commands failed";
  if (r.verifyExit === 2) return "not everything could be verified";
  return "your commands did not run";
}

/** `changehop runs`: every run changehop started. */
export function runs(io: CommandIo): void {
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const list = listRuns(db);
    if (!list.length) {
      io.out("changehop has not started any agent yet. See `changehop run`.\n");
      return;
    }
    const names = (id: string) => (db.prepare("SELECT display_name FROM agents WHERE id = ?").get(id) as { display_name: string } | undefined)?.display_name ?? id;
    for (const r of list) {
      io.out(
        `${r.id}  ${names(r.agentId)} on ${runAbout(r)}: ${r.status}; ${verifyWords(r)} (${r.mode}, branch ${r.branch}, ${ago(r.startedAt)}${r.costUsd !== null ? `, $${r.costUsd.toFixed(2)}` : ""}${r.cleanedAt ? ", cleaned" : ""})\n`,
      );
    }
  } finally {
    db.close();
  }
}
