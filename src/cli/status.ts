import { getMode } from "../core/auto.js";
import { listAgents } from "../core/agents.js";
import { resolveLocation } from "../core/location.js";
import { unfinishedJob } from "../core/jobs.js";
import { openStep } from "../core/steps.js";
import { BridgeError } from "../core/errors.js";
import { agentStatus, type AgentStatus } from "../core/status.js";
import { personCanSee, withDb, type CommandIo } from "./commands.js";
import { makeStyle, type Style } from "./format.js";

export function formatStatus(list: AgentStatus[], s: Style): string {
  if (!list.length) return "No agents are registered. Run `changehop init` in the repository.\n";
  const row = (label: string, lines: string[]) => lines.map((l, i) => `  ${(i ? "" : label).padEnd(15)}${l}`);
  return (
    list
      .map((a) =>
        [
          s.bold(a.name),
          ...row("Now:", [a.now]),
          ...row("Unfinished:", a.unfinished.length ? a.unfinished : ["nothing changehop knows of"]),
          ...row("Blocked:", a.blocked.length ? a.blocked : ["nothing"]),
          ...row("Gets changes:", [a.gets]),
        ].join("\n"),
      )
      .join("\n\n") + "\n"
  );
}

/** `changehop status`: what each agent is doing now, what is unfinished and what is blocked. For the person only. */
export function status(io: CommandIo): void {
  if (!personCanSee(io)) {
    throw new BridgeError(
      "`changehop status` shows changes you have not approved yet, so it is hidden here: this looks like a coding agent's shell, or it has no terminal on its input.",
      "Run `changehop status` yourself, in a terminal.",
    );
  }
  withDb(io, (db) => {
    const s = makeStyle(io.color);
    io.out(formatStatus(agentStatus(db, io.env), s));
    const going = unfinishedJob(db);
    if (going) io.out(`\nJob ${going.seq} is ${going.status}: ${going.task.slice(0, 100)}. ${going.status === "paused" ? "Let it go on with \`changehop job continue\`" : "See it with \`changehop job\`"}.\n`);
    const step = openStep(db, resolveLocation(io.cwd, io.env).worktree);
    if (step) {
      const name = listAgents(db).find((a) => a.id === step.to)?.displayName ?? step.to;
      io.out(`\nNext in this folder: ${name}${step.status === "ready" ? ", ready to start: `changehop next`" : ", when another agent says it is done"}.\n`);
    }
    io.out(s.dim(`\n${getMode(db) === "automatic" ? "Automatic" : "Manual"} mode. This comes from the agents' hooks, runs and notes: an agent that is thinking, or running a command, shows only what it last did.\n`));
  });
}
