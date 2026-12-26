import { lastNotification, notifyCommand, notifyEnabled, sendNotification, setNotify } from "../core/notify.js";
import { affected, chosenTargets, isSentTo, sendTo, storedTargets, type Target } from "../core/affects.js";
import { contradictions } from "../core/contradictions.js";
import { routeTo, whyItWaits } from "../core/handover.js";
import { agentIdFor, inAdapterOrder, inAgentShell, typedNameOf } from "../adapters/index.js";
import { listAgents } from "../core/agents.js";
import {
  acksFor,
  approveChange,
  contradicted,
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
import { coverageOf, verifyNoteFor } from "../core/projectcmds.js";
import { unreadCodeFiles } from "../core/languages.js";
import { loadLanes, uncommittedByWorktree } from "../core/lanes.js";
import { andList } from "../core/words.js";
import { formatCheck, formatLanes, formatLog, formatPending, formatPendingOne, formatNotPickedUp, formatShow, formatUnpublished, formatUntrusted, localTime, targetText, makeStyle, namesFrom, unreadLine, type Style } from "./format.js";
import { findUnpublished, findUnpublishedAll, takeSnapshot } from "../core/unpublished.js";
import { notPickedUp } from "../core/updates.js";
import { approvalKey, approvedCount, MIN_PASSPHRASE, removePassphrase, setPassphrase, signChange, unlock, untrustedApprovals, type Untrusted } from "../core/approval.js";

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
  /** Like `ask`, without echoing what is typed. */
  askSecret?: (question: string) => Promise<string>;
  color: boolean;
}

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function askSecret(io: CommandIo, question: string): Promise<string> {
  return (io.askSecret ?? io.ask)(question);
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
    throw new BridgeError(`\`changehop ${command}\` needs a change id.`, `Run \`changehop pending\` to see the ids, then \`changehop ${command} c3\` (for example).`);
  }
  return parseId(args[0], `changehop ${command}`, "Run `changehop pending` or `changehop log` to see the ids.");
}

function findChange(db: Db, seq: number): Change {
  const change = loadChange(db, seq);
  if (!change) {
    throw new BridgeError(`There is no change c${seq}.`, "Run `changehop log` to see every change.");
  }
  return change;
}

/**
 * Only a person at a terminal may approve or reject. This stops an agent
 * that follows its rules from approving by accident; it is not a security
 * boundary against an agent that tries to get around it (see docs/REFERENCE.md).
 */
export function requirePerson(io: CommandIo, command: string, what = `${command} changes`): void {
  const agentShell = inAgentShell(io.env) || Boolean(io.env.CHANGEHOP_AGENT);
  if (agentShell) {
    throw new BridgeError(
      `\`changehop ${command}\` was run from a coding agent's shell. Only a person can ${what}.`,
      `Run \`changehop ${command}\` yourself, in your own terminal (not through an agent).`,
    );
  }
  if (!io.interactive) {
    throw new BridgeError(
      `\`changehop ${command}\` needs an interactive terminal so that a person confirms it, and this is not one (input or output is redirected).`,
      `Run \`changehop ${command}\` yourself, directly in a terminal window.`,
    );
  }
}

/**
 * May this command show what pending changes say? Only to a person: a
 * shell that is not a coding agent's, with a terminal on its input. Pending
 * changes are for the person who approves them; agents get changes only
 * once approved (docs/REFERENCE.md: not a security boundary).
 */
export function personCanSee(io: CommandIo): boolean {
  return !inAgentShell(io.env) && !io.env.CHANGEHOP_AGENT && Boolean(io.terminalInput ?? io.interactive);
}

const HIDDEN_WHY = "because this looks like a coding agent's shell, or it has no terminal on its input. Pending changes are for the person who approves them";

function pendingContext(db: Db, root: string) {
  const pending = listPending(db);
  const replaces = new Map(pending.map((c) => [c.seq, wouldSupersede(db, c)]));
  const drafts = new Map(pending.map((c) => [c.seq, draftsOf(db, c.seq)]));
  const net = new Map(pending.map((c) => [c.seq, netEndpoints(db, c)]));
  const verified = new Map(pending.map((c) => [c.seq, verifyNoteFor(db, root, [...draftsOf(db, c.seq), c].flatMap((m) => m.files), c.gitSnapshot)]));
  const against = new Map(pending.map((c) => [c.seq, contradictions(db, c)]));
  const waits = new Map(pending.map((c) => [c.seq, whyItWaits(db, c, against.get(c.seq)!)]));
  const targets = new Map(pending.map((c) => [c.seq, affected(db, root, c)]));
  return { pending, ctx: { replaces, drafts, net, names: namesFrom(listAgents(db)), verified, against, waits, targets } };
}

export function pending(io: CommandIo): void {
  const { root } = resolveLocation(io.cwd, io.env);
  withDb(io, (db) => {
    const s = makeStyle(io.color);
    io.out(formatUnpublished(findUnpublishedAll(db, root), s));
    io.out(formatNotPickedUp(notPickedUp(db), namesFrom(listAgents(db)), s));
    io.out(formatUntrusted(untrustedApprovals(db), s));
    const last = lastNotification(db);
    if (last && !last.ok && notifyEnabled(db)) {
      io.out(`${s.yellow(s.bold("The last desktop notification failed"))} (${localTime(last.at)}: ${last.error}). Run \`changehop notify test\` to try again.\n\n`);
    }
    if (!personCanSee(io)) {
      const n = listPending(db).length;
      io.out(
        n === 0
          ? "Nothing is waiting for approval.\n"
          : `${n === 1 ? "1 change is" : `${n} changes are`} waiting for approval. ${n === 1 ? "Its" : "Their"} details are hidden here, ${HIDDEN_WHY}: run \`changehop pending\` yourself, in a terminal.\n`,
      );
      return;
    }
    const { pending: changes, ctx } = pendingContext(db, root);
    const lanesError = loadLanes(root, inAdapterOrder(listAgents(db).map((a) => a.id))).error;
    io.out(formatPending(changes, { ...ctx, lanesError }, s));
  });
}

/**
 * The person says the backend code as it is now needs no publishing, so
 * changehop compares with it from here on. Only a person at a terminal.
 */
export async function accept(io: CommandIo): Promise<void> {
  requirePerson(io, "accept", "accept unpublished changes");
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    const found = findUnpublished(db, location.root, location.worktree);
    if (found.error) throw new BridgeError(found.error, "Fix the problem above, then run `changehop accept` again.");
    if (!found.items.length) {
      io.out(`Nothing to accept: the backend code in ${location.worktree} (branch ${found.branch}) matches what was published.\n`);
      return;
    }
    io.out(formatUnpublished([found], s) + "\n");
    const n = found.items.length;
    const answer = await io.ask(`Accept ${n === 1 ? "this difference" : `these ${n} differences`} as they are, so changehop stops warning about ${n === 1 ? "it" : "them"}? Nothing is sent to any agent. [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out("Nothing accepted. changehop will keep warning about these until they are published or accepted.\n");
      return;
    }
    const snap = takeSnapshot(db, location.worktree, "accept");
    if (snap !== true) throw new BridgeError(`changehop could not read the backend code to record it (${snap}). Nothing was accepted.`, "Run `changehop check` to see what it cannot read, then try again.");
    io.out(`${s.green("Accepted")} ${n === 1 ? "1 difference" : `${n} differences`} in ${location.worktree} (branch ${found.branch}). From now on changehop compares with the code as it is now.\n`);
  } finally {
    db.close();
  }
}

/** `changehop notify [on | off | test]`: desktop notifications when a change is waiting. */
export function notify(io: CommandIo, args: string[]): void {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && !["on", "off", "test"].includes(action))) {
    throw new BridgeError(`Unknown \`changehop notify\` arguments: ${args.join(" ")}.`, "Use `changehop notify`, `changehop notify on`, `changehop notify off` or `changehop notify test`.");
  }
  if (action !== undefined) requirePerson(io, `notify ${action}`, action === "test" ? "send a test notification" : "change desktop notifications");
  withDb(io, (db) => {
    if (action === "on" || action === "off") setNotify(db, action === "on");
    if (action === "test") {
      const r = sendNotification(db, "changehop: test", "This is how changehop tells you a change is waiting.", io.env);
      io.out(
        r.handed
          ? "changehop handed a test notification to the changehop app. If you do not see it, allow notifications for changehop in System Settings > Notifications.\n"
          : r.ok
          ? "changehop sent a test notification. If you do not see it, allow notifications for your terminal (macOS: System Settings > Notifications > Script Editor).\n"
          : `The test notification failed: ${r.error}.\n`,
      );
      return;
    }
    const cmd = notifyCommand(io.env);
    const on = notifyEnabled(db);
    const last = lastNotification(db);
    io.out(
      [
        on
          ? `Desktop notifications are on: changehop shows one when a change is waiting for your approval${cmd ? `, through ${cmd.how}` : ""}.`
          : "Desktop notifications are off. Turn them on with `changehop notify on`.",
        ...(on && !cmd ? [`changehop has no desktop notifier for ${process.platform} yet, so none are shown. Set CHANGEHOP_NOTIFY_COMMAND to a program that takes a title and a message.`] : []),
        ...(last ? [`Last one: ${localTime(last.at)}, ${last.handed ? "handed to the changehop app, which has not said yet whether it showed it" : last.ok ? "the notifier said it was shown" : `failed (${last.error})`}.`] : []),
        "",
      ].join("\n"),
    );
  });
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
      throw new BridgeError(`${change.id} is waiting for approval, and its details are hidden here, ${HIDDEN_WHY}.`, `Run \`changehop show ${change.id}\` yourself, in a terminal. Approved changes can be shown anywhere.`);
    }
    const s = makeStyle(io.color);
    io.out(formatUntrusted(untrustedApprovals(db).filter((u) => u.seq === change.seq), s));
    io.out(formatShow(change, showContext(db, change, resolveLocation(io.cwd, io.env).root), s));
  });
}

function showContext(db: Db, change: Change, root: string) {
  const pending = change.status === "pending";
  const against = pending ? contradictions(db, change) : [];
  return {
    targets: pending ? affected(db, root, change) : storedTargets(db, change.seq),
    against,
    waits: pending ? whyItWaits(db, change, against) : null,
    names: namesFrom(listAgents(db)),
    acks: acksFor(db, change.seq),
    receivers: inAdapterOrder(listAgents(db).map((a) => a.id)).filter((id) => id !== change.fromAgent),
    drafts: draftsOf(db, change.seq),
    net: change.status === "pending" ? netEndpoints(db, change) : null,
  };
}

function otherAgents(db: Db, change: Change, s: Style): string {
  const names = namesFrom(listAgents(db));
  const others = listAgents(db).filter((a) => a.id !== change.fromAgent);
  return others.length ? andList(others.map((a) => s.bold(names(a.id)))) : "other agents";
}

/** Agent names typed by the person ("a,b"), as ids of registered agents other than the publisher. */
function agentArgs(db: Db, change: Change, typed: string, command: string): string[] {
  const agents = listAgents(db);
  return typed.split(",").map((x) => x.trim()).filter(Boolean).map((name) => {
    const agent = agents.find((a) => a.id === agentIdFor(name));
    if (!agent) throw new BridgeError(`There is no agent "${name}" in this project.`, `Use one of: ${agents.filter((a) => a.id !== change.fromAgent).map((a) => typedNameOf(a.id)).join(", ")}.`);
    if (agent.id === change.fromAgent) throw new BridgeError(`${change.id} is ${agent.displayName}'s own change, so there is nothing to send it.`, `Name another agent: \`${command}\`.`);
    return agent.id;
  });
}

export interface ApproveFlags {
  /** "c1" or "c1,c3": the contradicting changes this one is chosen over. */
  over?: string | undefined;
  /** "all" or agent names: who gets it, instead of changehop's own answer. */
  to?: string | undefined;
}

export async function approve(io: CommandIo, args: string[], flags: ApproveFlags = {}): Promise<void> {
  requirePerson(io, "approve");
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    const seq = idArg(args, "approve");
    const unsigned = untrustedApprovals(db).find((u) => u.seq === seq);
    if (unsigned) {
      // Marked approved without the passphrase: the person can confirm it now.
      const change = findChange(db, seq);
      io.out(formatShow(change, showContext(db, change, location.root), s) + "\n\n");
      io.out(`${change.id} is marked approved, but ${unsigned.reason}, so no agent gets it.\n`);
      if (!yes(await io.ask(`Approve ${change.id} as it is now and send it to ${otherAgents(db, change, s)}? [y/N] `))) {
        io.out(`Not approved. No agent gets ${change.id}.\n`);
        return;
      }
      signChange(db, seq, unlock(db, await askSecret(io, "Approval passphrase: ")));
      io.out(`${s.green("Approved")} ${change.id}. Agents that have not had it get it the next time they call get_updates.\n`);
      return;
    }
    const change = requirePending(db, seq, "approved");
    const { ctx } = pendingContext(db, location.root);
    const against = ctx.against.get(seq) ?? [];
    const rivals = contradicted(against);
    const over = (flags.over ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((id) => parseId(id, "changehop approve --over", "Give the ids it contradicts, for example --over c1."));
    const extra = over.find((o) => !rivals.some((x) => x.seq === o));
    if (extra !== undefined) throw new BridgeError(`${change.id} does not contradict c${extra}, so there is nothing to choose between.`, rivals.length ? `It contradicts ${andList(rivals.map((x) => x.id))}.` : `Run \`changehop approve ${change.id}\` without --over.`);
    let targets: Target[] = ctx.targets.get(seq) ?? [];
    if (flags.to !== undefined) targets = chosenTargets(targets, flags.to.trim() === "all" ? "all" : agentArgs(db, change, flags.to, `changehop approve ${change.id} --to all`));
    ctx.targets.set(seq, targets);
    io.out(formatPendingOne(change, ctx, s) + "\n\n");

    const sent = targets.filter((t) => t.sent);
    const to = andList(sent.map((t) => s.bold(ctx.names(t.agentId))));
    const waiting = rivals.filter((x) => x.status === "pending").map((x) => x.id);
    const inForce = rivals.filter((x) => x.status !== "pending").map((x) => x.id);
    const question = rivals.length
      ? `Use ${change.id}${waiting.length ? ` and refuse ${andList(waiting)}` : ""}${inForce.length ? `${waiting.length ? "," : ""} instead of ${andList(inForce)}, which you approved before` : ""}?${to ? ` It goes to ${to}.` : ""} [y/N] `
      : to
        ? `Approve ${change.id} and send it to ${to}? [y/N] `
        : `Approve ${change.id}? No agent gets it now. [y/N] `;
    if (!yes(await io.ask(question))) {
      io.out(`Not approved. ${change.id} is still pending${waiting.length ? `, and so ${waiting.length === 1 ? "is" : "are"} ${andList(waiting)}` : ""}.\n`);
      return;
    }
    const signer = approvalKey(db) ? unlock(db, await askSecret(io, "Approval passphrase: ")) : undefined;
    // Exactly the contradictions shown: one that arrived meanwhile is refused, not decided by this answer.
    const replaced = approveChange(db, seq, signer, { over: rivals.map((x) => x.seq), targets });
    io.out(`${s.green("Approved")} ${change.id}.${to ? ` ${to} will get it${sent.length > 1 ? "; changehop tracks each of them separately" : ""}.` : ""}\n`);
    for (const t of sent) io.out(`  ${ctx.names(t.agentId)}: ${routeTo(db, t.agentId, io.env, { id: change.id }).text}\n`);
    const not = targets.filter((t) => !t.sent);
    if (not.length) io.out(`Not sent to ${targetText(not, ctx.names)}. To send it anyway: changehop send ${change.id} ${not[0]!.agentId}\n`);
    if (waiting.length) io.out(`${s.red("Refused")} ${andList(waiting)}: ${andList([...new Set(rivals.filter((x) => x.status === "pending").map((x) => ctx.names(x.fromAgent)))])} will see that you chose ${change.id}.\n`);
    if (inForce.length) io.out(`What ${andList(inForce)} said about ${andList([...new Set(against.map((x) => x.what))])} is no longer sent to anyone.\n`);
    const drafts = ctx.drafts.get(seq) ?? [];
    if (drafts.length) io.out(`It includes ${drafts.map((d) => d.id).join(", ")}, which go out with it as one update.\n`);
    if (replaced.length) io.out(`It replaces ${replaced.join(", ")}. An agent that has not applied ${replaced.length === 1 ? "that" : "those"} yet gets ${replaced.length === 1 ? "it" : "them"} merged with ${change.id} into one update.\n`);
  } finally {
    db.close();
  }
}

/** `changehop send <change> <agent>`: give an approved change to an agent it was not sent to. */
export async function send(io: CommandIo, args: string[]): Promise<void> {
  requirePerson(io, "send", "send a change to an agent");
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    if (args.length !== 2) throw new BridgeError("`changehop send` needs a change id and an agent.", `For example: changehop send c3 ${listAgents(db)[0]?.id ?? "<agent>"}`);
    const change = findChange(db, idArg(args, "send"));
    const [agentId] = agentArgs(db, change, args[1]!, `changehop send ${change.id} <agent>`) as [string];
    if (change.status === "superseded" && change.supersededBy) throw new BridgeError(`${change.id} was replaced by c${change.supersededBy}.`, `Send that one: \`changehop send c${change.supersededBy} ${agentId}\`.`);
    if (change.status !== "approved") throw new BridgeError(`${change.id} is ${change.status}, and changehop sends only what you approved.`, change.status === "pending" ? `Approve it for that agent too: \`changehop approve ${change.id} --to all\`.` : "Run `changehop log` to see the changes.");
    const name = namesFrom(listAgents(db))(agentId);
    if (isSentTo(db, change.seq, agentId)) {
      io.out(`${name} already gets ${change.id}. Run \`changehop show ${change.id}\` to see whether it applied it.\n`);
      return;
    }
    io.out(formatShow(change, showContext(db, change, location.root), s) + "\n");
    if (!yes(await io.ask(`Send ${change.id} to ${s.bold(name)}? [y/N] `))) {
      io.out("Nothing was sent.\n");
      return;
    }
    sendTo(db, change, agentId);
    io.out(`${s.green("Sent")} ${change.id} to ${name}: ${routeTo(db, agentId, io.env, { id: change.id }).text}\n`);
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
    if (!note) io.out(s.dim(`Tip: add a note next time so ${publisher} knows what to fix: changehop reject ${change.id} "use camelCase"\n`));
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
    const typed = options.agent;
    if (typed) options = { ...options, agent: agentIdFor(typed) };
    if (typed && !agents.some((a) => a.id === options.agent)) {
      throw new BridgeError(`Unknown agent "${typed}".`, `Use one of: ${agents.map((a) => typedNameOf(a.id)).join(", ")}.`);
    }
    let limit: number | undefined;
    if (options.limit !== undefined) {
      limit = Number(options.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new BridgeError(`--limit must be a whole number above 0 (got "${options.limit}").`, "Try `changehop log --limit 20`.");
      }
    }
    const changes = listChanges(db, { status: options.status as Status | undefined, agent: options.agent, limit });
    const s = makeStyle(io.color);
    io.out(formatUnpublished(findUnpublishedAll(db, resolveLocation(io.cwd, io.env).root), s));
    io.out(formatNotPickedUp(notPickedUp(db), namesFrom(agents), s));
    io.out(formatUntrusted(untrustedApprovals(db), s));
    io.out(formatLog(changes, namesFrom(agents), s, !personCanSee(io), Boolean(options.status || options.agent || options.limit)));
  });
}

export interface DashboardOptions {
  port?: string | undefined;
}

/** --port, or 0 for a free one. */
function portOf(options: DashboardOptions): number {
  if (options.port === undefined) return 0;
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BridgeError(`--port must be a number from 1 to 65535 (got "${options.port}").`, "Leave --port out to pick a free port.");
  }
  return port;
}

/**
 * Serve the dashboard on 127.0.0.1 until stopped. Only a person may start
 * it: it prints a one-time link, and whoever opens it can approve.
 */
export async function dashboard(io: CommandIo, options: DashboardOptions): Promise<void> {
  requirePerson(io, "dashboard", "open the dashboard, because it can approve changes");
  const port = portOf(options);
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
    `${s.bold("changehop dashboard")} is running for ${location.root}, on this computer only.\n\n` +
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
    const lanes = loadLanes(location.root, inAdapterOrder(listAgents(db).map((a) => a.id))).config;
    const report = runCheck(db, location.worktree, { ...options, lanes });
    io.out(formatCheck(report, s));
    const unread = coverageOf(db, unreadCodeFiles(location.worktree).filter((f) => !report.backendFiles.includes(f)));
    if (unread) io.out(unreadLine(unread) + "\n");
    const changed = unpublished.items.some((i) => i.kind !== "unknown");
    const unsure = unpublished.error !== null || unpublished.items.some((i) => i.kind === "unknown") || (unread?.uncoveredFolders.length ?? 0) > 0;
    const code = Math.max(checkExitCode(report), changed ? 1 : unsure ? 2 : 0) as 0 | 1 | 2;
    const why = code === 1 ? (report.problems.length ? "problems" : "backend changes that were not published") : code === 2 ? "something could not be verified" : "everything verified, no problems";
    io.out(s.dim(`Exit code: ${code} (${why}).`) + "\n");
    return code;
  });
}

/**
 * `changehop passphrase`: whether one is set. `set`: set or change it. `off`:
 * turn it off. Setting and turning off need a person, and changing or
 * turning it off needs the current passphrase.
 */
export async function passphrase(io: CommandIo, args: string[]): Promise<void> {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && action !== "set" && action !== "off")) {
    throw new BridgeError(`Unknown \`changehop passphrase\` arguments: ${args.join(" ")}.`, "Use `changehop passphrase`, `changehop passphrase set` or `changehop passphrase off`.");
  }
  const location = resolveLocation(io.cwd, io.env);
  const s = makeStyle(io.color);
  const db = openDatabase(location.dbPath);
  try {
    const key = approvalKey(db);
    if (action === undefined) {
      io.out(
        key
          ? `An approval passphrase is set (since ${key.createdAt}). A change reaches other agents only if it was approved with it.\n` + formatUntrusted(untrustedApprovals(db), s)
          : "No approval passphrase is set. Anyone who can write to changehop's database can mark a change approved. Set one with `changehop passphrase set`.\n",
      );
      return;
    }
    requirePerson(io, `passphrase ${action}`, action === "set" ? "set the approval passphrase" : "turn the approval passphrase off");
    if (action === "off") {
      if (!key) {
        io.out("No approval passphrase is set, so there is nothing to turn off.\n");
        return;
      }
      const current = await askSecret(io, "Current approval passphrase: ");
      unlock(db, current);
      const bad = untrustedApprovals(db);
      if (!yes(await io.ask(`Turn the approval passphrase off? Approvals then count without it.${bad.length ? ` ${idsText(bad)} ${bad.length === 1 ? "goes" : "go"} back to pending first, for you to review.` : ""} [y/N] `))) {
        io.out("Nothing changed. The approval passphrase is still set.\n");
        return;
      }
      const back = removePassphrase(db, current);
      io.out(`Approval passphrase turned off.${back.length ? ` ${back.join(", ")} ${back.length === 1 ? "is" : "are"} pending again: run \`changehop pending\`.` : ""}\n`);
      return;
    }
    const current = key ? await askSecret(io, "Current approval passphrase: ") : null;
    if (current !== null) unlock(db, current);
    const next = await askSecret(io, `New approval passphrase (at least ${MIN_PASSPHRASE} characters, not saved anywhere): `);
    if (next.length < MIN_PASSPHRASE) {
      throw new BridgeError(`The passphrase must be at least ${MIN_PASSPHRASE} characters long. Nothing changed.`, "Choose a longer one, such as a few unrelated words.");
    }
    if ((await askSecret(io, "The same passphrase again: ")) !== next) {
      throw new BridgeError("The two passphrases are different. Nothing changed.", "Run `changehop passphrase set` again.");
    }
    const bad = untrustedApprovals(db);
    const good = approvedCount(db) - bad.length;
    if (good > 0 || bad.length > 0) {
      const lines = [];
      if (good > 0) lines.push(`${good === 1 ? "1 change is" : `${good} changes are`} already approved. changehop signs ${good === 1 ? "it" : "them"} with the new passphrase, so ${good === 1 ? "it keeps" : "they keep"} reaching agents.`);
      if (bad.length > 0) lines.push(`${idsText(bad)} ${bad.length === 1 ? "is" : "are"} marked approved without a valid approval; ${bad.length === 1 ? "it stays" : "they stay"} unsigned and reach no agent.`);
      if (!yes(await io.ask(`${lines.join(" ")} Go on? [y/N] `))) {
        io.out("Nothing changed.\n");
        return;
      }
    }
    const result = setPassphrase(db, next, current);
    io.out(
      `${s.green("Approval passphrase set.")} From now on a change reaches other agents only if you approve it with this passphrase` +
        `${result.signed ? `; ${result.signed === 1 ? "1 change" : `${result.signed} changes`} already approved ${result.signed === 1 ? "was" : "were"} signed with it` : ""}.\n` +
        "changehop stores no copy of it. If you forget it, `changehop passphrase off` cannot help: see docs/REFERENCE.md, \"Approval passphrase\".\n",
    );
  } finally {
    db.close();
  }
}

function idsText(list: Untrusted[]): string {
  return list.map((u) => u.id).join(", ");
}
