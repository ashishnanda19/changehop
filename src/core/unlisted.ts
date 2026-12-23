/**
 * The publish check for things beyond APIs (Phase 3): dependencies added or
 * removed in a package.json, environment variable names newly read in code
 * or added to .env.example, and changed schema or migration files, each
 * when the change does not list them. Names only: values are never read
 * into a warning. Advisory, like every publish check: it never throws.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { EMPTY_TREE, type GitCheck, type Warning } from "./diffcheck.js";
import { tryGit } from "./git.js";
import { CODE_FILE } from "./routes.js";

interface Listed {
  schema?: unknown[] | undefined;
  dependencies?: Array<{ name: string }> | undefined;
  env?: Array<{ name: string; renamed_from?: string | undefined }> | undefined;
}

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

/** A database schema or migration file. */
export const SCHEMA_FILE = /(^|\/)(migrations?|schema)\/|\.sql$|(^|\/)schema\.prisma$|(^|\/)schema\.(graphql|gql)$/i;

/** .env.example and similar: files that document variable names. */
const ENV_EXAMPLE = /(^|\/)\.env\.(example|sample|template|dist)$/;

const ENV_READS = [
  /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /\bprocess\.env\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g,
  /\bimport\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /\bDeno\.env\.get\(\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]/g,
  /\bos\.environ\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
  /\bos\.environ\.get\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
  /\bos\.getenv\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
  /\bos\.Getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g,
];

/** Variable names a piece of code reads. */
export function envNamesRead(text: string): Set<string> {
  const names = new Set<string>();
  for (const re of ENV_READS) for (const m of text.matchAll(re)) names.add(m[1]!);
  return names;
}

/** Variable names in a .env-style file: the part before "=", never the value. */
export function envNamesDeclared(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m) names.add(m[1]!);
  }
  return names;
}

function dependencyNames(text: string | null): Set<string> | null {
  if (text === null) return new Set();
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const names = new Set<string>();
    for (const field of DEP_FIELDS) {
      const deps = json[field];
      if (deps && typeof deps === "object") for (const name of Object.keys(deps)) names.add(name);
    }
    return names;
  } catch {
    return null;
  }
}

export function unlistedWarnings(worktree: string, git: GitCheck, listed: Listed): Warning[] {
  try {
    return check(worktree, git, listed);
  } catch (e) {
    return [{ kind: "not-checked", message: `changehop could not check for unlisted dependencies, environment variables or schema files (${(e as Error).message.split("\n")[0]}).` }];
  }
}

function check(worktree: string, git: GitCheck, listed: Listed): Warning[] {
  // Compared with an empty repository, every package and variable looks new: there is nothing to tell.
  if (git.baseCommit === null || git.baseCommit === EMPTY_TREE || git.changed.length === 0) return [];
  const base = git.baseCommit;
  const untracked = new Set(git.untracked);
  const now = (file: string): string | null => {
    const path = join(worktree, file);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  const before = (file: string): string | null => (untracked.has(file) ? null : tryGit(worktree, ["show", `${base}:${file}`]));

  const deps: Warning[] = [];
  const envs: Warning[] = [];
  const schema: Warning[] = [];
  const listedDeps = new Set((listed.dependencies ?? []).map((d) => d.name));
  const listedEnv = new Set((listed.env ?? []).flatMap((e) => [e.name, ...(e.renamed_from ? [e.renamed_from] : [])]));
  const envSeen = new Set<string>();

  for (const file of git.changed) {
    if (file.startsWith("node_modules/") || file.includes("/node_modules/")) continue;
    if (basename(file) === "package.json") {
      const was = dependencyNames(before(file));
      const is = dependencyNames(now(file));
      if (was && is) {
        for (const name of [...is].sort()) {
          if (!was.has(name) && !listedDeps.has(name)) deps.push({ kind: "unlisted", message: `${file} adds the dependency ${name}, but the change does not list it in dependencies.` });
        }
        for (const name of [...was].sort()) {
          if (!is.has(name) && !listedDeps.has(name)) deps.push({ kind: "unlisted", message: `${file} removes the dependency ${name}, but the change does not list it in dependencies.` });
        }
      }
      continue;
    }
    if (ENV_EXAMPLE.test(file)) {
      const was = envNamesDeclared(before(file) ?? "");
      for (const name of [...envNamesDeclared(now(file) ?? "")].sort()) {
        if (was.has(name) || listedEnv.has(name) || envSeen.has(name)) continue;
        envSeen.add(name);
        envs.push({ kind: "unlisted", message: `${file} adds the environment variable ${name}, but the change does not list it in env.` });
      }
      continue;
    }
    if (SCHEMA_FILE.test(file)) {
      if (!listed.schema?.length) schema.push({ kind: "unlisted", message: `${file} changed (a database schema or migration file), but the change lists nothing in schema.` });
      continue;
    }
    if (CODE_FILE.test(file)) {
      const text = now(file);
      if (text === null) continue;
      const was = envNamesRead(before(file) ?? "");
      for (const name of [...envNamesRead(text)].sort()) {
        if (was.has(name) || listedEnv.has(name) || envSeen.has(name) || COMMON_ENV.has(name)) continue;
        envSeen.add(name);
        envs.push({ kind: "unlisted", message: `${file} reads the environment variable ${name}, which is new, but the change does not list it in env.` });
      }
    }
  }
  return [...deps, ...envs, ...schema];
}

/** Variables every project has; reading them is not news to another agent. */
const COMMON_ENV = new Set(["NODE_ENV", "PORT", "HOST", "HOME", "PATH", "PWD", "CI", "DEBUG", "TZ", "DEV", "PROD", "MODE", "SSR", "BASE_URL"]);
