import { targetInProject } from "../adapters/write.js";
import { isDataPath } from "./location.js";
/**
 * Skill suggestions. changehop reads Agent Skills (folders with a SKILL.md)
 * from sources the developer approved, suggests the ones that fit this
 * project, and copies one into the agents' skill folders only after the
 * developer confirms in a terminal (the CLI asks). Installing only copies
 * files: changehop never runs anything from a skill.
 *
 * This module knows no agent: callers pass each agent's skill folders
 * (from the adapters).
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { SKILL_NAME } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { tryGit } from "./git.js";
import { extractRoutes, looksLikeServerCode } from "./routes.js";

// ---------------------------------------------------------------- SKILL.md

/** The YAML frontmatter of a SKILL.md, for the simple forms skills use (scalars, block scalars, one level of map or list). */
export function parseFrontmatter(text: string): Record<string, unknown> | null {
  const m = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return null;
  const lines = m[1]!.split(/\r?\n/);
  const out: Record<string, unknown> = {};
  const indented = (l: string | undefined) => l !== undefined && (/^\s+\S/.test(l) || l.trim() === "");
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i]!.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!;
    const rest = kv[2]!.trim();
    if (/^[|>][+-]?$/.test(rest)) {
      const body: string[] = [];
      while (indented(lines[i + 1])) body.push(lines[++i]!.trim());
      out[key] = rest.startsWith(">") ? body.join(" ").replace(/\s+/g, " ").trim() : body.join("\n").trim();
    } else if (rest === "") {
      const map: Record<string, string> = {};
      const list: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) {
        const l = lines[++i]!.trim();
        const item = l.match(/^-\s*(.*)$/);
        const sub = l.match(/^([^:]+):\s*(.*)$/);
        if (item) list.push(unquote(item[1]!));
        else if (sub) map[sub[1]!.trim()] = unquote(sub[2]!);
      }
      out[key] = list.length ? list : map;
    } else {
      let value = rest;
      // A plain value may continue on indented lines.
      while (!/^["']/.test(rest) && i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) value += ` ${lines[++i]!.trim()}`;
      out[key] = unquote(value);
    }
  }
  return out;
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

// ---------------------------------------------------------------- skills in a folder

export interface SkillFile {
  /** Relative to the skill folder, with "/". */
  path: string;
  size: number;
  executable: boolean;
}

export interface Skill {
  name: string;
  description: string;
  /** Absolute path of the skill folder. */
  dir: string;
  /** Path of the skill folder inside its source, with "/". */
  pathInSource: string;
  source: SkillSource;
  files: SkillFile[];
  /** Files an agent could run: under scripts/, executable, or a script type. changehop never runs them. */
  scripts: string[];
  /** SKILL.md has `!`command`` lines, which some agents run when they load the skill. */
  runsOnLoad: boolean;
  allowedTools: string | null;
  license: string | null;
  totalBytes: number;
  /** Words to match against the project: name, description and metadata. */
  text: string;
}

export interface SkippedSkill {
  pathInSource: string;
  source: SkillSource;
  reason: string;
}

const SKIP_DIRS = new Set([".git", "node_modules", ".DS_Store"]);
const SCRIPT_EXT = /\.(sh|bash|zsh|fish|py|js|mjs|cjs|ts|rb|pl|php|ps1|bat|cmd|exe)$/i;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_SKILL = 10 * 1024 * 1024;
const MAX_FILES = 500;

function listFiles(root: string): { files: SkillFile[]; links: string[] } {
  const files: SkillFile[] = [];
  const links: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      const rel = relative(root, full).split(sep).join("/");
      const st = lstatSync(full);
      if (st.isSymbolicLink()) links.push(rel);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) files.push({ path: rel, size: st.size, executable: (st.mode & 0o111) !== 0 });
    }
  };
  walk(root);
  return { files, links };
}

function readSkill(dir: string, source: SkillSource, sourceRoot: string): Skill | SkippedSkill {
  const pathInSource = relative(sourceRoot, dir).split(sep).join("/") || ".";
  const skip = (reason: string): SkippedSkill => ({ pathInSource, source, reason });
  const front = parseFrontmatter(readFileSync(join(dir, "SKILL.md"), "utf8"));
  if (!front) return skip("its SKILL.md has no frontmatter (--- name/description ---).");
  const folder = dir.split(sep).at(-1)!;
  const name = typeof front.name === "string" && front.name ? front.name : folder;
  if (!SKILL_NAME.test(name)) return skip(`its name "${name}" is not a valid skill name (lowercase letters, digits and single hyphens, at most 64).`);
  if (name !== folder && pathInSource !== ".") return skip(`its name "${name}" does not match its folder "${folder}".`);
  const description = typeof front.description === "string" ? front.description.trim() : "";
  if (!description) return skip("it has no description, so changehop cannot say what it does.");
  const { files, links } = listFiles(dir);
  if (links.length) return skip(`it contains symbolic links (${links.slice(0, 3).join(", ")}), which changehop does not copy.`);
  if (files.length > MAX_FILES) return skip(`it has ${files.length} files (changehop copies at most ${MAX_FILES}).`);
  const big = files.find((f) => f.size > MAX_FILE);
  if (big) return skip(`${big.path} is larger than 2 MB.`);
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  if (totalBytes > MAX_SKILL) return skip("it is larger than 10 MB.");
  const body = readFileSync(join(dir, "SKILL.md"), "utf8");
  const metadata = front.metadata && typeof front.metadata === "object" ? Object.values(front.metadata as Record<string, string>).join(" ") : "";
  return {
    name,
    description,
    dir,
    pathInSource,
    source,
    files,
    scripts: files.filter((f) => f.path.startsWith("scripts/") || f.executable || SCRIPT_EXT.test(f.path)).map((f) => f.path),
    runsOnLoad: /(^|\s)!`[^`\n]+`/m.test(body),
    allowedTools: typeof front["allowed-tools"] === "string" ? (front["allowed-tools"] as string) : Array.isArray(front["allowed-tools"]) ? (front["allowed-tools"] as string[]).join(" ") : null,
    license: typeof front.license === "string" ? front.license : null,
    totalBytes,
    text: `${name.replace(/-/g, " ")} ${description} ${metadata}`.toLowerCase(),
  };
}

export function isSkill(s: Skill | SkippedSkill): s is Skill {
  return "files" in s;
}

/** Every skill folder (a folder with SKILL.md) under `root`, six levels deep at most. */
export function findSkills(root: string, source: SkillSource): Array<Skill | SkippedSkill> {
  const found: Array<Skill | SkippedSkill> = [];
  const walk = (dir: string, depth: number) => {
    if (existsSync(join(dir, "SKILL.md"))) {
      found.push(readSkill(dir, source, root));
      return;
    }
    if (depth >= 6) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch (e) {
      found.push({ pathInSource: relative(root, dir) || ".", source, reason: `changehop could not read this folder (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so skills in it were not seen.` });
      return;
    }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isDirectory() && !st.isSymbolicLink()) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

// ---------------------------------------------------------------- sources

export interface SkillSource {
  seq: number;
  location: string;
  kind: "git" | "folder";
  addedAt: string;
  fetchedAt: string | null;
  /** For git: the commit last fetched. For a folder in a git repo: its HEAD when read. */
  commit: string | null;
}

interface SourceRow {
  seq: number;
  location: string;
  kind: "git" | "folder";
  added_at: string;
  fetched_at: string | null;
  commit_hash: string | null;
}

const toSource = (r: SourceRow): SkillSource => ({ seq: r.seq, location: r.location, kind: r.kind, addedAt: r.added_at, fetchedAt: r.fetched_at, commit: r.commit_hash });

export function isGitLocation(location: string): boolean {
  return /^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@[^:]+:)/.test(location) || /\.git\/?$/.test(location);
}

export function listSources(db: Db): SkillSource[] {
  return (db.prepare("SELECT * FROM skill_sources ORDER BY seq").all() as unknown as SourceRow[]).map(toSource);
}

/** Check a location and say what it is, without storing anything (the CLI asks the person first). */
export function describeSource(location: string, cwd: string): { location: string; kind: "git" | "folder" } {
  const raw = location.trim();
  if (!raw) throw new BridgeError("A skill source needs a location.", "Give a git URL (https://github.com/…) or a folder, e.g. `changehop skills sources add ~/my-skills`.");
  if (isGitLocation(raw)) return { location: raw.replace(/\/+$/, ""), kind: "git" };
  const path = resolve(cwd, raw.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new BridgeError(`There is no folder at ${path}.`, "Give an existing folder with skills in it, or a git URL such as https://github.com/<owner>/<repo>.");
  }
  return { location: path, kind: "folder" };
}

export function addSource(db: Db, source: { location: string; kind: "git" | "folder" }): SkillSource {
  const existing = listSources(db).find((s) => s.location === source.location);
  if (existing) return existing;
  db.prepare("INSERT INTO skill_sources (location, kind, added_at) VALUES (?, ?, ?)").run(source.location, source.kind, now());
  return listSources(db).find((s) => s.location === source.location)!;
}

export function findSource(db: Db, ref: string): SkillSource {
  const sources = listSources(db);
  const n = Number(ref.replace(/^#/, ""));
  const found = Number.isInteger(n) && n > 0 ? sources.find((s) => s.seq === n) : sources.find((s) => s.location === ref);
  if (!found) {
    throw new BridgeError(
      `There is no skill source "${ref}".`,
      sources.length ? `Run \`changehop skills sources\` to see them; use the number, e.g. \`${sources[0]!.seq}\`.` : "No sources are approved yet. Add one with `changehop skills sources add <git URL or folder>`.",
    );
  }
  return found;
}

export function removeSource(db: Db, source: SkillSource): void {
  db.prepare("DELETE FROM skill_sources WHERE seq = ?").run(source.seq);
}

/** Where a git source is kept after `changehop skills fetch`. */
export function cacheDir(bridgeDir: string, source: SkillSource): string {
  return join(bridgeDir, "skill-sources", String(source.seq));
}

/** The folder to read a source's skills from, or null when a git source was never fetched. */
export function sourceRoot(bridgeDir: string, source: SkillSource): string | null {
  if (source.kind === "folder") return existsSync(source.location) ? source.location : null;
  const dir = cacheDir(bridgeDir, source);
  return existsSync(join(dir, ".git")) ? dir : null;
}

/**
 * Download (or update) a git source into .changehop/skill-sources/. Only git
 * runs: no hooks, no submodules, no LFS filters, no symlinks, nothing from
 * the repository. Folder sources are read in place, so there is nothing to do.
 */
export function fetchSource(db: Db, bridgeDir: string, source: SkillSource): SkillSource {
  if (source.kind === "folder") {
    const commit = tryGit(source.location, ["rev-parse", "HEAD"]);
    db.prepare("UPDATE skill_sources SET fetched_at = ?, commit_hash = ? WHERE seq = ?").run(now(), commit, source.seq);
    return findSource(db, String(source.seq));
  }
  const dir = cacheDir(bridgeDir, source);
  const safe = ["-c", "core.hooksPath=/dev/null", "-c", "core.symlinks=false", "-c", "submodule.recurse=false", "-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false"];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" };
  const run = (args: string[], cwd?: string) =>
    execFileSync("git", [...safe, ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim();
  try {
    if (existsSync(join(dir, ".git"))) {
      run(["fetch", "--depth", "1", "--no-recurse-submodules", "origin"], dir);
      run(["reset", "--hard", "--quiet", "FETCH_HEAD"], dir);
    } else {
      mkdirSync(join(bridgeDir, "skill-sources"), { recursive: true });
      run(["clone", "--quiet", "--depth", "1", "--no-recurse-submodules", "--", source.location, dir]);
    }
  } catch (err) {
    const detail = String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split("\n").at(-1);
    throw new BridgeError(`Could not fetch ${source.location}: ${detail}`, "Check the URL and your network (and that `git clone` works for it), then run `changehop skills fetch` again.");
  }
  const commit = run(["rev-parse", "HEAD"], dir);
  db.prepare("UPDATE skill_sources SET fetched_at = ?, commit_hash = ? WHERE seq = ?").run(now(), commit, source.seq);
  return findSource(db, String(source.seq));
}

export interface Catalog {
  skills: Skill[];
  skipped: SkippedSkill[];
  /** Git sources that were never fetched. */
  unfetched: SkillSource[];
  missing: SkillSource[];
}

export function readCatalog(db: Db, bridgeDir: string): Catalog {
  const catalog: Catalog = { skills: [], skipped: [], unfetched: [], missing: [] };
  for (const source of listSources(db)) {
    const root = sourceRoot(bridgeDir, source);
    if (!root) {
      (source.kind === "git" ? catalog.unfetched : catalog.missing).push(source);
      continue;
    }
    for (const s of findSkills(root, source)) {
      if (isSkill(s)) catalog.skills.push(s);
      else catalog.skipped.push(s);
    }
  }
  return catalog;
}

// ---------------------------------------------------------------- what fits

/** Something about the project, with where changehop saw it. */
export interface Signal {
  term: string;
  label: string;
  evidence: string;
}

const EXT: Record<string, [string, string]> = {
  ts: ["typescript", "TypeScript"],
  tsx: ["typescript", "TypeScript"],
  js: ["javascript", "JavaScript"],
  jsx: ["javascript", "JavaScript"],
  mjs: ["javascript", "JavaScript"],
  cjs: ["javascript", "JavaScript"],
  py: ["python", "Python"],
  go: ["go", "Go"],
  rs: ["rust", "Rust"],
  java: ["java", "Java"],
  kt: ["kotlin", "Kotlin"],
  rb: ["ruby", "Ruby"],
  php: ["php", "PHP"],
  swift: ["swift", "Swift"],
  cs: ["csharp", "C#"],
  css: ["css", "CSS"],
  scss: ["css", "CSS"],
  html: ["html", "HTML"],
  sql: ["sql", "SQL"],
  tf: ["terraform", "Terraform"],
  vue: ["vue", "Vue"],
  svelte: ["svelte", "Svelte"],
};

/**
 * Words in a skill's text that count as a mention of a signal. A word also
 * matches its plural ("endpoint" matches "endpoints").
 */
const ALIASES: Record<string, string[]> = {
  // TypeScript is JavaScript with types: a JavaScript skill fits a TypeScript project.
  typescript: ["typescript", "ts", "javascript", "js"],
  javascript: ["javascript", "js", "node.js", "nodejs"],
  node: ["node", "node.js", "nodejs", "npm"],
  api: ["api", "rest", "endpoint", "openapi", "http api", "route", "http", "request body", "request bodies", "backend", "back-end", "web service"],
  docker: ["docker", "dockerfile", "container"],
  "github-actions": ["github actions", "github-actions", "github workflow"],
  ci: ["ci", "ci/cd", "continuous integration", "ci pipeline"],
  csharp: ["c#", "csharp", ".net"],
  frontend: [
    "frontend", "front-end", "web ui", "web app", "web application", "web page", "website", "web interface", "browser",
    "ui", "user interface", "ux", "accessibility", "screen reader", "wcag", "design system", "design token", "typography", "playwright", "cypress",
  ],
  go: ["golang", "go module", "go code"],
  terraform: ["terraform"],
  sql: ["sql", "database", "orm", "schema migration", "database schema"],
  postgresql: ["postgresql", "postgres"],
  mysql: ["mysql", "mariadb"],
  sqlite: ["sqlite"],
  mongodb: ["mongodb", "mongo"],
  // Known only to tell other package managers apart: never a reason on their own.
  npm: [],
  pip: [],
};

/**
 * Phrases that contain a signal's word but are not about it: a "plugin API"
 * or a "Jest-compatible API" is not an HTTP API, and "container queries" are
 * CSS. They are removed from the skill's text before that signal is matched.
 */
const NOT_ABOUT: Record<string, RegExp> = {
  api: /\b(?:plugin|extension|component|composition|options|fetch|dom|canvas|audio|storage|clipboard|python|javascript|typescript|java|rust|ruby|[a-z]+-compatible|compatibility) apis?\b|\b(?:the )?rest of\b/g,
  docker: /\bcontainer quer(?:y|ies)\b/g,
};

/**
 * Stacks a skill can be about. A skill that names one the project does not
 * use is left out, even if it mentions something the project has: "Scaffold a
 * REST API in Python with FastAPI" says API, but it is no use to an Express
 * app. `uses` are the signal terms that mean the project has this stack.
 *
 * Stacks of one `kind` are alternatives to each other. A skill that also
 * names the project's own stack of that kind ("Express/Fastify" for a Fastify
 * project) is kept, and so is one that names three or more of a kind ("all SQL
 * databases (MySQL, PostgreSQL, SQL Server, Oracle)"): it is about the kind,
 * not one of them. A stack in the skill's own name is what it is about, so
 * neither exception applies to it.
 */
interface Stack {
  label: string;
  kind: Kind;
  /** Names that are not everyday words, matched in any case. */
  words?: string[];
  /** Names that are also everyday words ("React", "Go", "Express"): matched capitalised in the description, or as a part of the skill's name. */
  names?: string[];
  uses: string[];
}
type Kind = "language" | "runtime" | "frontend" | "meta-framework" | "mobile" | "backend" | "api-style" | "database" | "orm" | "test" | "css" | "bundler" | "package-manager" | "ci" | "cloud" | "product" | "data";
/** Kinds a project can do without, or that changehop may not see: a Jest skill is only "another stack" to a project that has a test runner, and a GraphQL skill only to one with an API changehop has seen. */
const OPEN_KINDS = new Set<Kind>(["test", "ci", "bundler", "api-style"]);
const STACKS: Stack[] = [
  // Languages and runtimes.
  { label: "Python", kind: "language", words: ["python"], uses: ["python"] },
  { label: "TypeScript", kind: "language", words: ["typescript"], uses: ["typescript"] },
  { label: "JavaScript", kind: "language", words: ["javascript"], uses: ["javascript", "typescript"] },
  { label: "Go", kind: "language", words: ["golang"], names: ["Go"], uses: ["go"] },
  { label: "Java", kind: "language", words: ["java", "spring boot", "jpa"], names: ["Spring"], uses: ["java", "kotlin"] },
  { label: "Kotlin", kind: "language", words: ["kotlin"], uses: ["kotlin"] },
  { label: "Swift", kind: "language", words: ["swiftui", "ios"], names: ["Swift"], uses: ["swift"] },
  { label: "Rust", kind: "language", names: ["Rust"], uses: ["rust"] },
  { label: "Ruby", kind: "language", words: ["ruby", "rails"], uses: ["ruby"] },
  { label: "PHP", kind: "language", words: ["php", "laravel", "symfony", "wordpress"], uses: ["php"] },
  { label: "C#", kind: "language", words: ["c#", ".net", "asp.net"], names: ["Unity"], uses: ["csharp"] },
  { label: "Dart", kind: "language", words: ["flutter"], names: ["Dart"], uses: ["dart"] },
  { label: "Elixir", kind: "language", words: ["elixir"], names: ["Phoenix"], uses: ["elixir"] },
  { label: "Node.js", kind: "runtime", words: ["node.js", "nodejs"], uses: ["node", "javascript", "typescript"] },
  { label: "Bun", kind: "runtime", names: ["Bun"], uses: ["bun"] },
  { label: "Deno", kind: "runtime", words: ["deno"], uses: ["deno"] },
  // Frameworks and libraries, used when the project lists them as dependencies.
  { label: "React", kind: "frontend", words: ["reactjs", "react.js"], names: ["React"], uses: ["react"] },
  { label: "Vue", kind: "frontend", words: ["vue", "vue.js", "pinia"], uses: ["vue", "nuxt"] },
  { label: "Angular", kind: "frontend", words: ["angular"], uses: ["angular"] },
  { label: "Svelte", kind: "frontend", words: ["svelte"], uses: ["svelte", "kit"] },
  { label: "Solid", kind: "frontend", words: ["solidjs", "solid.js"], uses: ["solid-js"] },
  { label: "Next.js", kind: "meta-framework", words: ["next.js", "nextjs"], uses: ["next"] },
  { label: "Nuxt", kind: "meta-framework", words: ["nuxt"], uses: ["nuxt"] },
  { label: "SvelteKit", kind: "meta-framework", words: ["sveltekit"], uses: ["kit"] },
  { label: "Remix", kind: "meta-framework", words: ["react router v7"], names: ["Remix"], uses: ["remix", "react-router"] },
  { label: "Astro", kind: "meta-framework", words: ["astro"], uses: ["astro"] },
  { label: "React Native", kind: "mobile", words: ["react native"], uses: ["react-native"] },
  { label: "Expo", kind: "mobile", words: ["expo", "eas"], uses: ["expo"] },
  { label: "Android", kind: "mobile", words: ["android", "jetpack compose"], uses: ["kotlin", "java"] },
  { label: "Electron", kind: "mobile", words: ["electron"], uses: ["electron"] },
  { label: "Express", kind: "backend", words: ["express.js", "expressjs"], names: ["Express"], uses: ["express"] },
  { label: "Fastify", kind: "backend", words: ["fastify"], uses: ["fastify"] },
  { label: "Koa", kind: "backend", words: ["koa"], uses: ["koa"] },
  { label: "NestJS", kind: "backend", words: ["nestjs"], uses: ["nestjs"] },
  { label: "Hono", kind: "backend", words: ["hono"], uses: ["hono"] },
  { label: "Django", kind: "backend", words: ["django"], uses: ["django", "djangorestframework"] },
  { label: "Flask", kind: "backend", names: ["Flask"], uses: ["flask"] },
  { label: "FastAPI", kind: "backend", words: ["fastapi"], uses: ["fastapi"] },
  { label: "REST", kind: "api-style", words: ["rest", "restful"], uses: ["api"] },
  { label: "GraphQL", kind: "api-style", words: ["graphql"], names: ["Apollo"], uses: ["graphql", "apollo"] },
  { label: "gRPC", kind: "api-style", words: ["grpc", "protocol buffers", "protobuf"], uses: ["grpc", "grpc-js", "grpcio", "protobufjs"] },
  // Databases and ORMs.
  { label: "PostgreSQL", kind: "database", words: ["postgresql", "postgres"], uses: ["postgresql"] },
  { label: "MySQL", kind: "database", words: ["mysql", "mariadb"], uses: ["mysql"] },
  { label: "SQLite", kind: "database", words: ["sqlite"], uses: ["sqlite"] },
  { label: "SQL Server", kind: "database", words: ["sql server", "mssql", "t-sql"], uses: ["mssql"] },
  { label: "Oracle", kind: "database", names: ["Oracle"], uses: ["oracle"] },
  { label: "MongoDB", kind: "database", words: ["mongodb"], uses: ["mongodb"] },
  { label: "Redis", kind: "database", words: ["redis"], uses: ["redis"] },
  { label: "DynamoDB", kind: "database", words: ["dynamodb"], uses: ["dynamodb"] },
  { label: "Elasticsearch", kind: "database", words: ["elasticsearch", "opensearch"], uses: ["elasticsearch"] },
  { label: "a vector database", kind: "database", words: ["pinecone", "weaviate", "qdrant", "milvus", "pgvector", "chromadb"], uses: ["pinecone", "weaviate", "qdrant", "milvus", "pgvector", "chromadb"] },
  { label: "a data warehouse", kind: "database", words: ["snowflake", "bigquery", "clickhouse", "duckdb"], uses: ["snowflake", "bigquery", "clickhouse", "duckdb"] },
  { label: "Prisma", kind: "orm", words: ["prisma"], uses: ["prisma"] },
  { label: "Drizzle", kind: "orm", words: ["drizzle"], uses: ["drizzle-orm"] },
  { label: "TypeORM", kind: "orm", words: ["typeorm"], uses: ["typeorm"] },
  { label: "Sequelize", kind: "orm", words: ["sequelize"], uses: ["sequelize"] },
  { label: "Mongoose", kind: "orm", words: ["mongoose"], uses: ["mongoose"] },
  { label: "SQLAlchemy", kind: "orm", words: ["sqlalchemy"], uses: ["sqlalchemy", "sqlmodel"] },
  // Tools: test runners, styling, bundlers, package managers, CI.
  { label: "Jest", kind: "test", words: ["jest"], uses: ["jest"] },
  { label: "Vitest", kind: "test", words: ["vitest"], uses: ["vitest"] },
  { label: "Mocha", kind: "test", words: ["mocha"], uses: ["mocha"] },
  { label: "pytest", kind: "test", words: ["pytest"], uses: ["pytest"] },
  { label: "Tailwind", kind: "css", words: ["tailwind", "tailwindcss"], uses: ["tailwindcss"] },
  { label: "UnoCSS", kind: "css", words: ["unocss"], uses: ["unocss"] },
  { label: "Bootstrap", kind: "css", names: ["Bootstrap"], uses: ["bootstrap"] },
  { label: "Vite", kind: "bundler", words: ["vite"], uses: ["vite"] },
  { label: "webpack", kind: "bundler", words: ["webpack"], uses: ["webpack"] },
  { label: "npm", kind: "package-manager", words: ["npm"], uses: ["npm", "pnpm", "yarn", "bun"] },
  { label: "pnpm", kind: "package-manager", words: ["pnpm"], uses: ["pnpm"] },
  { label: "Yarn", kind: "package-manager", words: ["yarn"], uses: ["yarn"] },
  { label: "uv", kind: "package-manager", words: ["uv"], uses: ["uv"] },
  { label: "Poetry", kind: "package-manager", names: ["Poetry"], uses: ["poetry"] },
  { label: "Turborepo", kind: "package-manager", words: ["turborepo"], uses: ["turbo"] },
  { label: "Nx", kind: "package-manager", names: ["Nx"], uses: ["nx"] },
  { label: "GitHub Actions", kind: "ci", words: ["github actions", "github-actions"], uses: ["github-actions"] },
  { label: "GitLab CI", kind: "ci", words: ["gitlab"], uses: ["gitlab-ci"] },
  { label: "Jenkins", kind: "ci", words: ["jenkins", "jenkinsfile"], uses: ["jenkins"] },
  { label: "CircleCI", kind: "ci", words: ["circleci"], uses: ["circleci"] },
  { label: "Azure Pipelines", kind: "ci", words: ["azure pipelines", "azure devops"], uses: ["azure-pipelines"] },
  // Clouds and hosting.
  { label: "AWS", kind: "cloud", words: ["aws", "aws lambda"], uses: ["aws-sdk", "aws-cdk-lib", "boto3", "aws"] },
  { label: "Google Cloud", kind: "cloud", words: ["gcp", "google cloud", "firebase", "firestore"], uses: ["google-cloud", "firebase", "firebase-admin"] },
  { label: "Azure", kind: "cloud", words: ["azure"], uses: ["azure"] },
  { label: "Cloudflare", kind: "cloud", words: ["cloudflare", "wrangler"], uses: ["cloudflare", "wrangler"] },
  { label: "Vercel", kind: "cloud", words: ["vercel"], uses: ["vercel"] },
  { label: "Netlify", kind: "cloud", words: ["netlify"], uses: ["netlify"] },
  { label: "Supabase", kind: "cloud", words: ["supabase"], uses: ["supabase", "supabase-js"] },
  { label: "Kubernetes", kind: "cloud", words: ["kubernetes", "k8s"], names: ["Helm"], uses: ["kubernetes"] },
  { label: "Terraform", kind: "cloud", words: ["terraform"], uses: ["terraform"] },
  { label: "Kafka", kind: "cloud", words: ["kafka"], uses: ["kafkajs", "kafka-python", "confluent-kafka"] },
  // Products and services: a skill about one is no use to a project that does not use it.
  { label: "Hugging Face", kind: "product", words: ["hugging face", "huggingface", "transformers.js", "gradio"], uses: ["huggingface", "huggingface-hub", "transformers", "gradio"] },
  { label: "OpenAI", kind: "product", words: ["openai", "chatgpt"], uses: ["openai"] },
  { label: "the Anthropic API", kind: "product", words: ["anthropic"], uses: ["anthropic", "anthropic-ai"] },
  { label: "Gemini", kind: "product", words: ["gemini api", "google genai"], uses: ["google-genai", "genai", "generative-ai"] },
  { label: "Microsoft 365", kind: "product", words: ["m365", "microsoft 365", "sharepoint", "microsoft teams", "office add-in", "copilot studio", "microsoft graph"], uses: ["microsoft-graph", "m365"] },
  { label: "Adobe", kind: "product", words: ["adobe", "after effects", "photoshop", "indesign"], uses: [] },
  { label: "Stripe", kind: "product", words: ["stripe"], uses: ["stripe"] },
  { label: "PayPal", kind: "product", words: ["paypal"], uses: ["paypal"] },
  { label: "Shopify", kind: "product", words: ["shopify"], uses: ["shopify"] },
  { label: "Salesforce", kind: "product", words: ["salesforce"], uses: ["salesforce"] },
  { label: "Sentry", kind: "product", words: ["sentry"], uses: ["sentry", "sentry-sdk"] },
  { label: "Datadog", kind: "product", words: ["datadog"], uses: ["datadog", "dd-trace"] },
  { label: "Temporal", kind: "product", words: ["temporal.io", "temporalio"], names: ["Temporal"], uses: ["temporalio", "temporal"] },
  { label: "Streamlit", kind: "product", words: ["streamlit"], uses: ["streamlit"] },
  { label: "Figma", kind: "product", words: ["figma"], uses: ["figma"] },
  { label: "Notion", kind: "product", names: ["Notion"], uses: ["notionhq", "notion-client"] },
  { label: "Slack", kind: "product", words: ["slack app", "slack bot", "slack api"], uses: ["slack", "bolt"] },
  { label: "Jira", kind: "product", words: ["jira", "confluence", "atlassian"], uses: ["atlassian"] },
  { label: "a browser extension", kind: "product", words: ["chrome extension", "browser extension"], uses: [] },
  // Data and science.
  { label: "pandas", kind: "data", words: ["pandas", "jupyter"], uses: ["pandas", "jupyter", "notebook"] },
  { label: "PyTorch", kind: "data", words: ["pytorch"], uses: ["torch"] },
  { label: "TensorFlow", kind: "data", words: ["tensorflow"], uses: ["tensorflow"] },
  { label: "Nextflow", kind: "data", words: ["nextflow", "nf-core"], uses: ["nextflow"] },
];

/** Files that show a tool the project uses: [path, term, label]. */
const FILE_SIGNALS: Array<[RegExp, string, string]> = [
  [/(^|\/)pnpm-(lock|workspace)\.yaml$/, "pnpm", "pnpm"],
  [/(^|\/)yarn\.lock$/, "yarn", "Yarn"],
  [/(^|\/)bun\.lockb?$/, "bun", "Bun"],
  [/(^|\/)uv\.lock$/, "uv", "uv"],
  [/(^|\/)poetry\.lock$/, "poetry", "Poetry"],
  [/^\.gitlab-ci\.yml$/, "gitlab-ci", "GitLab CI"],
  [/(^|\/)Jenkinsfile$/, "jenkins", "Jenkins"],
  [/^\.circleci\//, "circleci", "CircleCI"],
  [/^azure-pipelines\.ya?ml$/, "azure-pipelines", "Azure Pipelines"],
  [/(^|\/)vercel\.json$/, "vercel", "Vercel"],
  [/(^|\/)netlify\.toml$/, "netlify", "Netlify"],
  [/(^|\/)wrangler\.(toml|jsonc?)$/, "cloudflare", "Cloudflare"],
  [/\.(nf|nextflow)$|(^|\/)nextflow\.config$/, "nextflow", "Nextflow"],
];
/** CI systems: any of them also means the project has CI. */
const CI_TERMS = ["github-actions", "gitlab-ci", "jenkins", "circleci", "azure-pipelines"];
/** Database drivers (npm and Python), by the database they reach. */
const DATABASE_DEPS: Record<string, string> = {
  pg: "postgresql", postgres: "postgresql", "@neondatabase/serverless": "postgresql", "@vercel/postgres": "postgresql", psycopg: "postgresql", psycopg2: "postgresql", "psycopg2-binary": "postgresql", "psycopg-binary": "postgresql", asyncpg: "postgresql",
  mysql: "mysql", mysql2: "mysql", pymysql: "mysql", mysqlclient: "mysql", aiomysql: "mysql",
  sqlite3: "sqlite", "better-sqlite3": "sqlite", "@libsql/client": "sqlite", aiosqlite: "sqlite",
  mssql: "mssql", tedious: "mssql", pyodbc: "mssql", "mssql-python": "mssql",
  mongodb: "mongodb", mongoose: "mongodb", pymongo: "mongodb", motor: "mongodb",
  redis: "redis", ioredis: "redis",
};
const LABEL: Record<string, string> = { postgresql: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", mssql: "SQL Server", mongodb: "MongoDB", redis: "Redis" };
/** ORMs and query builders for SQL databases. */
const SQL_DEPS = new Set(["prisma", "@prisma/client", "drizzle-orm", "typeorm", "sequelize", "knex", "kysely", "@mikro-orm/core", "sqlalchemy", "sqlmodel", "alembic", "django", "peewee", "tortoise-orm"]);
/** Frontend frameworks: a project that depends on one has a frontend. */
const FRONTEND_DEPS = new Set(["react", "react-dom", "vue", "svelte", "@angular/core", "solid-js", "preact", "next", "nuxt", "astro", "@sveltejs/kit", "lit"]);

const DEP_STOP = new Set(["core", "parser", "client", "server", "types", "utils", "util", "cli", "sdk", "node", "test", "tests", "app", "api", "dom", "lib", "plugin", "standard", "web", "ui", "shared", "common", "config"]);

/** What changehop can see about the project: languages, frameworks and libraries, and its API. */
export function projectSignals(db: Db, worktree: string): Signal[] {
  const signals = new Map<string, Signal>();
  const add = (term: string, label: string, evidence: string) => {
    if (!signals.has(term)) signals.set(term, { term, label, evidence });
  };
  const list = tryGit(worktree, ["-c", "core.quotePath=false", "ls-files", "-co", "--exclude-standard"]) ?? "";
  const files = list.split("\n").filter((f) => f && !f.startsWith("node_modules/") && !f.includes("/node_modules/") && !isDataPath(f));
  const counts = new Map<string, number>();
  for (const f of files) {
    const ext = f.split(".").at(-1)!.toLowerCase();
    const hit = EXT[ext];
    if (hit) counts.set(hit[0], (counts.get(hit[0]) ?? 0) + 1);
    const base = f.split("/").at(-1)!;
    if (/^Dockerfile|^docker-compose/i.test(base)) add("docker", "Docker", base);
    if (f.startsWith(".github/workflows/")) add("github-actions", "GitHub Actions", ".github/workflows/");
    const file = FILE_SIGNALS.find(([re]) => re.test(f));
    if (file) add(file[1], file[2], f);
  }
  for (const term of CI_TERMS) if (signals.has(term)) add("ci", "CI", signals.get(term)!.evidence);
  for (const [term, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    const label = Object.values(EXT).find(([t]) => t === term)![1];
    add(term, label, `${n} ${label} file${n === 1 ? "" : "s"}`);
  }
  if (counts.has("html") || counts.has("vue") || counts.has("svelte")) add("frontend", "frontend", "web pages in the repository");
  const deps: Array<{ name: string; file: string }> = [];
  for (const f of files.filter((x) => x.split("/").at(-1) === "package.json")) {
    let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    try {
      pkg = JSON.parse(readFileSync(join(worktree, f), "utf8"));
    } catch {
      continue;
    }
    add("node", "Node.js", f);
    for (const [dep, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (dep.startsWith("@types/") || /^(workspace|file|link):/.test(String(version))) continue; // the project's own packages
      deps.push({ name: dep.toLowerCase(), file: f });
      const scope = dep.match(/^@([^/]+)\//)?.[1]?.toLowerCase();
      const bare = dep.replace(/^@[^/]+\//, "").toLowerCase();
      for (const term of [bare, scope]) if (term && term.length >= 3 && !DEP_STOP.has(term)) add(term, dep, f);
    }
  }
  for (const f of files.filter((x) => /^requirements[^/]*\.txt$/.test(x.split("/").at(-1)!) || x.split("/").at(-1) === "pyproject.toml")) {
    let text: string;
    try {
      text = readFileSync(join(worktree, f), "utf8");
    } catch {
      continue;
    }
    for (const dep of pythonDependencies(text, f.endsWith(".toml"))) {
      deps.push({ name: dep, file: f });
      if (!DEP_STOP.has(dep)) add(dep, dep, f);
    }
    if (f.endsWith(".toml") && /^\[tool\.poetry\]/m.test(text)) add("poetry", "Poetry", f);
  }
  // What the dependencies say about the project: its database, and a frontend.
  for (const { name, file } of deps) {
    const db = DATABASE_DEPS[name];
    if (db) add(db, LABEL[db]!, `${name} in ${file}`);
    if (SQL_DEPS.has(name) || (db && db !== "mongodb" && db !== "redis")) add("sql", "SQL database", `${name} in ${file}`);
    if (FRONTEND_DEPS.has(name)) add("frontend", "frontend", `${name} in ${file}`);
  }
  for (const f of files) {
    const base = f.split("/").at(-1)!;
    if (base !== "schema.prisma" && !/^(docker-)?compose[^/]*\.ya?ml$/.test(base)) continue;
    let text: string;
    try {
      text = readFileSync(join(worktree, f), "utf8");
    } catch {
      continue;
    }
    const engine = base === "schema.prisma" ? text.match(/provider\s*=\s*"(postgresql|mysql|sqlite|sqlserver|mongodb|cockroachdb)"/)?.[1] : text.match(/^\s*image:\s*["']?(?:[\w.-]+\/)?(postgres|mysql|mariadb|mongo|redis)\b/m)?.[1];
    const db = engine && { postgresql: "postgresql", cockroachdb: "postgresql", postgres: "postgresql", mysql: "mysql", mariadb: "mysql", sqlite: "sqlite", sqlserver: "mssql", mongodb: "mongodb", mongo: "mongodb", redis: "redis" }[engine];
    if (!db) continue;
    add(db, LABEL[db]!, f);
    if (db !== "mongodb" && db !== "redis") add("sql", "SQL database", f);
  }
  // The package manager: other ones are other stacks. No lockfile of another one means npm or pip.
  if (signals.has("node") && !["pnpm", "yarn", "bun"].some((t) => signals.has(t))) add("npm", "npm", "package.json, with no pnpm, Yarn or Bun lockfile");
  if (deps.some((d) => !d.file.endsWith("package.json")) && !["uv", "poetry"].some((t) => signals.has(t))) add("pip", "pip", "Python requirements, with no uv or Poetry lockfile");
  const api = (db.prepare("SELECT count(DISTINCT change_seq) AS n FROM change_endpoints").get() as { n: number }).n;
  if (api) add("api", "API", `${api} API change${api === 1 ? "" : "s"} published through changehop`);
  else {
    // No published changes yet: look for route definitions in server code.
    for (const f of files.filter((x) => /\.(js|ts|mjs|cjs)$/.test(x)).slice(0, 400)) {
      let text: string;
      try {
        const path = join(worktree, f);
        if (statSync(path).size > 512 * 1024) continue;
        text = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      if (!looksLikeServerCode(text)) continue;
      const n = extractRoutes(text, f).length;
      if (n) {
        add("api", "API", `${n} API route${n === 1 ? "" : "s"} in ${f}`);
        break;
      }
    }
  }
  return [...signals.values()];
}

/** Package names from requirements.txt lines, or from a pyproject.toml's dependency lists. */
export function pythonDependencies(text: string, toml: boolean): string[] {
  const names: string[] = [];
  const add = (spec: string) => {
    const m = spec.trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
    if (m && m[1]!.toLowerCase() !== "python") names.push(m[1]!.toLowerCase().replace(/[._]/g, "-"));
  };
  if (!toml) {
    for (const line of text.split("\n")) if (!/^\s*(#|-)/.test(line)) add(line);
    return names;
  }
  // PEP 621: dependencies = ["fastapi>=0.1", ...] (and optional-dependencies lists).
  for (const m of text.matchAll(/^\s*[\w-]*dependencies\s*=\s*\[([\s\S]*?)\]/gm)) for (const q of m[1]!.matchAll(/["']([^"']+)["']/g)) add(q[1]!);
  // Poetry: [tool.poetry.dependencies] / [tool.poetry.group.dev.dependencies] tables.
  for (const m of text.matchAll(/^\[tool\.poetry\.(?:group\.[\w-]+\.)?(?:dev-)?dependencies\]\s*\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm)) {
    for (const line of m[1]!.split("\n")) if (/^\s*[A-Za-z0-9]/.test(line) && line.includes("=")) add(line.split("=")[0]!);
  }
  return names;
}

function mentions(text: string, word: string): boolean {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9#.])${esc}(s|es)?($|[^a-z0-9#])`).test(text);
}

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a skill mentions one of the project's facts. */
function mentionsSignal(skill: Skill, term: string): boolean {
  const text = NOT_ABOUT[term] ? skill.text.replace(NOT_ABOUT[term], " ") : skill.text;
  const aliases = ALIASES[term];
  if (aliases) return aliases.some((w) => mentions(text, w));
  // A dependency named with an everyday word counts only written as the name: "Express", not "express checkout".
  const stack = STACKS.find((st) => st.names?.some((n) => n.toLowerCase() === term));
  if (stack) {
    return (
      (stack.words ?? []).some((w) => mentions(text, w)) ||
      stack.names!.some((n) => new RegExp(`(?<![A-Za-z0-9])${escape(n)}(?![A-Za-z0-9])`).test(skill.description) || skill.name.split("-").includes(n.toLowerCase()))
    );
  }
  return mentions(text, term);
}

/** The stacks a skill is about that this project does not use (see STACKS). */
function foreignStacks(skill: Skill, terms: Set<string>): string[] {
  const text = Object.values(NOT_ABOUT).reduce((t, re) => t.replace(re, " "), skill.text);
  const nameParts = skill.name.split("-");
  const nameText = nameParts.join(" ");
  // Capitalised mid-sentence: "in Go", "a React app". At a sentence start "Go" and "Express" are verbs.
  const capitalised = (n: string) =>
    nameParts.includes(n.toLowerCase()) ||
    [...skill.description.matchAll(new RegExp(`(?<![A-Za-z0-9])${escape(n)}(?![A-Za-z0-9])`, "g"))].some((m) => !/(^|[.!?:]\s*)$/.test(skill.description.slice(0, m.index).trimEnd()) && m.index > 0);
  const named = (st: Stack) => (st.words ?? []).some((w) => mentions(text, w)) || (st.names ?? []).some(capitalised);
  const inName = (st: Stack) => [...(st.words ?? []), ...(st.names ?? [])].some((w) => mentions(nameText, w.toLowerCase()));
  const used = (st: Stack) => st.uses.some((u) => terms.has(u));
  const kindsUsed = new Set(STACKS.filter(used).map((st) => st.kind));
  const hits = STACKS.filter(named);
  return hits
    .filter((st) => !used(st) && (!OPEN_KINDS.has(st.kind) || kindsUsed.has(st.kind)))
    .filter((st) => {
      if (inName(st)) return true;
      const sameKind = hits.filter((h) => h.kind === st.kind);
      return sameKind.length < 3 && !sameKind.some(used);
    })
    .map((st) => st.label);
}

/**
 * Common names with the shape of a product name that are not about one product:
 * standards, protocols, platforms every project touches, and short forms.
 */
const GENERAL_NAMES = new Set(
  [
    "GitHub", "JavaScript", "TypeScript", "OAuth", "OpenID", "WebSocket", "WebRTC", "WebAssembly", "WebGL", "WebGPU", "DevOps", "DevSecOps", "MLOps", "GitOps",
    "FinOps", "SecOps", "PowerShell", "VoiceOver", "TalkBack", "OpenTelemetry", "YouTube", "LinkedIn", "PyPI", "NuGet", "macOS", "iOS", "iPadOS", "iPhone", "iPad",
    "PostgreSQL", "MySQL", "NoSQL", "SQLite", "GraphQL", "OpenAPI", "AsyncAPI", "JSDoc", "TSDoc", "SaaS", "PaaS", "IaaS", "IoT", "eBPF", "ReDoS", "JSON",
    "i18n", "l10n", "a11y", "e2e", "b2b", "b2c", "p2p", "k8s", "base64", "utf8", "sha256", "x86", "arm64", "es2022", "es6", "http2", "http3", "oauth2",
  ].map((n) => n.toLowerCase()),
);

/** A name a project could not have unless changehop knows it: mixed case (PlanetScale, tRPC), letters around digits (n8n), or a ".js" library (Three.js). */
const PRODUCT_SHAPE = (t: string) =>
  !/^v\d+[a-z]*\d*$/i.test(t) && // a version, such as v1beta
  ((/^[A-Z]/.test(t) && (/[a-z][A-Z]/.test(t) || /^[A-Z]{2,}[a-z]{2,}/.test(t))) ||
    /^[a-z]+[A-Z]{2,}[a-z]*$/.test(t) ||
    /^[A-Za-z]+\d+[A-Za-z]+$/.test(t) ||
    /^[A-Za-z]+\.js$/i.test(t));

/**
 * Names in a skill's description that changehop has no entry for and that look
 * like what the skill is about ("Query PlanetScale Insights…", a "neon-postgres"
 * skill that says "Postgres on Neon"). A skill about one of these is no use to
 * a project unless the project uses it, and changehop would have seen that.
 *
 * Only names that are probably the subject count: one in the skill's own name,
 * in the first sentence, or used twice. A name listed next to a stack or a
 * word changehop knows ("Jest, Pytest, JUnit or Vitest", "Cache-Control, ETag and
 * Last-Modified headers on HTTP responses") is one of several options or a
 * detail, so it does not count. A capitalised everyday word ("Neon", "Sanity", "Clerk") counts only
 * when it is also a part of the skill's name, written alone mid-sentence: "Core
 * Web Vitals" is a phrase, not a product.
 */
function unknownNames(skill: Skill, isKnown: (w: string) => boolean, isFact: (w: string) => boolean, startsKnown: (w: string) => boolean): string[] {
  const nameParts = new Set(skill.name.split("-"));
  const sentences = skill.description.split(/(?<=[.!?])\s+|\n+/);
  const tokenRe = /[A-Za-z][A-Za-z0-9]*(?:\.js)?/g;
  const found = new Map<string, number>();
  const subjects = new Set<string>();
  sentences.forEach((sentence, si) => {
    const tokens = [...sentence.matchAll(tokenRe)].map((m) => ({ t: m[0], at: m.index }));
    const words = tokens.filter((x) => /^[A-Za-z]/.test(x.t));
    // Title Case text capitalises everything: say nothing about it.
    const mid = words.slice(1);
    const titleCase = mid.length >= 4 && mid.filter((x) => /^[A-Z][a-z]/.test(x.t)).length / mid.length > 0.4;
    tokens.forEach((x, i) => {
      const t = x.t.replace(/'s$/, "");
      const lower = t.toLowerCase();
      if (isKnown(lower) || isKnown(lower.replace(/\.js$/, "")) || startsKnown(t.split(/(?<=[a-z])(?=[A-Z])/)[0]!.toLowerCase())) return;
      const atStart = i === 0 || /[:"'“(]\s*$/.test(sentence.slice(0, x.at));
      // Next to another capitalised word ("Core Web Vitals", "Sanity Studio"): a phrase, not a lone name.
      const capRun = (j: number) => {
        const y = tokens[j];
        if (!y || !/^[A-Z][a-z]/.test(y.t)) return false;
        const [first, second] = j < i ? [y, x] : [x, y];
        return sentence.slice(first.at + first.t.length, second.at) === " ";
      };
      const shaped = PRODUCT_SHAPE(t);
      const everyday = !shaped && !titleCase && /^[A-Z][a-z]{2,}$/.test(t) && i > 0 && !atStart && nameParts.has(lower) && !capRun(i - 1) && !capRun(i + 1);
      if (!shaped && !everyday) return;
      // One item in a list whose other items include a stack or word changehop knows.
      const segment = sentence.replace(/\(\)/g, "").split(/[;:()[\]—–]|\s-\s/).find((seg) => seg.includes(x.t)) ?? sentence;
      const items = segment.split(/,|\bor\b|\band\b|\//);
      const own = items.find((it) => it.includes(x.t));
      const peers = items.some((it) => it !== own && [...it.matchAll(tokenRe)].some((m) => isFact(m[0].toLowerCase())));
      if (peers && !nameParts.has(lower)) return;
      found.set(t, (found.get(t) ?? 0) + 1);
      if (everyday || nameParts.has(lower) || si === 0 || found.get(t)! >= 2) subjects.add(t);
    });
  });
  return [...subjects].slice(0, 2);
}

export interface Suggestion {
  skill: Skill;
  /** The project facts the skill mentions, most telling first. */
  reasons: Signal[];
}

export interface LeftOut extends Suggestion {
  /** Stacks the skill is about that changehop does not see in this project. */
  foreign: string[];
}

/**
 * Skills that mention something about this project, best first. Skills that
 * mention it but are about a stack the project does not use are left out,
 * with the reason.
 */
export function suggest(skills: Skill[], signals: Signal[]): { fits: Suggestion[]; leftOut: LeftOut[]; others: Skill[] } {
  const terms = new Set(signals.map((s) => s.term));
  // Names changehop has an entry for, whole: stacks, the project's facts and dependencies, and the words for them.
  const stackNames = new Set(STACKS.flatMap((st) => [...(st.words ?? []), ...(st.names ?? [])].map((w) => w.toLowerCase())));
  const projectNames = new Set(signals.flatMap((s) => [s.term, s.label.toLowerCase()]));
  const aliasNames = new Set(Object.values(ALIASES).flat());
  // Parts of those names ("Hugging" in "Hugging Face") are not unknown names either, but they are not facts on their own.
  const parts = new Set([...stackNames, ...projectNames, ...aliasNames].flatMap((w) => w.split(/[\s/@.-]+/)).filter((w) => w.length >= 3));
  const isFact = (w: string) => stackNames.has(w) || projectNames.has(w) || aliasNames.has(w);
  const isKnown = (w: string) => isFact(w) || parts.has(w) || GENERAL_NAMES.has(w);
  // "PrismaClient" in a Prisma project: a name that starts with a stack or a dependency.
  const startsKnown = (w: string) => stackNames.has(w) || projectNames.has(w);
  const fits: Suggestion[] = [];
  const leftOut: LeftOut[] = [];
  const others: Skill[] = [];
  for (const skill of skills) {
    const reasons = signals.filter((s) => mentionsSignal(skill, s.term));
    if (!reasons.length) {
      others.push(skill);
      continue;
    }
    const foreign = [...foreignStacks(skill, terms), ...unknownNames(skill, isKnown, isFact, startsKnown)];
    if (foreign.length) leftOut.push({ skill, reasons, foreign });
    else fits.push({ skill, reasons });
  }
  fits.sort((a, b) => b.reasons.length - a.reasons.length || a.skill.name.localeCompare(b.skill.name));
  return { fits, leftOut, others };
}

// ---------------------------------------------------------------- agents' skill folders

/** One agent's project skill folders (relative to the worktree), from its adapter. */
export interface AgentSkillDirs {
  agentId: string;
  /** Where changehop puts a skill for this agent. */
  install: string;
  /** Every project folder the agent loads skills from, `install` included. */
  reads: string[];
}

export interface InstalledRecord {
  name: string;
  source: string;
  sourceRev: string | null;
  folder: string;
  installedAt: string;
}

export interface AgentSkill {
  name: string;
  description: string;
  /** Relative to the worktree, e.g. "<agent folder>/skills/api-design". */
  folder: string;
  installed: InstalledRecord | null;
}

function installRecord(db: Db, worktree: string, folder: string): InstalledRecord | null {
  const r = db
    .prepare("SELECT name, source, source_rev, folder, installed_at FROM skill_installs WHERE worktree = ? AND folder = ? ORDER BY seq DESC LIMIT 1")
    .get(worktree, folder) as { name: string; source: string; source_rev: string | null; folder: string; installed_at: string } | undefined;
  return r ? { name: r.name, source: r.source, sourceRev: r.source_rev, folder: r.folder, installedAt: r.installed_at } : null;
}

/** The skills each agent loads from this checkout, read from its skill folders. */
export function skillsOnDisk(db: Db, worktree: string, agents: AgentSkillDirs[]): Map<string, AgentSkill[]> {
  const byAgent = new Map<string, AgentSkill[]>();
  for (const a of agents) {
    const found: AgentSkill[] = [];
    for (const dir of a.reads) {
      const abs = join(worktree, dir);
      if (!existsSync(abs)) continue;
      for (const name of readdirSync(abs).sort()) {
        const md = join(abs, name, "SKILL.md");
        if (!existsSync(md)) continue;
        const front = parseFrontmatter(readFileSync(md, "utf8")) ?? {};
        const folder = `${dir}/${name}`;
        found.push({
          name: typeof front.name === "string" && front.name ? front.name : name,
          description: typeof front.description === "string" ? front.description : "",
          folder,
          installed: installRecord(db, worktree, folder),
        });
      }
    }
    byAgent.set(a.agentId, found);
  }
  return byAgent;
}

/** Skills each agent said it used, with the changes it named them in. */
/** `withPending: false` leaves out pending changes, for a shell that may be an agent's. */
export function skillsUsed(db: Db, withPending = true): Map<string, Array<{ skill: string; changes: string[] }>> {
  const rows = db
    .prepare(`SELECT c.from_agent AS agent, s.skill AS skill, c.seq AS seq FROM change_skills s JOIN changes c ON c.seq = s.change_seq ${withPending ? "" : "WHERE c.status != 'pending'"} ORDER BY c.seq`)
    .all() as Array<{ agent: string; skill: string; seq: number }>;
  const out = new Map<string, Array<{ skill: string; changes: string[] }>>();
  for (const r of rows) {
    const list = out.get(r.agent) ?? [];
    const entry = list.find((e) => e.skill === r.skill) ?? (list.push({ skill: r.skill, changes: [] }), list.at(-1)!);
    entry.changes.push(`c${r.seq}`);
    out.set(r.agent, list);
  }
  return out;
}

// ---------------------------------------------------------------- install

export interface InstallPlan {
  skill: Skill;
  worktree: string;
  /** Folders to create, e.g. "<agent folder>/skills/api-design", with every agent that will load it. */
  targets: Array<{ folder: string; agents: string[] }>;
  /** Files to write, relative to the worktree. */
  files: string[];
  /** Agents asked for that already load a skill with this name, and from where. */
  alreadyHave: Array<{ agentId: string; folder: string }>;
  /** Agents not asked for that will load it too, because they read a chosen folder. */
  alsoSees: string[];
  /** Agents asked for that changehop cannot reach (every folder they read is taken by something else). */
  blocked: Array<{ agentId: string; reason: string }>;
}

/**
 * Choose as few folders as possible so that every agent in `want` loads the
 * skill. Prefer each agent's own install folder, and folders that agents
 * not asked for do not read.
 */
export function planInstall(skill: Skill, worktree: string, agents: AgentSkillDirs[], want: string[]): InstallPlan {
  const plan: InstallPlan = { skill, worktree, targets: [], files: [], alreadyHave: [], alsoSees: [], blocked: [] };
  const byId = new Map(agents.map((a) => [a.agentId, a]));
  const has = (dir: string) => existsSync(join(worktree, dir, skill.name, "SKILL.md"));
  const taken = (dir: string) => existsSync(join(worktree, dir, skill.name)) && !has(dir);
  let need: string[] = [];
  for (const id of want) {
    const a = byId.get(id);
    if (!a) continue;
    const there = a.reads.find(has);
    if (there) plan.alreadyHave.push({ agentId: id, folder: `${there}/${skill.name}` });
    else need.push(id);
  }
  const installDirs = new Set(agents.map((a) => a.install));
  while (need.length) {
    const candidates = [...new Set(need.flatMap((id) => byId.get(id)!.reads))].filter((d) => !taken(d));
    if (!candidates.length) {
      for (const id of need) plan.blocked.push({ agentId: id, reason: `every folder it reads skills from already has a "${skill.name}" folder that is not a skill` });
      break;
    }
    const readers = (d: string) => agents.filter((a) => a.reads.includes(d)).map((a) => a.agentId);
    const score = (d: string) => {
      const r = readers(d);
      return [r.filter((id) => need.includes(id)).length, need.some((id) => byId.get(id)!.install === d) ? 1 : 0, installDirs.has(d) ? 1 : 0, -r.filter((id) => !want.includes(id)).length];
    };
    const best = candidates.reduce((x, y) => {
      const [a, b] = [score(x), score(y)];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i]! > a[i]! ? y : x;
      return x;
    });
    const r = readers(best);
    plan.targets.push({ folder: `${best}/${skill.name}`, agents: r });
    need = need.filter((id) => !r.includes(id));
  }
  const reached = new Set(plan.targets.flatMap((t) => t.agents));
  plan.alsoSees = [...reached].filter((id) => !want.includes(id) && !plan.alreadyHave.some((h) => h.agentId === id));
  plan.files = plan.targets.flatMap((t) => skill.files.map((f) => `${t.folder}/${f.path}`));
  return plan;
}

/**
 * Copy the skill's files. Only reads and writes bytes: nothing in the skill
 * is run, and existing files are never overwritten.
 */
export function install(db: Db, plan: InstallPlan): string[] {
  for (const file of plan.files) {
    if (existsSync(join(plan.worktree, file))) {
      throw new BridgeError(`${file} already exists, so changehop did not install anything.`, "Remove that folder yourself if you want to replace it, then run the install again.");
    }
  }
  const written: string[] = [];
  for (const t of plan.targets) {
    for (const f of plan.skill.files) {
      const to = join(plan.worktree, t.folder, ...f.path.split("/"));
      if (!isInside(plan.worktree, to)) throw new BridgeError(`Refusing to write outside the repository: ${to}.`, "Report this skill to its source; nothing was installed beyond this point.");
      targetInProject(to); // also through links
      mkdirSync(join(to, ".."), { recursive: true });
      writeFileSync(to, readFileSync(join(plan.skill.dir, ...f.path.split("/"))), { mode: f.executable ? 0o755 : 0o644, flag: "wx" });
      written.push(relative(plan.worktree, to).split(sep).join("/"));
    }
  }
  transaction(db, () => {
    const add = db.prepare("INSERT INTO skill_installs (name, source, source_rev, worktree, folder, files, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const t of plan.targets) {
      add.run(plan.skill.name, plan.skill.source.location, plan.skill.source.commit, plan.worktree, t.folder, JSON.stringify(plan.skill.files.map((f) => f.path)), now());
    }
  });
  return written;
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** The skills in the catalog with this name; the CLI asks which one when there are several. */
export function findByName(catalog: Catalog, name: string, sourceRef?: string): Skill {
  const matches = catalog.skills.filter((s) => s.name === name && (!sourceRef || String(s.source.seq) === sourceRef.replace(/^#/, "") || s.source.location === sourceRef));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new BridgeError(
      `${matches.length} sources have a skill called "${name}".`,
      `Pick one with --source: ${matches.map((m) => `--source ${m.source.seq} (${m.source.location})`).join(", ")}.`,
    );
  }
  const skipped = catalog.skipped.find((s) => s.pathInSource.split("/").at(-1) === name);
  if (skipped) throw new BridgeError(`changehop cannot install "${name}": ${skipped.reason}`, "Pick another skill, or ask its author to fix it.");
  throw new BridgeError(
    `No approved source has a skill called "${name}".`,
    catalog.unfetched.length ? "Run `changehop skills fetch` to download your git sources, then `changehop skills` to see what is there." : "Run `changehop skills --all` to see every skill in your sources.",
  );
}
