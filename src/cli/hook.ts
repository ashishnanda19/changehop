import { adaptersFor } from "../adapters/index.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { stopHookMessage } from "../core/stophook.js";

/**
 * `bridge hook stop`: run by an agent's stop hook. Prints the agent's reply
 * format when it should go on and publish, nothing otherwise. A failure is
 * an error (exit 1, stderr), which every agent treats as no answer.
 */
export async function stopHook(opts: { agent: string; worktree: string; input: string; env: NodeJS.ProcessEnv }): Promise<string> {
  const [adapter] = adaptersFor([opts.agent]);
  if (!adapter?.stopHook) throw new BridgeError(`${opts.agent} has no stop hook in bridge.`, "Remove the hook from that agent's config.");
  let input: unknown = {};
  if (opts.input.trim() !== "") {
    try {
      input = JSON.parse(opts.input);
    } catch {
      throw new BridgeError("The stop hook's input is not JSON, so bridge did not check anything.", "Run `bridge check` in a terminal instead.");
    }
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new BridgeError("The stop hook's input is not a JSON object, so bridge did not check anything.", "Run `bridge check` in a terminal instead.");
  }
  if (adapter.stopHook.skip(input as Record<string, unknown>)) return "";
  const location = resolveLocation(opts.worktree, { ...opts.env, BRIDGE_WORKTREE: opts.worktree });
  const db = openDatabase(location.dbPath);
  try {
    const message = stopHookMessage(db, location.root, location.worktree, adapter.id);
    return message ? adapter.stopHook.reply(message) + "\n" : "";
  } finally {
    db.close();
  }
}
