import { isDataPath } from "./location.js";
/**
 * Languages changehop can and cannot read. changehop reads JavaScript and
 * TypeScript; for the rest it finds changed files with git and relies on
 * the person's own commands (`changehop verify`), and says so plainly.
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tryGit } from "./git.js";
import { CODE_FILE } from "./routes.js";

const EXTENSIONS: Record<string, string> = {
  js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", cjs: "JavaScript",
  ts: "TypeScript", tsx: "TypeScript", mts: "TypeScript", cts: "TypeScript",
  py: "Python", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", kts: "Kotlin",
  rb: "Ruby", php: "PHP", cs: "C#", swift: "Swift", scala: "Scala", ex: "Elixir", exs: "Elixir",
  dart: "Dart", c: "C", h: "C", cpp: "C++", cc: "C++", hpp: "C++", clj: "Clojure", hs: "Haskell",
  lua: "Lua", vue: "Vue", svelte: "Svelte", fs: "F#", erl: "Erlang", ml: "OCaml", zig: "Zig",
};

/** The language of a source file, or null for anything that is not code (docs, config, data). */
export function languageOf(file: string): string | null {
  const ext = file.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase();
  return ext ? (EXTENSIONS[ext] ?? null) : null;
}

/** True for code changehop reads itself (JavaScript and TypeScript). */
export function bridgeReads(file: string): boolean {
  return CODE_FILE.test(file);
}

/** Code in a language changehop does not read. */
export function unreadableCode(file: string): boolean {
  return languageOf(file) !== null && !bridgeReads(file);
}

const TEST_PATH = [
  /(^|\/)(tests?|spec|specs|__tests__|testdata|fixtures)\//,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(go|py|exs)$/,
  /_spec\.rb$/,
  /Tests?\.(java|kt|cs|swift|scala)$/,
  /\.(test|spec)\.[A-Za-z]+$/,
];

/** Test code, in any language. */
export function isTestFile(file: string): boolean {
  return TEST_PATH.some((re) => re.test(file));
}

const API_DIRS = /(^|\/)(api|routes|controllers|handlers|models|schemas|serializers|dto|migrations)\//;

/** Route and handler patterns in common web frameworks of other languages. */
const ROUTE_PATTERNS = [
  /@\w+\.(get|post|put|patch|delete|route|api_route)\(/, // FastAPI, Flask
  /\b(APIRouter|Blueprint)\(/,
  /\bpath\(\s*["']/, // Django urls.py
  /\.(HandleFunc|Handle)\(\s*"/, // Go net/http
  /\.(GET|POST|PUT|PATCH|DELETE)\(\s*"/, // Gin, Echo
  /\.(Get|Post|Put|Patch|Delete)\(\s*"\//, // chi, Fiber
  /@(Get|Post|Put|Patch|Delete|Request)Mapping\b/, // Spring
  /@(GET|POST|PUT|DELETE|Path)\b/, // JAX-RS
  /\[(Http(Get|Post|Put|Patch|Delete)|Route)\b/, // ASP.NET
  /\.Map(Get|Post|Put|Patch|Delete)\(/, // ASP.NET minimal APIs
  /^\s*(get|post|put|patch|delete|resources?)\s+['":]/m, // Rails, Sinatra
  /Route::(get|post|put|patch|delete|resource)\(/, // Laravel
  /#\[(get|post|put|patch|delete)\(/, // Rust: actix, rocket
  /\.route\(\s*"/, // Rust: axum
  /^\s*(get|post|put|patch|delete)\s+"\//m, // Phoenix
];

/** True when a file in another language looks like it defines an API: route patterns, or an API-ish folder. */
export function looksLikeApiFile(file: string, text: string): boolean {
  return API_DIRS.test(file) || ROUTE_PATTERNS.some((re) => re.test(text));
}

const MAX_FILES = 3000;
const MAX_BYTES = 1_000_000;

/**
 * A hash of each API-looking code file in a language changehop cannot read
 * (tests left out): tracked and untracked, ignored files left out.
 */
export function otherCodeHashes(worktree: string): Record<string, string> {
  const listed = tryGit(worktree, ["ls-files", "--cached", "--others", "--exclude-standard"]) ?? "";
  const out: Record<string, string> = {};
  const files = listed.split("\n").filter((f) => f && unreadableCode(f) && !isTestFile(f) && !isDataPath(f)).slice(0, MAX_FILES);
  for (const file of files) {
    try {
      const path = join(worktree, file);
      if (statSync(path).size > MAX_BYTES) continue;
      const text = readFileSync(path, "utf8");
      if (looksLikeApiFile(file, text)) out[file] = createHash("sha1").update(text).digest("hex");
    } catch {
      // Deleted since git listed it, or unreadable: nothing to compare.
    }
  }
  return out;
}

/** Code files in languages changehop cannot read, tracked or not, tests left out. */
export function unreadCodeFiles(worktree: string): string[] {
  const listed = tryGit(worktree, ["ls-files", "--cached", "--others", "--exclude-standard"]) ?? "";
  return listed.split("\n").filter((f) => f && unreadableCode(f) && !isTestFile(f) && !isDataPath(f)).sort();
}

/** "Python" or "Python and Go": the languages of these files. */
export function languagesOf(files: string[]): string {
  const names = [...new Set(files.map(languageOf).filter((l): l is string => l !== null))].sort();
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
