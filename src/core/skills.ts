/**
 * Skill suggestions. bridge reads Agent Skills (folders with a SKILL.md)
 * from sources the developer approved, suggests the ones that fit this
 * project, and copies one into the agents' skill folders only after the
 * developer confirms in a terminal (the CLI asks). Installing only copies
 * files: bridge never runs anything from a skill.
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
  /** Files an agent could run: under scripts/, executable, or a script type. bridge never runs them. */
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
  if (!description) return skip("it has no description, so bridge cannot say what it does.");
  const { files, links } = listFiles(dir);
  if (links.length) return skip(`it contains symbolic links (${links.slice(0, 3).join(", ")}), which bridge does not copy.`);
  if (files.length > MAX_FILES) return skip(`it has ${files.length} files (bridge copies at most ${MAX_FILES}).`);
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
    } catch {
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
  if (!raw) throw new BridgeError("A skill source needs a location.", "Give a git URL (https://github.com/…) or a folder, e.g. `bridge skills sources add ~/my-skills`.");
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
      sources.length ? `Run \`bridge skills sources\` to see them; use the number, e.g. \`${sources[0]!.seq}\`.` : "No sources are approved yet. Add one with `bridge skills sources add <git URL or folder>`.",
    );
  }
  return found;
}

export function removeSource(db: Db, source: SkillSource): void {
  db.prepare("DELETE FROM skill_sources WHERE seq = ?").run(source.seq);
}

/** Where a git source is kept after `bridge skills fetch`. */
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
 * Download (or update) a git source into .bridge/skill-sources/. Only git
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
    throw new BridgeError(`Could not fetch ${source.location}: ${detail}`, "Check the URL and your network (and that `git clone` works for it), then run `bridge skills fetch` again.");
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

/** Something about the project, with where bridge saw it. */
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
  typescript: ["typescript", "ts"],
  javascript: ["javascript", "js", "node.js", "nodejs"],
  node: ["node", "node.js", "nodejs", "npm"],
  api: ["api", "rest", "endpoint", "openapi", "http api", "route", "http", "request body", "request bodies"],
  docker: ["docker", "dockerfile", "container"],
  "github-actions": ["github actions", "github-actions", "github workflow"],
  csharp: ["c#", "csharp", ".net"],
  frontend: ["frontend", "front-end", "web ui", "web app", "web page", "website", "browser"],
  go: ["golang", "go module", "go code"],
  terraform: ["terraform"],
};

/**
 * Stacks a skill can be about. A skill that names one the project does not
 * use is left out, even if it mentions something the project has: "Scaffold a
 * REST API in Python with FastAPI" says API, but it is no use to an Express
 * app. `uses` are the signal terms that mean the project has this stack.
 */
interface Stack {
  label: string;
  /** Names that are not everyday words, matched in any case. */
  words?: string[];
  /** Names that are also everyday words ("React", "Go", "Express"): matched capitalised in the description, or as a part of the skill's name. */
  names?: string[];
  uses: string[];
}
const STACKS: Stack[] = [
  // Languages and runtimes.
  { label: "Python", words: ["python"], uses: ["python"] },
  { label: "TypeScript", words: ["typescript"], uses: ["typescript"] },
  { label: "JavaScript", words: ["javascript"], uses: ["javascript", "typescript"] },
  { label: "Node.js", words: ["node.js", "nodejs"], uses: ["node", "javascript", "typescript"] },
  { label: "Go", words: ["golang"], names: ["Go"], uses: ["go"] },
  { label: "Java", words: ["java", "spring boot", "jpa"], names: ["Spring"], uses: ["java", "kotlin"] },
  { label: "Kotlin", words: ["kotlin"], uses: ["kotlin"] },
  { label: "Android", words: ["android", "jetpack compose"], uses: ["kotlin", "java"] },
  { label: "Swift", words: ["swiftui", "ios"], names: ["Swift"], uses: ["swift"] },
  { label: "Rust", names: ["Rust"], uses: ["rust"] },
  { label: "Ruby", words: ["ruby", "rails"], uses: ["ruby"] },
  { label: "PHP", words: ["php", "laravel", "symfony", "wordpress"], uses: ["php"] },
  { label: "C#", words: ["c#", ".net", "asp.net"], names: ["Unity"], uses: ["csharp"] },
  { label: "Dart", words: ["flutter"], names: ["Dart"], uses: ["dart"] },
  { label: "Elixir", words: ["elixir"], names: ["Phoenix"], uses: ["elixir"] },
  // Frameworks and libraries, used when the project lists them as dependencies.
  { label: "React", words: ["reactjs", "react.js"], names: ["React"], uses: ["react"] },
  { label: "React Native", words: ["react native"], uses: ["react-native"] },
  { label: "Next.js", words: ["next.js", "nextjs"], uses: ["next"] },
  { label: "Vue", words: ["vue", "vue.js", "nuxt", "pinia"], uses: ["vue", "nuxt"] },
  { label: "Angular", words: ["angular"], uses: ["angular"] },
  { label: "Svelte", words: ["svelte", "sveltekit"], uses: ["svelte", "kit"] },
  { label: "Express", words: ["express.js", "expressjs"], names: ["Express"], uses: ["express"] },
  { label: "Fastify", words: ["fastify"], uses: ["fastify"] },
  { label: "Koa", words: ["koa"], uses: ["koa"] },
  { label: "NestJS", words: ["nestjs"], uses: ["nestjs"] },
  { label: "Electron", words: ["electron"], uses: ["electron"] },
  { label: "Django", words: ["django"], uses: ["django", "djangorestframework"] },
  { label: "Flask", names: ["Flask"], uses: ["flask"] },
  { label: "FastAPI", words: ["fastapi"], uses: ["fastapi"] },
  { label: "pandas", words: ["pandas", "jupyter"], uses: ["pandas", "jupyter", "notebook"] },
  { label: "PyTorch", words: ["pytorch"], uses: ["torch"] },
  { label: "TensorFlow", words: ["tensorflow"], uses: ["tensorflow"] },
  { label: "GraphQL", words: ["graphql"], names: ["Apollo"], uses: ["graphql", "apollo"] },
  { label: "gRPC", words: ["grpc", "protocol buffers", "protobuf"], uses: ["grpc", "grpc-js", "grpcio", "protobufjs"] },
  { label: "Kafka", words: ["kafka"], uses: ["kafkajs", "kafka-python", "confluent-kafka"] },
  // Platforms.
  { label: "AWS", words: ["aws", "aws lambda"], uses: ["aws-sdk", "aws-cdk-lib", "boto3", "aws"] },
  { label: "Google Cloud", words: ["gcp", "google cloud"], uses: ["google-cloud"] },
  { label: "Azure", words: ["azure"], uses: ["azure"] },
  { label: "Kubernetes", words: ["kubernetes", "k8s"], names: ["Helm"], uses: ["kubernetes"] },
  { label: "Terraform", words: ["terraform"], uses: ["terraform"] },
];

const DEP_STOP = new Set(["core", "parser", "client", "server", "types", "utils", "util", "cli", "sdk", "node", "test", "tests", "app", "api", "dom", "lib", "plugin", "standard", "web", "ui", "shared", "common", "config"]);

/** What bridge can see about the project: languages, frameworks and libraries, and its API. */
export function projectSignals(db: Db, worktree: string): Signal[] {
  const signals = new Map<string, Signal>();
  const add = (term: string, label: string, evidence: string) => {
    if (!signals.has(term)) signals.set(term, { term, label, evidence });
  };
  const list = tryGit(worktree, ["-c", "core.quotePath=false", "ls-files", "-co", "--exclude-standard"]) ?? "";
  const files = list.split("\n").filter((f) => f && !f.startsWith("node_modules/") && !f.includes("/node_modules/") && !f.startsWith(".bridge/"));
  const counts = new Map<string, number>();
  for (const f of files) {
    const ext = f.split(".").at(-1)!.toLowerCase();
    const hit = EXT[ext];
    if (hit) counts.set(hit[0], (counts.get(hit[0]) ?? 0) + 1);
    const base = f.split("/").at(-1)!;
    if (/^Dockerfile|^docker-compose/i.test(base)) add("docker", "Docker", base);
    if (f.startsWith(".github/workflows/")) add("github-actions", "GitHub Actions", ".github/workflows/");
  }
  for (const [term, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    const label = Object.values(EXT).find(([t]) => t === term)![1];
    add(term, label, `${n} ${label} file${n === 1 ? "" : "s"}`);
  }
  if (counts.has("html") || counts.has("vue") || counts.has("svelte")) add("frontend", "frontend", "web pages in the repository");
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
    for (const dep of pythonDependencies(text, f.endsWith(".toml"))) if (!DEP_STOP.has(dep)) add(dep, dep, f);
  }
  const api = (db.prepare("SELECT count(DISTINCT change_seq) AS n FROM change_endpoints").get() as { n: number }).n;
  if (api) add("api", "API", `${api} API change${api === 1 ? "" : "s"} published through bridge`);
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
      const n = extractRoutes(text).length;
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

/** The stacks a skill names that this project does not use. */
function foreignStacks(skill: Skill, terms: Set<string>): string[] {
  const nameParts = skill.name.split("-");
  // Capitalised mid-sentence: "in Go", "a React app". At a sentence start "Go" and "Express" are verbs.
  const named = (n: string) =>
    nameParts.includes(n.toLowerCase()) ||
    [...skill.description.matchAll(new RegExp(`(?<![A-Za-z0-9])${n}(?![A-Za-z0-9])`, "g"))].some((m) => !/(^|[.!?:]\s*)$/.test(skill.description.slice(0, m.index).trimEnd()) && m.index > 0);
  return STACKS.filter((st) => !st.uses.some((u) => terms.has(u)))
    .filter((st) => (st.words ?? []).some((w) => mentions(skill.text, w)) || (st.names ?? []).some(named))
    .map((st) => st.label);
}

export interface Suggestion {
  skill: Skill;
  /** The project facts the skill mentions, most telling first. */
  reasons: Signal[];
}

export interface LeftOut extends Suggestion {
  /** Stacks the skill is about that bridge does not see in this project. */
  foreign: string[];
}

/**
 * Skills that mention something about this project, best first. Skills that
 * mention it but are about a stack the project does not use are left out,
 * with the reason.
 */
export function suggest(skills: Skill[], signals: Signal[]): { fits: Suggestion[]; leftOut: LeftOut[]; others: Skill[] } {
  const terms = new Set(signals.map((s) => s.term));
  const fits: Suggestion[] = [];
  const leftOut: LeftOut[] = [];
  const others: Skill[] = [];
  for (const skill of skills) {
    const reasons = signals.filter((s) => (ALIASES[s.term] ?? [s.term]).some((w) => mentions(skill.text, w)));
    if (!reasons.length) {
      others.push(skill);
      continue;
    }
    const foreign = foreignStacks(skill, terms);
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
  /** Where bridge puts a skill for this agent. */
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
export function skillsUsed(db: Db): Map<string, Array<{ skill: string; changes: string[] }>> {
  const rows = db
    .prepare("SELECT c.from_agent AS agent, s.skill AS skill, c.seq AS seq FROM change_skills s JOIN changes c ON c.seq = s.change_seq ORDER BY c.seq")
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
  /** Agents asked for that bridge cannot reach (every folder they read is taken by something else). */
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
      throw new BridgeError(`${file} already exists, so bridge did not install anything.`, "Remove that folder yourself if you want to replace it, then run the install again.");
    }
  }
  const written: string[] = [];
  for (const t of plan.targets) {
    for (const f of plan.skill.files) {
      const to = join(plan.worktree, t.folder, ...f.path.split("/"));
      if (!isInside(plan.worktree, to)) throw new BridgeError(`Refusing to write outside the repository: ${to}.`, "Report this skill to its source; nothing was installed beyond this point.");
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
  if (skipped) throw new BridgeError(`bridge cannot install "${name}": ${skipped.reason}`, "Pick another skill, or ask its author to fix it.");
  throw new BridgeError(
    `No approved source has a skill called "${name}".`,
    catalog.unfetched.length ? "Run `bridge skills fetch` to download your git sources, then `bridge skills` to see what is there." : "Run `bridge skills --all` to see every skill in your sources.",
  );
}
