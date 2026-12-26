import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { ADAPTERS, type AgentAdapter, type AgentSurface } from "../adapters/index.js";
import { dryRun } from "../adapters/write.js";
import { listAgents } from "./agents.js";
import { fingerprint, macKey, pairingOf } from "./appkey.js";
import { phoneState, readPhone } from "./phone.js";
import { phoneProcess } from "./phoneprocess.js";
import { openDatabase, SCHEMA_VERSION, type Db } from "./db.js";
import { deliveryEnabled } from "./delivery.js";
import { fixOn } from "./fix.js";
import { BridgeError } from "./errors.js";
import { agentSteps, isGitignored } from "./init.js";
import { dataDirOf, findMainRoot, findWorktree, refuseTrackedData, type LocationEnv } from "./location.js";
import { runnerReady } from "./runs.js";
import { defaultLaunch, type LaunchCommand } from "./self.js";
import { CHANGEHOP_VERSION, MIN_NODE } from "./version.js";
import { ago } from "./words.js";
import { captureEnabled } from "./work.js";
import { memorySearchAvailable, soloEnabled } from "./memory.js";

/**
 * `changehop doctor` (Phase 8): is changehop installed and set up correctly,
 * and has each agent actually used it? It writes nothing in the project:
 * configs are compared with a dry run of `changehop init`'s own steps.
 */

/** ok: checked and fine. problem: broken. unknown: could not be checked yet. info: neither. */
export type Mark = "ok" | "problem" | "unknown" | "info";

export interface DoctorLine {
  mark: Mark;
  text: string;
  fix?: string;
  /** `changehop init` (Repair setup in the Mac app) fixes it. */
  repair?: true;
}

export interface DoctorSection {
  title: string;
  lines: DoctorLine[];
}

export interface DoctorReport {
  folder: string;
  sections: DoctorSection[];
  /** 0: everything checked and fine; 1: something is broken; 2: something could not be checked. */
  exitCode: 0 | 1 | 2;
}

export interface DoctorOptions {
  cwd: string;
  env: LocationEnv & Readonly<Record<string, string | undefined>>;
  launch?: LaunchCommand;
}

const INIT_FIX = "run `changehop init` in this folder, then restart that agent.";

function phoneLines(db: Db, env: NodeJS.ProcessEnv): DoctorLine[] {
  let phone: ReturnType<typeof readPhone>;
  try {
    phone = readPhone(env);
  } catch (err) {
    return [{ mark: "problem", text: `phone: ${(err as BridgeError).problem}`, fix: (err as BridgeError).next }];
  }
  const state = phoneState(db, env);
  if (state === "mismatch") return [{ mark: "problem", text: "phone: the key stored in this project is not the one of your phone, so the phone can do nothing here", fix: "if you did not expect this, something wrote to changehop's files. Run `changehop phone unpair` in your terminal, then pair your phone again." }];
  if (!phone) return [];
  if (state === "elsewhere") return [{ mark: "info", text: "phone: paired, but not on for this project" }];
  const lines: DoctorLine[] = [{ mark: "ok", text: `phone: paired since ${phone.pairedAt.slice(0, 10)}, at ${phone.address}; each yes needs its face or fingerprint check. Not yours? Run \`changehop phone unpair\`.` }];
  if (!phoneProcess(env)) lines.push({ mark: "info", text: "phone: its page is not running now; `changehop phone` starts it" });
  if (!phone.alerts) lines.push({ mark: "info", text: "phone: alerts are off; turn them on in the page" });
  else if (phone.lastAlert?.ok === false) lines.push({ mark: "problem", text: `phone: the last alert was not sent: ${phone.lastAlert.error}`, fix: "try `changehop phone test`." });
  return lines;
}

function exitCodeOf(sections: DoctorSection[]): 0 | 1 | 2 {
  const marks = sections.flatMap((s) => s.lines.map((l) => l.mark));
  return marks.includes("problem") ? 1 : marks.includes("unknown") ? 2 : 0;
}

function nodeOk(): boolean {
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  return major > MIN_NODE.major || (major === MIN_NODE.major && minor >= MIN_NODE.minor);
}

function onPath(name: string, env: Readonly<Record<string, string | undefined>>): string | null {
  const found = spawnSync("sh", ["-c", 'command -v "$1"', "sh", name], { env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() || null : null;
}

function installLines(launch: LaunchCommand, env: Readonly<Record<string, string | undefined>>): DoctorLine[] {
  const lines: DoctorLine[] = [];
  lines.push(
    nodeOk()
      ? { mark: "ok", text: `changehop ${CHANGEHOP_VERSION} on Node ${process.versions.node} (needs ${MIN_NODE.major}.${MIN_NODE.minor} or later)` }
      : { mark: "problem", text: `changehop ${CHANGEHOP_VERSION} on Node ${process.versions.node}, which is too old`, fix: `install Node ${MIN_NODE.major}.${MIN_NODE.minor} or later, then run \`changehop init\` again.` },
  );
  const bin = launch.args[0] ?? "";
  lines.push(
    existsSync(launch.command) && existsSync(bin)
      ? { mark: "ok", text: `the agents start: ${launch.command} ${launch.args.join(" ")}` }
      : { mark: "problem", text: `the command the agents would start is missing: ${launch.command} ${launch.args.join(" ")}`, fix: "reinstall changehop (`npm install -g changehop`), then run `changehop init` again." },
  );
  const path = onPath("changehop", env);
  lines.push(
    path
      ? { mark: "info", text: `\`changehop\` on your PATH: ${path}` }
      : { mark: "info", text: "`changehop` is not on your PATH. The agents' configs use the full path above, so they still work; `npm install -g changehop` puts the command on PATH." },
  );
  return lines;
}

/**
 * Is this what `init` writes? In a JSON file, the order of a list of hooks
 * does not count: it depends on which was turned on first, and changes
 * nothing. The order of plain values (a command's arguments) does.
 */
function sameConfig(path: string, there: string, wanted: string): boolean {
  if (there === wanted) return true;
  if (!path.endsWith(".json")) return false;
  const plain = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(plain);
      return items.every((x) => typeof x === "object" && x !== null) ? items.map((x) => JSON.stringify(x)).sort() : items;
    }
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x)]));
    return v;
  };
  try {
    return JSON.stringify(plain(JSON.parse(there))) === JSON.stringify(plain(JSON.parse(wanted)));
  } catch {
    return false;
  }
}

/** Each config file one agent's setup writes, and whether it matches. */
function configLines(adapter: AgentAdapter, worktree: string, launch: LaunchCommand, opts: { capture: boolean; deliver: boolean; fix: boolean }): DoctorLine[] {
  let run: ReturnType<typeof dryRun<ReturnType<typeof agentSteps>>>;
  try {
    run = dryRun(() => agentSteps(adapter, { worktree, launch }, opts));
  } catch (e) {
    if (e instanceof BridgeError) return [{ mark: "problem", text: `config: ${e.problem}`, fix: e.next.charAt(0).toLowerCase() + e.next.slice(1) }];
    throw e;
  }
  const shown = (path: string) => relative(worktree, path) || path;
  const wrong: DoctorLine[] = [];
  for (const [path, text] of run.writes) {
    const there = existsSync(path);
    if (text === null) {
      if (there) wrong.push({ mark: "problem", text: `config: ${shown(path)} is an old changehop file that should be gone`, fix: INIT_FIX, repair: true });
    } else if (!there) {
      wrong.push({ mark: "problem", text: `config: ${shown(path)} is missing`, fix: INIT_FIX, repair: true });
    } else if (!sameConfig(path, readFileSync(path, "utf8"), text)) {
      wrong.push({ mark: "problem", text: `config: ${shown(path)} is not what \`changehop init\` writes (changed by hand, or written by another version)`, fix: INIT_FIX, repair: true });
    }
  }
  if (wrong.length) return wrong;
  const files = [...new Set(run.result.map((f) => f.path))].filter((p) => existsSync(p)).map(shown);
  return [{ mark: "ok", text: `config: ${files.join(", ")} as \`changehop init\` writes them` }];
}

interface HookRow {
  ran_in: string;
  last_at: string;
  last_outcome: "ok" | "skipped" | "failed";
  last_note: string | null;
  runs: number;
  last_ms: number | null;
  max_ms: number | null;
}

/** Every agent waits for its hooks, so more than this is felt (Phase 12). */
export const HOOK_AIM_MS = 500;

/** The hooks changehop installed for one program of an agent, and when each last ran. */
function hookLines(db: Db, adapter: AgentAdapter, surface: AgentSurface | null, worktree: string, opts: { capture: boolean; deliver: boolean; fix: boolean }): DoctorLine[] {
  const formats = surface ?? adapter;
  const events: string[] = [];
  if (formats.stopHook) events.push("stop");
  if (formats.guard) events.push("guard");
  if (opts.deliver && adapter.deliver && formats.deliver) events.push("deliver");
  if (opts.capture && adapter.capture && formats.capture) events.push("prompt", "edit");
  if (opts.fix && adapter.wake && !surface) events.push("wait");
  const help = surface?.hookHelp ?? adapter.hookHelp ?? `start a session in ${adapter.displayName} in this folder and finish one task, then run \`changehop doctor\` again.`;
  const lines: DoctorLine[] = [];
  for (const event of [...events, ...(formats.stopHook?.cutoffs === "hook" ? ["checkpoint"] : [])]) {
    const rows = db
      .prepare("SELECT ran_in, last_at, last_outcome, last_note, runs, last_ms, max_ms FROM hook_runs WHERE agent_id = ? AND surface = ? AND event = ? AND worktree = ?")
      .all(adapter.id, surface?.id ?? "", event, worktree) as unknown as HookRow[];
    const own = rows.find((r) => r.ran_in === "");
    const name = `${event} hook`;
    // The checkpoint hook runs only when a turn is cut short, so never having run is normal.
    if (!own && event === "checkpoint") lines.push({ mark: "info", text: `${name}: runs only when a turn is cut short (an error or a usage limit); not needed yet` });
    // The guard runs only before an edit, so a session without one proves nothing.
    else if (!own && event === "guard" && rows.length === 0) lines.push({ mark: "unknown", text: `${name}: has not run yet`, fix: `ask ${formats.displayName} to edit a file in this folder. If it still has not run: ${help}` });
    else if (!own) lines.push({ mark: "unknown", text: `${name}: has not run yet`, fix: help });
    else if (own.last_outcome === "failed") lines.push({ mark: "problem", text: `${name}: its last run failed (${ago(own.last_at)}): ${own.last_note ?? "no reason recorded"}`, fix: `run \`changehop init\` to rewrite the hook; if it keeps failing, ${help}`, repair: true });
    else {
      const took = own.last_ms === null ? "" : `, took ${own.last_ms} ms${own.max_ms !== null && own.max_ms > own.last_ms ? `, slowest ${own.max_ms} ms` : ""}`;
      lines.push({ mark: "ok", text: `${name}: last ran ${ago(own.last_at)} (${own.runs} time${own.runs === 1 ? "" : "s"}${took})` });
      if (own.last_ms !== null && own.last_ms > HOOK_AIM_MS) lines.push({ mark: "info", text: `${name}: slower than the ${HOOK_AIM_MS} ms changehop aims for. ${formats.displayName} waits for it each time. A busy computer or a very large project can cause it; if it stays slow, please report it with the project's number of files (\`git ls-files | wc -l\`)` });
    }
    for (const other of rows.filter((r) => r.ran_in !== "")) {
      const [hostId, hostSurface] = other.ran_in.split("/");
      const hostAgent = ADAPTERS.find((a) => a.id === hostId);
      const host = hostSurface ? hostAgent?.surfaces?.find((s) => s.id === hostSurface) : hostAgent;
      lines.push({ mark: "info", text: `${name}: also run by ${host?.displayName ?? other.ran_in}, where it does nothing, as it should (last ${ago(other.last_at)})` });
    }
  }
  // Memory (Phase 9): what this program cannot record or deliver.
  if (formats.stopHook && !formats.stopHook.cutoffs) lines.push({ mark: "info", text: "memory: it has no hook for a turn cut short (an error or a usage limit), so the next session's brief cannot say a turn was cut off; it still has the last finished turn and git" });
  if (opts.deliver && formats.deliver?.startsAt === "first-tool-call") lines.push({ mark: "info", text: "memory: a new session gets its brief after its first tool call, because this program cannot add text when a session starts" });
  if (!opts.deliver && formats.deliver) lines.push({ mark: "info", text: "memory: delivery is off, so a new session gets no brief by itself; agents can still call get_context (`changehop delivery on` turns it back on)" });
  return lines;
}

export function doctor(options: DoctorOptions): DoctorReport {
  const env = options.env;
  const launch = options.launch ?? defaultLaunch();
  const sections: DoctorSection[] = [{ title: "Install", lines: installLines(launch, env) }];
  const done = (folder: string): DoctorReport => ({ folder, sections, exitCode: exitCodeOf(sections) });
  const install = sections[0]!.lines;

  let worktree: string;
  try {
    worktree = findWorktree(options.cwd);
  } catch {
    install.push({ mark: "problem", text: `${options.cwd} is not in a git repository, so changehop is not set up here`, fix: "run `changehop doctor` inside your project, or `git init` and then `changehop init` to set it up." });
    return done(options.cwd);
  }
  const root = env.CHANGEHOP_ROOT ? env.CHANGEHOP_ROOT : findMainRoot(worktree);
  refuseTrackedData(root);
  const data = dataDirOf(root);
  if (!existsSync(data.dbPath)) {
    install.push({ mark: "problem", text: "changehop is not set up in this repository", fix: "run `changehop init` here." });
    return done(worktree);
  }

  const db = openDatabase(data.dbPath);
  try {
    install.push({ mark: "ok", text: `database: ${relative(root, data.dbPath)} (schema ${SCHEMA_VERSION})` });
    const dir = basename(data.dir);
    install.push(isGitignored(root, dir) ? { mark: "ok", text: `.gitignore ignores ${dir}/` } : { mark: "problem", text: `.gitignore does not ignore ${dir}/, so git may pick up changehop's database`, fix: "run `changehop init`, which adds it.", repair: true });

    const opts = { capture: captureEnabled(db), deliver: deliveryEnabled(db), fix: fixOn(db) };
    install.push(
      memorySearchAvailable(db)
        ? { mark: "ok", text: "memory search: SQLite full-text search (FTS5)" }
        : { mark: "info", text: "memory search: this SQLite has no full-text search (FTS5), so memory is matched by plain words" },
    );
    install.push({ mark: "info", text: soloEnabled(db) ? "solo mode: on (every agent's new session starts from every agent's notes)" : "solo mode: off (your agents do not share what they know: each new session starts from that agent's own notes; `changehop solo on` if you use one at a time)" });
    const pairing = pairingOf(db, env);
    if (pairing === "here") {
      const key = macKey(env)!;
      install.push({ mark: "ok", text: `Mac app: paired since ${key.pairedAt.slice(0, 10)} (key ${fingerprint(key.publicKey)}); it approves only with your fingerprint or Mac password. Not yours? Run \`changehop app unpair\`.` });
    } else if (pairing === "mismatch") {
      install.push({ mark: "problem", text: "Mac app: the key stored in this project is not the one paired on this Mac, so the app can approve nothing here", fix: "if you did not expect this, something wrote to changehop's files. Run `changehop app unpair` here in your terminal, then pair the app again." });
    } else if (pairing === "elsewhere") install.push({ mark: "info", text: "Mac app: paired, but not with this project" });
    install.push(...phoneLines(db, env));
    const agents = listAgents(db);
    for (const agent of agents) {
      const adapter = ADAPTERS.find((a) => a.id === agent.id);
      const mcp: DoctorLine = agent.lastSeenAt
        ? { mark: "ok", text: `MCP server: last called ${ago(agent.lastSeenAt)}` }
        : { mark: "unknown", text: "MCP server: has not called changehop yet", fix: adapter ? adapter.afterInstall.join(" ") : "add changehop's MCP server to that agent (see `changehop connect`), then ask it to call the changehop ping tool." };
      if (!adapter) {
        sections.push({ title: agent.displayName, lines: [{ mark: "info", text: "connected by hand (`changehop connect`): changehop does not know where its config lives, so it cannot check it" }, mcp] });
        continue;
      }
      const lines: DoctorLine[] = [...configLines(adapter, worktree, launch, opts), mcp, ...hookLines(db, adapter, null, worktree, opts)];
      const ready = runnerReady(adapter, env, db);
      lines.push(ready.ok ? { mark: "info", text: `changehop run: can start it${ready.login ? ` (with ${ready.login})` : ""}${ready.runner.untested ? "; untested with the real CLI" : ""}` } : { mark: "info", text: `changehop run: cannot start it. ${ready.why}` });
      sections.push({ title: `${adapter.displayName}${adapter.untested ? " (untested)" : ""}`, lines });
      for (const surface of adapter.surfaces ?? []) sections.push({ title: surface.displayName, lines: hookLines(db, adapter, surface, worktree, opts) });
    }
    if (!agents.length) install.push({ mark: "problem", text: "no agents are set up in this repository", fix: "run `changehop init`." });
  } finally {
    db.close();
  }
  return done(worktree);
}
