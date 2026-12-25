import { adaptersFor, runningProgram } from "../adapters/index.js";
import type { AgentAdapter } from "../adapters/types.js";
import { now, openDatabase, type Db } from "../core/db.js";
import { cleanDeep } from "../core/plaintext.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { askingGitOnce, once } from "../core/git.js";
import { stopHookMessage } from "../core/stophook.js";
import { captureEnabled, recordEdit, recordRequest } from "../core/work.js";
import { deliveryText } from "../core/delivery.js";
import { recordTurn, type TurnEnd } from "../core/memory.js";
import { briefScope } from "../core/briefscope.js";
import { guardEdit, releaseClaims } from "../core/claims.js";

export type HookEventName = "stop" | "prompt" | "edit" | "deliver" | "checkpoint" | "guard";

interface HookOptions {
  event: HookEventName;
  agent: string;
  /** The agent's other program the hook belongs to (`--surface`), if any. */
  surface?: string | undefined;
  worktree: string;
  input: string;
  env: NodeJS.ProcessEnv;
  /** Milliseconds since the program started. Not set in tests, which run many hooks in one process. */
  elapsed?: (() => number) | undefined;
}

function parseInput(raw: string): Record<string, unknown> {
  let input: unknown = {};
  if (raw.trim() !== "") {
    try {
      input = JSON.parse(raw);
    } catch {
      throw new BridgeError("The hook's input is not JSON, so changehop did nothing.", "Run `changehop init` again to rewrite the hook, or tell the person.");
    }
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new BridgeError("The hook's input is not a JSON object, so changehop did nothing.", "Run `changehop init` again to rewrite the hook, or tell the person.");
  }
  return cleanDeep(input) as Record<string, unknown>;
}

/** The input when it can be read, to see which program runs the hook; a bad input is reported later. */
function inputOrEmpty(raw: string): Record<string, unknown> {
  try {
    return parseInput(raw);
  } catch {
    return {};
  }
}

const line = (reply: string | undefined) => (reply ? `${reply}\n` : "");

function withDb<T>(opts: HookOptions, run: (db: Db, root: string, worktree: string) => T): T {
  const location = once("location", () => resolveLocation(opts.worktree, { ...opts.env, CHANGEHOP_WORKTREE: opts.worktree }));
  const db = openDatabase(location.dbPath);
  try {
    return run(db, location.root, location.worktree);
  } finally {
    db.close();
  }
}

/** Note when this hook ran and how, for `changehop doctor`. Never fails the hook. */
function recordRun(opts: HookOptions, agentId: string, outcome: "ok" | "skipped" | "failed", note: string | null, ranIn = ""): void {
  try {
    withDb(opts, (db, _root, worktree) => {
      const ms = opts.elapsed ? Math.round(opts.elapsed()) : null;
      db.prepare(
        `INSERT INTO hook_runs (agent_id, surface, event, worktree, ran_in, last_at, last_outcome, last_note, runs, last_ms, max_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (agent_id, surface, event, worktree, ran_in) DO UPDATE SET last_at = excluded.last_at, last_outcome = excluded.last_outcome, last_note = excluded.last_note, runs = runs + 1,
           last_ms = excluded.last_ms, max_ms = max(coalesce(max_ms, 0), coalesce(excluded.last_ms, 0))`,
      ).run(agentId, opts.surface ?? "", opts.event, worktree, ranIn, now(), outcome, note, ms, ms);
    });
  } catch {
    // No database, or it is busy: the hook's own answer matters more.
  }
}

/**
 * `changehop hook <event>`: run by an agent's hooks. Prints the agent's reply
 * format. A failure is an error (exit 1, stderr), which every agent treats
 * as no answer: it never blocks the person's prompt or the agent.
 */
export async function runHook(opts: HookOptions): Promise<string> {
  return askingGitOnce(() => runHookNow(opts));
}

async function runHookNow(opts: HookOptions): Promise<string> {
  const [adapter] = adaptersFor([opts.agent]) as [AgentAdapter];
  // Some agent programs also run other agents' hook files, for compatibility.
  // A hook in a program it was not written for does nothing: it would answer
  // in the wrong format, as the wrong agent (see AgentAdapter.surfaces).
  const host = runningProgram(opts.env, inputOrEmpty(opts.input));
  if (host && (host.adapter.id !== adapter.id || host.surface?.id !== opts.surface)) {
    const program = host.surface ?? host.adapter;
    recordRun(opts, adapter.id, "skipped", `run by ${program.displayName}, which reads this hook file for compatibility`, `${host.adapter.id}/${host.surface?.id ?? ""}`);
    // Before an edit, some programs block it unless they get their own "go ahead".
    return opts.event === "guard" ? line(program.guard?.reply(null)) : "";
  }
  try {
    const reply = await answerHook(opts, adapter);
    recordRun(opts, adapter.id, "ok", null);
    return reply;
  } catch (e) {
    recordRun(opts, adapter.id, "failed", (e as Error).message.split("\n")[0]!.slice(0, 300));
    // A guard that fails must never stop an edit: it answers "go ahead", and `changehop doctor` shows the failure.
    const formats = opts.surface === undefined ? adapter : adapter.surfaces?.find((x) => x.id === opts.surface);
    if (opts.event === "guard" && formats?.guard) return line(formats.guard.reply(null));
    throw e;
  }
}

async function answerHook(opts: HookOptions, adapter: AgentAdapter): Promise<string> {
  const surface = opts.surface === undefined ? null : adapter.surfaces?.find((s) => s.id === opts.surface);
  if (surface === undefined) throw new BridgeError(`${adapter.displayName} has no program called "${opts.surface}" in changehop.`, "Run `changehop init` again to rewrite the hooks.");
  // The reply formats of the program that runs the hook.
  const formats = surface ?? adapter;
  const input = parseInput(opts.input);
  if (opts.event === "stop" || opts.event === "checkpoint") {
    const stopHook = formats.stopHook;
    if (!stopHook) throw new BridgeError(`${opts.agent} has no stop hook in changehop.`, "Remove the hook from that agent's config.");
    // Every turn is recorded first, even one changehop then says nothing about (Phase 9).
    const turn: TurnEnd = stopHook.turn?.(input, opts.env) ?? { session: null, ended: "finished" };
    withDb(opts, (db, _root, worktree) => {
      releaseClaims(db, adapter.id, worktree, turn.session);
      recordTurn(db, adapter.id, worktree, opts.event === "checkpoint" && turn.ended === "finished" ? { ...turn, ended: "cut" } : turn);
    });
    // A checkpoint only records: it runs when a turn ended early, and its output is ignored.
    if (opts.event === "checkpoint") return "";
    if (stopHook.skip(input)) return "";
    const message = withDb(opts, (db, root, worktree) => stopHookMessage(db, root, worktree, adapter.id, turn.session));
    return message ? stopHook.reply(message) + "\n" : "";
  }
  if (opts.event === "guard") {
    const guard = formats.guard;
    if (!guard) throw new BridgeError(`${opts.agent} has no guard hook in changehop.`, "Run `changehop init` again to rewrite the hooks.");
    // Only the session id and the paths are read: never the text of the edit.
    const paths = guard.paths(input);
    if (!paths.length) throw new BridgeError("The hook's input names no file changehop could find, so it could not check the edit.", "The edit went ahead.");
    return line(guard.reply(withDb(opts, (db, _root, worktree) => guardEdit(db, { agentId: adapter.id, worktree, session: guard.session(input), paths, env: opts.env }))));
  }
  if (opts.event === "deliver") {
    const deliver = formats.deliver;
    if (!deliver) throw new BridgeError(`${opts.agent} has no deliver hook in changehop.`, "Run `changehop delivery off` to remove it.");
    // Only the session id is read from the input: the prompt is never looked at or stored.
    const text = withDb(opts, (db, root, worktree) => deliveryText(db, adapter.id, worktree, deliver.session(input), briefScope(db, root, worktree, adapter.id), deliver.opens?.(input) ?? false));
    const reply = deliver.reply(text, input);
    return reply ? reply + "\n" : "";
  }
  const capture = formats.capture;
  if (!capture) throw new BridgeError(`${opts.agent} has no ${opts.event} hook in changehop.`, "Run `changehop capture off` to remove it.");
  if (opts.event === "prompt") {
    const message = withDb(opts, (db, _root, worktree) => {
      // Hooks left behind after `changehop capture off` record nothing.
      if (!captureEnabled(db)) return null;
      const prompt = capture.prompt(input);
      if (!prompt) return null;
      const q = recordRequest(db, { agentId: adapter.id, worktree, text: prompt.text, source: "hook", conversation: prompt.conversation, onlyIfNew: prompt.onlyIfNew });
      if (!q) return null;
      return (
        `changehop recorded this request as ${q.id}${q.redacted ? " (something that looked like a secret was removed from changehop's copy)" : ""}. ` +
        `When you finish, call the changehop report_work tool: say in plain English what you did, list the files, and give ${q.id} for each change that serves this request (request: null for anything nobody asked for).`
      );
    });
    return capture.promptReply(message) + "\n";
  }
  withDb(opts, (db, _root, worktree) => {
    if (!captureEnabled(db)) return;
    const paths = capture.editPath(input);
    for (const path of new Set(paths === null ? [] : Array.isArray(paths) ? paths : [paths])) recordEdit(db, adapter.id, worktree, path);
  });
  const reply = capture.editReply();
  return reply ? reply + "\n" : "";
}

/** Kept for the stop hook's callers. */
export async function stopHook(opts: Omit<HookOptions, "event">): Promise<string> {
  return runHook({ ...opts, event: "stop" });
}
