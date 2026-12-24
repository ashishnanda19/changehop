/**
 * Turning automatic mode on: what it needs, what it will do and what it
 * costs, worked out once for the command line and the Mac app. The caller
 * shows it and asks the person.
 */
import { ADAPTERS } from "../adapters/index.js";
import { listAgents } from "./agents.js";
import { approvalKey } from "./approval.js";
import { AUTO_RUNS_PER_HOUR, getMode, setMode } from "./auto.js";
import type { Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { listCommands, type ProjectCommand } from "./projectcmds.js";
import { acceptTerms, DEFAULT_RUN_BUDGET_USD, DEFAULT_RUN_TIMEOUT_SEC, rememberProgram, runnerReady, type Readiness } from "./runs.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The limits on automatic runs, one plain sentence each. */
export const AUTO_LIMITS: readonly string[] = [
  "Each agent is started at most once per change, and never on a change that came from a run changehop started.",
  `Each run gets at most ${DEFAULT_RUN_TIMEOUT_SEC} s, and the agent's CLI a budget of $${DEFAULT_RUN_BUDGET_USD.toFixed(2)} where it takes one.`,
  `At most ${AUTO_RUNS_PER_HOUR} automatic runs an hour.`,
  "The first run whose commands fail, or that does not finish, switches the project back to manual and tells you.",
  "changehop never merges or pushes: each run stays on its own branch for you to review.",
];

export interface AutoAgent {
  id: string;
  name: string;
  ready: Readiness;
  /** What a run costs and whose terms allow it; null when changehop cannot start it. */
  note: string | null;
}

/** The registered agents changehop has an adapter for, and whether it can start each one. Starts their CLIs to ask how they are signed in. */
export function startable(db: Db, env: Env): AutoAgent[] {
  const ids = new Set(listAgents(db).map((a) => a.id));
  return ADAPTERS.filter((a) => ids.has(a.id)).map((a) => {
    const ready = runnerReady(a, env, db);
    const note = ready.ok ? `${ready.runner.costNote({ budgetUsd: DEFAULT_RUN_BUDGET_USD })} ${ready.runner.termsNote}${ready.runner.untested ? " Untested: changehop has not run the real CLI yet." : ""}` : null;
    return { id: a.id, name: a.displayName, ready, note };
  });
}

export interface AutoPlan {
  agents: AutoAgent[];
  tests: ProjectCommand[];
}

/** Can automatic mode be turned on? Throws with the reason and the next step when not. */
export function automaticPlan(db: Db, env: Env): AutoPlan {
  if (approvalKey(db)) {
    throw new BridgeError("An approval passphrase is set, and only you can give it, so changehop cannot approve anything by itself.", "Turn the passphrase off with `changehop passphrase off` first, or stay in manual mode.");
  }
  const tests = listCommands(db).filter((c) => c.kind === "test");
  if (!tests.length) {
    throw new BridgeError("No test command is set, so changehop could not verify what an agent changes.", 'Set one first, for example: changehop commands set test "npm test" (`changehop commands detect` suggests some).');
  }
  const agents = startable(db, env);
  if (!agents.some((a) => a.ready.ok)) {
    throw new BridgeError(
      `changehop can start none of this project's agents, so every change would wait for you anyway:\n${agents.map((a) => `  - ${a.name}: ${a.ready.ok ? "" : a.ready.why}`).join("\n")}`,
      'See docs/REFERENCE.md, "Running the other agent for you".',
    );
  }
  return { agents, tests };
}

/** Turn automatic mode on, after the person saw `plan` and said yes. */
export function turnOnAutomatic(db: Db, plan: AutoPlan): void {
  if (getMode(db) === "automatic") return;
  const ready = plan.agents.filter((a) => a.ready.ok);
  for (const a of ready) {
    acceptTerms(db, a.id);
    if (a.ready.ok) rememberProgram(db, a.id, a.ready.program);
  }
  setMode(db, "automatic", `You turned on automatic mode (changehop can start ${ready.map((a) => a.name).join(", ")}).`);
}
