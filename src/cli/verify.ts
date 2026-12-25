import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import {
  commandLabel,
  DEFAULT_TIMEOUT_SEC,
  detectCommands,
  folderText,
  isKind,
  KINDS,
  listCommands,
  normalizeFolder,
  removeCommand,
  resultText,
  runVerify,
  setCommand,
  type VerifyResult,
} from "../core/projectcmds.js";
import { receiptsOn } from "../core/receipt.js";
import { inAgentShell } from "../adapters/index.js";
import { requirePerson, type CommandIo } from "./commands.js";

/** When the person's commands run, for every question about them. */
export const WHEN = "after an agent says it is done, and when you type `changehop verify`";
export const AFTER_AGENT_NOTE = "It then runs the code as the agent left it, on this computer, without asking you again. `changehop receipt off` stops that.";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function options(args: string[]): { positionals: string[]; folder: string; timeout: number } {
  const positionals: string[] = [];
  let folder = "";
  let timeout = DEFAULT_TIMEOUT_SEC;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--in") folder = normalizeFolder(args[++i]);
    else if (a === "--timeout") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 24 * 3600) throw new BridgeError("--timeout takes a whole number of seconds, from 1 to 86400.", "For example: --timeout 300");
      timeout = n;
    } else if (a.startsWith("--")) throw new BridgeError(`Unknown option ${a}.`, "Run `changehop help` to see the options.");
    else positionals.push(a);
  }
  return { positionals, folder, timeout };
}

const USAGE =
  'Use `changehop commands`, `changehop commands detect`, `changehop commands set <test|build|typecheck> "<command>" [--in <folder>] [--timeout <seconds>]` or `changehop commands remove <kind> [--in <folder>]`.';

/** `changehop commands [detect|set|remove]`: the person's own test, build and type-check commands. */
export async function commands(io: CommandIo, args: string[]): Promise<void> {
  const [action, ...rest] = args;
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    if (action === undefined) {
      const list = listCommands(db);
      if (!list.length) {
        io.out("No commands are set, so changehop cannot verify code it does not read. Run `changehop commands detect` to have changehop suggest some, or set one with `changehop commands set test \"npm test\"`.\n");
        return;
      }
      io.out("Your commands. changehop runs only these, with `changehop verify` and after an agent says it is done:\n");
      for (const c of list) io.out(`  ${commandLabel(c)}: ${c.command} (stops after ${c.timeoutSec} s)${c.afterAgent ? "" : "  only with `changehop verify`; `changehop receipt on` allows both"}\n`);
      if (!receiptsOn(db)) io.out("Receipts are off, so nothing runs after an agent. Turn them on with `changehop receipt on`.\n");
      return;
    }
    if (action === "detect") {
      if (rest.length) throw new BridgeError(`\`changehop commands detect\` takes no arguments (got: ${rest.join(" ")}).`, USAGE);
      const found = detectCommands(location.worktree);
      if (!found.length) {
        io.out('changehop found nothing to suggest here. Set a command yourself: changehop commands set test "<command>" [--in <folder>].\n');
        return;
      }
      if (inAgentShell(io.env) || io.env.CHANGEHOP_AGENT || !io.interactive) {
        io.out("changehop found these in the project's files. Nothing has run. To let changehop run one, type its line yourself, in your own terminal:\n");
        for (const sg of found) io.out(`  changehop commands set ${sg.kind} ${JSON.stringify(sg.command)}${sg.folder ? ` --in ${sg.folder}` : ""}   (from ${sg.from})\n`);
        io.out("Nothing was saved: only a person can choose which commands changehop runs.\n");
        return;
      }
      io.out(`changehop found these in the project's files. Nothing has run. Answer y for each one changehop may run ${WHEN}. ${AFTER_AGENT_NOTE}\n`);
      let saved = 0;
      for (const s of found) {
        if (yes(await io.ask(`  ${commandLabel(s)}: ${s.command}   (from ${s.from}) [y/N] `))) {
          setCommand(db, { kind: s.kind, folder: s.folder, command: s.command, timeoutSec: DEFAULT_TIMEOUT_SEC, afterAgent: true });
          saved++;
        }
      }
      io.out(saved ? `Saved ${saved} ${saved === 1 ? "command" : "commands"}. Run \`changehop verify\` to run them.\n` : "Nothing was saved.\n");
      return;
    }
    if (action === "set") {
      const { positionals, folder, timeout } = options(rest);
      const [kind, command, ...extra] = positionals;
      if (!kind || !isKind(kind) || !command || extra.length) throw new BridgeError(`\`changehop commands set\` needs a kind (${KINDS.join(", ")}) and the command in quotes.`, USAGE);
      requirePerson(io, "commands set", "choose which commands changehop runs");
      const label = commandLabel({ kind, folder });
      if (!yes(await io.ask(`changehop will run this ${WHEN}${folder ? `, in ${folder}/` : ""}, stopping it after ${timeout} s:\n  ${label}: ${command}\n${AFTER_AGENT_NOTE}\nSave it? [y/N] `))) {
        io.out("Nothing was saved.\n");
        return;
      }
      setCommand(db, { kind, folder, command, timeoutSec: timeout, afterAgent: true });
      io.out(`Saved ${label}. Run \`changehop verify\` to run your commands.\n`);
      return;
    }
    if (action === "remove") {
      const { positionals, folder } = options(rest);
      const [kind, ...extra] = positionals;
      if (!kind || !isKind(kind) || extra.length) throw new BridgeError(`\`changehop commands remove\` needs a kind (${KINDS.join(", ")}).`, USAGE);
      requirePerson(io, "commands remove", "choose which commands changehop runs");
      const label = commandLabel({ kind, folder });
      if (!listCommands(db).some((c) => c.kind === kind && c.folder === folder)) {
        io.out(`There is no ${label} command. Run \`changehop commands\` to see them.\n`);
        return;
      }
      if (!yes(await io.ask(`Remove ${label}? [y/N] `))) {
        io.out("Nothing changed.\n");
        return;
      }
      removeCommand(db, kind, folder);
      io.out(`Removed ${label}.\n`);
      return;
    }
    throw new BridgeError(`Unknown \`changehop commands\` action: ${action}.`, USAGE);
  } finally {
    db.close();
  }
}

export function formatVerify(v: VerifyResult): string {
  const lines: string[] = [];
  if (!v.commands.length) {
    lines.push("You have not set any commands, so changehop could not verify anything. Run `changehop commands detect`, or `changehop commands set test \"<command>\"`.");
  } else {
    lines.push(`Ran your ${v.commands.length === 1 ? "command" : `${v.commands.length} commands`}:`);
    for (const r of v.commands) {
      lines.push(`  ${resultText(r)}`);
      if (!r.ok && r.tail) lines.push(...r.tail.split("\n").map((l) => `      ${l}`));
    }
  }
  if (v.changed.length) {
    lines.push("", `${v.changed.length === 1 ? "1 code file" : `${v.changed.length} code files`} changed since ${v.base}.`);
    if (v.uncovered.length) {
      lines.push("Could not verify:");
      for (const f of v.uncovered) {
        const top = f.includes("/") ? f.split("/")[0]! : "";
        lines.push(`  ${f}: no command runs in ${folderText(top)}, so changehop could not verify it.`);
      }
    } else if (v.commands.length) {
      lines.push("Every changed file is under a folder one of your commands runs in.");
    }
  }
  lines.push("", v.exitCode === 0 ? "All passed." : v.exitCode === 1 ? "Something failed: see above." : "Nothing failed, but changehop could not verify everything: see above.");
  return lines.join("\n") + "\n";
}

/** `changehop verify [--only <kind>]`: run the confirmed commands. Returns the exit code. */
export function verify(io: CommandIo, args: string[]): number {
  let only: (typeof KINDS)[number] | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--only" && args[i + 1] && isKind(args[i + 1]!)) only = args[++i] as (typeof KINDS)[number];
    else throw new BridgeError(`Unknown \`changehop verify\` arguments: ${args.join(" ")}.`, `Use \`changehop verify\` or \`changehop verify --only ${KINDS.join("|")}\`.`);
  }
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const result = runVerify(db, location.worktree, { only });
    io.out(formatVerify(result));
    return result.exitCode;
  } finally {
    db.close();
  }
}
