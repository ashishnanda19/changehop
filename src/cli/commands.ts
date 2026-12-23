import { inAdapterOrder, inAgentShell } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import {
  acksFor,
  approveChange,
  draftsOf,
  listChanges,
  listPending,
  loadChange,
  netEndpoints,
  parseId,
  rejectChange,
  requirePending,
  STATUSES,
  wouldSupersede,
  type Change,
  type Status,
} from "../core/changes.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { checkExitCode, runCheck } from "../core/contract/check.js";
import { loadLanes, uncommittedByWorktree } from "../core/lanes.js";
import { andList } from "../core/words.js";
import { formatCheck, formatLanes, formatLog, formatPending, formatPendingOne, formatNotPickedUp, formatShow, formatUnpublished, makeStyle, namesFrom, type Style } from "./format.js";
import { findUnpublished, findUnpublishedAll, takeSnapshot } from "../core/unpublished.js";
import { notPickedUp } from "../core/updates.js";

export interface CommandIo {
  out: (text: string) => void;
  /** Resolves when the person stops a long-running command (Ctrl+C). */
  untilStopped?: () => Promise<void>;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** stdin and stdout are both a terminal, so a person can answer. */
  interactive: boolean;
  /** stdin is a terminal; stdout may be a pipe. */
  terminalInput?: boolean;
  ask: (question: string) => Promise<string>;
  color: boolean;
}

export function withDb<T>(io: CommandIo, run: (db: Db) => T): T {
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function idArg(args: string[], command: string): number {
  if (args.length === 0) {
    throw new BridgeError(`\`bridge ${command}\` needs a change id.`, `Run \`bridge pending\` to see the ids, then \`bridge ${command} c3\` (for example).`);
  }
  return parseId(args[0], `bridge ${command}`, "Run `bridge pending` or `bridge log` to see the ids.");
}

function findChange(db: Db, seq: number): Change {
  const change = loadChange(db, seq);
  if (!change) {
    throw new BridgeError(`There is no change c${seq}.`, "Run `bridge log` to see every change.");
  }
  return change;
}

/**
 * Only a person at a terminal may approve or reject. This stops an agent
 * that follows its rules from approving by accident; it is not a security
 * boundary against an agent that tries to get around it (see README).
 */
export function requirePerson(io: CommandIo, command: string, what = `${command} changes`): void {
  const agentShell = inAgentShell(io.env) || Boolean(io.env.BRIDGE_AGENT);
  if (agentShell) {
    throw new BridgeError(
      `\`bridge ${command}\` was run from a coding agent's shell. Only a person can ${what}.`,
      `Run \`bridge ${command}\` yourself, in your own terminal (not through an agent).`,
    );
  }
  if (!io.interactive) {
    throw new BridgeError(
      `\`bridge ${command}\` needs an interactive terminal so that a person confirms it, and this is not one (input or output is redirected).`,
      `Run \`bridge ${command}\` yourself, directly in a terminal window.`,
    );
  }
}

/**
 * May this command show what pending changes say? Only to a person: a
 * shell that is not a coding agent's, with a terminal on its input. Pending
 * changes are for the person who approves them; agents get changes only
 * once approved (README: not a security boundary).
 */
export function personCanSee(io: CommandIo): boolean {
  return !inAgentShell(io.env) && !io.env.BRIDGE_AGENT && Boolean(io.terminalInput ?? io.interactive);
}

const HIDDEN_WHY = "because this looks like a coding agent's shell, or it has no terminal on its input. Pending changes are for the person who approves them";

function pendingContext(db: Db) {
  const pending = listPending(db);
  const replaces = new Map(pending.map((c) => [c.seq, wouldSupersede(db, c)]));
  const drafts = new Map(pending.map((c) => [c.seq, draftsOf(db, c.seq)]));
  const net = new Map(pending.map((c) => [c.seq, netEndpoints(db, c)]));
  return { pending, ctx: { replaces, drafts, net, names: namesFrom(listAgents(db)) } };
}

export function pending(io: CommandIo): void {
  const { root } = resolveLocation(io.cwd, io.env);
  withDb(io, (db) => {
    const s = makeStyle(io.color);
    io.out(formatUnpublished(findUnpublishedAll(db, root), s));
    io.out(formatNotPickedUp(notPickedUp(db), namesFrom(listAgents(db)), s));
    if (!personCanSee(io)) {
      const n = listPending(db).length;
      io.out(
        n === 0
          ? "Nothing is waiting for approval.\n"
          : `${n === 1 ? "1 change is" : `${n} changes are`} waiting for approval. ${n === 1 ? "Its" : "Their"} details are hidden here, ${HIDDEN_WHY}: run \`bridge pending\` yourself, in a terminal.\n`,
      );
      return;
    }
    const { pending: changes, ctx } = pendingContext(db);
    const lanesError = loadLanes(root, inAdapterOrder(listAgents(db).map((a) => a.id))).error;
    io.out(formatPending(changes, { ...ctx, lanesError }, s));
  });
}

/**
 * The person says the backend code as it is now needs no publishing, so
 * bridge compares with it from here on. Only a person at a terminal.
 */
export async function accept(io: CommandIo): Promise<void> {
  requirePerson(io, "accept", "accept unpublished changes");
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    const found = findUnpublished(db, location.root, location.worktree);
    if (found.error) throw new BridgeError(found.error, "Fix the problem above, then run `bridge accept` again.");
    if (!found.items.length) {
      io.out(`Nothing to accept: the backend code in ${location.worktree} (branch ${found.branch}) matches what was published.\n`);
      return;
    }
    io.out(formatUnpublished([found], s) + "\n");
    const n = found.items.length;
    const answer = await io.ask(`Accept ${n === 1 ? "this difference" : `these ${n} differences`} as they are, so bridge stops warning about ${n === 1 ? "it" : "them"}? Nothing is sent to any agent. [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out("Nothing accepted. bridge will keep warning about these until they are published or accepted.\n");
      return;
    }
    if (!takeSnapshot(db, location.worktree, "accept")) throw new BridgeError("bridge could not read the backend code to record it.", "Run `bridge check` to see what it cannot read, then try again.");
    io.out(`${s.green("Accepted")} ${n === 1 ? "1 difference" : `${n} differences`} in ${location.worktree} (branch ${found.branch}). From now on bridge compares with the code as it is now.\n`);
  } finally {
    db.close();
  }
}

export function lanes(io: CommandIo): void {
  const { root } = resolveLocation(io.cwd, io.env);
  withDb(io, (db) => {
    const agents = listAgents(db);
    const names = namesFrom(agents);
    const loaded = loadLanes(root, inAdapterOrder(agents.map((a) => a.id)));
    const edits = loaded.config ? uncommittedByWorktree(db, root, loaded.config, names) : [];
    io.out(formatLanes({ loaded, edits, names, agentIds: inAdapterOrder(agents.map((a) => a.id)) }, makeStyle(io.color)));
  });
}

export function show(io: CommandIo, args: string[]): void {
  withDb(io, (db) => {
    const change = findChange(db, idArg(args, "show"));
    if (change.status === "pending" && !personCanSee(io)) {
      throw new BridgeError(`${change.id} is waiting for approval, and its details are hidden here, ${HIDDEN_WHY}.`, `Run \`bridge show ${change.id}\` yourself, in a terminal. Approved changes can be shown anywhere.`);
    }
    const ctx = {
      names: namesFrom(listAgents(db)),
      acks: acksFor(db, change.seq),
      receivers: inAdapterOrder(listAgents(db).map((a) => a.id)).filter((id) => id !== change.fromAgent),
      drafts: draftsOf(db, change.seq),
      net: change.status === "pending" ? netEndpoints(db, change) : null,
    };
    io.out(formatShow(change, ctx, makeStyle(io.color)));
  });
}

function otherAgents(db: Db, change: Change, s: Style): string {
  const names = namesFrom(listAgents(db));
  const others = listAgents(db).filter((a) => a.id !== change.fromAgent);
  return others.length ? andList(others.map((a) => s.bold(names(a.id)))) : "other agents";
}

export async function approve(io: CommandIo, args: string[]): Promise<void> {
  requirePerson(io, "approve");
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    const seq = idArg(args, "approve");
    const change = requirePending(db, seq, "approved");
    const { ctx } = pendingContext(db);
    io.out(formatPendingOne(change, ctx, s) + "\n\n");
    const answer = await io.ask(`Approve ${change.id} and send it to ${otherAgents(db, change, s)}? [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out(`Not approved. ${change.id} is still pending.\n`);
      return;
    }
    const replaced = approveChange(db, seq);
    const others = otherAgents(db, change, s);
    const several = listAgents(db).filter((a) => a.id !== change.fromAgent).length > 1;
    io.out(`${s.green("Approved")} ${change.id}. ${others} will get it the next time ${several ? "they call" : "it calls"} get_updates${several ? ", and bridge tracks each of them separately" : ""}.\n`);
    const drafts = ctx.drafts.get(seq) ?? [];
    if (drafts.length) io.out(`It includes ${drafts.map((d) => d.id).join(", ")}, which go out with it as one update.\n`);
    if (replaced.length) io.out(`It replaces ${replaced.join(", ")}. An agent that has not applied ${replaced.length === 1 ? "that" : "those"} yet gets ${replaced.length === 1 ? "it" : "them"} merged with ${change.id} into one update.\n`);
  } finally {
    db.close();
  }
}

export function reject(io: CommandIo, args: string[]): void {
  requirePerson(io, "reject");
  withDb(io, (db) => {
    const seq = idArg(args, "reject");
    const note = args.slice(1).join(" ").trim() || null;
    const change = rejectChange(db, seq, note);
    const s = makeStyle(io.color);
    const publisher = namesFrom(listAgents(db))(change.fromAgent);
    io.out(
      `${s.red("Rejected")} ${change.id}. ${otherAgents(db, change, s)} will never see it.\n` +
        `${publisher} will see the rejection${note ? " and your note" : ""} the next time it calls get_updates.\n`,
    );
    if (!note) io.out(s.dim(`Tip: add a note next time so ${publisher} knows what to fix: bridge reject ${change.id} "use camelCase"\n`));
  });
}

export interface LogOptions {
  status?: string | undefined;
  agent?: string | undefined;
  limit?: string | undefined;
}

export function log(io: CommandIo, options: LogOptions): void {
  withDb(io, (db) => {
    if (options.status && !(STATUSES as readonly string[]).includes(options.status)) {
      throw new BridgeError(`Unknown status "${options.status}".`, `Use one of: ${STATUSES.join(", ")}.`);
    }
    const agents = listAgents(db);
    if (options.agent && !agents.some((a) => a.id === options.agent)) {
      throw new BridgeError(`Unknown agent "${options.agent}".`, `Use one of: ${agents.map((a) => a.id).join(", ")}.`);
    }
    let limit: number | undefined;
    if (options.limit !== undefined) {
      limit = Number(options.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new BridgeError(`--limit must be a whole number above 0 (got "${options.limit}").`, "Try `bridge log --limit 20`.");
      }
    }
    const changes = listChanges(db, { status: options.status as Status | undefined, agent: options.agent, limit });
    const s = makeStyle(io.color);
    io.out(formatUnpublished(findUnpublishedAll(db, resolveLocation(io.cwd, io.env).root), s));
    io.out(formatNotPickedUp(notPickedUp(db), namesFrom(agents), s));
    io.out(formatLog(changes, namesFrom(agents), s, !personCanSee(io)));
  });
}

export interface DashboardOptions {
  port?: string | undefined;
}

/**
 * Serve the dashboard on 127.0.0.1 until stopped. Only a person may start
 * it: it prints a one-time link, and whoever opens it can approve.
 */
export async function dashboard(io: CommandIo, options: DashboardOptions): Promise<void> {
  requirePerson(io, "dashboard", "open the dashboard, because it can approve changes");
  let port = 0;
  if (options.port !== undefined) {
    port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new BridgeError(`--port must be a number from 1 to 65535 (got "${options.port}").`, "Leave --port out to pick a free port.");
    }
  }
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  const { startDashboard } = await import("../dashboard/server.js");
  let running;
  try {
    running = await startDashboard({ db, root: location.root, worktree: location.worktree, port });
  } catch (e) {
    db.close();
    throw e;
  }
  const s = makeStyle(io.color);
  io.out(
    `${s.bold("bridge dashboard")} is running for ${location.root}, on this computer only.\n\n` +
      `Open this link in your browser. It works once, in one browser, and then that browser is signed in:\n\n` +
      `  ${running.url}\n\n` +
      s.dim("Do not paste the link into an agent: whoever opens it can approve changes.\nPress Ctrl+C to stop.\n"),
  );
  try {
    await (io.untilStopped ?? untilSignal)();
  } finally {
    await running.close();
    db.close();
    io.out("Dashboard stopped.\n");
  }
}

function untilSignal(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}

export interface CheckCommandOptions {
  frontend?: string | undefined;
  backend?: string | undefined;
}

/** Compare the frontend's API calls with the backend. Returns the exit code: 0 verified and clean, 1 problems, 2 could not verify. */
export function check(io: CommandIo, options: CheckCommandOptions): number {
  const location = resolveLocation(io.cwd, io.env);
  return withDb(io, (db) => {
    const s = makeStyle(io.color);
    const unpublished = findUnpublished(db, location.root, location.worktree);
    io.out(formatUnpublished([unpublished], s));
    const report = runCheck(db, location.worktree, options);
    io.out(formatCheck(report, s));
    const changed = unpublished.items.some((i) => i.kind !== "unknown");
    const unsure = unpublished.error !== null || unpublished.items.some((i) => i.kind === "unknown");
    const code = Math.max(checkExitCode(report), changed ? 1 : unsure ? 2 : 0) as 0 | 1 | 2;
    const why = code === 1 ? (report.problems.length ? "problems" : "backend changes that were not published") : code === 2 ? "something could not be verified" : "everything verified, no problems";
    io.out(s.dim(`Exit code: ${code} (${why}).`) + "\n");
    return code;
  });
}
