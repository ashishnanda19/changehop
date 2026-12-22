import { antigravity } from "./antigravity.js";
import { claudeCode } from "./claude-code.js";
import { cursor } from "./cursor.js";
import { BridgeError } from "../core/errors.js";
import type { AgentAdapter, AgentEnv } from "./types.js";

/**
 * Every agent bridge supports. This list is the only place that names them:
 * everything agent-specific is in the agent's own adapter file, and the rest
 * of bridge works with any agent id.
 */
export const ADAPTERS: readonly AgentAdapter[] = [claudeCode, cursor, antigravity];

/** The adapters for these ids, in the order given. Unknown ids are an error that lists the known ones. */
export function adaptersFor(ids: string[]): AgentAdapter[] {
  return ids.map((id) => {
    const found = ADAPTERS.find((a) => a.id === id);
    if (!found) {
      throw new BridgeError(`bridge does not know an agent called "${id}".`, `Use one or more of: ${ADAPTERS.map((a) => a.id).join(", ")} (comma-separated).`);
    }
    return found;
  });
}

/** Agent ids in the order of ADAPTERS (unknown ids last), for examples and lists. */
export function inAdapterOrder(ids: string[]): string[] {
  const rank = (id: string) => {
    const i = ADAPTERS.findIndex((a) => a.id === id);
    return i === -1 ? ADAPTERS.length : i;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

/** Each agent's skill folders, for the neutral skills module. */
export function skillDirs(ids?: string[]): Array<{ agentId: string; install: string; reads: string[] }> {
  return ADAPTERS.filter((a) => !ids || ids.includes(a.id)).map((a) => ({ agentId: a.id, ...a.skills }));
}

/** Project folders that the agents name in this environment (see AgentAdapter.projectDir). */
export function projectDirHints(env: AgentEnv): string[] {
  return ADAPTERS.flatMap((a) => a.projectDir?.(env) ?? []).filter(Boolean);
}

/** True when this environment is an agent's shell, as far as any adapter can tell. */
export function inAgentShell(env: AgentEnv): boolean {
  return ADAPTERS.some((a) => a.isAgentShell?.(env) ?? false);
}

export type { AgentAdapter } from "./types.js";
