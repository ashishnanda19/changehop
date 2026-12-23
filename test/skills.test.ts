// Feature 5: skill suggestions from sources the developer approved. Done
// when: nothing is installed without the developer's yes. Installing only
// copies files; nothing in a skill is ever run.
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skillDirs } from "../src/adapters/index.js";
import { main, type Io } from "../src/cli/main.js";
import { loadChange, publishChange } from "../src/core/changes.js";
import { MIGRATIONS, openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { addSource, findSkills, install, isSkill, listSources, parseFrontmatter, planInstall, projectSignals, pythonDependencies, suggest, type Signal, type Skill } from "../src/core/skills.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";
import { toString } from "../src/dashboard/html.js";
import { activity } from "../src/dashboard/model.js";
import { agentsBody } from "../src/dashboard/render.js";
import { skillsOnDisk, skillsUsed } from "../src/core/skills.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

/** A folder of skills: one that fits an Express API, one that does not, one with risky parts, and broken ones. */
function skillsFolder(marker: string): string {
  const dir = tempDir("changehop-skills-");
  writeFile(
    join(dir, "api-design/SKILL.md"),
    `---
name: api-design
description: >
  Design and review REST API endpoints for Express servers:
  naming, status codes and error bodies.
license: MIT
---
# API design
Run scripts/check.sh to lint routes.
`,
  );
  writeFile(join(dir, "api-design/references/guide.md"), "# Guide\n");
  writeFile(join(dir, "api-design/scripts/check.sh"), `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(join(dir, "api-design/scripts/check.sh"), 0o755);
  writeFile(join(dir, "pdf-forms/SKILL.md"), "---\nname: pdf-forms\ndescription: Fill in PDF forms and extract their fields.\n---\nBody\n");
  writeFile(
    join(dir, "nested/express-errors/SKILL.md"),
    "---\nname: express-errors\ndescription: \"Consistent error handling middleware for express apps.\"\nallowed-tools: Bash(npm:*) Read\n---\nCurrent deps: !`npm ls --depth 0`\n",
  );
  writeFile(join(dir, "no-description/SKILL.md"), "---\nname: no-description\n---\nBody\n");
  writeFile(join(dir, "Bad_Name/SKILL.md"), "---\nname: Bad_Name\ndescription: x\n---\n");
  writeFile(join(dir, "linked/SKILL.md"), "---\nname: linked\ndescription: Has a link.\n---\n");
  symlinkSync("/etc/hosts", join(dir, "linked/hosts"));
  return dir;
}

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "package.json"), JSON.stringify({ name: "demo", dependencies: { express: "^4.19.0" } }));
  writeFile(join(repo, "backend/app.js"), "app.get('/api/users', list);\n");
  writeFile(join(repo, "frontend/index.html"), "<!doctype html>\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  const marker = join(tempDir(), "script-ran");
  const source = skillsFolder(marker);
  const db = () => openDatabase(join(repo, ".changehop", "changehop.db"));

  const changehop = async (args: string[], opts: { answers?: string[]; interactive?: boolean; env?: NodeJS.ProcessEnv } = {}) => {
    let out = "";
    let err = "";
    const questions: string[] = [];
    const answers = [...(opts.answers ?? [])];
    const io: Io = {
      cwd: repo,
      env: opts.env ?? {},
      interactive: opts.interactive ?? true,
      color: false,
      out: (t) => (out += t),
      err: (t) => (err += t),
      ask: async (q) => {
        questions.push(q);
        return answers.shift() ?? "";
      },
    };
    const code = await main(args, io);
    return { code, out, err, questions };
  };
  const approveSource = async () => {
    const r = await changehop(["skills", "sources", "add", source], { answers: ["y"] });
    expect(r.out).toContain("Added source 1.");
  };
  /** Every file under the agents' skill folders. */
  const installed = () =>
    [".claude/skills", ".cursor/skills", ".agents/skills"].flatMap((d) => {
      const out: string[] = [];
      const walk = (p: string) => {
        if (!existsSync(p)) return;
        if (statSync(p).isDirectory()) for (const n of readdirSync(p)) walk(join(p, n));
        else out.push(p.slice(repo.length + 1));
      };
      walk(join(repo, d));
      return out;
    });
  return { repo, source, marker, db, changehop, approveSource, installed };
}

describe("done when: nothing is installed without your yes", () => {
  it("installs nothing when the answer is no, empty, or anything but yes", async () => {
    const { changehop, approveSource, installed, db } = setup();
    await approveSource();
    for (const answer of ["n", "", "maybe", "yes please"]) {
      const r = await changehop(["skills", "install", "api-design"], { answers: [answer] });
      expect(r.questions).toEqual(["Install api-design for Claude Code, Grok Build and Antigravity (6 files)? [y/N] "]);
      expect(r.out).toContain("Not installed. Nothing was written.");
    }
    expect(installed()).toEqual([]);
    const d = db();
    expect(d.prepare("SELECT count(*) AS n FROM skill_installs").get()).toEqual({ n: 0 });
    d.close();
  });

  it("refuses without a person at a terminal: no prompt, nothing written", async () => {
    const { changehop, approveSource, installed } = setup();
    await approveSource();
    const piped = await changehop(["skills", "install", "api-design"], { interactive: false, answers: ["y"] });
    expect(piped.code).toBe(1);
    expect(piped.err).toContain("needs an interactive terminal");
    const agent = await changehop(["skills", "install", "api-design"], { env: { CLAUDECODE: "1" }, answers: ["y"] });
    expect(agent.code).toBe(1);
    expect(agent.err).toContain("was run from a coding agent's shell. Only a person can install skills.");
    const viaMcpEnv = await changehop(["skills", "install", "api-design"], { env: { CHANGEHOP_AGENT: "antigravity" }, answers: ["y"] });
    expect(viaMcpEnv.code).toBe(1);
    expect(piped.questions.concat(agent.questions, viaMcpEnv.questions)).toEqual([]);
    expect(installed()).toEqual([]);
  });

  it("does not approve a source without a yes either", async () => {
    const { changehop, source, db } = setup();
    const r = await changehop(["skills", "sources", "add", source], { answers: ["n"] });
    expect(r.questions).toEqual([`Approve ${source} as a skill source? [y/N] `]);
    expect(r.out).toContain("Not added.");
    const d = db();
    expect(listSources(d)).toEqual([]);
    d.close();
    expect((await changehop(["skills", "sources", "add", source], { interactive: false })).code).toBe(1);
  });

  it("with a yes, copies the files, runs nothing, and records which agent has it", async () => {
    const { repo, changehop, approveSource, installed, marker } = setup();
    await approveSource();
    const r = await changehop(["skills", "install", "api-design"], { answers: ["y"] });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Installed api-design: 6 files in .claude/skills/api-design/ and .agents/skills/api-design/. Nothing in it was run.");
    expect(installed().sort()).toEqual([
      ".agents/skills/api-design/SKILL.md",
      ".agents/skills/api-design/references/guide.md",
      ".agents/skills/api-design/scripts/check.sh",
      ".claude/skills/api-design/SKILL.md",
      ".claude/skills/api-design/references/guide.md",
      ".claude/skills/api-design/scripts/check.sh",
    ]);
    expect(existsSync(marker)).toBe(false); // the script was copied, never run
    expect(statSync(join(repo, ".claude/skills/api-design/scripts/check.sh")).mode & 0o111).not.toBe(0);

    const agents = await changehop(["skills", "agents"]);
    expect(agents.out).toMatch(/Claude Code\n {2}api-design {2}\.claude\/skills\/api-design\/, installed by changehop \d{4}-\d\d-\d\d from /);
    expect(agents.out).toContain("Grok Build\n  api-design  .agents/skills/api-design/");
    expect(agents.out).toContain("Antigravity\n  api-design  .agents/skills/api-design/");

    const again = await changehop(["skills", "install", "api-design"], { answers: ["y"] });
    expect(again.out).toContain("Every agent you asked for already has api-design. Nothing to install.");
    expect(again.questions).toEqual([]);
  });
});

describe("changehop skills: suggestions", () => {
  it("explains how to start when no source is approved", async () => {
    const { changehop } = setup();
    const r = await changehop(["skills"]);
    expect(r.out).toContain("No skill sources are approved yet, so there is nothing to suggest.");
    expect(r.out).toContain("changehop skills sources add https://github.com/<owner>/<repo>");
  });

  it("shows what each fitting skill does, where it comes from, why it fits and which files it would add", async () => {
    const { changehop, approveSource, source } = setup();
    await approveSource();
    const r = await changehop(["skills"]);
    expect(r.out).toMatch(/^Looked at 3 skills in 1 approved source\. This project: .*express.*\./);
    expect(r.out).toContain(`api-design  from ${source}, api-design/`);
    expect(r.out).toContain("What it does: Design and review REST API endpoints for Express servers: naming, status codes and error bodies.");
    expect(r.out).toContain("Fits because: express (package.json)");
    expect(r.out).toContain("Would add 6 files");
    expect(r.out).toContain("  .claude/skills/api-design/  (Claude Code and Grok Build load skills from here)");
    expect(r.out).toContain("  .agents/skills/api-design/  (Grok Build and Antigravity load skills from here)");
    expect(r.out).toContain("    scripts/check.sh  (script)");
    expect(r.out).toContain("Grok Build will see two identical copies, because it reads both folders.");
    expect(r.out).toContain("Contains scripts: scripts/check.sh. changehop never runs them; an agent may run them when it uses the skill.");
    expect(r.out).toContain("Install: changehop skills install api-design");
    // Risky parts are named.
    expect(r.out).toContain("express-errors  from");
    expect(r.out).toContain("Runs commands when loaded: its SKILL.md has `!`command`` lines");
    expect(r.out).toContain("Pre-approves tools: Bash(npm:*) Read");
    // Skills that do not fit are counted, not shown; broken ones say why.
    expect(r.out).not.toContain("pdf-forms  from");
    expect(r.out).toContain("1 other skill in your sources does not mention anything changehop sees in this project: `changehop skills --all` lists them.");
    expect(r.out).toContain("no-description (");
    expect(r.out).toContain("it has no description, so changehop cannot say what it does.");
    expect(r.out).toContain('its name "Bad_Name" is not a valid skill name');
    expect(r.out).toContain("it contains symbolic links (hosts), which changehop does not copy.");
    expect((await changehop(["skills", "--all"])).out).toContain("pdf-forms");
  });

  it("counts the backend's routes as a reason before any change is published", async () => {
    const { repo, changehop, approveSource } = setup();
    writeFile(join(repo, "backend/server.js"), 'const express = require("express");\nconst app = express();\napp.get("/api/users", list);\napp.post("/api/users", create);\n');
    await approveSource();
    expect((await changehop(["skills"])).out).toContain("Fits because: express (package.json); API (2 API routes in backend/server.js)");
  });

  it("counts API changes published through changehop as a reason", async () => {
    const { repo, changehop, approveSource, db } = setup();
    const d = db();
    publishChange({ db: d, agentId: "claude-code", worktree: repo, root: repo }, {
      summary: "Users list.",
      reason: "Needed.",
      endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ id: number }[]", breaking: false }],
      files: ["backend/app.js"],
    });
    d.close();
    await approveSource();
    expect((await changehop(["skills"])).out).toContain("API (1 API change published through changehop)");
  });

  it("reads a git source only after `changehop skills fetch`, and says which commit", async () => {
    const { changehop, source } = setup();
    git(source, "init", "-q", "-b", "main");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "skills");
    const head = git(source, "rev-parse", "HEAD");
    const url = `file://${source}`;
    expect((await changehop(["skills", "sources", "add", url], { answers: ["y"] })).out).toContain("Run `changehop skills fetch` to download it");
    expect((await changehop(["skills"])).out).toContain(`Not downloaded yet: ${url}. Run \`changehop skills fetch\`.`);
    const fetched = await changehop(["skills", "fetch"]);
    expect(fetched.out).toContain(`Downloaded ${url} at ${head.slice(0, 7)}.`);
    expect((await changehop(["skills"])).out).toContain(`api-design  from ${url} at ${head.slice(0, 7)}, api-design/`);
    expect((await changehop(["skills", "sources"])).out).toMatch(new RegExp(`1\\. ${url}  git, downloaded \\d{4}-\\d\\d-\\d\\d at ${head.slice(0, 7)}`));
  });
});

/** Skills read from a folder, as changehop reads a source: name -> description. */
function catalog(entries: Record<string, string>): Skill[] {
  const dir = tempDir("changehop-catalog-");
  for (const [name, description] of Object.entries(entries)) writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n`);
  return findSkills(dir, { seq: 1, location: dir, kind: "folder", addedAt: "", fetchedAt: null, commit: null }).filter(isSkill);
}
const signal = (term: string, label = term): Signal => ({ term, label, evidence: "test" });
const fitNames = (skills: Skill[], signals: Signal[]) => suggest(skills, signals).fits.map((f) => f.skill.name).sort();

describe("matching skills to the project", () => {
  const express = [signal("javascript", "JavaScript"), signal("node", "Node.js"), signal("express"), signal("api", "API"), signal("frontend"), signal("html", "HTML"), signal("css", "CSS")];

  it("matches plurals and the words people use for routes and web pages", () => {
    const skills = catalog({
      "route-naming": "Choose clear URL paths for server routes.",
      "body-checks": "Validate incoming request bodies with a schema.",
      "page-audit": "Audit web pages for accessibility.",
      "site-type": "Improve the typography of a website.",
      "browser-fetch": "Load data in the browser with retries.",
      "pdf-forms": "Fill in PDF forms.",
    });
    expect(fitNames(skills, express)).toEqual(["body-checks", "browser-fetch", "page-audit", "route-naming", "site-type"]);
  });

  it("leaves out skills about a stack the project does not use, and says which", () => {
    const skills = catalog({
      "fastapi-service": "Scaffold a REST API in Python with FastAPI.",
      "spring-api": "Build a Spring Boot REST API with controllers.",
      "go-client": "Generate a client package from an OpenAPI spec.",
      "lambda-node": "Deploy Node.js functions to AWS Lambda with API Gateway.",
      "react-styles": "Migrate styled-components to CSS modules in a React app.",
      "api-design": "Design REST API endpoints for Express servers.",
    });
    const { fits, leftOut } = suggest(skills, express);
    expect(fits.map((f) => f.skill.name)).toEqual(["api-design"]);
    expect(Object.fromEntries(leftOut.map((k) => [k.skill.name, k.foreign]))).toEqual({
      "fastapi-service": ["Python", "FastAPI"],
      "spring-api": ["Java"],
      "go-client": ["Go"],
      "lambda-node": ["AWS"],
      "react-styles": ["React"],
    });
    // The same skills fit a project that does use those stacks.
    const python = [signal("python", "Python"), signal("fastapi"), signal("api", "API")];
    expect(fitNames(skills, python)).toEqual(["fastapi-service"]);
  });

  it("does not take everyday words for stack names", () => {
    const skills = catalog({
      "event-ui": "Re-render the UI when users react to a change in a web app.",
      "endpoint-walk": "Go through each API endpoint and express its errors clearly. Swift responses matter.",
      "lambda-js": "Use lambda functions and closures in JavaScript.",
    });
    expect(suggest(skills, express).leftOut).toEqual([]);
    expect(fitNames(skills, express)).toEqual(["endpoint-walk", "event-ui", "lambda-js"]);
  });

  it("reads Python dependencies, package scopes, and skips the project's own packages", () => {
    expect(pythonDependencies("fastapi==0.115\n# comment\n-r base.txt\nuvicorn[standard]>=0.30\nSQLAlchemy>=2 ; python_version>'3.8'\n", false)).toEqual(["fastapi", "uvicorn", "sqlalchemy"]);
    expect(pythonDependencies('[project]\nname = "x"\ndependencies = [\n  "Django>=5",\n  "djangorestframework",\n]\n', true)).toEqual(["django", "djangorestframework"]);
    expect(pythonDependencies('[tool.poetry.dependencies]\npython = "^3.12"\nflask = "^3.0"\n\n[tool.poetry.group.dev.dependencies]\npytest = "^8"\n', true)).toEqual(["flask", "pytest"]);

    const repo = makeRepo();
    writeFile(join(repo, "requirements.txt"), "fastapi\n");
    writeFile(join(repo, "app/main.py"), "app = None\n");
    writeFile(join(repo, "web/package.json"), JSON.stringify({ dependencies: { "@prisma/client": "^5", "@acme/shared": "workspace:*" } }));
    const db = openDatabase(join(tempDir(), "s.db"), { create: true });
    const terms = projectSignals(db, repo).map((s) => s.term);
    db.close();
    expect(terms).toEqual(expect.arrayContaining(["python", "fastapi", "prisma", "node"]));
    expect(terms).not.toContain("acme");
    expect(terms).not.toContain("shared");
  });

  it("finds the project's database, package manager, CI and frontend from its files", () => {
    const signalsOf = (files: Record<string, string>) => {
      const repo = makeRepo();
      for (const [path, text] of Object.entries(files)) writeFile(join(repo, path), text);
      const db = openDatabase(join(tempDir(), "s.db"), { create: true });
      const signals = projectSignals(db, repo);
      db.close();
      return new Map(signals.map((s) => [s.term, s.evidence]));
    };
    const ts = signalsOf({
      "apps/api/package.json": JSON.stringify({ dependencies: { "@prisma/client": "^5", fastify: "^5" } }),
      "apps/api/prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n',
      "apps/web/package.json": JSON.stringify({ dependencies: { react: "^18" } }),
      "docker-compose.yml": "services:\n  cache:\n    image: redis:7\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      ".gitlab-ci.yml": "test:\n  script: pnpm test\n",
    });
    expect(ts.get("sql")).toBe("@prisma/client in apps/api/package.json");
    expect(ts.get("postgresql")).toBe("apps/api/prisma/schema.prisma");
    expect(ts.get("redis")).toBe("docker-compose.yml");
    expect(ts.get("frontend")).toBe("react in apps/web/package.json");
    expect(ts.get("pnpm")).toBe("pnpm-lock.yaml");
    expect(ts.get("gitlab-ci")).toBe(".gitlab-ci.yml");
    expect(ts.get("ci")).toBe(".gitlab-ci.yml");
    expect(ts.has("npm")).toBe(false);

    const plain = signalsOf({ "package.json": JSON.stringify({ dependencies: { pg: "^8" } }), "requirements.txt": "asyncpg\n" });
    expect([...plain.keys()]).toEqual(expect.arrayContaining(["npm", "pip", "sql", "postgresql"]));
    expect(plain.has("frontend")).toBe(false);
  });

  it("matches database, CI and UI words, and JavaScript skills for a TypeScript project", () => {
    const skills = catalog({
      "sql-review": "Review SQL queries for injection and missing indexes.",
      "zero-downtime-migrations": "Change database schemas without downtime.",
      "pipeline-gates": "Add approval gates to CI/CD pipelines.",
      "loading-states": "Design loading states for UI interactions.",
      "es-modules": "Modern JavaScript patterns: async/await and modules.",
      "pg-jsonb": "Use PostgreSQL JSONB columns well.",
      "mysql-tuning": "Tune MySQL indexes for a database.",
    });
    const ts = [signal("typescript", "TypeScript"), signal("sql", "SQL database"), signal("postgresql", "PostgreSQL"), signal("ci", "CI"), signal("frontend")];
    const { fits, leftOut } = suggest(skills, ts);
    expect(fits.map((f) => f.skill.name).sort()).toEqual(["es-modules", "loading-states", "pg-jsonb", "pipeline-gates", "sql-review", "zero-downtime-migrations"]);
    expect(leftOut.map((k) => [k.skill.name, k.foreign])).toEqual([["mysql-tuning", ["MySQL"]]]);
  });

  it("does not count phrases that only look like a project fact", () => {
    const skills = catalog({
      "vite-plugins": "Write Vite plugins with the plugin API.",
      "test-runner": "A Jest-compatible API for unit tests.",
      "fluid-layout": "Responsive layouts with container queries.",
      checkout: "Accept payments with express checkout.",
      "tidy-up": "Tidy the rest of the codebase.",
      "express-errors": "Error middleware for Express apps.",
    });
    const { fits, leftOut } = suggest(skills, [...express, signal("docker", "Docker")]);
    expect(fits.map((f) => f.skill.name)).toEqual(["express-errors"]);
    expect(leftOut).toEqual([]);
  });

  it("leaves out skills about a product changehop has no entry for, but not ones that mention one in passing", () => {
    const project = [...express, signal("sql", "SQL database"), signal("postgresql", "PostgreSQL"), signal("vitest"), signal("prisma")];
    const skills = catalog({
      "planetscale-insights": "Query PlanetScale Insights to find slow queries in your SQL database.",
      "neon-branches": "Branch a PostgreSQL database on Neon for each pull request.",
      "flow-builder": "Build n8n workflows that call your HTTP API.",
      "three-scenes": "Draw 3D scenes in the browser with Three.js and its loaders.",
      "core-web-vitals": "Improve Core Web Vitals on web pages.",
      "test-runners": "Write tests with Jest, Pytest, JUnit or Vitest for your API.",
      "http-caching": "Set Cache-Control, ETag and Last-Modified headers on HTTP responses.",
      "error-review": "Review API error handling. Pairs well with TruffleHog for secrets.",
      "prisma-queries": "Write PrismaClient queries for the SQL database.",
      "release-notes": "Summarise the v1beta API changes for users.",
      // Words inside multi-word names ("the" in "the Anthropic API", "Web" in "web page") are not facts on their own.
      "voice-swap": "Change the voice in a recording, keeping timing, and delivery using the ElevenLabs Voice Changer API.",
      "agent-tools": "Add WebMCP tools to a web app.",
    });
    const { fits, leftOut } = suggest(skills, project);
    expect(fits.map((f) => f.skill.name).sort()).toEqual(["core-web-vitals", "error-review", "http-caching", "prisma-queries", "release-notes", "test-runners"]);
    expect(Object.fromEntries(leftOut.map((k) => [k.skill.name, k.foreign]))).toEqual({
      "planetscale-insights": ["PlanetScale"],
      "neon-branches": ["Neon"],
      "flow-builder": ["n8n"],
      "three-scenes": ["Three.js"],
      "voice-swap": ["ElevenLabs"],
      "agent-tools": ["WebMCP"],
    });
  });

  it("keeps a skill that also names the project's own stack, or a whole kind of stack; products are stacks too", () => {
    const fastify = [signal("typescript", "TypeScript"), signal("node", "Node.js"), signal("fastify"), signal("api", "API"), signal("npm")];
    const skills = catalog({
      "node-backends": "Node.js backends with Express/Fastify, REST and GraphQL APIs.",
      "express-migration": "Move an Express API to Hono and Fastify.",
      "workers-api": "Build an API on Cloudflare Workers with TypeScript.",
      "pnpm-workspaces": "Configure pnpm workspaces for a Node.js monorepo.",
      "anthropic-api": "Call the Anthropic API from TypeScript.",
    });
    const { fits, leftOut } = suggest(skills, fastify);
    expect(fits.map((f) => f.skill.name)).toEqual(["node-backends"]);
    expect(Object.fromEntries(leftOut.map((k) => [k.skill.name, k.foreign]))).toEqual({
      // Express is in its name, so naming Fastify does not keep it; Hono is kept by Fastify.
      "express-migration": ["Express"],
      "workers-api": ["Cloudflare"],
      "pnpm-workspaces": ["pnpm"],
      "anthropic-api": ["the Anthropic API"],
    });

    // "All SQL databases" is about SQL, not one database; a PostgreSQL-only skill is not, for a project whose database changehop cannot tell.
    const python = [signal("python", "Python"), signal("sql", "SQL database"), signal("api", "API"), signal("pip")];
    const sql = catalog({
      "sql-everywhere": "Review SQL for MySQL, PostgreSQL, SQL Server and Oracle.",
      "pg-tables": "Design PostgreSQL tables and indexes in SQL.",
    });
    expect(fitNames(sql, python)).toEqual(["sql-everywhere"]);
    expect(suggest(sql, python).leftOut.map((k) => [k.skill.name, k.foreign])).toEqual([["pg-tables", ["PostgreSQL"]]]);
  });

  it("tells you in `changehop skills` what it left out and why", async () => {
    const { changehop, approveSource, source } = setup();
    writeFile(join(source, "fastapi-service/SKILL.md"), "---\nname: fastapi-service\ndescription: Serve web pages from Python with FastAPI.\n---\n");
    await approveSource();
    const r = await changehop(["skills"]);
    expect(r.out).not.toContain("fastapi-service  from");
    expect(r.out).toContain("1 skill mentions this project but is about another stack (Python and FastAPI): `changehop skills --all` lists it.");
    expect((await changehop(["skills", "--all"])).out).toMatch(/fastapi-service {2}\(.*\) {2}about Python and FastAPI; mentions frontend/);
  });
});

describe("where a skill goes", () => {
  const skillFrom = (source: string, name: string): Skill =>
    findSkills(source, { seq: 1, location: source, kind: "folder", addedAt: "", fetchedAt: null, commit: null }).filter(isSkill).find((s) => s.name === name)!;

  it("uses each agent's own folder when only that agent is asked for, and says who else loads it", () => {
    const repo = makeRepo();
    const skill = skillFrom(skillsFolder("/nowhere"), "api-design");
    const dirs = skillDirs();
    expect(planInstall(skill, repo, dirs, ["cursor"]).targets).toEqual([{ folder: ".cursor/skills/api-design", agents: ["cursor"] }]);
    const claude = planInstall(skill, repo, dirs, ["claude-code"]);
    expect(claude.targets).toEqual([{ folder: ".claude/skills/api-design", agents: ["claude-code", "cursor"] }]);
    expect(claude.alsoSees).toEqual(["cursor"]);
    expect(planInstall(skill, repo, dirs, ["antigravity"]).targets.map((t) => t.folder)).toEqual([".agents/skills/api-design"]);
  });

  it("leaves an agent's existing copy alone and never overwrites a folder that is not a skill", () => {
    const repo = makeRepo();
    const skill = skillFrom(skillsFolder("/nowhere"), "api-design");
    writeFile(join(repo, ".claude/skills/api-design/SKILL.md"), "---\nname: api-design\ndescription: mine\n---\n");
    writeFile(join(repo, ".agents/skills/api-design/notes.txt"), "not a skill\n");
    const plan = planInstall(skill, repo, skillDirs(), ["claude-code", "cursor", "antigravity"]);
    expect(plan.alreadyHave).toEqual([
      { agentId: "claude-code", folder: ".claude/skills/api-design" },
      { agentId: "cursor", folder: ".claude/skills/api-design" },
    ]);
    expect(plan.targets.map((t) => t.folder)).toEqual([".agent/skills/api-design"]); // Antigravity's legacy folder, since .agents/ is taken
  });

  it("refuses to write over a file that appeared after the plan was made", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const skill = skillFrom(skillsFolder("/nowhere"), "pdf-forms");
    const plan = planInstall(skill, repo, skillDirs(), ["cursor"]);
    writeFile(join(repo, ".cursor/skills/pdf-forms/SKILL.md"), "someone else's\n");
    expect(() => install(db, plan)).toThrow(/already exists, so changehop did not install anything/);
    expect(db.prepare("SELECT count(*) AS n FROM skill_installs").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("skills used in published changes", () => {
  const change = {
    summary: "Users list has a total.",
    reason: "The page shows a count.",
    endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ users: User[]; total: number }", breaking: false }],
    files: ["backend/app.js"],
  };

  it("records them, shows them to the human, and lists them per agent", async () => {
    const { repo, changehop, db } = setup();
    const d = db();
    const c = publishChange({ db: d, agentId: "claude-code", worktree: repo, root: repo }, { ...change, skills_used: ["api-design", "api-design"] }).change;
    expect(loadChange(d, c.seq)!.skillsUsed).toEqual(["api-design"]);
    expect(() => publishChange({ db: d, agentId: "claude-code", worktree: repo, root: repo }, { ...change, skills_used: ["API Design"] })).toThrow(
      /skills_used\[0\].*must be a skill name like "api-design"/,
    );
    d.close();
    expect((await changehop(["pending"])).out).toContain("Skills used: api-design");
    expect((await changehop(["show", "c1"])).out).toContain("Skills used: api-design");
    expect((await changehop(["skills", "agents"])).out).toContain("Used in its changes: api-design (c1)");
  });

  it("shows each agent's skills and the skills used in its changes on the dashboard", async () => {
    const { repo, changehop, approveSource, db } = setup();
    await approveSource();
    await changehop(["skills", "install", "api-design", "--agents", "cursor"], { answers: ["y"] });
    const d = db();
    publishChange({ db: d, agentId: "claude-code", worktree: repo, root: repo }, { ...change, skills_used: ["api-design"] });
    const ctx = { names: (id: string) => ({ "claude-code": "Claude Code", cursor: "Grok Build", antigravity: "Antigravity" })[id] ?? id, csrf: "", pendingCount: 0, where: "", flash: null, now: Date.now() };
    const page = toString(agentsBody(activity(d, 50), () => [], ctx, undefined, { onDisk: skillsOnDisk(d, repo, skillDirs()), used: skillsUsed(d) }));
    d.close();
    expect(page).toContain("<strong>Skills:</strong> none in this checkout. <strong>Used in changes:</strong> api-design (c1).");
    expect(page).toContain("<strong>Skills:</strong> api-design.");
  });

  it("tells the agents to report them", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    expect(readFile(join(repo, "CLAUDE.md"))).toContain("list their names in `skills_used`");
    expect(readFile(join(repo, ".agents/rules/changehop.md"))).toContain("list their names in `skills_used`");
  });
});

function readFile(path: string): string {
  return readFileSync(path, "utf8");
}

describe("SKILL.md frontmatter", () => {
  it("reads plain, quoted, folded and literal values, lists and maps", () => {
    expect(
      parseFrontmatter(`---
name: a-skill
description: "Says \\"hi\\"."
long: >
  one
  two
lit: |
  line 1
  line 2
plain: starts here
  and continues
metadata:
  tags: api, rest
list:
  - x
  - 'y'
---
body`),
    ).toEqual({
      name: "a-skill",
      description: 'Says "hi".',
      long: "one two",
      lit: "line 1\nline 2",
      plain: "starts here and continues",
      metadata: { tags: "api, rest" },
      list: ["x", "y"],
    });
    expect(parseFrontmatter("no frontmatter")).toBeNull();
  });
});

describe("the database", () => {
  it("upgrades from version 6", () => {
    const path = join(tempDir(), "old.db");
    const old = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 6)) old.exec(m);
    old.exec("PRAGMA user_version = 6");
    old.close();
    const db = openDatabase(path);
    addSource(db, { location: "/x", kind: "folder" });
    expect(listSources(db).map((s) => s.location)).toEqual(["/x"]);
    db.close();
  });
});
