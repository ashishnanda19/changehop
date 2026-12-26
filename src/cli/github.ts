import { BridgeError } from "../core/errors.js";
import { checkPull, inActions } from "../core/github/check.js";
import { addWorkflow, WORKFLOW } from "../core/github/workflow.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import type { CommandIo } from "./commands.js";

/** `changehop github [add]`. */
export async function github(io: CommandIo, args: string[]): Promise<number> {
  const [what, ...rest] = args;
  if (what === undefined) {
    if (inActions(io.env)) await checkPull(io.env, (line) => io.out(`${line}\n`));
    else io.out("`changehop github` checks a pull request inside GitHub Actions, and does nothing here.\nTo add the check to this project: `changehop github add`. For branches on this computer: `changehop fit`.\n");
    return 0;
  }
  if (what !== "add" || rest.length) throw new BridgeError(`There is no \`changehop github ${args.join(" ")}\`.`, "Use `changehop github add` to add the check to this project.");
  const { result } = addWorkflow(io.cwd, CHANGEHOP_VERSION);
  if (result === "same") {
    io.out(`${WORKFLOW} is already there, for this version of changehop. Nothing was changed.\n`);
    return 0;
  }
  io.out(
    `${result === "added" ? "Wrote" : "Put this version of changehop into"} ${WORKFLOW}. Nothing was committed or pushed.\n\n` +
      "What happens once it is in your main branch on GitHub:\n" +
      "  - Each pull request is compared with the other open ones, in your own GitHub Actions.\n" +
      "  - When one breaks another although git sees no conflict, it gets one comment, kept up to date.\n" +
      "  - One that is open already is checked at its next push.\n" +
      "  - It never blocks, approves or merges. For a private repository the runs count towards your GitHub Actions minutes.\n\n" +
      `Next: read the file, then commit and push it. To turn the check off, delete it.\n`,
  );
  return 0;
}
