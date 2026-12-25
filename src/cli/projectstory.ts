// `changehop story` (Phase 18): the project's one story, for the person to read, search and correct.
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { soloEnabled } from "../core/memory.js";
import { listPast } from "../core/past.js";
import { addToStory, deleteFromStory, editStory, keepInStory, pinStory, projectStory, searchStory, STORY_PARTS, STORY_TITLES, storyLine, unpinStory, type StoryLine } from "../core/projectstory.js";
import { personCanSee, requirePerson, type CommandIo } from "./commands.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);
const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

function show(lines: StoryLine[]): string {
  const width = Math.max(4, ...lines.map((l) => l.id.length));
  const pad = " ".repeat(width + 3);
  return STORY_PARTS.flatMap((part) => {
    const of = lines.filter((l) => l.part === part);
    if (!of.length) return [];
    return [
      STORY_TITLES[part],
      ...of.flatMap((l) => [
        `  ${l.id.padEnd(width)} ${l.text}`,
        ...(l.why ? [`${pad}why: ${l.why}`] : []),
        `${pad}from ${l.source}${l.pinned ? " (pinned)" : ""}`,
        ...(l.unsure ? [`${pad}unsure: ${l.unsure}`] : []),
        ...(l.mark ? [`${pad}${l.mark}`] : []),
      ]),
      "",
    ];
  }).join("\n");
}

/** `changehop story [search <words> | edit <id> "text" [--why] | keep <id> | delete <id> [--yes] | pin <id> | unpin <id> | add <about|built|decision> "text" [--why]]`. */
export async function story(io: CommandIo, args: string[], values: { why?: string | undefined; yes?: boolean | undefined }): Promise<void> {
  const [sub, ...rest] = args;
  const known = [undefined, "search", "edit", "keep", "delete", "pin", "unpin", "add"];
  if (!known.includes(sub)) throw new BridgeError(`Unknown \`changehop story\` command: ${sub}.`, "Use `changehop story`, or story search, edit, keep, delete, pin, unpin or add.");
  if (values.why !== undefined && sub !== "edit" && sub !== "add") throw new BridgeError("--why goes with `story edit` and `story add`.", 'For example: changehop story edit d3 "Money is whole cents" --why "no rounding".');
  if (sub !== undefined && sub !== "search") requirePerson(io, `story ${sub}`, "change the project's story");
  const { dbPath, worktree } = resolveLocation(io.cwd, io.env);
  const db = openDatabase(dbPath);
  const one = () => {
    if (rest.length !== 1) throw new BridgeError(`\`changehop story ${sub}\` needs the number of one line.`, `For example: changehop story ${sub} d3. See them with \`changehop story\`.`);
    return rest[0]!;
  };
  try {
    switch (sub) {
      case undefined:
      case "search": {
        const words = rest.join(" ").trim();
        if (sub === "search" && !words) throw new BridgeError("`changehop story search` needs words to look for.", 'For example: changehop story search "refunds".');
        const all = projectStory({ db, worktree });
        const lines = sub === "search" ? searchStory(all, words) : all;
        if (!personCanSee(io)) {
          io.out(sub === "search" ? `${count(lines.length)} of the story match${lines.length === 1 ? "es" : ""}.` : `The story has ${count(lines.length)}.`);
          io.out(" Its contents are shown only to the person, in a terminal: this looks like a coding agent's shell, or it has no terminal on its input. An agent gets its own view with get_context, section \"story\".\n");
          return;
        }
        const waiting = listPast(db, "waiting").length;
        const waits = waiting ? `${count(waiting)} about the project's past wait${waiting === 1 ? "s" : ""} for you, and no agent gets ${waiting === 1 ? "it" : "them"}: \`changehop learn approve\`.\n` : "";
        if (!lines.length) {
          io.out(sub === "search" ? `Nothing in the story matches "${words}".\n` : `Nothing is known about this project yet. Start with \`changehop learn\`, or say what it is: \`changehop story add about "..."\`.\n${waits}`);
          return;
        }
        const notes = lines.some((l) => l.from === "note" || l.from === "seen") ? (soloEnabled(db) ? "Solo mode is on, so every agent gets all of this.\n" : "Notes (m…) and what changehop saw of a session (s…, q…) reach only the agent they are from, because solo mode is off. Every agent gets the rest.\n") : "";
        io.out(`${sub === "search" ? `${count(lines.length)} with "${words}", best first in each part.` : count(lines.length)}\n\n${show(lines)}\n${notes}${waits}Correct one: \`changehop story edit ${lines[0]!.id} "text"\`; still right: \`story keep\`; take it out: \`story delete\`; in every session's start: \`story pin\`.\n`);
        return;
      }
      case "edit": {
        const [id = "", ...words] = rest;
        io.out(`Saved:\n${show([editStory(db, id, words.join(" "), values.why, worktree)])}`);
        return;
      }
      case "keep": {
        const l = keepInStory(db, one(), worktree);
        io.out(`${l.id} is right.${l.from === "seen" ? "" : " Its files are compared with what they are now from here on."}\n`);
        return;
      }
      case "pin": {
        const l = pinStory(db, one(), worktree);
        io.out(`Pinned ${l.id}: every new session starts with it${(l.from === "note" || l.from === "seen") && !soloEnabled(db) ? ", but only of the agent it is from, because solo mode is off" : ""}.\n${l.part === "left" || l.part === "rule" ? "Goals, next steps and rules have no pinned place in a session's start, so this changes only the story itself.\n" : ""}`);
        return;
      }
      case "unpin":
        io.out(`${unpinStory(db, one(), worktree).id} is no longer pinned.\n`);
        return;
      case "add": {
        const [part = "", ...words] = rest;
        const l = addToStory(db, part, words.join(" "), values.why, worktree);
        io.out(`Added, and every agent gets it:\n${show([l])}`);
        return;
      }
      case "delete": {
        const l = storyLine(db, one(), worktree);
        const hides = l.from === "change" || l.from === "seen";
        io.out(show([l]));
        if (!values.yes && !yes(await io.ask(hides ? `Take ${l.id} out of the story? ${l.from === "change" ? "The approved change itself stays" : "What changehop recorded stays"}. [y/N] ` : `Delete ${l.id} for good? It cannot be brought back. [y/N] `))) {
          io.out("Nothing was deleted.\n");
          return;
        }
        deleteFromStory(db, l.id, worktree);
        io.out(hides ? `${l.id} is out of the story. Put it back with \`changehop story keep ${l.id}\`.\n` : `Deleted ${l.id}.\n`);
        return;
      }
    }
  } finally {
    db.close();
  }
}
