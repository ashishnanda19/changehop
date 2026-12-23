import { ADAPTERS } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import { approvalKey } from "../core/approval.js";
import { AUTO_RUNS_PER_HOUR, autoRun, getMode, listDecisions, RULES, setMode, stopAutomatic, undoable, undoAutomatic, type AutoDecision } from "../core/auto.js";
import { parseId } from "../core/changes.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { listCommands } from "../core/projectcmds.js";
import { acceptTerms, DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, rememberProgram, runnerReady } from "../core/runs.js";
import { ago } from "../core/words.js";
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

/** The registered agents changehop has an adapter for, and whether it can start each one. */
function startable(db: Db, io: CommandIo) {
  const ids = new Set(listAgents(db).map((a) => a.id));
  return ADAPTERS.filter((a) => ids.has(a.id)).map((adapter) => ({ adapter, ready: runnerReady(adapter, io.env, db) }));
}

function limitsText(): string[] {
  return [
    "Limits:",
    "  - Each agent is started at most once per change, and never on a change that came from a run changehop started.",
    `  - Each run gets at most ${DEFAULT_RUN_TIMEOUT_SEC} s, and the agent's CLI a budget of $${DEFAULT_RUN_BUDGET_USD.toFixed(2)} where it takes one.`,
    `  - At most ${AUTO_RUNS_PER_HOUR} automatic runs an hour.`,
    "  - The first run whose commands fail, or that does not finish, switches the project back to manual and tells you.",
    "  - changehop never merges or pushes: each run stays on its own branch for you to review.",
  ];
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
        lines.push("", "Agents:", ...startable(db, io).map(({ adapter, ready }) => `  - ${adapter.displayName}: ${ready.ok ? "changehop can start it" : `changehop cannot start it (${ready.why})`}`));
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
    if (approvalKey(db)) {
      throw new BridgeError("An approval passphrase is set, and only you can give it, so changehop cannot approve anything by itself.", "Turn the passphrase off with `changehop passphrase off` first, or stay in manual mode.");
    }
    if (!listCommands(db).some((c) => c.kind === "test")) {
      throw new BridgeError("No test command is set, so changehop could not verify what an agent changes.", "Set one first, for example: changehop commands set test \"npm test\" (`changehop commands detect` suggests some).");
    }
    const agents = startable(db, io);
    const ready = agents.filter((a) => a.ready.ok);
    if (!ready.length) {
      throw new BridgeError(
        `changehop can start none of this project's agents, so every change would wait for you anyway:\n${agents.map(({ adapter, ready: r }) => `  - ${adapter.displayName}: ${r.ok ? "" : r.why}`).join("\n")}`,
        "See README, \"Running the other agent for you\".",
      );
    }
    const lines = [
      "In automatic mode, when an agent publishes a change, changehop checks it against the rules below (fixed rules in code, not a model's judgement).",
      "If it matches none, changehop approves it, and starts each agent that receives it on its own branch and worktree, then runs your commands.",
      "",
      ...rulesText(),
      "",
      ...limitsText(),
      "",
      "Agents changehop can start (each run uses your own plan's limits or API credits):",
      ...ready.map(({ adapter }) => `  - ${adapter.displayName}: ${adapter.runner!.costNote({ budgetUsd: DEFAULT_RUN_BUDGET_USD })} ${adapter.runner!.termsNote}${adapter.runner!.untested ? " Untested: changehop has not run the real CLI yet." : ""}`),
      ...agents.filter((a) => !a.ready.ok).map(({ adapter, ready: r }) => `  - ${adapter.displayName}: changehop cannot start it, so it gets updates as usual (${r.ok ? "" : r.why})`),
      "",
      "changehop tells you with a desktop notification whenever it approves, runs, asks or stops. `changehop stop` turns it off at any time; `changehop undo <change>` takes back an approval.",
      "",
    ];
    io.out(lines.join("\n"));
    if ((await io.ask("Type yes to turn on automatic mode: ")).trim().toLowerCase() !== "yes") {
      io.out("Nothing changed: still manual.\n");
      return;
    }
    for (const { adapter, ready: r } of ready) {
      acceptTerms(db, adapter.id);
      if (r.ok) rememberProgram(db, adapter.id, r.program);
    }
    setMode(db, "automatic", `You turned on automatic mode (changehop can start ${ready.map((a) => a.adapter.displayName).join(", ")}).`);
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
    if (r.runs.length) lines.push(`Stopped ${r.runs.map((x) => `${x.id} (${x.branch})`).join(", ")}. Their worktrees are kept; \`changehop run --clean <run>\` removes one.`);
    else lines.push("No automatic run was going.");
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
