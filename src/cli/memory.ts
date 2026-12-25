// `changehop solo` and `changehop memory` (Phase 9).
import { resolve } from "node:path";
import { ADAPTERS, agentIdFor } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import { briefScope } from "../core/briefscope.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import {
  deleteMemory,
  editMemory,
  formatMemoryId,
  keepMemory,
  listMemories,
  loadMemory,
  memorySearchAvailable,
  parseMemoryId,
  refreshOutdated,
  searchMemories,
  sessionBrief,
  setSolo,
  soloEnabled,
  type Memory,
  SHARING,
} from "../core/memory.js";
import { exportMemory, importMemory, planImport, readExport, writeExport } from "../core/portable.js";
import { sizeText } from "../core/words.js";
import { captureEnabled } from "../core/work.js";
import { personCanSee, requirePerson, type CommandIo } from "./commands.js";
import { localTime } from "./format.js";
import { turnCaptureOn } from "../core/capture.js";
import { shownFiles } from "./work.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function open(io: CommandIo): { db: Db; root: string; worktree: string } {
  const location = resolveLocation(io.cwd, io.env);
  return { db: openDatabase(location.dbPath), root: location.root, worktree: location.worktree };
}

/** `changehop solo [on | off]`. */
export async function solo(io: CommandIo, args: string[]): Promise<void> {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && action !== "on" && action !== "off")) {
    throw new BridgeError(`Unknown \`changehop solo\` arguments: ${args.join(" ")}.`, "Use `changehop solo`, `changehop solo on` or `changehop solo off`.");
  }
  const { db, worktree } = open(io);
  try {
    const on = soloEnabled(db);
    if (action === undefined) {
      io.out(
        on
          ? "Solo mode is on: every agent's sessions and notes reach the next session of any agent here, with nothing for you to approve. Published API changes still wait for you. Turn it off with `changehop solo off`.\n"
          : "Solo mode is off: an agent's new session gets only its own earlier sessions and notes, your decisions and approved changes. Turn it on with `changehop solo on` when you work with one agent at a time.\n",
      );
      return;
    }
    if (action === "off") {
      setSolo(db, false);
      io.out("Solo mode is off. Each agent's next session gets only its own sessions and notes. Use `changehop handoff` to pass one agent's work to another.\n");
      return;
    }
    requirePerson(io, "solo on", "turn solo mode on");
    const capture = captureEnabled(db);
    io.out(
      [
        "Solo mode is for one person working with one agent at a time. With it on:",
        "  - each new session of any agent here starts with a short brief of where the work left off: the goal,",
        "    what is done and left, decisions, approaches that failed and open questions;",
        `  - shared: ${SHARING.what};`,
        `  - with: ${SHARING.who};`,
        "  - turning it on is your approval for that: nothing waits for you to approve each time;",
        "  - the stop hooks stop asking agents to publish API changes, since no other agent is waiting.",
        "Published API changes still wait for your approval, and automatic mode is unchanged.",
        capture ? "" : "It also turns prompt capture on, so the next session knows the goal: your prompts are stored in .changehop/changehop.db on this computer (secrets removed first). Nothing is sent anywhere.",
        "",
      ]
        .filter((l, i, all) => l !== "" || i === all.length - 1)
        .join("\n"),
    );
    if (!yes(await io.ask("Turn solo mode on? [y/N] "))) {
      io.out(`Nothing changed. Solo mode is ${on ? "on" : "off"}.\n`);
      return;
    }
    setSolo(db, true);
    const files = capture ? [] : turnCaptureOn(db, worktree);
    io.out(`Solo mode is on.${capture ? "" : ` Prompt capture is on too; updated: ${shownFiles(files, worktree)}.`} Restart the agents if they do not pick the hooks up.\n`);
  } finally {
    db.close();
  }
}

function line(db: Db, m: Memory): string {
  const who = listAgents(db).find((a) => a.id === m.agentId)?.displayName ?? m.agentId;
  const flags = [m.closedAt ? "closed" : null, m.edited ? "edited" : null, m.outdated ? `may be outdated: ${m.outdated.join(", ")} changed` : null].filter(Boolean);
  return `${m.id.padEnd(5)} ${m.kind.padEnd(8)} ${m.text}${m.why ? `\n      why: ${m.why}` : ""}${m.files.length ? `\n      files: ${m.files.map((f) => f.path).join(", ")}` : ""}\n      ${who}, ${localTime(m.createdAt)}${flags.length ? ` (${flags.join("; ")})` : ""}`;
}

const IMPORT_SHOWN = 30;
const counts = (notes: number, decisions: number) =>
  [...(notes ? [`${notes} note${notes === 1 ? "" : "s"}`] : []), ...(decisions ? [`${decisions} decision${decisions === 1 ? "" : "s"}`] : [])].join(" and ");

const HIDDEN = "Its contents are shown only to the person, in a terminal: this looks like a coding agent's shell, or it has no terminal on its input.";

/** `changehop memory [search <words> | show <id> | edit <id> "<text>" [--why] | keep <id> | delete <id> [--yes] | brief [--agent A] [--task T] | export [file] | import <file>] [--all]`. */
export async function memory(io: CommandIo, args: string[], values: { why?: string | undefined; all?: boolean | undefined; yes?: boolean | undefined; agent?: string | undefined; task?: string | undefined }): Promise<void> {
  const [sub, ...rest] = args;
  const { db, root, worktree } = open(io);
  try {
    refreshOutdated(db);
    const see = personCanSee(io);
    switch (sub) {
      case undefined: {
        const all = listMemories(db);
        const shown = values.all ? all : all.filter((m) => !m.closedAt);
        if (!see) {
          io.out(`changehop remembers ${all.length} note${all.length === 1 ? "" : "s"}. ${HIDDEN}\n`);
          return;
        }
        if (!all.length) {
          io.out("Nothing remembered yet. Agents save notes with save_progress as they work; the hooks record each session from git.\n");
          return;
        }
        const outdated = shown.filter((m) => m.outdated).length;
        io.out(
          `${shown.length} note${shown.length === 1 ? "" : "s"}${values.all ? "" : " still open"}, newest first${outdated ? `; ${outdated} may be outdated` : ""}. Solo mode is ${soloEnabled(db) ? "on" : "off"}.\n\n` +
            shown.map((m) => line(db, m)).join("\n") +
            `\n\n${values.all ? "" : "Closed notes too: `changehop memory --all`. "}Correct one: \`changehop memory edit m3 "text"\`; still right: \`changehop memory keep m3\`; remove: \`changehop memory delete m3\`.\n`,
        );
        return;
      }
      case "search": {
        const words = rest.join(" ").trim();
        if (!words) throw new BridgeError("`changehop memory search` needs words to look for.", 'For example: changehop memory search "payments refund".');
        const found = searchMemories(db, words);
        if (!see) {
          io.out(`${found.length} note${found.length === 1 ? "" : "s"} match. ${HIDDEN}\n`);
          return;
        }
        io.out(found.length ? `${found.length} match "${words}", best first${memorySearchAvailable(db) ? "" : " (plain word matching: this SQLite has no full-text search)"}.\n\n${found.map((m) => line(db, m)).join("\n")}\n` : `Nothing matches "${words}".\n`);
        return;
      }
      case "show": {
        const m = loadMemory(db, parseMemoryId(rest[0] ?? ""));
        if (!m) throw new BridgeError(`There is no memory ${rest[0]}.`, "Run `changehop memory` to list them.");
        io.out(see ? `${line(db, m)}\n` : `${m.id} exists. ${HIDDEN}\n`);
        return;
      }
      case "edit": {
        const [id, ...words] = rest;
        requirePerson(io, "memory edit", "correct what changehop remembers");
        const m = editMemory(db, parseMemoryId(id ?? ""), words.join(" "), values.why);
        io.out(`Saved.\n${line(db, m)}\n`);
        return;
      }
      case "keep": {
        requirePerson(io, "memory keep", "say a note still holds");
        const m = keepMemory(db, parseMemoryId(rest[0] ?? ""));
        io.out(`${m.id} still holds: its files are checked against their current contents from now on.\n`);
        return;
      }
      case "delete": {
        requirePerson(io, "memory delete", "delete what changehop remembers");
        const seq = parseMemoryId(rest[0] ?? "");
        const m = loadMemory(db, seq);
        if (!m) throw new BridgeError(`There is no memory ${formatMemoryId(seq)}.`, "Run `changehop memory` to list them.");
        io.out(`${line(db, m)}\n`);
        if (!values.yes && !yes(await io.ask(`Delete ${m.id} for good? It cannot be brought back. [y/N] `))) {
          io.out("Nothing was deleted.\n");
          return;
        }
        deleteMemory(db, seq);
        io.out(`Deleted ${m.id}.\n`);
        return;
      }
      case "brief": {
        const agentId = values.agent ? agentIdFor(values.agent) : ADAPTERS.find((a) => listAgents(db).some((r) => r.id === a.id))?.id;
        if (!agentId) throw new BridgeError("No agent is set up here.", "Run `changehop init` first.");
        if (!see) {
          io.out(`${HIDDEN}\n`);
          return;
        }
        const text = sessionBrief({ ...briefScope(db, root, worktree, agentId), task: values.task ?? null, currentSession: null });
        const name = listAgents(db).find((a) => a.id === agentId)?.displayName ?? agentId;
        io.out(text ? `What ${name}'s next session here starts with (${sizeText(text.length)}):\n\n${text}\n` : `${name}'s next session here starts with no brief: changehop remembers nothing it may see yet.\n`);
        return;
      }
      case "export": {
        requirePerson(io, "memory export", "export what changehop remembers");
        if (rest.length > 1) throw new BridgeError("`changehop memory export` takes one file name.", "For example: changehop memory export notes.json");
        const file = resolve(io.cwd, rest[0] ?? "changehop-memory.json");
        const data = exportMemory(db);
        if (!data.notes.length && !data.decisions.length) {
          io.out("There is nothing to export yet: no notes and no decisions.\n");
          return;
        }
        writeExport(file, data);
        io.out(
          `Exported ${counts(data.notes.length, data.decisions.length)} to ${file}.\n` +
            "It holds what the agents noted and the decision log. No prompts, sessions, changes or approvals are in it. Anyone with the file can read it, so commit or send it only if you mean to.\n" +
            "On the other computer: `changehop init`, then `changehop memory import <file>`.\n",
        );
        return;
      }
      case "import": {
        requirePerson(io, "memory import", "import notes");
        if (rest.length !== 1) throw new BridgeError("`changehop memory import` needs one file.", "For example: changehop memory import changehop-memory.json");
        const plan = planImport(db, worktree, readExport(resolve(io.cwd, rest[0]!)));
        const names = (id: string) => listAgents(db).find((a) => a.id === id)?.displayName ?? id;
        const left = [...plan.otherAgents].map(([id, n]) => `${n} from ${id}, which is not set up here`);
        const skipped = [...(plan.known ? [`${plan.known} already here`] : []), ...left];
        const also = skipped.length ? ` Left out: ${skipped.join("; ")}.` : "";
        if (!plan.notes.length && !plan.decisions.length) {
          io.out(`Nothing new to import.${also}\n`);
          return;
        }
        const lines = [...plan.decisions.map((d) => `  decision (as yours): ${d.decision}`), ...plan.notes.map((n) => `  ${n.kind.padEnd(8)} ${n.text} (${names(n.agent)})`)];
        io.out(
          `This file would add ${counts(plan.notes.length, plan.decisions.length)}:\n${lines.slice(0, IMPORT_SHOWN).join("\n")}\n` +
            (lines.length > IMPORT_SHOWN ? `  and ${lines.length - IMPORT_SHOWN} more, in the file\n` : "") +
            `${also ? `${also.trim()}\n` : ""}Your agents read these at the start of their next sessions, so import only a file you trust.\n`,
        );
        if (!yes(await io.ask("Import them? [y/N] "))) {
          io.out("Nothing was imported.\n");
          return;
        }
        importMemory(db, worktree, plan);
        io.out(`Imported ${counts(plan.notes.length, plan.decisions.length)}. See them with \`changehop memory\` and \`changehop decisions\`.\n`);
        return;
      }
      default:
        throw new BridgeError(`Unknown \`changehop memory\` command: ${sub}.`, "Use `changehop memory`, or memory search, show, edit, keep, delete, brief, export or import.");
    }
  } finally {
    db.close();
  }
}
