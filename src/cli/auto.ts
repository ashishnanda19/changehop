import { autoRun, getMode, listDecisions, RULES, setMode, stopAutomatic, undoable, undoAutomatic, type AutoDecision } from "../core/auto.js";
import { AUTO_LIMITS, automaticPlan, startable, turnOnAutomatic } from "../core/autoplan.js";
import { parseId } from "../core/changes.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { ago } from "../core/words.js";
import { afterStop } from "./job.js";
import { requirePerson, type CommandIo } from "./commands.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function withDb<T>(io: CommandIo, fn: (db: Db, root: string) => T): T {
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    return fn(db, location.root);
  } finally {
    db.close();
  }
}

async function withDbAsync(io: CommandIo, fn: (db: Db, root: string) => Promise<void>): Promise<void> {
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    await fn(db, location.root);
  } finally {
    db.close();
  }
}

function limitsText(): string[] {
  return ["Limits:", ...AUTO_LIMITS.map((l) => `  - ${l}`)];
}

function rulesText(): string[] {
  return ["A change waits for you, even in automatic mode, when:", ...RULES.map((r) => `  - ${r.text}`)];
}

export function formatDecision(d: AutoDecision): string {
  const ids = [d.changeSeq !== null ? `c${d.changeSeq}` : null, d.runSeq !== null ? `r${d.runSeq}` : null].filter(Boolean).join(" ");
  return `${ago(d.at)}  ${d.action}${ids ? `  ${ids}` : ""}: ${d.reason}`;
}

/** `changehop mode [manual|automatic]`. */
export async function mode(io: CommandIo, args: string[]): Promise<void> {
  const [want, ...extra] = args;
  if (extra.length || (want !== undefined && want !== "manual" && want !== "automatic")) {
    throw new BridgeError("`changehop mode` takes manual or automatic, or nothing to show the mode.", "For example: changehop mode automatic");
  }
  await withDbAsync(io, async (db) => {
    if (want === undefined) {
      const current = getMode(db);
      const lines = [
        current === "automatic"
          ? "Automatic mode: changehop approves ordinary changes itself and starts the agents that receive them. Turn it off with `changehop stop`."
          : "Manual mode: nothing is sent to another agent or run without your approval. Turn on automatic mode with `changehop mode automatic`.",
      ];
      if (current === "automatic") {
        lines.push("", ...rulesText(), "", ...limitsText());
        lines.push("", "Agents:", ...startable(db, io.env).map(({ name, ready }) => `  - ${name}: ${ready.ok ? "changehop can start it" : `changehop cannot start it (${ready.why})`}`));
      }
      const recent = listDecisions(db, 5);
      if (recent.length) lines.push("", "Latest automatic decisions (all of them: `changehop auto`):", ...recent.map((d) => `  ${formatDecision(d)}`));
      io.out(lines.join("\n") + "\n");
      return;
    }
    if (want === "manual") {
      // Always safe, so any shell may do it.
      if (getMode(db) === "manual") {
        io.out("Already in manual mode: nothing is sent or run without your approval.\n");
        return;
      }
      setMode(db, "manual", "Switched to manual mode.");
      io.out("Manual mode: nothing is sent or run without your approval. Runs already going keep going; `changehop stop` stops them.\n");
      return;
    }

    requirePerson(io, "mode automatic", "turn on automatic mode");
    if (getMode(db) === "automatic") {
      io.out("Already in automatic mode. See `changehop mode`.\n");
      return;
    }
    const plan = automaticPlan(db, io.env);
    const lines = [
      "In automatic mode, when an agent publishes a change, changehop checks it against the rules below (fixed rules in code, not a model's judgement).",
      "If it matches none, changehop approves it, and starts each agent that receives it on its own branch and worktree, then runs your commands.",
      "",
      ...rulesText(),
      "",
      ...limitsText(),
      "",
      "Agents changehop can start (each run uses your own plan's limits or API credits):",
      ...plan.agents.filter((a) => a.ready.ok).map((a) => `  - ${a.name}: ${a.note}`),
      ...plan.agents.filter((a) => !a.ready.ok).map(({ name, ready: r }) => `  - ${name}: changehop cannot start it, so it gets updates as usual (${r.ok ? "" : r.why})`),
      "",
      "changehop tells you with a desktop notification whenever it approves, runs, asks or stops. `changehop stop` turns it off at any time; `changehop undo <change>` takes back an approval.",
      "",
    ];
    io.out(lines.join("\n"));
    if ((await io.ask("Type yes to turn on automatic mode: ")).trim().toLowerCase() !== "yes") {
      io.out("Nothing changed: still manual.\n");
      return;
    }
    turnOnAutomatic(db, plan);
    io.out("Automatic mode is on. `changehop stop` turns it off.\n");
  });
}

/** `changehop auto`: every automatic decision, newest first. */
export function autoLog(io: CommandIo): void {
  withDb(io, (db) => {
    const list = listDecisions(db, 200);
    if (!list.length) {
      io.out(`changehop has made no automatic decisions. The project is in ${getMode(db)} mode.\n`);
      return;
    }
    io.out(`${getMode(db) === "automatic" ? "Automatic" : "Manual"} mode now. Automatic decisions, newest first:\n`);
    for (const d of list) io.out(`  ${formatDecision(d)}\n`);
  });
}

/** `changehop stop`: always safe, so it works from any shell. */
export function stop(io: CommandIo): void {
  withDb(io, (db) => {
    const r = stopAutomatic(db);
    const lines = [r.wasAutomatic ? "Stopped automatic mode: the project is in manual mode now." : "The project was already in manual mode."];
    if (r.job) lines.push(`Stopped job ${r.job.seq}. ${afterStop(db, r.job)}`);
    if (r.runs.length) lines.push(`Stopped ${r.runs.map((x) => `${x.id} (${x.branch})`).join(", ")}. Their worktrees are kept; \`changehop run --clean <run>\` removes one.`);
    else if (!r.job) lines.push("No automatic run was going.");
    io.out(lines.join("\n") + "\n");
  });
}

/** `changehop undo <change>`: take back an automatic approval. */
export async function undo(io: CommandIo, args: string[]): Promise<void> {
  if (args.length !== 1) throw new BridgeError("`changehop undo` needs one change id.", "For example: changehop undo c3 (`changehop auto` shows what changehop approved).");
  const seq = parseId(args[0]!, "changehop undo", "Run `changehop auto` to see what changehop approved.");
  requirePerson(io, "undo", "undo an automatic approval");
  await withDbAsync(io, async (db, root) => {
    const change = undoable(db, seq);
    io.out(
      [
        `changehop approved ${change.id} automatically: ${change.summary}`,
        "Undoing it rejects it (agents that have not applied it no longer get it), brings back what it replaced,",
        "stops its runs, and removes their worktrees and branches (a branch you merged is kept).",
        "",
      ].join("\n"),
    );
    if (!yes(await io.ask(`Undo ${change.id}? [y/N] `))) {
      io.out("Nothing was undone.\n");
      return;
    }
    const r = undoAutomatic(db, root, seq);
    const lines = [`Undid ${change.id}: it is rejected now.`];
    if (r.restored.length) lines.push(`${r.restored.join(", ")} came back.`);
    if (r.stoppedRuns.length) lines.push(`Stopped ${r.stoppedRuns.join(", ")}.`);
    for (const c of r.cleaned) lines.push(`${c.run}: ${c.worktreeRemoved ? "worktree removed" : "worktree already gone"}; ${c.branchDeleted ? "branch deleted" : (c.branchKept ?? "branch already gone")}.`);
    if (r.appliedBy.length) lines.push(`Already applied by ${r.appliedBy.join(", ")}: ask ${r.appliedBy.length === 1 ? "it" : "them"} to undo the change in ${r.appliedBy.length === 1 ? "its" : "their"} code.`);
    io.out(lines.join("\n") + "\n");
  });
}

/**
 * `changehop auto-run <change>`: started in the background by an automatic
 * approval. It acts only on a change changehop approved automatically, in
 * automatic mode, once per agent, so an agent gains nothing by running it.
 */
export async function autoRunCommand(io: CommandIo, args: string[]): Promise<number> {
  if (args.length !== 1) throw new BridgeError("`changehop auto-run` needs one change id.", "changehop starts it by itself in automatic mode.");
  const seq = parseId(args[0]!, "changehop auto-run", "Run `changehop auto` to see the log.");
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    await autoRun(db, { root: location.root, env: io.env, changeSeq: seq, say: (line) => io.out(`${new Date().toISOString()} c${seq}: ${line}\n`) });
    return 0;
  } finally {
    db.close();
  }
}
