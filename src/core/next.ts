/**
 * Starting the next step (Phase 22): the brief for an agent that knows
 * nothing yet, a branch from the code as it is in the folder, and what came
 * out. The agent's word and its exit code are not enough for "done": git has
 * to show a change, the person's commands may not fail, and frontend and
 * backend may not contradict each other where they did not before.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AgentAdapter } from "../adapters/types.js";
import { listAgents } from "./agents.js";
import { projectBrief, projectMap, uncommittedFiles } from "./context.js";
import { runCheck, type Finding as ContractFinding } from "./contract/check.js";
import type { Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { changedBetween, currentBranch, currentCommit, readTree, tryGit } from "./git.js";
import { createJudge } from "./judge.js";
import { loadLanes, type LanesConfig } from "./lanes.js";
import { notifyEnabled, sendNotification } from "./notify.js";
import { alertPhone } from "./phone.js";
import { commandLabel, listCommands } from "./projectcmds.js";
import { loadReceipt, type Receipt, type ReceiptData } from "./receipt.js";
import { DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, freeBranch, listRuns, NO_SCRATCH, OUTPUT_FILE, runnerReady, startRun, termsAccepted, worktreesHome, type RunPlan, type RunReport } from "./runs.js";
import { readEnvValues, redactSecrets } from "./secrets.js";
import { runProblem } from "./status.js";
import { stepDone, type Step } from "./steps.js";
import { STEP_HEAD } from "./told.js";
import { contractKey, DEFAULT_TRIES, failures, failureText } from "./tries.js";
import { defaultLaunch } from "./self.js";

type Env = Readonly<Record<string, string | undefined>>;

export const STEP_BRIEF_MAX = 12_000;

export interface StepPlan extends RunPlan {
  step: Step;
  receipt: Receipt;
  data: ReceiptData;
  /** Files that changed after the receipt was made; null when git cannot tell. */
  since: string[] | null;
  worktreeFrom: string;
  /** How often the agent may be started, the first time included. */
  tries: number;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The code in the folder as a tree: uncommitted work too, but no secret files, and no setup of changehop that the person did not commit. */
export function codeNow(worktree: string): string {
  const failed = () => new BridgeError("git could not read the code in this folder, so there is nothing to start the branch from.", "Check that `git status` works here, then try again.");
  const tree = readTree(worktree);
  if (!tree) throw failed();
  const tracked = new Set((tryGit(worktree, ["ls-files"]) ?? "").split("\n"));
  const all = uncommittedFiles(worktree).setup;
  const setup = all.filter((f) => !tracked.has(f));
  // A .gitignore git knows, where only changehop's own line is new: as committed, or git refuses the later merge because of it.
  const ignores = all.filter((f) => tracked.has(f) && basename(f) === ".gitignore").flatMap((f) => (tryGit(worktree, ["ls-tree", "HEAD", "--", f]) ?? "").match(/^(\d+) blob (\w+)\t/)?.slice(1).concat(f).join(",") ?? []);
  if (!setup.length && !ignores.length) return tree;
  const dir = mkdtempSync(join(tmpdir(), "changehop-index-"));
  const git = (args: string[]) => execFileSync("git", args, { cwd: worktree, env: { ...process.env, GIT_INDEX_FILE: join(dir, "index") }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git(["read-tree", tree]);
    if (setup.length) git(["update-index", "--force-remove", "--", ...setup]);
    for (const entry of ignores) git(["update-index", "--cacheinfo", entry]);
    return git(["write-tree"]);
  } catch {
    throw failed();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function commitOf(worktree: string, tree: string, message: string): string {
  const head = currentCommit(worktree);
  if (head && tryGit(worktree, ["rev-parse", `${head}^{tree}`]) === tree) return head;
  const made = spawnSync("git", ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message], { cwd: worktree, encoding: "utf8" });
  if (made.status !== 0) throw new BridgeError(`git could not make the start commit for the branch: ${made.stderr.trim()}`, "Check that git works in this repository, then run this again.");
  return made.stdout.trim();
}

/** What the next agent is told to do when the person gave no words. */
export function defaultTask(from: string): string {
  return `Read what ${from} did below, and build what is missing on your side so that it can be used (for a new API: the screens and calls that use it). Use its real paths and field names. If nothing is missing, change nothing and say so.`;
}

interface BriefInput {
  db: Db;
  root: string;
  worktree: string;
  step: Step;
  receipt: Receipt;
  data: ReceiptData;
  branch: string;
  lanes: LanesConfig | null;
}

/** Everything the next agent needs, so that it needs none of changehop's tools for it. */
function stepBrief({ db, root, worktree, step, receipt, data, branch, lanes }: BriefInput): string {
  const from = receipt.agentName;
  const commands = listCommands(db);
  const folders = lanes?.lanes.filter((l) => l.agent === step.to).map((l) => `${l.folder}/`) ?? [];
  const list = (title: string, lines: string[]) => (lines.length ? ["", title, ...lines.map((l) => `- ${l}`)] : []);
  const out = [
    `${STEP_HEAD}${from}, another coding agent. The person said yes to this and is not there to answer questions.`,
    "",
    "Your task",
    step.task ?? defaultTask(from),
    "",
    "How to work",
    `- You are in a git worktree of your own, on the branch ${branch}. The work of ${from} is already in it. Work only in this folder. Do not commit, merge, push or switch branches: changehop commits your changes when you finish.`,
    "- An action that would need a yes is refused. Do not install packages: you may have no network. Go on without it, and say at the end what is missing.",
    ...(folders.length ? [`- Your folders: ${folders.join(", ")}. The others belong to other agents.`] : []),
    ...(commands.length ? [`- Afterwards changehop runs: ${commands.map((c) => `${commandLabel(c)} (${c.command})`).join(", ")}. They must pass.`, "- Do not change, skip or remove tests that are there, or what these commands run: changehop checks your work with the old ones too. New tests are fine. If a test contradicts your task, leave it and say so at the end."] : []),
    "- At the end say in one or two sentences what you changed.",
    ...list(`What the person asked ${from}`, data.asked.map((q) => cut(q.text.trim(), 1500))),
    ...list(`What ${from} says it did`, data.says.length ? data.says.map((x) => `${x.did}${x.files.length ? ` (${x.files.join(", ")})` : ""}`) : data.message ? [cut(data.message.trim(), 1500)] : []),
    ...list("What is proven", data.proven),
    ...list("What changehop told the person to look at", data.look),
  ];
  const failing = failures(data.commands);
  if (failing.length) out.push("", `This failed before you began. It must pass at the end, so repair it too, wherever the cause is`, failureText(failing, [], 1200));
  const map = projectMap(worktree);
  const about = [step.task, ...data.asked.map((q) => q.text)].filter(Boolean).join(" ");
  const project = projectBrief({ db, root, worktree, agentId: step.to, task: cut(about, 1000), elsewhere: true }, { ...map, branch, uncommitted: [], setupFiles: 0 });
  const head = out.join("\n");
  const text = redactSecrets(`${head}\n\n${project}`, readEnvValues([worktree, root])).text;
  return text.length > STEP_BRIEF_MAX ? `${text.slice(0, STEP_BRIEF_MAX - 60).trimEnd()}\n… (cut here: read the code for the rest)` : text;
}

/** Everything the yes will start. Throws with the reason when it cannot. */
export function planStep(db: Db, step: Step, { root, worktree, env, adapter, timeoutSec = DEFAULT_RUN_TIMEOUT_SEC, tries = DEFAULT_TRIES, from }: { root: string; worktree: string; env: Env; adapter: AgentAdapter; timeoutSec?: number | undefined; tries?: number | undefined; from?: string | undefined }): StepPlan {
  const going = listRuns(db).find((r) => r.stepSeq === step.seq && r.status === "running");
  if (going) throw new BridgeError(`${adapter.displayName} is already working on it (${going.id}, branch ${going.branch}).`, "Wait for it, or end it with `changehop stop`.");
  const receipt = step.receiptSeq === null ? null : loadReceipt(db, step.receiptSeq);
  if (!receipt?.data) throw new BridgeError("The receipt this step goes on from is gone.", `Name the step again: changehop next ${step.to}`);
  const ready = runnerReady(adapter, env, db);
  if (!ready.ok) throw new BridgeError(ready.why, ready.fix);
  const { runner, program, login } = ready;
  const branch = freeBranch(root, adapter.id, `step${step.seq}`);
  const folder = join(worktreesHome(root, env), branch.replace(/\//g, "-"));
  const lanes = loadLanes(root, listAgents(db).map((a) => a.id)).config;
  // `from`: the commit of the code the person said yes to.
  const tree = from ? tryGit(worktree, ["rev-parse", "--verify", "--quiet", `${from}^{tree}`]) : codeNow(worktree);
  if (!tree) throw new BridgeError("The code you said yes to is gone from git.", "Look at the next step again: `changehop next`.");
  const then = (db.prepare("SELECT to_tree FROM receipts WHERE seq = ?").get(receipt.seq) as { to_tree: string }).to_tree;
  const setup = new Set(uncommittedFiles(worktree).setup);
  const since = changedBetween(worktree, then, tree)?.filter((f) => !setup.has(f)) ?? null;
  const brief = stepBrief({ db, root, worktree, step, receipt, data: receipt.data, branch, lanes });
  const budgetUsd = DEFAULT_RUN_BUDGET_USD;
  return {
    step, receipt, data: receipt.data, since, worktreeFrom: worktree, tries,
    adapter, runner, program, login, branch, worktree: folder, brief, timeoutSec, budgetUsd,
    about: { changeSeq: null, stepSeq: step.seq, id: `step ${step.seq}`, summary: step.task ?? defaultTask(receipt.agentName) },
    // The code the person was shown, also when it changes before the yes.
    start: () => from ?? commitOf(worktree, tree, `changehop: the code as ${adapter.displayName} got it (step ${step.seq})`),
    startNote: `the code as it is now in ${worktree} (branch ${currentBranch(worktree)}), uncommitted work included`,
    args: runner.args({ brief, worktree: folder, timeoutSec, budgetUsd, outputFile: join(folder, OUTPUT_FILE), scratchDir: NO_SCRATCH, launch: defaultLaunch(), env }),
    firstRun: !termsAccepted(db, adapter.id),
  };
}

export interface StepReport extends RunReport {
  /** Why it does not count as done; empty when it does. */
  missing: string[];
  /** It ended well but changed nothing. */
  nothing: boolean;
  /** Where the frontend and the backend on the branch contradict each other, and did not before. */
  contract: ContractFinding[];
  notProven: string[];
}

export interface StepOptions {
  root: string;
  env: Env;
  /** One line after a try that is followed by another. */
  say?: (line: string) => void;
}

/** Start the agent, and give it its own failures back until the commands pass or there is a reason to stop (core/tries.ts). */
export async function startStep(db: Db, plan: StepPlan, { root, env, say }: StepOptions): Promise<StepReport> {
  const lanes = loadLanes(root, listAgents(db).map((a) => a.id)).config;
  const name = plan.adapter.displayName;
  const j = createJudge({
    db, name, worktree: plan.worktree, packages: plan.worktreeFrom, lanes, tries: plan.tries, env, say,
    contractBefore: new Set(runCheck(db, plan.worktreeFrom, { lanes }).problems.map(contractKey)),
  });
  const report = await startRun(db, plan, { root, env, from: plan.worktreeFrom, judge: j.judge });
  if (report.stopped) return { ...report, missing: [`${name} was stopped.`], nothing: false, contract: [], notProven: [] };
  const missing: string[] = [...j.weakened];
  const notProven: string[] = [];
  if (report.run.status === "timeout") missing.push(`${name} did not finish in ${plan.timeoutSec} seconds.`);
  else if (!report.agentOk) missing.push(`${name} did not finish${report.summary ? `: ${report.summary}` : "."}`);
  if (!report.files.length) missing.push(`${name} changed no files.`);
  const commands = report.verify?.commands ?? [];
  const failed = failures(commands);
  if (failed.length) missing.push(`${failed.map(commandLabel).join(", ")} failed on the branch.`);
  if (j.contract.length) missing.push("The frontend and the backend on the branch do not fit together.");
  if (j.ended) missing.push(j.ended);
  if (report.files.length) {
    if (!commands.length) notProven.push("Nothing was run: you have set no commands. `changehop commands detect` suggests some.");
    if (j.notAllChecked && !j.contract.length) notProven.push("Whether every call of the frontend fits the backend: changehop could not read all of them.");
    notProven.push("That this is what you wanted. Only you can say.");
  }
  if (!missing.length) stepDone(db, plan.step.seq);
  tellStep(db, plan, report, missing, env);
  return { ...report, missing, nothing: report.agentOk && !report.files.length && !failed.length, contract: j.contract, notProven };
}

/** One notification when a step ends: they may be away. */
function tellStep(db: Db, plan: StepPlan, report: RunReport, missing: string[], env: Env): void {
  alertPhone(db, "ended");
  if (!notifyEnabled(db, "receipts")) return;
  const name = plan.adapter.displayName;
  try {
    const words = missing.length ? (runProblem(report.run) ?? "it changed no files") : report.verify?.commands.length ? "your commands passed" : "nothing was run to check it";
    sendNotification(db, `changehop: ${name} is ${missing.length ? "not done" : "done"}`, `${words[0]!.toUpperCase()}${words.slice(1)}. Its work is on the branch ${plan.branch}.`, env, { receiptSeq: plan.receipt.seq, terminal: "See it in the terminal, or with changehop runs." });
  } catch {
    // The report is in the terminal either way.
  }
}
