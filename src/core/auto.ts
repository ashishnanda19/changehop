/**
 * Phase 6 C: manual and automatic modes. In automatic mode changehop approves
 * an ordinary change itself and starts the agents that receive it, but the
 * rules below (code, not a model's judgement) send anything risky or
 * unverifiable to the person. Every automatic decision is logged. changehop
 * never merges or pushes, in any mode.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter } from "../adapters/types.js";
import { listAgents } from "./agents.js";
import { approvalKey } from "./approval.js";
import { approveWithin, loadChange, wouldSupersede, type AutoOutcome, type Change } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { affected, storedTargets, type Target } from "./affects.js";
import { contradictions } from "./contradictions.js";
import { contradictsText } from "./handover.js";
import { notifyEnabled, notifyWaiting, sendNotification, type NoticeAbout } from "./notify.js";
import { coverageOf, folderText, listCommands } from "./projectcmds.js";
import { dataDirOf } from "./location.js";
import { cleanRun, legacyWorktreesHome, listRuns, loadRun, planRun, runnerReady, startRun, termsAccepted, worktreesHome, type RunRecord } from "./runs.js";
import { bridgeBinPath, type LaunchCommand } from "./self.js";

export type Mode = "manual" | "automatic";

/** At most this many automatic runs in any hour, whatever starts them. */
export const AUTO_RUNS_PER_HOUR = 6;

export type AutoAction = "approved" | "asked" | "ran" | "could-not-run" | "stopped" | "undone" | "mode";

export interface AutoDecision {
  id: number;
  at: string;
  changeSeq: number | null;
  runSeq: number | null;
  agentId: string | null;
  action: AutoAction;
  reason: string;
  detail: Record<string, unknown> | null;
}

type Env = Readonly<Record<string, string | undefined>>;

// ---------------------------------------------------------------- mode and log

export function getMode(db: Db): Mode {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mode'").get() as { value: string } | undefined;
  return row?.value === "automatic" ? "automatic" : "manual";
}

export function setMode(db: Db, mode: Mode, reason: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('mode', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(mode);
  logDecision(db, { action: "mode", reason, detail: { mode } });
}

export function logDecision(db: Db, d: { action: AutoAction; reason: string; changeSeq?: number | null; runSeq?: number | null; agentId?: string | null; detail?: Record<string, unknown> | null }): void {
  db.prepare("INSERT INTO auto_decisions (at, change_seq, run_seq, agent_id, action, reason, detail) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    now(),
    d.changeSeq ?? null,
    d.runSeq ?? null,
    d.agentId ?? null,
    d.action,
    d.reason,
    d.detail ? JSON.stringify(d.detail) : null,
  );
}

export function listDecisions(db: Db, limit = 50, changeSeq?: number): AutoDecision[] {
  const rows = (
    changeSeq === undefined
      ? db.prepare("SELECT * FROM auto_decisions ORDER BY id DESC LIMIT ?").all(limit)
      : db.prepare("SELECT * FROM auto_decisions WHERE change_seq = ? ORDER BY id DESC LIMIT ?").all(changeSeq, limit)
  ) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: r.id as number,
    at: r.at as string,
    changeSeq: (r.change_seq as number | null) ?? null,
    runSeq: (r.run_seq as number | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    action: r.action as AutoAction,
    reason: r.reason as string,
    detail: r.detail ? (JSON.parse(r.detail as string) as Record<string, unknown>) : null,
  }));
}

export function autoApproved(db: Db, seq: number): boolean {
  const row = db.prepare("SELECT auto_approved FROM changes WHERE seq = ?").get(seq) as { auto_approved: number } | undefined;
  return row?.auto_approved === 1;
}

// ---------------------------------------------------------------- the rules

export type RuleId = "contradiction" | "deletes-data" | "schema" | "sensitive" | "dependencies" | "unverified" | "from-a-run" | "limit" | "passphrase";

/** The rules, as `changehop mode` shows them. A change that matches any of them waits for the person. */
export const RULES: ReadonlyArray<{ id: RuleId; text: string }> = [
  { id: "contradiction", text: "it contradicts another agent's change, such as two shapes for one endpoint: changehop never picks a side" },
  { id: "deletes-data", text: "it may delete data: a DELETE endpoint, or delete, drop, truncate, wipe, purge, destroy or erase in what it says" },
  { id: "schema", text: "it changes the database schema: a schema item, or a migration, .sql or .prisma file" },
  { id: "sensitive", text: "it touches authentication, payments or secrets: words like auth, login, session, token, password, role, payment, billing, checkout, secret, credential or API key, or any environment variable" },
  { id: "dependencies", text: "it changes dependencies: a dependency item, or a manifest or lockfile (package.json, requirements.txt, go.mod, Cargo.toml...)" },
  { id: "unverified", text: "it cannot be verified: a warning from changehop's check against git, code changehop cannot read that no command covers, no test command, no git commit, or no receiving agent changehop can start" },
  { id: "from-a-run", text: "it was published from a run changehop started, so agents cannot keep waking each other" },
  { id: "limit", text: `there were ${AUTO_RUNS_PER_HOUR} automatic runs in the past hour` },
  { id: "passphrase", text: "an approval passphrase is set, so only you can approve" },
];

export interface RuleMatch {
  rule: RuleId;
  /** Follows "it": "changes the database schema (migrations/002.sql)". */
  why: string;
}

/** Split camelCase, snake_case, kebab-case and paths into lowercase words, so `passwordHash` reads as "password hash". */
function words(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-./:{}()[\]<>,;|"'`]+/g, " ")
    .toLowerCase();
}

const DELETES = /\b(delete|deletes|deleted|deleting|deletion|drop|drops|dropped|dropping|truncate\w*|wipe\w*|purge\w*|destroy\w*|erase\w*)\b/;
const SENSITIVE =
  /\b(auth|authn|authz|authenticat\w*|authori[sz]\w*|login|logins|logon|log in|log out|logout|signin|sign in|signup|sign up|session|sessions|token|tokens|password|passwords|passwd|passphrase|oauth\w*|jwt|sso|saml|permission|permissions|role|roles|rbac|acl|payment|payments|billing|stripe|paypal|checkout|invoice|invoices|subscription|subscriptions|credit card|card number|cvv|secret|secrets|credential|credentials|api key|api keys|apikey|private key|encrypt\w*|decrypt\w*)\b/;
const SCHEMA_FILE = /(^|\/)(migrations?|migrate|alembic)\/|\.sql$|\.prisma$|(^|\/)db\/schema\.rb$/i;
const DEPENDENCY_FILE =
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[\w.-]*\.txt|pipfile(\.lock)?|pyproject\.toml|poetry\.lock|uv\.lock|setup\.py|setup\.cfg|go\.mod|go\.sum|cargo\.toml|cargo\.lock|gemfile(\.lock)?|pom\.xml|build\.gradle(\.kts)?|composer\.(json|lock)|mix\.(exs|lock)|packages\.config|[\w.-]+\.csproj)$/i;

/** What a change says, with where it says it, for word rules. */
function texts(change: Change): Array<{ where: string; text: string }> {
  return [
    { where: "its summary", text: change.summary },
    { where: "its reason", text: change.reason },
    ...change.endpoints.map((e) => ({ where: `${e.method} ${e.path}`, text: `${e.path} ${e.requestShape} ${e.responseShape}` })),
    ...change.items.map((i) => ({ where: `the ${i.kind} item ${i.name}`, text: [i.name, i.detail, i.why].filter(Boolean).join(" ") })),
    ...change.decisions.map((d) => ({ where: "a decision it records", text: `${d.decision} ${d.why}` })),
    ...change.files.map((f) => ({ where: f, text: f })),
  ];
}

function firstWord(re: RegExp, change: Change): string | null {
  for (const t of texts(change)) {
    const m = words(t.text).match(re);
    if (m) return `"${m[1]}" in ${t.where}`;
  }
  return null;
}

/** The agents a change goes to: registered, not its publisher, sent it (affects.ts), with an adapter. */
function receivers(db: Db, change: Change, targets: readonly Target[]): AgentAdapter[] {
  const ids = new Set(listAgents(db).map((a) => a.id));
  return ADAPTERS.filter((a) => ids.has(a.id) && a.id !== change.fromAgent && targets.find((t) => t.agentId === a.id)?.sent !== false);
}

function underDir(path: string, dir: string): boolean {
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const p = real(path);
  const d = real(dir);
  return p === d || p.startsWith(d + sep);
}

/** Did this publish come from a worktree changehop made for a run? */
function fromRunWorktree(db: Db, root: string, worktree: string, env: Env): boolean {
  if (underDir(worktree, worktreesHome(root, env)) || underDir(worktree, legacyWorktreesHome(root, env))) return true;
  return listRuns(db, 1000).some((r) => underDir(worktree, r.worktree));
}

export function automaticRunsInLastHour(db: Db): number {
  const since = new Date(Date.now() - 3600_000).toISOString();
  return (db.prepare("SELECT count(*) AS n FROM agent_runs WHERE mode = 'automatic' AND started_at > ?").get(since) as { n: number }).n;
}

export interface RuleContext {
  root: string;
  /** The checkout the change was published from. */
  worktree: string;
  env: Env;
}

/**
 * Every rule a change matches, with its drafts (they are reviewed and
 * delivered with it). Nothing here asks a model.
 */
export function autoRules(db: Db, change: Change, ctx: RuleContext): RuleMatch[] {
  const all = [change, ...(db.prepare("SELECT seq FROM changes WHERE draft_of = ?").all(change.seq) as Array<{ seq: number }>).map((r) => loadChange(db, r.seq)!)];
  const out: RuleMatch[] = [];
  const add = (rule: RuleId, why: string) => {
    if (!out.some((m) => m.rule === rule)) out.push({ rule, why });
  };

  const against = contradictions(db, change);
  if (against.length) add("contradiction", `contradicts ${contradictsText(db, against)}`);

  for (const c of all) {
    const del = c.endpoints.find((e) => e.method === "DELETE");
    if (del) add("deletes-data", `may delete data (DELETE ${del.path})`);
    const delWord = firstWord(DELETES, c);
    if (delWord) add("deletes-data", `may delete data (${delWord})`);

    const schemaItem = c.items.find((i) => i.kind === "schema");
    if (schemaItem) add("schema", `changes the database schema (${schemaItem.name})`);
    const schemaFile = c.files.find((f) => SCHEMA_FILE.test(f));
    if (schemaFile) add("schema", `changes the database schema (${schemaFile})`);

    const env = c.items.find((i) => i.kind === "env");
    if (env) add("sensitive", `touches secrets (the environment variable ${env.name})`);
    const sensitive = firstWord(SENSITIVE, c);
    if (sensitive) add("sensitive", `touches authentication, payments or secrets (${sensitive})`);

    const dep = c.items.find((i) => i.kind === "dependency");
    if (dep) add("dependencies", `changes dependencies (${dep.name})`);
    const depFile = c.files.find((f) => DEPENDENCY_FILE.test(basename(f)));
    if (depFile) add("dependencies", `changes dependencies (${depFile})`);

    const warning = c.warnings[0];
    if (warning) add("unverified", `cannot be verified: ${warning.message.length > 140 ? `${warning.message.slice(0, 139)}…` : warning.message}`);
  }

  if (!change.gitCommit) add("unverified", "cannot be verified: it was published without a git commit, so changehop cannot start a branch for it");
  if (!listCommands(db).some((c) => c.kind === "test")) add("unverified", "cannot be verified: no test command is set (`changehop commands set test ...`)");
  const coverage = coverageOf(db, all.flatMap((c) => c.files));
  if (coverage?.uncoveredFolders.length) {
    add("unverified", `cannot be verified: changehop cannot read ${coverage.languages} and no command covers ${coverage.uncoveredFolders.map(folderText).join(", ")}`);
  }
  const targets = receivers(db, change, affected(db, ctx.root, change));
  const startable = targets.filter((a) => termsAccepted(db, a.id) && runnerReady(a, ctx.env, db).ok);
  if (!startable.length) {
    const names = targets.map((a) => a.displayName).join(", ");
    add("unverified", names ? `cannot be verified: changehop can start none of the agents that receive it (${names})` : "cannot be verified: changehop found no agent whose code uses it, so there is no run to test it");
  }

  if (fromRunWorktree(db, ctx.root, ctx.worktree, ctx.env)) add("from-a-run", "was published from a run changehop started, and agents must not keep waking each other");
  if (automaticRunsInLastHour(db) >= AUTO_RUNS_PER_HOUR) add("limit", `would pass the limit of ${AUTO_RUNS_PER_HOUR} automatic runs an hour`);
  if (approvalKey(db)) add("passphrase", "needs your approval passphrase, which only you can give");
  return out;
}

// ---------------------------------------------------------------- deciding

export interface DecideContext extends RuleContext {
  /** Start `changehop auto-run` in the background. Tests replace it. */
  startAutoRun?: (seq: number) => void;
}

/** Right after a change is published and waits: in automatic mode, approve it or say why not. Null in manual mode. */
export function decideAutomatically(db: Db, change: Change, ctx: DecideContext): AutoOutcome | null {
  if (getMode(db) !== "automatic") return null;
  let matches: RuleMatch[];
  try {
    matches = autoRules(db, change, ctx);
  } catch (e) {
    matches = [{ rule: "unverified", why: `could not be checked against the rules (${(e as Error).message.split("\n")[0]})` }];
  }
  // The publishing agent is told that it contradicts a change, not which: that one may not be approved.
  const forAgent = (list: RuleMatch[]) => list.map((m) => (m.rule === "contradiction" ? "contradicts another agent's change" : m.why));
  const ask = (matches: RuleMatch[]): AutoOutcome => {
    logDecision(db, { action: "asked", changeSeq: change.seq, agentId: change.fromAgent, reason: `It ${matches.map((m) => m.why).join("; it ")}.`, detail: { rules: matches.map((m) => m.rule) } });
    notifyWaiting(db, change, matches.map((m) => m.why), ctx.env);
    return { action: "asked", reasons: forAgent(matches), superseded: [] };
  };
  if (matches.length) return ask(matches);

  // What undo puts back: the status of each change this approval replaces, and the drafts it approves.
  const replaced = wouldSupersede(db, change).map((c) => ({ seq: c.seq, status: c.status }));
  const drafts = (db.prepare("SELECT seq FROM changes WHERE draft_of = ? AND approved_at IS NULL").all(change.seq) as Array<{ seq: number }>).map((r) => r.seq);
  const targets = affected(db, ctx.root, change);
  let superseded: string[];
  try {
    superseded = transaction(db, () => {
      const ids = approveWithin(db, change.seq, undefined, { targets });
      db.prepare("UPDATE changes SET auto_approved = 1 WHERE seq = ?").run(change.seq);
      logDecision(db, { action: "approved", changeSeq: change.seq, agentId: change.fromAgent, reason: "It matched none of the rules, so changehop approved it.", detail: { replaced, drafts } });
      return ids;
    });
  } catch (e) {
    // Another change arrived meanwhile that this one contradicts: a question for the person, not an error for the agent.
    const against = contradictions(db, change);
    if (!against.length) throw e;
    return ask([{ rule: "contradiction", why: `contradicts ${contradictsText(db, against)}` }]);
  }
  try {
    sendNotification(db, "changehop approved a change", `${change.id}: ${change.summary.slice(0, 120)} changehop is starting the agents that receive it.`, ctx.env, { changeSeq: change.seq });
  } catch {
    // A notifier that fails must not undo the approval.
  }
  (ctx.startAutoRun ?? ((seq) => spawnAutoRun(ctx.root, seq, ctx.env)))(change.seq);
  return { action: "approved", reasons: [], superseded };
}

const pidKey = (seq: number) => `auto_run_pid_${seq}`;

/** Start `changehop auto-run c<seq>` detached from the MCP server, with its output in auto-run.log in the data folder. */
export function spawnAutoRun(root: string, seq: number, env: Env, launch?: LaunchCommand): void {
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !k.startsWith("CHANGEHOP_") && !k.startsWith("BRIDGE_")) childEnv[k] = v;
  childEnv.CHANGEHOP_ROOT = root;
  if (env.CHANGEHOP_NOTIFY_COMMAND) childEnv.CHANGEHOP_NOTIFY_COMMAND = env.CHANGEHOP_NOTIFY_COMMAND;
  const command = launch ?? { command: process.execPath, args: [bridgeBinPath()] };
  let log: number | "ignore" = "ignore";
  try {
    log = openSync(join(dataDirOf(root).dir, "auto-run.log"), "a");
  } catch {
    // No log file: the result is still in the database.
  }
  try {
    const child = spawn(command.command, [...command.args, "auto-run", `c${seq}`], { cwd: root, env: childEnv, detached: true, stdio: ["ignore", log, log] });
    child.on("error", () => undefined);
    child.unref();
  } finally {
    if (typeof log === "number") closeSync(log);
  }
}

// ---------------------------------------------------------------- running

export interface AutoRunOptions {
  root: string;
  env: Env;
  changeSeq: number;
  launch?: LaunchCommand;
  /** Lines of progress, for the log file. */
  say?: (line: string) => void;
}

function notify(db: Db, env: Env, title: string, body: string, about: NoticeAbout): void {
  try {
    sendNotification(db, title, body, env, about);
  } catch {
    // Logged in auto_decisions either way.
  }
}

/**
 * Start each agent that receives an automatically approved change, one
 * after another, once each. Stops, and switches the project to manual, at
 * the first run whose commands do not pass.
 */
export async function autoRun(db: Db, opts: AutoRunOptions): Promise<void> {
  const say = opts.say ?? (() => undefined);
  const seq = opts.changeSeq;
  const change = loadChange(db, seq);
  if (!change) throw new BridgeError(`There is no change c${seq}.`, "Run `changehop log` to see the changes.");
  if (getMode(db) !== "automatic") return say(`Automatic mode is off, so changehop started nothing for ${change.id}.`);
  if (!autoApproved(db, seq) || change.status !== "approved") return say(`${change.id} was not approved automatically, so changehop started nothing. Start an agent yourself with \`changehop run\`.`);

  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(pidKey(seq), String(process.pid));
  try {
    const couldNot = (adapter: AgentAdapter, reason: string) => {
      logDecision(db, { action: "could-not-run", changeSeq: seq, agentId: adapter.id, reason });
      say(reason);
    };
    const targets = receivers(db, change, storedTargets(db, seq));
    // First the agents changehop cannot start: the person is told now, not after the others' runs.
    const startable = targets.filter((adapter) => {
      const ready = runnerReady(adapter, opts.env, db);
      if (ready.ok && termsAccepted(db, adapter.id)) return true;
      if (listDecisions(db, 200, seq).some((d) => d.action === "could-not-run" && d.agentId === adapter.id)) return false;
      const name = adapter.displayName;
      couldNot(
        adapter,
        ready.ok
          ? `You have not confirmed the cost and terms of starting ${name}. Run \`changehop mode automatic\` again, or \`changehop run ${adapter.id}\` once.`
          : `changehop could not start ${name}: ${ready.why} It gets ${change.id} from get_updates and its hooks.`,
      );
      notify(db, opts.env, `changehop: ${name} needs you for ${change.id}`, `changehop cannot start ${name}${ready.ok ? " until you confirm its terms" : ` (${ready.short})`}. Open it in this project: it gets ${change.id} when you next use it.`, { changeSeq: seq });
      return false;
    });
    for (const adapter of startable) {
      if (getMode(db) !== "automatic") return say("Automatic mode was turned off; changehop stops here.");
      const name = adapter.displayName;
      if (db.prepare("SELECT 1 FROM agent_runs WHERE change_seq = ? AND agent_id = ? AND mode = 'automatic'").get(seq, adapter.id)) continue;
      if (automaticRunsInLastHour(db) >= AUTO_RUNS_PER_HOUR) {
        couldNot(adapter, `changehop did not start ${name}: it already started ${AUTO_RUNS_PER_HOUR} agents in the past hour, the limit.`);
        notify(db, opts.env, "changehop: limit reached", `changehop did not start ${name} on ${change.id}: ${AUTO_RUNS_PER_HOUR} automatic runs in the past hour.`, { changeSeq: seq });
        return;
      }
      let plan;
      try {
        plan = planRun(db, { root: opts.root, env: opts.env, adapter, changeSeq: seq });
      } catch (e) {
        couldNot(adapter, `changehop could not start ${name}: ${(e as Error).message}`);
        notify(db, opts.env, `changehop could not start ${name}`, `${change.id}: ${(e as Error).message.slice(0, 160)}`, { changeSeq: seq });
        continue;
      }
      say(`Starting ${name} on ${change.id} (branch ${plan.branch}, at most ${plan.timeoutSec} s)...`);
      const report = await startRun(db, plan, { root: opts.root, env: opts.env, mode: "automatic", ...(opts.launch ? { launch: opts.launch } : {}) });
      const r = report.run;
      if (report.stopped) return say(`${r.id} was stopped: ${r.summary ?? ""}`);
      const passed = r.status === "done" && report.verify?.exitCode === 0;
      const outcome =
        r.status === "timeout"
          ? `${name} was stopped at the time limit (${plan.timeoutSec} s)`
          : r.status !== "done"
            ? `${name} failed`
            : report.verify?.exitCode === 1
              ? "your commands failed"
              : report.verify?.exitCode === 2
                ? "your commands could not verify everything it changed"
                : "your commands passed";
      logDecision(db, { action: "ran", changeSeq: seq, runSeq: r.seq, agentId: adapter.id, reason: `${outcome[0]!.toUpperCase()}${outcome.slice(1)} on ${r.branch}.`, detail: { verifyExit: report.verify?.exitCode ?? null, status: r.status } });
      say(`${r.id}: ${outcome} on ${r.branch}.`);
      if (!passed) {
        stopMode(db, `changehop stopped automatic mode: ${r.id} (${name} on ${change.id}): ${outcome}. The branch ${r.branch} and its worktree are kept for you.`, { changeSeq: seq, runSeq: r.seq });
        notify(db, opts.env, "changehop stopped automatic mode", `${r.id}: ${outcome} on ${r.branch}. Nothing was merged.`, { changeSeq: seq, runSeq: r.seq, terminal: "See changehop runs." });
        return;
      }
      if (notifyEnabled(db, "runs")) notify(db, opts.env, `changehop: ${name} applied ${change.id}`, `${r.id} on ${r.branch}: your commands passed${r.commitNote ? ` (${r.commitNote})` : ""}. Review it and merge it yourself.`, { changeSeq: seq, runSeq: r.seq });
    }
  } finally {
    db.prepare("DELETE FROM settings WHERE key = ?").run(pidKey(seq));
  }
}

function stopMode(db: Db, reason: string, ids: { changeSeq?: number; runSeq?: number } = {}): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('mode', 'manual') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
  logDecision(db, { action: "stopped", reason, changeSeq: ids.changeSeq ?? null, runSeq: ids.runSeq ?? null });
}

// ---------------------------------------------------------------- stop and undo

/** The command line of a running process, or null. Used so changehop never kills a process that reused a recorded id. */
function processCommand(pid: number): string | null {
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

function kill(pid: number, group: boolean): boolean {
  try {
    process.kill(group ? -pid : pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/** Stop changehop's background `auto-run` processes (all, or one change's). */
function stopAutoRunners(db: Db, seq?: number): number {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'auto_run_pid_%'").all() as Array<{ key: string; value: string }>;
  let stopped = 0;
  for (const row of rows) {
    if (seq !== undefined && row.key !== pidKey(seq)) continue;
    const pid = Number(row.value);
    if (pid !== process.pid && processCommand(pid)?.includes("auto-run") && kill(pid, false)) stopped++;
    db.prepare("DELETE FROM settings WHERE key = ?").run(row.key);
  }
  return stopped;
}

/** Stop automatic runs that are still running (all, or one change's), and record them as stopped. */
function stopRuns(db: Db, reason: string, seq?: number): RunRecord[] {
  const running = (db.prepare("SELECT seq, pid, agent_id FROM agent_runs WHERE status = 'running' AND mode = 'automatic'" + (seq === undefined ? "" : " AND change_seq = ?")).all(...(seq === undefined ? [] : [seq])) as Array<{ seq: number; pid: number | null; agent_id: string }>);
  for (const r of running) {
    const program = ADAPTERS.find((a) => a.id === r.agent_id)?.runner?.program;
    if (r.pid && program && processCommand(r.pid)?.includes(program)) kill(r.pid, true);
    db.prepare("UPDATE agent_runs SET status = 'failed', finished_at = ?, summary = ? WHERE seq = ?").run(now(), reason, r.seq);
  }
  return running.map((r) => loadRun(db, r.seq)!);
}

export interface StopResult {
  wasAutomatic: boolean;
  runs: RunRecord[];
  runners: number;
}

/** `changehop stop`: manual mode now, and every automatic run stopped. Safe from any shell. */
export function stopAutomatic(db: Db): StopResult {
  const wasAutomatic = getMode(db) === "automatic";
  const runners = stopAutoRunners(db);
  const runs = stopRuns(db, "Stopped by `changehop stop`.");
  stopMode(db, `Stopped by \`changehop stop\`${runs.length ? `; stopped ${runs.map((r) => r.id).join(", ")}` : ""}.`);
  return { wasAutomatic, runs, runners };
}

export interface UndoResult {
  change: Change;
  /** Changes put back to how they were before the automatic approval. */
  restored: string[];
  /** Agents that had already applied it, by display name. */
  appliedBy: string[];
  stoppedRuns: string[];
  cleaned: Array<{ run: string; worktreeRemoved: boolean; branchDeleted: boolean; branchKept: string | null }>;
}

/** Can this change be undone? Throws with the reason when not. */
export function undoable(db: Db, seq: number): Change {
  const change = loadChange(db, seq);
  if (!change) throw new BridgeError(`There is no change c${seq}.`, "Run `changehop auto` to see what changehop did automatically.");
  if (!autoApproved(db, seq)) {
    throw new BridgeError(`${change.id} was not approved automatically, so \`changehop undo\` does not apply to it.`, "To take back a change you approved, ask its agent to publish a correcting change, and approve that.");
  }
  if (listDecisions(db, 1, seq).some((d) => d.action === "undone") || change.status === "rejected") throw new BridgeError(`${change.id} was already undone.`, "Run `changehop auto` to see the log.");
  if (change.status !== "approved") throw new BridgeError(`${change.id} is ${change.status} now${change.supersededBy ? ` (replaced by c${change.supersededBy})` : ""}, so changehop cannot undo it on its own.`, change.supersededBy ? `Undo c${change.supersededBy} instead.` : "Run `changehop show` on it to see what happened.");
  return change;
}

/**
 * `changehop undo <change>`: take back an automatic approval. The change becomes
 * rejected, what it replaced comes back, its runs are stopped and their
 * worktrees and unmerged branches removed. The caller asks the person first.
 */
export function undoAutomatic(db: Db, root: string, seq: number): UndoResult {
  const change = undoable(db, seq);
  stopAutoRunners(db, seq);
  const stoppedRuns = stopRuns(db, "Stopped by `changehop undo`.", seq).map((r) => r.id);
  const approved = listDecisions(db, 1000, seq).find((d) => d.action === "approved");
  const replaced = (approved?.detail?.replaced as Array<{ seq: number; status: string }> | undefined) ?? [];
  const drafts = (approved?.detail?.drafts as number[] | undefined) ?? [];
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const applied = db
    .prepare(`SELECT DISTINCT agent_id FROM acks WHERE auto_reason IS NULL AND change_seq IN (${[seq, ...drafts].map(() => "?").join(", ")})`)
    .all(seq, ...drafts) as Array<{ agent_id: string }>;

  const restored = transaction(db, () => {
    db.prepare("UPDATE changes SET status = 'rejected', decided_at = ?, approved_at = NULL, reject_reason = ? WHERE seq = ?").run(now(), "Approved automatically, then undone by the person.", seq);
    for (const d of drafts) db.prepare("UPDATE changes SET approved_at = NULL WHERE seq = ?").run(d);
    const back: string[] = [];
    for (const r of replaced) {
      const done = db.prepare("UPDATE changes SET status = ?, superseded_by = NULL WHERE seq = ? AND superseded_by = ?").run(r.status, r.seq, seq);
      if (done.changes) back.push(`c${r.seq}`);
    }
    return back;
  });
  const cleaned = listRuns(db, 1000)
    .filter((r) => r.changeSeq === seq && !r.cleanedAt)
    .map((r) => ({ run: r.id, ...cleanRun(db, root, r) }));
  logDecision(db, { action: "undone", changeSeq: seq, reason: `You undid ${change.id}${restored.length ? `; ${restored.join(", ")} came back` : ""}${cleaned.length ? `; removed the worktrees of ${cleaned.map((c) => c.run).join(", ")}` : ""}.`, detail: { restored, stoppedRuns } });
  return { change: loadChange(db, seq)!, restored, appliedBy: applied.map((a) => names.get(a.agent_id) ?? a.agent_id), stoppedRuns, cleaned };
}
