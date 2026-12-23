import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeError } from "../core/errors.js";
import type { AgentAdapter, AgentEnv } from "./types.js";

function isAdapter(value: unknown): value is AgentAdapter {
  const v = value as Partial<AgentAdapter> | null;
  return typeof v === "object" && v !== null && typeof v.id === "string" && typeof v.displayName === "string" && typeof v.install === "function";
}

/**
 * Every module in this folder whose default export is an adapter. Adding an
 * agent means adding one file here: nothing lists the agents by hand, and the
 * rest of changehop works with any agent id. Helper modules have no default export.
 */
async function loadAdapters(): Promise<AgentAdapter[]> {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(here)
    .filter((f) => /\.(js|ts)$/.test(f) && !/\.d\.ts$/.test(f) && !/^(index|types)\./.test(f))
    .sort();
  const found: AgentAdapter[] = [];
  for (const file of files) {
    const mod = (await import(new URL(file, import.meta.url).href)) as { default?: unknown };
    const adapter = mod.default;
    if (!isAdapter(adapter)) continue;
    if (found.some((a) => a.id === adapter.id)) throw new Error(`Two adapters use the id "${adapter.id}" (${file}).`);
    found.push(adapter);
  }
  return found.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000) || a.id.localeCompare(b.id));
}

/** Every agent changehop has an adapter for, in their `order`. */
export const ADAPTERS: readonly AgentAdapter[] = await loadAdapters();

/** The agent ids for help text: "a, b; c (untested) only when listed". */
export function agentList(): string {
  const label = (a: AgentAdapter) => `${a.id}${a.untested ? " (untested)" : ""}`;
  const always = ADAPTERS.filter((a) => !a.optIn).map(label);
  const listed = ADAPTERS.filter((a) => a.optIn).map(label);
  return always.join(", ") + (listed.length ? `; ${listed.join(", ")} only when listed` : "");
}

/** The adapters for these ids, in the order given. Unknown ids are an error that lists the known ones. */
export function adaptersFor(ids: string[]): AgentAdapter[] {
  return ids.map((id) => {
    const found = ADAPTERS.find((a) => a.id === id);
    if (!found) {
      throw new BridgeError(`changehop does not know an agent called "${id}".`, `Use one or more of: ${ADAPTERS.map((a) => a.id).join(", ")} (comma-separated).`);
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
