/**
 * Taking changehop out of a project (`changehop remove`, `changehop uninstall`).
 * Only what changehop (or bridge, its old name) wrote goes: MCP entries that
 * run its bin, hooks that run `changehop.js hook` or `bridge.js hook`, its marked
 * sections and its own rule files. Everything else in those files is kept.
 */
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { targetInProject, writeText } from "./write.js";
import { dirname, join, sep } from "node:path";
import { isBridgeHook } from "./hooks.js";
import { isBridgeEntry } from "./json-config.js";
import { removeOwnedFile, removeSection } from "./text-files.js";
import { removeTomlBlock } from "./toml-config.js";
import type { FileChange } from "./types.js";

export interface RemovalPlan {
  /** JSON configs: MCP servers and hooks. */
  json?: string[];
  /** Shared files with a marked section (CLAUDE.md, AGENTS.md). */
  sections?: string[];
  /** Files changehop owns, recognised by a marker inside. */
  owned?: Array<{ file: string; markers: string[] }>;
  /** TOML configs with a marked block. */
  toml?: string[];
}

interface Scrubbed {
  value: unknown;
  changed: boolean;
}

/**
 * Drop changehop's entries from a JSON value. A list or object that held
 * something and is empty afterwards goes too; one that was empty already stays.
 */
function scrub(value: unknown): Scrubbed | null {
  if (Array.isArray(value)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      const s = scrub(item);
      if (s === null) changed = true;
      else {
        changed ||= s.changed;
        out.push(s.value);
      }
    }
    if (changed && out.length === 0) return null;
    return { value: out, changed };
  }
  if (typeof value === "object" && value !== null) {
    if (isBridgeEntry(value) || isBridgeHook((value as { command?: unknown }).command, "any")) return null;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const s = scrub(v);
      // A hook group ({matcher, hooks: [...]}) whose hooks were all changehop's goes as a whole.
      if (s === null && k === "hooks" && Array.isArray(v)) return null;
      if (s === null) changed = true;
      else {
        changed ||= s.changed;
        out[k] = s.value;
      }
    }
    if (changed && Object.keys(out).length === 0) return null;
    return { value: out, changed };
  }
  return { value, changed: false };
}

/** Nothing left but what changehop itself adds around its entries. */
function emptyConfig(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).filter((k) => !(k === "version" && (value as Record<string, unknown>)[k] === 1));
  return keys.every((k) => {
    const v = (value as Record<string, unknown>)[k];
    return typeof v === "object" && v !== null && Object.keys(v).length === 0;
  });
}

function removeFromJson(file: string): FileChange {
  if (!existsSync(file)) return { path: file, action: "unchanged" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // Not JSON: not something changehop wrote. Leave it.
    return { path: file, action: "unchanged" };
  }
  const s = scrub(parsed);
  if (s !== null && !s.changed) return { path: file, action: "unchanged" };
  if (s === null || emptyConfig(s.value)) {
    targetInProject(file);
    rmSync(file);
    return { path: file, action: "removed" };
  }
  writeText(file, JSON.stringify(s.value, null, 2) + "\n");
  return { path: file, action: "updated" };
}

/** Remove folders left empty, from `dir` up to (not including) `worktree`. */
export function pruneEmptyDirs(worktree: string, dir: string): void {
  let at = dir;
  while (at.startsWith(worktree + sep) && existsSync(at) && readdirSync(at).length === 0) {
    rmdirSync(at);
    at = dirname(at);
  }
}

export function removeFiles(worktree: string, plan: RemovalPlan): FileChange[] {
  const out: FileChange[] = [
    ...(plan.json ?? []).map((f) => removeFromJson(join(worktree, f))),
    ...(plan.sections ?? []).map((f) => removeSection(join(worktree, f), worktree)),
    ...(plan.owned ?? []).flatMap(({ file, markers }) => {
      const path = join(worktree, file);
      for (const m of markers) {
        const r = removeOwnedFile(path, m);
        if (r.action === "removed") return [r];
      }
      return [{ path, action: "unchanged" as const }];
    }),
    ...(plan.toml ?? []).map((f) => removeTomlBlock(join(worktree, f))),
  ];
  for (const f of out) if (f.action === "removed") pruneEmptyDirs(worktree, dirname(f.path));
  return out;
}
