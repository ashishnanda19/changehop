/** What the core needs from the adapters to build a session's brief (Phase 9). */
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter } from "../adapters/types.js";
import type { Db } from "./db.js";
import type { BriefScope } from "./memory.js";

/** Every instruction file any agent reads, and those this agent (all its programs) loads by itself. */
function instructionFiles(adapter: AgentAdapter | undefined): NonNullable<BriefScope["instructions"]> {
  const of = (a: AgentAdapter) => [...(a.instructions ?? []), ...(a.surfaces ?? []).flatMap((s) => s.instructions ?? [])];
  return { all: [...new Set(ADAPTERS.flatMap(of))], reads: adapter ? of(adapter) : [] };
}

/** What an agent's hooks cannot tell changehop, said in the brief about a session it ran. */
export function hookLimits(agentId: string): string[] {
  const adapter = ADAPTERS.find((a) => a.id === agentId);
  if (!adapter) return [`whether ${agentId}'s last turn finished: changehop has no hooks for it`];
  if (!adapter.stopHook) return [`whether ${adapter.displayName}'s last turn finished: it has no stop hook in changehop`];
  if (!adapter.stopHook.cutoffs) return [`whether ${adapter.displayName}'s last turn was cut short (an error or a usage limit): it has no hook for that`];
  return [];
}

/** The scope of a brief for this agent, without the task and session (the caller adds them). */
export function briefScope(db: Db, root: string, worktree: string, agentId: string): BriefScope {
  const adapter = ADAPTERS.find((a) => a.id === agentId);
  return { db, root, worktree, agentId, instructions: instructionFiles(adapter), limitsFor: hookLimits };
}
