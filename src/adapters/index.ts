import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeError } from "../core/errors.js";
import type { AgentAdapter, AgentEnv, AgentSurface } from "./types.js";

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
    const names = (a: AgentAdapter) => [a.id, ...(a.aliases ?? [])];
    const clash = found.find((a) => names(a).some((n) => names(adapter).includes(n)));
    if (clash) throw new Error(`Two adapters answer to the same name: "${clash.id}" and "${adapter.id}" (${file}).`);
    found.push(adapter);
  }
  return found.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000) || a.id.localeCompare(b.id));
}

/** Every agent changehop has an adapter for, in their `order`. */
export const ADAPTERS: readonly AgentAdapter[] = await loadAdapters();

/** The name to show and type for an agent: its first alias (its new name), else its id. */
export function typedName(a: AgentAdapter): string {
  return a.aliases?.[0] ?? a.id;
}

/** The stored id for a typed agent name: an alias becomes its adapter's id; any other name is left as typed. */
export function agentIdFor(name: string): string {
  return ADAPTERS.find((a) => a.aliases?.includes(name))?.id ?? name;
}

/** The name to type for a stored agent id. */
export function typedNameOf(id: string): string {
  const a = ADAPTERS.find((x) => x.id === id);
  return a ? typedName(a) : id;
}

/** The agent names for help text: "a, b; c (untested) only when listed". */
export function agentList(): string {
  const label = (a: AgentAdapter) => `${typedName(a)}${a.untested ? " (untested)" : ""}`;
  const always = ADAPTERS.filter((a) => !a.optIn).map(label);
  const listed = ADAPTERS.filter((a) => a.optIn).map(label);
  return always.join(", ") + (listed.length ? `; ${listed.join(", ")} only when listed` : "");
}

/** The adapters for these ids or names, in the order given. Unknown names are an error that lists the known ones. */
export function adaptersFor(ids: string[]): AgentAdapter[] {
  return ids.map((id) => {
    const found = ADAPTERS.find((a) => a.id === id || a.aliases?.includes(id));
    if (!found) {
      throw new BridgeError(`changehop does not know an agent called "${id}".`, `Use one or more of: ${ADAPTERS.map(typedName).join(", ")} (comma-separated).`);
    }
    return found;
  });
}

/**
 * The agent program running a hook, when it says so: in the environment
 * (programs declared as `surfaces`) or in the hook's input. Such a program may
 * run other agents' hook files for compatibility; those hooks must then do
 * nothing. `surface` is null for an agent's main program.
 */
export function runningProgram(env: AgentEnv, input: Record<string, unknown>): { adapter: AgentAdapter; surface: AgentSurface | null } | null {
  for (const adapter of ADAPTERS) for (const surface of adapter.surfaces ?? []) if (surface.runsHooks(env)) return { adapter, surface };
  for (const adapter of ADAPTERS) if (adapter.runsHooks?.(input)) return { adapter, surface: null };
  return null;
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

export type { AgentAdapter, AgentSurface } from "./types.js";
