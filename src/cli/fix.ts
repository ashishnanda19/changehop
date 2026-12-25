import { ADAPTERS } from "../adapters/index.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { fixOn, turnFixOff, turnFixOn, wakeAgents } from "../core/fix.js";
import { resolveLocation } from "../core/location.js";
import { listCommands } from "../core/projectcmds.js";
import { receiptsOn } from "../core/receipt.js";
import { FIX_LIMIT } from "../core/tries.js";
import { andList } from "../core/words.js";
import { requirePerson, type CommandIo } from "./commands.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

/** `changehop fix [on | off]`: send an agent's own failures back to its open session. */
export async function fix(io: CommandIo, args: string[]): Promise<void> {
  const [what, ...extra] = args;
  if (extra.length || (what !== undefined && what !== "on" && what !== "off")) throw new BridgeError(`Unknown \`changehop fix\` arguments: ${args.join(" ")}.`, "Use `changehop fix`, `changehop fix on` or `changehop fix off`.");
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const on = fixOn(db);
    const agents = wakeAgents(db);
    const names = andList(agents.map((a) => a.displayName));
    if (what === undefined) {
      io.out(on ? `On: when ${names || "an agent"} says it is done and a command of yours fails, its open session gets the failure back, at most ${FIX_LIMIT} times for each thing you ask. \`changehop fix off\` stops that.\n` : "Sending failures back is off. `changehop fix on` turns it on.\n");
      return;
    }
    requirePerson(io, `fix ${what}`, "choose whether failures go back to an agent by themselves");
    if (what === "off") {
      if (!yes(await io.ask("Stop sending failures back to the agent? [y/N] "))) return io.out("Nothing changed.\n");
      turnFixOff(db, location.worktree);
      return io.out("Sending failures back is off.\n");
    }
    if (!agents.length) throw new BridgeError("None of the agents in this project has a way to be woken in an open session.", `${andList(ADAPTERS.filter((a) => a.wake).map((a) => a.displayName))} has one. \`changehop next\` still sends failures back to the agent it starts.`);
    io.out(
      [
        `When ${names} says it is done and a command of yours fails, changehop sends the failure to its open session, and it goes on by itself:`,
        `  - at most ${FIX_LIMIT} times for each thing you ask, and it ends sooner without progress, or when a test was weakened;`,
        "  - each time uses your own plan, like a message you type;",
        "  - you are told when it passes or when it stops. If the session is closed, nothing is sent.",
        ...(listCommands(db).some((c) => c.afterAgent) && receiptsOn(db) ? [] : ["It needs commands that run after an agent: `changehop commands detect`, then `changehop receipt on`."]),
        "",
      ].join("\n"),
    );
    if (!yes(await io.ask("Turn it on? [y/N] "))) return io.out("Nothing changed.\n");
    turnFixOn(db, location.worktree);
    io.out(`It is on. ${names} picks up the new hook by itself; if not, start it again.\n`);
  } finally {
    db.close();
  }
}
