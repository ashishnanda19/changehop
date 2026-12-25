import { setPriority } from "node:os";
import type { Db } from "../core/db.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { allowAfterAgent, commandLabel, listCommands, resultText } from "../core/projectcmds.js";
import { inShort, listReceipts, loadReceipt, receiptNow, receiptsOn, runReceipts, setReceipts, type Receipt, type ReceiptData } from "../core/receipt.js";
import { personCanSee, requirePerson, type CommandIo } from "./commands.js";
import { localTime, makeStyle, type Style } from "./format.js";
import { AFTER_AGENT_NOTE } from "./verify.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);
const USAGE = "Use `changehop receipt`, `changehop receipt <number>`, `changehop receipt list`, `changehop receipt on` or `changehop receipt off`.";
const TAIL = 6;

const quoted = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return `"${one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one}"`;
};

/** `person` false: in an agent's shell the requests, the agent's words and the commands' output are left out. */
export function formatReceipt(r: Receipt, d: ReceiptData, s: Style, person: boolean): string {
  const lines = [`${s.bold(`Receipt ${r.seq}`)}  ${r.agentName}  ${s.dim(localTime(r.createdAt))}`, ""];
  const part = (name: string, text: string[]) => {
    if (text.length) lines.push(`${s.bold(name)}`, ...text.map((t) => `  ${t}`), "");
  };
  if (person) {
    part("You asked", d.asked.length ? d.asked.map((q) => `${quoted(q.text, 200)} ${s.dim(`(${q.id})`)}`) : [s.dim("Not recorded.")]);
    part(`${r.agentName} says`, d.says.length ? d.says.map((x) => `${x.did}${x.files.length ? s.dim(` (${x.files.join(", ")})`) : ""}`) : [d.message ? quoted(d.message, 400) : s.dim("Nothing that changehop can read.")]);
  } else lines.push("What the person asked and the commands' output are hidden here, because this looks like a coding agent's shell, or it has no terminal on its input.", "");
  const failed = new Map(d.commands.filter((c) => !c.ok).map((c) => [resultText(c), c.why?.length ? c.why : c.tail.split("\n").filter((l) => l.trim()).slice(-TAIL)]));
  part(
    "Look at this",
    d.look.flatMap((t) => {
      const tail = person ? (failed.get(t) ?? []) : [];
      return [`${s.red("!")} ${t}`, ...tail.map((l) => `    ${s.dim(l)}`)];
    }),
  );
  part("Proven", d.proven.map((t) => `${s.green("✓")} ${t}`));
  part("Not proven", d.notProven.map((t) => `- ${t}`));
  return `${lines.join("\n").trimEnd()}\n`;
}

function line(db: Db, r: Receipt, s: Style): string {
  const d = receiptNow(db, r);
  const short = r.status === "waiting" || r.status === "running" ? "your commands are running" : d.look.length ? s.red(inShort(d)) : d.commands.some((c) => c.ok) ? s.green("your commands passed") : "nothing was run";
  return `  ${String(r.seq).padStart(3)}  ${s.dim(localTime(r.createdAt))}  ${r.agentName}  ${short}`;
}

/** `changehop receipt [<number> | list | on | off]`. */
export async function receipt(io: CommandIo, args: string[]): Promise<void> {
  const [what, ...extra] = args;
  if (extra.length || (what !== undefined && !/^(\d+|list|on|off)$/.test(what))) throw new BridgeError(`Unknown \`changehop receipt\` arguments: ${args.join(" ")}.`, USAGE);
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  const s = makeStyle(io.color);
  try {
    if (what === "on" || what === "off") return await turn(io, db, what === "on");
    if (what === "list") {
      const all = listReceipts(db, location.worktree, 20);
      io.out(all.length ? `Receipts in ${location.worktree}, newest first:\n${all.map((r) => line(db, r, s)).join("\n")}\n` : none(db));
      return;
    }
    const r = what === undefined ? listReceipts(db, location.worktree, 1)[0] : loadReceipt(db, Number(what));
    if (!r && what !== undefined) throw new BridgeError(`There is no receipt ${what}.`, "`changehop receipt list` shows them. The oldest are deleted after a while.");
    io.out(r ? formatReceipt(r, receiptNow(db, r), s, personCanSee(io)) : none(db));
  } finally {
    db.close();
  }
}

const none = (db: Db) =>
  receiptsOn(db)
    ? "No receipt yet. When an agent says it is done and files changed, changehop makes one by itself.\n"
    : "Receipts are off. Turn them on with `changehop receipt on`.\n";

async function turn(io: CommandIo, db: Db, on: boolean): Promise<void> {
  requirePerson(io, `receipt ${on ? "on" : "off"}`, "choose what changehop runs after an agent");
  if (!on) {
    if (!yes(await io.ask("Turn receipts off? changehop then runs nothing after an agent. `changehop verify` still works. [y/N] "))) return io.out("Nothing changed.\n");
    setReceipts(db, false);
    return io.out("Receipts are off.\n");
  }
  const commands = listCommands(db);
  const fresh = commands.filter((c) => !c.afterAgent);
  if (commands.length) {
    io.out(`After an agent says it is done, changehop will run:\n${commands.map((c) => `  ${commandLabel(c)}: ${c.command}\n`).join("")}${AFTER_AGENT_NOTE}\n`);
    if ((fresh.length || !receiptsOn(db)) && !yes(await io.ask("Allow it? [y/N] "))) return io.out("Nothing changed.\n");
    allowAfterAgent(db);
  }
  setReceipts(db, true);
  io.out(commands.length ? "Receipts are on.\n" : "Receipts are on. You have set no commands, so they can only compare files. `changehop commands detect` suggests some.\n");
}

/** `changehop receipt-run <number>`: started by the stop hook, never by hand. */
export function receiptRun(io: CommandIo, args: string[]): void {
  if (args.length !== 1 || !/^\d+$/.test(args[0]!)) throw new BridgeError("`changehop receipt-run` is started by an agent's hook.", "Run `changehop receipt` to see the newest receipt.");
  // The person works on meanwhile: their programs come first.
  if (io.env.CHANGEHOP_RECEIPT) {
    try {
      setPriority(10);
    } catch {
      // Then it runs like any other program.
    }
  }
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    runReceipts(db, location.worktree, { ...process.env, ...io.env }, io.out);
  } finally {
    db.close();
  }
}

