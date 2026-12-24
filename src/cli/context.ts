// `changehop handoff`, `changehop decision add` and `changehop decisions` (Phase 3).
import { ADAPTERS, agentIdFor } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import { addDecision, handoffBrief, listDecisions, saveHandoff } from "../core/context.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { requirePerson, withDb, type CommandIo } from "./commands.js";
import { sizeText } from "../core/words.js";
import { localTime } from "./format.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

/** `changehop handoff <agent> [--from A] [--task "..."]`: show the brief, and give it to the agent once the person says yes. */
export async function handoff(io: CommandIo, args: string[], opts: { from?: string | undefined; task?: string | undefined }): Promise<void> {
  if (args.length !== 1) {
    const [a, b] = [ADAPTERS[1] ?? ADAPTERS[0]!, ADAPTERS[0]!];
    throw new BridgeError("Usage: changehop handoff <agent> [--from <agent>] [--task \"what to do next\"].", `For example: changehop handoff ${a.id} --from ${b.id} --task "Add a pay button to each order".`);
  }
  const to = agentIdFor(args[0]!);
  if (opts.from !== undefined) opts = { ...opts, from: agentIdFor(opts.from) };
  requirePerson(io, "handoff", "hand work to another agent");
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const brief = handoffBrief({ db, root: location.root, worktree: location.worktree, to, from: opts.from, task: opts.task });
    const name = listAgents(db).find((a) => a.id === to)?.displayName ?? to;
    io.out(`${brief}\n\nThis brief is ${sizeText(brief.length)}.\n\n`);
    io.out(
      `${opts.from ? `This includes what you asked ${listAgents(db).find((a) => a.id === opts.from)?.displayName ?? opts.from} and its unfinished work, which agents never see without a handoff. ` : ""}Nothing is sent until you say yes.\n`,
    );
    if (!yes(await io.ask(`Give this brief to ${name}? [y/N] `))) {
      io.out("Nothing was handed off.\n");
      return;
    }
    saveHandoff(db, { to, from: opts.from, task: opts.task, brief });
    io.out(
      [
        `Handed off. ${name} gets this brief the next time it calls get_context (once).`,
        `In a fresh ${name} chat, say: "Call the changehop get_context tool and continue from the handoff."`,
        "",
      ].join("\n"),
    );
  } finally {
    db.close();
  }
}

/** `changehop decision add "text" [--why "..."] [--files a,b]`. */
export function decisionAdd(io: CommandIo, args: string[], opts: { why?: string | undefined; files?: string | undefined }): void {
  const [sub, ...words] = args;
  if (sub !== "add") throw new BridgeError('Usage: changehop decision add "the decision" [--why "the reason"] [--files a,b].', "List them with `changehop decisions`.");
  const decision = words.join(" ").trim();
  if (!decision) throw new BridgeError("`changehop decision add` needs the decision.", 'For example: changehop decision add "Money is stored as integer cents" --why "No float rounding".');
  requirePerson(io, "decision add", "record a decision");
  const location = resolveLocation(io.cwd, io.env);
  withDb(io, (db) => {
    const files = opts.files ? opts.files.split(",").map((f) => f.trim()).filter(Boolean) : [];
    const d = addDecision(db, { decision, why: opts.why ?? null, files }, location.worktree);
    io.out(`Recorded ${d.id}: ${d.decision}${d.why ? ` (why: ${d.why})` : ""}. Agents see it in get_context and in handoff briefs.\n`);
  });
}

/** `changehop decisions`: the decision log, newest first. */
export function decisions(io: CommandIo): void {
  withDb(io, (db) => {
    const list = listDecisions(db);
    if (!list.length) {
      io.out('No decisions yet. Add one with `changehop decision add "..." --why "..."`; agents add theirs to publish_change, and they count once you approve the change.\n');
      return;
    }
    const lines = ["Decisions, newest first (yours, and those in approved changes):", ""];
    for (const d of list) {
      lines.push(`${d.id.padEnd(4)}  ${d.decision.replace(/\.$/, "")}.${d.why ? ` Why: ${d.why.replace(/\.$/, "")}.` : ""}${d.files.length ? ` Files: ${d.files.join(", ")}` : ""}`);
      lines.push(`      ${d.by === "person" ? "you" : `with change ${d.by}`}, ${localTime(d.createdAt)}`);
    }
    io.out(`${lines.join("\n")}\n`);
  });
}
