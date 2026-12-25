// `changehop learn` (Phase 17): what the project says about its own past, shown to the person first.
import { ADAPTERS } from "../adapters/index.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { readPast, type PastReport } from "../core/learn.js";
import { resolveLocation } from "../core/location.js";
import { allowSuggestions, approvePast, deletePast, editPast, keepPast, listPast, parsePastId, storePast, type PastKind, type PastLine } from "../core/past.js";
import { andList } from "../core/words.js";
import { requirePerson, type CommandIo } from "./commands.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const TITLES: Array<[PastKind, string]> = [
  ["about", "What it is"],
  ["feature", "What was built"],
  ["decision", "What was decided"],
  ["rule", "Rules"],
];

function show(lines: PastLine[]): string {
  const out: string[] = [];
  for (const [kind, title] of TITLES) {
    const of = lines.filter((l) => l.kind === kind);
    if (!of.length) continue;
    out.push(title);
    for (const l of of) {
      out.push(`  ${l.id.padEnd(4)} ${l.text}`);
      if (l.why) out.push(`       why: ${l.why}`);
      out.push(`       from ${l.source}${l.confirmed ? " (you checked it)" : ""}`);
      if (l.unsure) out.push(`       unsure: ${l.unsure}`);
    }
    out.push("");
  }
  return out.join("\n");
}

const files = (list: string[]) => `${list.slice(0, 6).join(", ")}${list.length > 6 ? ` and ${list.length - 6} more` : ""}`;

function whatWasRead(r: PastReport): string {
  const parts = [count(r.commits, "commit"), r.documents.length ? `${count(r.documents.length, "document")} (${files(r.documents)})` : "no documents", r.instructions.length ? `${count(r.instructions.length, "instruction file")} (${files(r.instructions)})` : "no instruction files"];
  const c = r.conversations;
  const said = !c ? "Your conversations: not read." : c.messages ? `Your conversations: ${count(c.messages, "message")} you typed, in ${count(c.files, "conversation")}, from ${c.from} to ${c.to}.` : "Your conversations: nothing you typed about this project was read.";
  const left = r.leftOut ? [`Left out: ${count(r.leftOut, "line")} that looked like a secret, a value from an .env file or personal data.`] : [];
  return [`Read: ${andList(parts)}.`, said, ...left, ...r.notes].join("\n");
}

/** The two questions, the reading, and what the person does with the result. */
export async function learnNow(io: CommandIo, db: Db, root: string, worktree: string): Promise<void> {
  io.out(
    [
      "changehop reads this project's git history, its Markdown documents and your agents' instruction files, on this computer.",
      "No AI model is used and nothing is sent anywhere. You see every line first; no agent gets one before you say yes.",
      "",
    ].join("\n"),
  );
  if (!yes(await io.ask("Read the git history, the documents and the instruction files? [y/N] "))) {
    io.out("Nothing was read. To do it later: `changehop learn`.\n");
    return;
  }
  const keepers = andList(ADAPTERS.filter((a) => a.conversations).map((a) => a.displayName));
  io.out(`\n${keepers} keeps your conversations on this computer. changehop can look in those about this project for what you decided.\nIt uses only sentences you typed yourself, leaves out anything that looks like a secret, and copies no login.\n`);
  const conversations = yes(await io.ask(`Also read what you typed to ${keepers} about this project? [y/N] `));
  io.out("\nReading…\n");
  const read = await readPast({ root, worktree, env: io.env, conversations });
  const stored = storePast(db, read);
  io.out(`${whatWasRead(read.report)}\n\n`);
  const waiting = listPast(db, "waiting");
  if (!waiting.length) {
    const have = listPast(db, "approved").length;
    io.out(have ? `Nothing new. Your agents already get ${count(have, "line")}: \`changehop learn show\`.\n` : "changehop found nothing it could name as a feature or a decision. Your own agent may find more: `changehop learn ask`.\n");
    return;
  }
  if (stored.notShown) io.out(`${count(stored.notShown, "more line")} of the same kinds ${stored.notShown === 1 ? "is" : "are"} not listed, to keep this short enough to check.\n\n`);
  await decide(io, db);
}

/** Show the waiting lines, take out what is wrong, and ask once whether agents may have the rest. */
async function decide(io: CommandIo, db: Db): Promise<void> {
  // Only what is shown here can be approved below: an agent may add a line in the meantime.
  const shown = listPast(db, "waiting");
  const seen = new Set(shown.map((l) => l.seq));
  const waitingNow = () => listPast(db, "waiting").filter((l) => seen.has(l.seq));
  const unsure = shown.filter((l) => l.unsure).length;
  io.out(`${show(shown)}\n${count(shown.length, "line")} found${unsure ? `, ${unsure} marked unsure` : ""}. To correct one later: \`changehop learn edit ${shown[0]!.id} "text"\`.\n`);
  for (;;) {
    const answer = (await io.ask("Delete any? Type their numbers, like p2 p5, or press Enter for none: ")).trim();
    if (!answer) break;
    const waiting = new Map(waitingNow().map((l) => [l.id, l.seq]));
    const ids = [...new Set(answer.toLowerCase().split(/[\s,]+/).filter(Boolean).map((w) => (/^\d+$/.test(w) ? `p${w}` : w)))];
    const wrong = ids.filter((i) => !waiting.has(i));
    if (wrong.length) {
      io.out(`Not in the list: ${wrong.join(", ")}. Nothing was deleted.\n`);
      continue;
    }
    for (const i of ids) deletePast(db, waiting.get(i)!);
    io.out(`Deleted ${andList(ids)}.\n`);
    break;
  }
  const rest = waitingNow();
  if (!rest.length) {
    io.out("No lines are left.\n");
    return;
  }
  if (!yes(await io.ask(`Give ${rest.length === 1 ? "this line" : `these ${rest.length} lines`} to your agents? Unsure ones stay marked. [y/N] `))) {
    io.out(`Not given to any agent. ${rest.length === 1 ? "It waits" : "They wait"} here: \`changehop learn show\`, then \`changehop learn approve\`.\n`);
    return;
  }
  approved(io, approvePast(db, rest.map((l) => l.seq)));
}

const approved = (io: CommandIo, n: number) => io.out(`Your agents now get ${n === 1 ? "this line" : `these ${n} lines`} at the start of a session and from get_context.\n`);

const ASK = `Read this project (README, documents, code, git log) and tell changehop what was built and decided before today. Call its tool suggest_past with up to 40 lines:
- kind "about": one line, what the project is
- kind "feature": its main features
- kind "decision": decisions that still hold, with why if the source says it
- kind "rule": rules for working on it
One short sentence each. Give every line a real source: "path/file:line" or a commit id. Leave out what you only guess, plans that were not built, secrets and personal data. I check every line myself.`;

/** `changehop learn [show | edit <id> "text" [--why] | keep <id>... | delete <id>... | approve | ask]`. */
export async function learn(io: CommandIo, args: string[], values: { why?: string | undefined }): Promise<void> {
  const [sub, ...rest] = args;
  const known = [undefined, "show", "edit", "keep", "delete", "approve", "ask"];
  if (!known.includes(sub)) throw new BridgeError(`Unknown \`changehop learn\` argument: ${sub}.`, "Use `changehop learn`, or with show, edit, keep, delete, approve or ask.");
  requirePerson(io, sub ? `learn ${sub}` : "learn", "look at this project's past and decide what agents get");
  const ids = () => {
    if (!rest.length) throw new BridgeError(`\`changehop learn ${sub}\` needs the number of a line.`, `For example: changehop learn ${sub} p3. See them with \`changehop learn show\`.`);
    const all = new Set(listPast(db).map((l) => l.seq));
    const seqs = rest.map(parsePastId);
    const wrong = seqs.filter((s) => !all.has(s));
    if (wrong.length) throw new BridgeError(`There is no line ${wrong.map((s) => `p${s}`).join(", ")}. Nothing was changed.`, "Run `changehop learn show` to see the lines and their numbers.");
    return seqs;
  };
  const { dbPath, root, worktree } = resolveLocation(io.cwd, io.env);
  const db = openDatabase(dbPath);
  try {
    switch (sub) {
      case undefined:
        return await learnNow(io, db, root, worktree);
      case "show": {
        const waiting = listPast(db, "waiting");
        const have = listPast(db, "approved");
        if (!waiting.length && !have.length) {
          io.out("Nothing is known about this project's past yet. Read it with `changehop learn`.\n");
          return;
        }
        if (have.length) io.out(`Your agents get ${count(have.length, "line")}:\n\n${show(have)}\n`);
        if (waiting.length) io.out(`${count(waiting.length, "line")} waiting for you; no agent gets ${waiting.length === 1 ? "it" : "them"} yet:\n\n${show(waiting)}\nLet them through with \`changehop learn approve\`.\n`);
        return;
      }
      case "edit": {
        const [id = "", ...words] = rest;
        const l = editPast(db, parsePastId(id), words.join(" "), values.why, worktree);
        io.out(`Saved, and your agents get it:\n${show([l])}`);
        return;
      }
      case "keep": {
        const lines = ids().map((s) => keepPast(db, s, worktree));
        io.out(`Marked as right, and your agents get ${lines.length === 1 ? "it" : "them"}:\n${show(lines)}`);
        return;
      }
      case "delete": {
        const seqs = ids();
        for (const s of seqs) deletePast(db, s);
        io.out(`Deleted ${andList(seqs.map((s) => `p${s}`))}. ${seqs.length === 1 ? "It does" : "They do"} not come back when the past is read again.\n`);
        return;
      }
      case "approve": {
        if (!listPast(db, "waiting").length) {
          io.out("No line is waiting.\n");
          return;
        }
        return await decide(io, db);
      }
      case "ask": {
        allowSuggestions(db);
        io.out(`Paste this into a session you opened with your agent. It uses that agent's own plan; changehop starts nothing and pays for nothing.\n\n${ASK}\n\nWhat it sends waits for you: \`changehop learn show\`. For a day from now, changehop takes such lines.\n`);
        return;
      }
    }
  } finally {
    db.close();
  }
}
