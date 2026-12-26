import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import type { FileChange } from "../adapters/types.js";
import { BridgeError } from "../core/errors.js";
import {
  dataFolders,
  deleteData,
  forgetProject,
  globalPackage,
  keyFolders,
  listProjects,
  openRuns,
  pruneStateDirs,
  removeRuns,
  removeSetup,
  uninstallPackage,
  type ProjectRecord,
} from "../core/install.js";
import { LANES_FILE } from "../core/lanes.js";
import { findMainRoot, findWorktree } from "../core/location.js";
import { phoneFile } from "../core/phone.js";
import { requirePerson, type CommandIo } from "./commands.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function fileLines(worktree: string, files: FileChange[]): string[] {
  return files.map((f) => `    ${f.action === "removed" ? "deleted" : "updated"} ${relative(worktree, f.path) || f.path}`);
}

/** Things in the project that are the person's own, though changehop may have written them on request. */
function keptLine(folders: string[]): string {
  const kept = folders.map((f) => join(f, LANES_FILE)).filter((f) => existsSync(f));
  return kept.length ? `Kept ${kept.join(", ")}: it says which folder is whose, and may be shared through git. Delete it if you no longer want it.\n` : "";
}

/** Folder the command was run in, when it is inside a git repository. */
function here(io: CommandIo): ProjectRecord | null {
  try {
    const worktree = findWorktree(io.cwd);
    return { worktree, root: findMainRoot(worktree), at: "" };
  } catch {
    return null;
  }
}

async function askRunsAndData(io: CommandIo, roots: string[]): Promise<void> {
  const runs = roots.flatMap((root) => openRuns(root).map((run) => ({ root, run })));
  if (runs.length) {
    io.out(`\nchangehop's run worktrees (each on its own branch; a branch you merged is kept):\n${runs.map(({ run }) => `  ${run.id}  ${run.branch}  ${run.worktree}`).join("\n")}\n`);
    if (yes(await io.ask("Delete these worktrees and their branches, including work you have not merged? [y/N] "))) {
      for (const root of new Set(runs.map((r) => r.root))) {
        for (const r of removeRuns(root)) io.out(`  ${r.run.id}: removed${r.branchKept ? `; ${r.branchKept}` : ""}\n`);
      }
    } else io.out("  Kept them. `changehop run --clean <run>` removes one later.\n");
  }
  const data = roots.flatMap((root) => dataFolders(root).map((dir) => ({ root, dir })));
  if (data.length) {
    io.out(`\nchangehop's data (every change, approval, decision and log):\n${data.map((d) => `  ${d.dir}`).join("\n")}\nTo keep the agents' notes and your decisions, answer n and run \`changehop memory export\` first.\n`);
    if (yes(await io.ask("Delete it? This cannot be undone. [y/N] "))) {
      for (const root of new Set(data.map((d) => d.root))) {
        const r = deleteData(root);
        io.out(`  Deleted ${r.folders.join(", ")}${r.gitignore ? `; ${r.gitignore.action === "removed" ? "deleted" : "updated"} .gitignore` : ""}.\n`);
      }
    } else io.out("  Kept it. git ignores it; delete the folder yourself whenever you like.\n");
  }
}

/** `changehop remove`: take changehop out of this folder. */
export async function remove(io: CommandIo): Promise<void> {
  requirePerson(io, "remove", "remove changehop from a project");
  const at = here(io);
  if (!at) throw new BridgeError(`${io.cwd} is not inside a git repository.`, "Run `changehop remove` in the project you set up with `changehop init`.");
  const r = removeSetup(at.worktree);
  forgetProject(io.env, at.worktree);
  io.out(r.files.length ? `Took changehop's setup out of ${at.worktree}:\n${fileLines(at.worktree, r.files).join("\n")}\n` : `changehop's setup was not in ${at.worktree} (nothing to take out).\n`);
  if (r.left.length) io.out(`changehop could not take out the files of ${r.left.join(", ")}: their adapter has no remove step.\n`);
  io.out(keptLine([at.worktree]));
  io.out("Skills you installed with `changehop skills install` are yours and were kept.\n");
  // The data belongs to the whole repository, so only the main checkout asks about it.
  if (at.worktree === at.root) await askRunsAndData(io, [at.root]);
  else io.out(`The data stays with the main checkout, ${at.root}: run \`changehop remove\` there to delete it.\n`);
  io.out("Restart your agents so they stop starting changehop's server.\n");
}

/** `changehop uninstall`: take changehop out of every folder it set up, then remove the package. */
export async function uninstall(io: CommandIo): Promise<void> {
  requirePerson(io, "uninstall", "uninstall changehop");
  const known = listProjects(io.env);
  const current = here(io);
  const all = [...known, ...(current && !known.some((p) => p.worktree === current.worktree) && dataFolders(current.root).length ? [current] : [])];
  const folders = all.filter((p) => existsSync(p.worktree));
  const pkg = globalPackage(io.env);
  const hasPhone = existsSync(phoneFile(io.env));
  io.out(
    [
      "changehop uninstall will:",
      folders.length
        ? `  1. Take changehop's setup (agent configs, hooks, rules) out of:\n${folders.map((p) => `       ${p.worktree}`).join("\n")}`
        : "  1. Take changehop's setup out of every folder it set up: it knows of none.",
      ...(hasPhone ? ["     Unpair your phone, so that it can approve nothing any more."] : []),
      "  2. Ask you separately before deleting run worktrees, data and approval keys.",
      pkg.installed
        ? "  3. Remove the changehop package: npm uninstall -g changehop."
        : `  3. Leave changehop itself: it runs from ${pkg.where}, not from \`npm install -g\`. Delete that folder yourself if you want.`,
      "",
    ].join("\n"),
  );
  if (!yes(await io.ask("Go on? [y/N] "))) {
    io.out("Nothing was changed.\n");
    return;
  }
  if (hasPhone) {
    const { forgetEverywhere } = await import("./phone.js");
    const phone = await forgetEverywhere(io);
    io.out(`Unpaired your phone.${phone.tailscale === "left" ? " Tailscale did not answer: run `tailscale serve --https=7443 off` yourself." : ""}\n`);
  }
  for (const p of folders) {
    const r = removeSetup(p.worktree);
    io.out(`${p.worktree}: ${r.files.length ? `${r.files.length} file${r.files.length === 1 ? "" : "s"} cleaned` : "nothing to take out"}.\n`);
    if (r.left.length) io.out(`  Could not take out the files of ${r.left.join(", ")}.\n`);
    forgetProject(io.env, p.worktree);
  }
  await askRunsAndData(io, [...new Set(all.map((p) => p.root))].filter((r) => existsSync(r)));
  const keys = keyFolders(io.env);
  if (keys.length) {
    io.out(`\nApproval keys (the public keys of your passphrase and of the Mac app): ${keys.join(", ")}\n`);
    if (yes(await io.ask("Delete them? Approvals made with your passphrase can then no longer be checked, and the Mac app has to be paired again. [y/N] "))) {
      const { rmSync } = await import("node:fs");
      for (const k of keys) rmSync(k, { recursive: true, force: true });
      io.out("  Deleted.\n");
    } else io.out("  Kept.\n");
  }
  const pruned = pruneStateDirs(io.env);
  if (pruned.length) io.out(`Removed ${pruned.join(", ")}.\n`);
  if (pkg.installed) {
    const r = uninstallPackage(io.env);
    io.out(r.ok ? "Removed the changehop package (npm uninstall -g changehop).\n" : `npm could not remove the package:\n${r.output}\nRun \`npm uninstall -g changehop\` yourself.\n`);
  }
  io.out(keptLine(folders.map((p) => p.worktree)));
  io.out("Done. Restart your agents so they forget changehop's server.\n");
}
