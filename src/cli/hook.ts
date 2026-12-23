import { adaptersFor } from "../adapters/index.js";
import type { AgentAdapter } from "../adapters/types.js";
import { openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { stopHookMessage } from "../core/stophook.js";
import { captureEnabled, recordEdit, recordRequest } from "../core/work.js";
import { deliveryText } from "../core/delivery.js";

export type HookEventName = "stop" | "prompt" | "edit" | "deliver";

interface HookOptions {
  event: HookEventName;
  agent: string;
  worktree: string;
  input: string;
  env: NodeJS.ProcessEnv;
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
  return input as Record<string, unknown>;
}

function withDb<T>(opts: HookOptions, run: (db: Db, root: string, worktree: string) => T): T {
  const location = resolveLocation(opts.worktree, { ...opts.env, CHANGEHOP_WORKTREE: opts.worktree });
  const db = openDatabase(location.dbPath);
  try {
    return run(db, location.root, location.worktree);
  } finally {
    db.close();
  }
}

/**
 * `changehop hook <event>`: run by an agent's hooks. Prints the agent's reply
 * format. A failure is an error (exit 1, stderr), which every agent treats
 * as no answer: it never blocks the person's prompt or the agent.
 */
export async function runHook(opts: HookOptions): Promise<string> {
  const [adapter] = adaptersFor([opts.agent]) as [AgentAdapter];
  const input = parseInput(opts.input);
  if (opts.event === "stop") {
    if (!adapter.stopHook) throw new BridgeError(`${opts.agent} has no stop hook in changehop.`, "Remove the hook from that agent's config.");
    if (adapter.stopHook.skip(input)) return "";
    const message = withDb(opts, (db, root, worktree) => stopHookMessage(db, root, worktree, adapter.id));
    return message ? adapter.stopHook.reply(message) + "\n" : "";
  }
  if (opts.event === "deliver") {
    const deliver = adapter.deliver;
    if (!deliver) throw new BridgeError(`${opts.agent} has no deliver hook in changehop.`, "Run `changehop delivery off` to remove it.");
    // Only the session id is read from the input: the prompt is never looked at or stored.
    const text = withDb(opts, (db, _root, worktree) => deliveryText(db, adapter.id, worktree, deliver.session(input)));
    const reply = deliver.reply(text, input);
    return reply ? reply + "\n" : "";
  }
  const capture = adapter.capture;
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
