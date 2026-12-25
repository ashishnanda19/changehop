/**
 * The first `changehop init` in a project, in a person's terminal: a few
 * plain questions, then only the steps that person needs (Phase 12). Enter
 * takes the default everywhere, and an answer it does not understand does
 * too, so it never loops and never guesses a yes.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { ADAPTERS, typedName, type AgentAdapter } from "../adapters/index.js";
import { writeText } from "../adapters/write.js";
import { listAgents } from "../core/agents.js";
import { openDatabase } from "../core/db.js";
import { init } from "../core/init.js";
import { laneFolder, LANES_FILE } from "../core/lanes.js";
import { dataDirOf, findMainRoot, findWorktree, refuseTrackedData } from "../core/location.js";
import { setSolo, SHARING } from "../core/memory.js";
import { commandLabel, DEFAULT_TIMEOUT_SEC, detectCommands, listCommands, setCommand } from "../core/projectcmds.js";
import { captureEnabled } from "../core/work.js";
import { AFTER_AGENT_NOTE } from "./verify.js";
import { personCanSee, type CommandIo } from "./commands.js";
import { hasPast } from "../core/learn.js";
import { learnNow } from "./learn.js";
import { turnCaptureOn } from "../core/capture.js";

export function wantsGuide(io: CommandIo, values: { yes?: boolean | undefined; guided?: boolean | undefined }): boolean {
  if (values.yes || !io.interactive || !personCanSee(io)) return false;
  if (values.guided) return true;
  const root = io.env.CHANGEHOP_ROOT ?? findMainRoot(findWorktree(io.cwd));
  return !existsSync(dataDirOf(root).dbPath);
}

/** Does this agent look installed? Only whether its program or folder exists. */
export function looksInstalled(a: AgentAdapter, env: Readonly<Record<string, string | undefined>>): boolean {
  if (!a.detect) return false;
  const home = env.HOME || homedir();
  if (a.detect.folders.some((f) => existsSync(join(home, f)))) return true;
  return a.detect.programs.some((p) => spawnSync("sh", ["-c", 'command -v "$1"', "sh", p], { env: env as NodeJS.ProcessEnv, stdio: "ignore" }).status === 0);
}

/** "1 3", "1,3", "<agent> <agent>" or "all"; null when it is something else. */
function chosenAgents(answer: string): AgentAdapter[] | null {
  const words = answer.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (words.length === 1 && words[0] === "all") return [...ADAPTERS];
  const picked = words.map((w) => (/^\d+$/.test(w) ? ADAPTERS[Number(w) - 1] : ADAPTERS.find((a) => a.id === w || a.aliases?.includes(w))));
  if (!words.length || picked.some((a) => !a)) return null;
  return ADAPTERS.filter((a) => picked.includes(a));
}

const names = (list: readonly AgentAdapter[]) => list.map((a) => a.displayName).join(", ");
const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

/** Offer to run what the project's files suggest. Nothing when the person set commands before, or there is nothing to suggest. */
async function offerCommands(io: CommandIo, dbPath: string, worktree: string): Promise<void> {
  const db = openDatabase(dbPath);
  try {
    const found = listCommands(db).length ? [] : detectCommands(worktree);
    if (!found.length) return;
    io.out(
      "When an agent says it is done, changehop can check it with this project's own commands, and tell you what failed.\n" +
        `Found here, nothing has run yet:\n${found.map((c) => `  ${commandLabel(c)}: ${c.command}`).join("\n")}\n${AFTER_AGENT_NOTE}\n`,
    );
    const ok = yes(await io.ask(`Run ${found.length === 1 ? "it" : "them"} after an agent says it is done? [y/N] `));
    if (ok) for (const c of found) setCommand(db, { kind: c.kind, folder: c.folder, command: c.command, timeoutSec: DEFAULT_TIMEOUT_SEC, afterAgent: true });
    io.out(ok ? "Saved. `changehop receipt` shows the result.\n\n" : "Nothing will run. `changehop commands detect` asks again, for each one.\n\n");
  } finally {
    db.close();
  }
}

export async function guidedInit(io: CommandIo): Promise<void> {
  const worktree = findWorktree(io.cwd);
  const root = io.env.CHANGEHOP_ROOT ?? findMainRoot(worktree);
  refuseTrackedData(root);
  io.out(`Setting up changehop in ${worktree}\n\nA few short questions. Enter takes the answer in [brackets]. Nothing is written until these are answered.\n\n`);

  // 1. Which agents
  const found = ADAPTERS.filter((a) => looksInstalled(a, io.env));
  const byDefault = found.length ? found : ADAPTERS.filter((a) => !a.optIn);
  io.out(`Which coding agents do you use in this project?\n${ADAPTERS.map((a, i) => `  ${i + 1}. ${a.displayName}${found.includes(a) ? "  (found on this computer)" : ""}${a.untested ? "  (not yet tested with the real app)" : ""}`).join("\n")}\n`);
  const numbers = byDefault.map((a) => ADAPTERS.indexOf(a) + 1).join(" ");
  const first = await io.ask(`Type their numbers [${numbers}]: `);
  const agents = first.trim() === "" ? byDefault : (chosenAgents(first) ?? byDefault);
  io.out(`${first.trim() !== "" && !chosenAgents(first) ? `"${first.trim()}" is not a list of numbers, so using the default. ` : ""}Setting up: ${names(agents)}.\n\n`);

  // 2. How they work
  let together = false;
  if (agents.length > 1) {
    io.out("How do you work?\n  1. One agent at a time, switching between them\n  2. Several agents at once, side by side\n");
    const how = (await io.ask("Type 1 or 2 [1]: ")).trim();
    together = how === "2";
    if (how !== "" && how !== "1" && how !== "2") io.out(`"${how}" is not 1 or 2, so using 1.\n`);
    io.out("\n");
  }

  // 3. One at a time: carry on where the last session stopped
  let solo = false;
  if (!together) {
    io.out(
      (agents.length > 1
        ? [
            "Should your agents share what they know? Suggested when you switch between them: the next one then",
            "carries on without you explaining the project again.",
            `  Shared: ${SHARING.what}.`,
            `  With: ${SHARING.who}.`,
            "  Kept in this project's .changehop folder on this computer, with secrets taken out first. changehop itself",
            "  sends nothing anywhere. A change that an agent publishes still waits for your yes.",
            "  You can turn it off at any time (`changehop solo off`, `changehop capture off`).",
            "",
          ]
        : [
            "Should a new session pick up where the last one stopped?",
            "  For that, changehop keeps what you type to the agent, the files each session changed, and the notes it saves,",
            "  in this project's .changehop folder on this computer. Secrets are taken out first, and changehop sends nothing anywhere.",
            "  You can turn it off at any time (`changehop solo off`, `changehop capture off`).",
            "",
          ]
      ).join("\n"),
    );
    solo = yes(await io.ask(agents.length > 1 ? "Let them share? [y/N] " : "Turn this on? [y/N] "));
    io.out("\n");
  }

  // 4. Side by side: who works where
  const lanes: Record<string, string[]> = {};
  const lanesFile = join(root, LANES_FILE);
  if (together && !existsSync(lanesFile)) {
    io.out("Does each agent have its own folder? changehop then warns you when one changes another's.\nType a folder of this project (like backend), or press Enter to skip.\n");
    const taken = new Map<string, string>();
    for (const a of agents) {
      const answer = (await io.ask(`  ${a.displayName}: `)).trim();
      if (answer === "") continue;
      const folder = laneFolder(answer);
      if (!folder || !existsSync(join(root, folder))) io.out(`    There is no folder "${answer}" in this project, so ${a.displayName} gets none.\n`);
      else if (taken.has(folder)) io.out(`    ${folder} is already ${taken.get(folder)}'s, so ${a.displayName} gets none.\n`);
      else {
        taken.set(folder, a.displayName);
        lanes[a.id] = [folder];
      }
    }
    io.out("\n");
  }

  const result = init({ cwd: io.cwd, env: io.env, adapters: agents, chosen: true });
  const changed = new Set(result.files.filter((f) => f.action !== "unchanged").map((f) => f.path));
  const notes: string[] = [];
  {
    const db = openDatabase(result.dbPath);
    try {
      setSolo(db, solo);
      if (solo) for (const f of turnCaptureOn(db, worktree)) if (f.action !== "unchanged") changed.add(f.path);
      if (!solo && captureEnabled(db)) notes.push("changehop still keeps what you type to the agents, as you allowed before. `changehop capture off` stops that.");
      if (!solo && !together && agents.length > 1) notes.push(SHARING.off);
      const before = listAgents(db).filter((r) => !agents.some((a) => a.id === r.id));
      if (before.length) notes.push(`Still set up from before: ${before.map((r) => r.displayName).join(", ")}.`);
    } finally {
      db.close();
    }
  }
  if (Object.keys(lanes).length) {
    writeText(lanesFile, JSON.stringify({ lanes }, null, 2) + "\n");
    changed.add(lanesFile);
  }

  // 5. What was there before. Last, because the setup itself is done by now.
  if (hasPast(worktree)) {
    io.out("This project has a past. changehop can tell your agents what was built and decided before today.\n");
    const db = openDatabase(result.dbPath);
    try {
      await learnNow(io, db, root, worktree);
    } finally {
      db.close();
    }
    io.out("\n");
  }

  // 6. The project's own checks, for the receipt after an agent says it is done
  await offerCommands(io, result.dbPath, worktree);

  const shown = [...changed].map((p) => {
    const rel = relative(worktree, p);
    return rel.startsWith("..") ? p : rel;
  });
  const steps = [
    ...agents.map((a) => `${a.displayName}: ${a.afterInstall.join(" ")}`),
    together
      ? "Then work as usual. When an agent changes something another one uses, a notification tells you. Read it with `changehop pending` and send it with `changehop approve c1`, or do both in your browser with `changehop dashboard`."
      : solo
        ? "Then work as usual. Your next session starts with a short brief of this one. See it any time with `changehop memory brief`."
        : "Then work as usual. An agent's next session starts with its own notes from this one. See what it did with `changehop dashboard`.",
    "Once each agent has finished a small task, run `changehop doctor`: it checks that everything really works, and says how to fix what does not.",
  ];
  io.out(
    `Done. ${shown.length ? `changehop wrote its own part of: ${shown.join(", ")}.` : "The agents' files were already up to date."}\n` +
      `Its data is in .changehop/, which git ignores. To take everything out again: \`changehop remove\`.\n${notes.map((n) => `${n}\n`).join("")}\nNext:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}\n\n` +
      `To add an agent later: \`changehop init --agents ${typedName(ADAPTERS.find((a) => !agents.includes(a)) ?? ADAPTERS[0]!)}\`. To answer these questions again: \`changehop init --guided\`.\n`,
  );
}
