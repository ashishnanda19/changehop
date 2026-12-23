/**
 * `changehop skills`: suggest Agent Skills from sources the developer approved,
 * and install one only after the developer confirms in a terminal.
 */
import { rmSync } from "node:fs";
import { inAdapterOrder, skillDirs } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import {
  addSource,
  cacheDir,
  describeSource,
  fetchSource,
  findByName,
  findSource,
  install,
  listSources,
  planInstall,
  projectSignals,
  readCatalog,
  removeSource,
  skillsOnDisk,
  skillsUsed,
  suggest,
  type AgentSkill,
  type InstallPlan,
  type SkillSource,
  type SkippedSkill,
  type Suggestion,
} from "../core/skills.js";
import { andList } from "../core/words.js";
import { personCanSee, requirePerson, withDb, type CommandIo } from "./commands.js";
import { makeStyle, namesFrom, type Names, type Style } from "./format.js";

export interface SkillsOptions {
  all?: boolean;
  agents?: string;
  source?: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const short = (commit: string | null) => (commit ? commit.slice(0, 7) : null);

function where(s: SkillSource): string {
  const rev = short(s.commit);
  return `${s.location}${rev ? ` at ${rev}` : ""}`;
}

function registered(io: CommandIo) {
  return withDb(io, (db) => {
    const agents = listAgents(db);
    return { ids: inAdapterOrder(agents.map((a) => a.id)), names: namesFrom(agents) };
  });
}

export async function skills(io: CommandIo, args: string[], options: SkillsOptions): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case undefined:
      return suggestions(io, options);
    case "agents":
      return agentsView(io);
    case "sources":
      return sources(io, rest);
    case "fetch":
      return fetchAll(io);
    case "install":
      return installOne(io, rest, options);
    default:
      throw new BridgeError(`Unknown skills command "${sub}".`, "Use `changehop skills`, `changehop skills agents`, `changehop skills sources`, `changehop skills fetch` or `changehop skills install <name>`.");
  }
}

// ---------------------------------------------------------------- suggestions

function suggestions(io: CommandIo, options: SkillsOptions): number {
  const s = makeStyle(io.color);
  const location = resolveLocation(io.cwd, io.env);
  return withDb(io, (db) => {
    const agents = listAgents(db);
    const ids = inAdapterOrder(agents.map((a) => a.id));
    const names = namesFrom(agents);
    const sourcesList = listSources(db);
    if (!sourcesList.length) {
      io.out(
        [
          "No skill sources are approved yet, so there is nothing to suggest.",
          "",
          "Add a source you trust (a git repository or a folder of skills), for example:",
          "  changehop skills sources add https://github.com/<owner>/<repo>",
          "  changehop skills sources add ~/my-skills",
          "Then run `changehop skills fetch` (for git sources) and `changehop skills` again.",
          "",
        ].join("\n"),
      );
      return 0;
    }
    const catalog = readCatalog(db, location.bridgeDir);
    const dirs = skillDirs(ids);
    const onDisk = skillsOnDisk(db, location.worktree, dirs);
    const haveIt = (name: string) => ids.filter((id) => onDisk.get(id)!.some((k) => k.name === name));
    const signals = projectSignals(db, location.worktree);
    const { fits, leftOut, others } = suggest(catalog.skills, signals);
    const fresh = fits.filter((f) => haveIt(f.skill.name).length < ids.length);
    const lines: string[] = [];
    lines.push(
      `Looked at ${plural(catalog.skills.length, "skill")} in ${plural(sourcesList.length, "approved source")}. This project: ${
        [...new Set(signals.map((x) => x.label))].slice(0, 8).join(", ") || "nothing recognisable yet"
      }.`,
      "",
    );
    if (!fresh.length) lines.push(fits.length ? "Every skill that fits is already installed for every agent." : "No skill in your sources fits this project.", "");
    for (const f of fresh) lines.push(...suggestionBlock(f, dirs, haveIt(f.skill.name), location.worktree, ids, names, s), "");
    if (options.all && leftOut.length) {
      lines.push(s.bold("Left out because they are about something changehop does not see in this project:"));
      for (const k of leftOut) lines.push(`  ${k.skill.name}  ${s.dim(`(${where(k.skill.source)})`)}  about ${andList(k.foreign)}; mentions ${andList(k.reasons.map((r) => r.label))}`);
      lines.push("");
    } else if (leftOut.length) {
      lines.push(
        s.dim(`${plural(leftOut.length, "skill")} ${leftOut.length === 1 ? "mentions" : "mention"} this project but ${leftOut.length === 1 ? "is" : "are"} about another stack (${andList([...new Set(leftOut.flatMap((k) => k.foreign))].slice(0, 4))}): \`changehop skills --all\` lists ${leftOut.length === 1 ? "it" : "them"}.`),
        "",
      );
    }
    if (options.all && others.length) {
      lines.push(s.bold("Other skills in your sources (they mention nothing changehop sees in this project):"));
      for (const k of others) lines.push(`  ${k.name}  ${s.dim(`(${where(k.source)})`)}  ${firstSentence(k.description)}`);
      lines.push("");
    } else if (others.length) {
      lines.push(s.dim(`${plural(others.length, "other skill")} in your sources ${others.length === 1 ? "does" : "do"} not mention anything changehop sees in this project: \`changehop skills --all\` lists them.`), "");
    }
    lines.push(...notes(catalog.unfetched, catalog.missing, catalog.skipped, s));
    lines.push(s.dim("Nothing is installed until you run `changehop skills install <name>` and answer yes. Installing only copies files; changehop never runs a skill's scripts."));
    io.out(lines.join("\n") + "\n");
    return 0;
  });
}

function firstSentence(text: string, max = 160): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

function suggestionBlock(f: Suggestion, dirs: ReturnType<typeof skillDirs>, have: string[], worktree: string, ids: string[], names: Names, s: Style): string[] {
  const k = f.skill;
  const want = ids.filter((id) => !have.includes(id));
  const plan = planInstall(k, worktree, dirs, want);
  const lines = [
    `${s.bold(k.name)}  ${s.dim(`from ${where(k.source)}${k.pathInSource === "." ? "" : `, ${k.pathInSource}/`}`)}`,
    `  What it does: ${firstSentence(k.description, 400)}`,
    `  Fits because: ${f.reasons.map((r) => `${r.label} (${r.evidence})`).join("; ")}`,
  ];
  if (have.length) lines.push(`  Already installed for: ${andList(have.map(names))}`);
  lines.push(...planLines(plan, names, s, "  "));
  lines.push(`  Install: changehop skills install ${k.name}`);
  return lines;
}

/** Which files it would add, where, for whom, and what in it could run later. */
function planLines(plan: InstallPlan, names: Names, s: Style, pad: string): string[] {
  const k = plan.skill;
  const lines: string[] = [];
  const size = k.totalBytes < 1024 ? `${k.totalBytes} bytes` : `${Math.round(k.totalBytes / 1024)} KB`;
  if (plan.targets.length) {
    lines.push(`${pad}Would add ${plural(plan.files.length, "file")} (${size} per copy):`);
    for (const t of plan.targets) {
      lines.push(`${pad}  ${t.folder}/  ${s.dim(`(${andList(t.agents.map(names))} load${t.agents.length === 1 ? "s" : ""} skills from here)`)}`);
      for (const f of k.files.slice(0, 12)) lines.push(`${pad}    ${f.path}${k.scripts.includes(f.path) ? s.yellow("  (script)") : ""}`);
      if (k.files.length > 12) lines.push(`${pad}    and ${k.files.length - 12} more`);
    }
  }
  for (const h of plan.alreadyHave) lines.push(`${pad}${names(h.agentId)} already has it in ${h.folder}/; that copy is left alone.`);
  if (plan.alsoSees.length) lines.push(`${pad}${andList(plan.alsoSees.map(names))} will load it too, because ${plan.alsoSees.length === 1 ? "it reads" : "they read"} that folder.`);
  const seenTwice = [...new Set(plan.targets.flatMap((t) => t.agents))].filter((id) => plan.targets.filter((t) => t.agents.includes(id)).length > 1);
  if (seenTwice.length) lines.push(`${pad}${andList(seenTwice.map(names))} will see two identical copies, because ${seenTwice.length === 1 ? "it reads" : "they read"} both folders.`);
  for (const b of plan.blocked) lines.push(`${pad}${s.red("!")} Cannot install it for ${names(b.agentId)}: ${b.reason}.`);
  if (k.scripts.length) {
    lines.push(`${pad}${s.yellow("Contains scripts:")} ${k.scripts.slice(0, 6).join(", ")}${k.scripts.length > 6 ? ", …" : ""}. changehop never runs them; an agent may run them when it uses the skill.`);
  }
  if (k.runsOnLoad) lines.push(`${pad}${s.yellow("Runs commands when loaded:")} its SKILL.md has \`!\`command\`\` lines, which some agents run before reading the skill.`);
  if (k.allowedTools) lines.push(`${pad}${s.yellow("Pre-approves tools:")} ${k.allowedTools}`);
  if (k.license) lines.push(`${pad}License: ${k.license}`);
  return lines;
}

function notes(unfetched: SkillSource[], missing: SkillSource[], skipped: SkippedSkill[], s: Style): string[] {
  const lines: string[] = [];
  for (const u of unfetched) lines.push(s.yellow(`Not downloaded yet: ${u.location}. Run \`changehop skills fetch\`.`));
  for (const m of missing) lines.push(s.yellow(`Folder not found: ${m.location}. Remove it with \`changehop skills sources remove ${m.seq}\` or put the folder back.`));
  if (skipped.length) {
    lines.push(s.dim(`Skipped ${plural(skipped.length, "folder")} that changehop cannot install:`));
    for (const k of skipped.slice(0, 5)) lines.push(s.dim(`  ${k.pathInSource} (${k.source.location}): ${k.reason}`));
    if (skipped.length > 5) lines.push(s.dim(`  and ${skipped.length - 5} more`));
  }
  if (lines.length) lines.push("");
  return lines;
}

// ---------------------------------------------------------------- which agent has which skill

function agentsView(io: CommandIo): number {
  const s = makeStyle(io.color);
  const location = resolveLocation(io.cwd, io.env);
  return withDb(io, (db) => {
    const agents = listAgents(db);
    const ids = inAdapterOrder(agents.map((a) => a.id));
    const names = namesFrom(agents);
    const onDisk = skillsOnDisk(db, location.worktree, skillDirs(ids));
    const used = skillsUsed(db, personCanSee(io));
    const lines = [`Skills each agent loads from this checkout (${location.worktree}):`, ""];
    for (const id of ids) {
      lines.push(s.bold(names(id)));
      const list: AgentSkill[] = onDisk.get(id) ?? [];
      if (!list.length) lines.push(s.dim("  none"));
      for (const k of list) {
        const how = k.installed
          ? `installed by changehop ${k.installed.installedAt.slice(0, 10)} from ${k.installed.source}${k.installed.sourceRev ? ` at ${k.installed.sourceRev.slice(0, 7)}` : ""}`
          : "not installed by changehop";
        lines.push(`  ${k.name}  ${s.dim(`${k.folder}/, ${how}`)}`);
      }
      const u = used.get(id) ?? [];
      if (u.length) lines.push(`  Used in its changes: ${u.map((x) => `${x.skill} (${x.changes.join(", ")})`).join("; ")}`);
      lines.push("");
    }
    lines.push(s.dim("Skills are files in the checkout: commit them so other worktrees and branches get them too."));
    io.out(lines.join("\n") + "\n");
    return 0;
  });
}

// ---------------------------------------------------------------- sources

async function sources(io: CommandIo, args: string[]): Promise<number> {
  const [action, ...rest] = args;
  const s = makeStyle(io.color);
  const location = resolveLocation(io.cwd, io.env);
  if (action === undefined) {
    return withDb(io, (db) => {
      const list = listSources(db);
      if (!list.length) {
        io.out("No skill sources are approved yet. Add one with `changehop skills sources add <git URL or folder>`.\n");
        return 0;
      }
      const lines = ["Approved skill sources:"];
      for (const x of list) {
        const state = x.kind === "folder" ? "folder, read in place" : x.fetchedAt ? `git, downloaded ${x.fetchedAt.slice(0, 10)}${x.commit ? ` at ${x.commit.slice(0, 7)}` : ""}` : "git, not downloaded yet (run `changehop skills fetch`)";
        lines.push(`  ${x.seq}. ${x.location}  ${s.dim(state)}`);
      }
      io.out(lines.join("\n") + "\n");
      return 0;
    });
  }
  if (action === "add") {
    requirePerson(io, "skills sources add", "approve a skill source");
    if (rest.length !== 1) throw new BridgeError("`changehop skills sources add` needs one git URL or folder.", "For example: changehop skills sources add https://github.com/<owner>/<repo>");
    const found = describeSource(rest[0]!, io.cwd);
    io.out(
      [
        `${found.kind === "git" ? "Git repository" : "Folder"}: ${found.location}`,
        "changehop will read the skills in it and may suggest them. It installs one only when you run `changehop skills install` and say yes.",
        found.kind === "git" ? "`changehop skills fetch` downloads it with git (no hooks, no submodules), into .changehop/skill-sources/." : "",
        "",
      ]
        .filter((l, i, a) => l || a[i - 1])
        .join("\n"),
    );
    const answer = await io.ask(`Approve ${found.location} as a skill source? [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out("Not added.\n");
      return 0;
    }
    return withDb(io, (db) => {
      const added = addSource(db, found);
      io.out(`Added source ${added.seq}.${added.kind === "git" ? " Run `changehop skills fetch` to download it, then `changehop skills`." : " Run `changehop skills` to see what fits."}\n`);
      return 0;
    });
  }
  if (action === "remove") {
    requirePerson(io, "skills sources remove", "remove a skill source");
    if (rest.length !== 1) throw new BridgeError("`changehop skills sources remove` needs the source's number.", "Run `changehop skills sources` to see the numbers.");
    return withDb(io, (db) => {
      const source = findSource(db, rest[0]!);
      removeSource(db, source);
      if (source.kind === "git") rmSync(cacheDir(location.bridgeDir, source), { recursive: true, force: true });
      io.out(`Removed ${source.location}. Skills already installed from it stay where they are.\n`);
      return 0;
    });
  }
  throw new BridgeError(`Unknown sources command "${action}".`, "Use `changehop skills sources`, `changehop skills sources add <git URL or folder>` or `changehop skills sources remove <number>`.");
}

function fetchAll(io: CommandIo): number {
  const location = resolveLocation(io.cwd, io.env);
  return withDb(io, (db) => {
    const list = listSources(db);
    if (!list.length) {
      io.out("No skill sources are approved yet. Add one with `changehop skills sources add <git URL or folder>`.\n");
      return 0;
    }
    for (const source of list) {
      const done = fetchSource(db, location.bridgeDir, source);
      io.out(`${done.kind === "git" ? "Downloaded" : "Read"} ${done.location}${done.commit ? ` at ${done.commit.slice(0, 7)}` : ""}.\n`);
    }
    io.out("Run `changehop skills` to see what fits this project.\n");
    return 0;
  });
}

// ---------------------------------------------------------------- install

async function installOne(io: CommandIo, args: string[], options: SkillsOptions): Promise<number> {
  requirePerson(io, "skills install", "install skills");
  if (args.length !== 1) throw new BridgeError("`changehop skills install` needs one skill name.", "Run `changehop skills` to see suggestions, then e.g. `changehop skills install api-design`.");
  const s = makeStyle(io.color);
  const location = resolveLocation(io.cwd, io.env);
  const { ids, names } = registered(io);
  const want = options.agents ? options.agents.split(",").map((x) => x.trim()).filter(Boolean) : ids;
  const unknown = want.filter((id) => !ids.includes(id));
  if (unknown.length || !want.length) {
    throw new BridgeError(`Unknown agent${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ") || "(none given)"}.`, `Use one or more of: ${ids.join(", ")} (comma-separated).`);
  }
  const db = openDatabase(location.dbPath);
  try {
    const catalog = readCatalog(db, location.bridgeDir);
    const skill = findByName(catalog, args[0]!, options.source);
    const plan = planInstall(skill, location.worktree, skillDirs(ids), want);
    io.out([`${s.bold(skill.name)}  ${s.dim(`from ${where(skill.source)}${skill.pathInSource === "." ? "" : `, ${skill.pathInSource}/`}`)}`, `  What it does: ${firstSentence(skill.description, 400)}`, ...planLines(plan, names, s, "  "), ""].join("\n") + "\n");
    if (!plan.targets.length) {
      io.out(plan.blocked.length ? "Nothing to install.\n" : `Every agent you asked for already has ${skill.name}. Nothing to install.\n`);
      return plan.blocked.length ? 1 : 0;
    }
    const forWhom = andList(want.filter((id) => !plan.alreadyHave.some((h) => h.agentId === id) && !plan.blocked.some((b) => b.agentId === id)).map(names));
    const answer = await io.ask(`Install ${skill.name} for ${forWhom} (${plural(plan.files.length, "file")})? [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out("Not installed. Nothing was written.\n");
      return 0;
    }
    const written = install(db, plan);
    io.out(
      `${s.green("Installed")} ${skill.name}: ${plural(written.length, "file")} in ${plan.targets.map((t) => `${t.folder}/`).join(" and ")}. Nothing in it was run.\n` +
        "The agents load it in their next session. Commit the folder so other worktrees and branches get it too.\n",
    );
    return 0;
  } finally {
    db.close();
  }
}
