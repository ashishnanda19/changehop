// Feature 4: one adapter per agent, a neutral core, and a third agent
// (Antigravity). Done when an approved change reaches all three agents,
// each tracked separately.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ADAPTERS, adaptersFor, inAgentShell, projectDirHints } from "../src/adapters/index.js";
import { antigravityRule } from "../src/adapters/antigravity.js";
import { main, type Io } from "../src/cli/main.js";
import { listAgents } from "../src/core/agents.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { ackUpdate, listUpdates } from "../src/core/updates.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };
const clients: Client[] = [];

beforeAll(() => {
  if (!existsSync(fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)))) {
    throw new Error("dist/ is missing. Run `npm test` (it builds first) or `npm run build`.");
  }
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** Where each agent's MCP config goes, as its own docs say. */
const CONFIGS: Record<string, string> = {
  "claude-code": ".mcp.json",
  cursor: ".cursor/mcp.json",
  antigravity: ".agents/mcp_config.json",
};

/** Start the server exactly as the agent would, from the entry `changehop init` wrote into its config. */
async function connectFromConfig(repo: string, agentId: string) {
  const entry = readJson(join(repo, CONFIGS[agentId]!)).mcpServers.changehop;
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    env: { PATH: process.env.PATH ?? "", ...entry.env },
    ...(entry.cwd ? { cwd: entry.cwd } : {}),
    stderr: "pipe",
  });
  const client = new Client({ name: `test-${agentId}`, version: "0" });
  await client.connect(transport);
  clients.push(client);
  return async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    return { text: (r.content as Array<{ text: string }>)[0]!.text, isError: r.isError === true };
  };
}

const change = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names on the profile page.",
  endpoints: [
    { method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string; email: string }", breaking: true },
  ],
  files: ["backend/app.js"],
};

async function changehop(repo: string, args: string[]) {
  let out = "";
  let err = "";
  const io: Io = { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (err += t), ask: async () => "y" };
  const code = await main(args, io);
  return { code, out, err };
}

describe("done when: an approved change reaches all three agents, each tracked separately", () => {
  it("Claude Code publishes, the human approves, Grok Build and Antigravity each get it and acknowledge it on their own", async () => {
    const repo = makeRepo();
    writeFile(join(repo, "backend/app.js"), "app.get('/api/users/:id', show);\n");
    init({ cwd: repo, env: {}, launch });
    const claude = await connectFromConfig(repo, "claude-code");
    const cursor = await connectFromConfig(repo, "cursor");
    const antigravity = await connectFromConfig(repo, "antigravity");

    expect((await antigravity("ping")).text).toContain("Antigravity");
    const published = await claude("publish_change", change);
    expect(published.isError).toBe(false);
    expect((await cursor("get_updates")).text).not.toMatch(/\bc1\b/);
    expect((await antigravity("get_updates")).text).not.toMatch(/\bc1\b/);

    const approved = await changehop(repo, ["approve", "c1"]);
    expect(approved.out).toContain("Approved c1. Grok Build and Antigravity will get it; changehop tracks each of them separately.");
    expect(approved.out).toMatch(/Antigravity: changehop cannot start it \(.*\); its hook hands c1 over the next time you use it\./);

    expect((await cursor("get_updates")).text).toContain("fullName");
    expect((await antigravity("get_updates")).text).toContain("fullName");
    expect((await claude("get_updates")).text).not.toMatch(/\bc1\b/); // never your own change

    expect((await cursor("ack_update", { id: "c1" })).isError).toBe(false);
    expect((await cursor("get_updates")).text).not.toContain("fullName");
    expect((await antigravity("get_updates")).text).toContain("fullName"); // still waiting for Antigravity

    const show = await changehop(repo, ["show", "c1"]);
    expect(show.out).toMatch(/Handled by: Grok Build \(\d{4}-/);
    expect(show.out).toContain("Not yet: Antigravity");

    expect((await antigravity("ack_update", { id: "c1" })).isError).toBe(false);
    expect((await antigravity("get_updates")).text).not.toContain("fullName");
    const after = await changehop(repo, ["show", "c1"]);
    expect(after.out).toMatch(/Handled by: Grok Build \(.*\), Antigravity \(/);
    expect(after.out).not.toContain("Not yet:");
  });
});

describe("the Antigravity adapter", () => {
  it("writes a workspace MCP config in the format Antigravity documents, keeping other servers", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".agents/mcp_config.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    const result = init({ cwd: repo, env: {}, launch });
    const config = readJson(join(repo, ".agents/mcp_config.json"));
    expect(Object.keys(config.mcpServers).sort()).toEqual(["changehop", "other"]);
    expect(config.mcpServers.changehop).toEqual({
      command: process.execPath,
      args: [BIN, "mcp"],
      env: { CHANGEHOP_AGENT: "antigravity", CHANGEHOP_WORKTREE: repo },
      cwd: repo,
    });
    expect(result.files.map((f) => f.path)).toContain(join(repo, ".agents/mcp_config.json"));
  });

  it("writes an always-on rule with the shared guidance, small enough not to be cut", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const rule = readFileSync(join(repo, ".agents/rules/changehop.md"), "utf8");
    expect(rule).toBe(antigravityRule());
    expect(rule.startsWith("---\ntrigger: always_on\n")).toBe(true); // without frontmatter Antigravity ignores the file
    expect(rule).toContain("Call the changehop `get_updates` tool.");
    expect(Buffer.byteLength(rule)).toBeLessThan(24_000);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false); // other tools read AGENTS.md; do not duplicate the rules there
  });

  it("is safe to run again", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const again = init({ cwd: repo, env: {}, launch });
    expect(again.files.every((f) => f.action === "unchanged")).toBe(true);
  });
});

describe("existing setups keep working", () => {
  it("re-running init in a two-agent setup only adds Antigravity's files, and Antigravity gets what was already approved", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch, adapters: adaptersFor(["claude-code", "cursor"]) });
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "changehop for two agents");
    const before = { claude: readFileSync(join(repo, ".mcp.json"), "utf8"), cursor: readFileSync(join(repo, ".cursor/mcp.json"), "utf8") };

    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const c = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, change).change;
    approveChange(db, c.seq);
    ackUpdate(db, "cursor", c.id);

    const result = init({ cwd: repo, env: {}, launch });
    const changed = result.files.filter((f) => f.action !== "unchanged").map((f) => f.path);
    expect(changed.sort()).toEqual([join(repo, ".agents/hooks.json"), join(repo, ".agents/mcp_config.json"), join(repo, ".agents/rules/changehop.md")]);
    expect(readFileSync(join(repo, ".mcp.json"), "utf8")).toBe(before.claude);
    expect(readFileSync(join(repo, ".cursor/mcp.json"), "utf8")).toBe(before.cursor);
    expect(git(repo, "status", "--porcelain")).toBe("?? .agents/");

    expect(listAgents(db).map((a) => a.id)).toEqual(["claude-code", "cursor", "antigravity"]);
    expect(listUpdates(db, "cursor")).toEqual([]); // Grok Build's acknowledgement is kept
    expect(listUpdates(db, "antigravity").map((u) => u.id)).toEqual([c.id]); // the newcomer gets the approved API
    db.close();
  });

  it("init --agents sets up only the agents named, and explains an unknown one", async () => {
    const repo = makeRepo();
    const r = await changehop(repo, ["init", "--agents", "claude-code,cursor"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Registered agents: claude-code, grok-build\n");
    expect(existsSync(join(repo, ".agents"))).toBe(false);

    const bad = await changehop(repo, ["init", "--agents", "claude-code,copilot"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('changehop does not know an agent called "copilot".');
    expect(bad.err).toContain("Use one or more of: claude-code, grok-build, antigravity");
  });

  it("prints each agent's own next steps, including Antigravity's workspace trust", async () => {
    const repo = makeRepo();
    const r = await changehop(repo, ["init", "--yes"]);
    expect(r.out).toContain("Registered agents: claude-code, grok-build, antigravity");
    expect(r.out).toMatch(/\d\. Antigravity: Open this folder in Antigravity and trust the workspace/);
  });
});

describe("the core is neutral", () => {
  it("no file outside src/adapters names a specific agent", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (path !== join(src, "adapters")) walk(path);
        } else if (path.endsWith(".ts")) files.push(path);
      }
    };
    walk(src);
    const words = ADAPTERS.flatMap((a) => [a.id, a.displayName, a.id.split("-")[0]!, ...(a.aliases ?? [])]);
    const pattern = new RegExp(`\\b(${[...new Set(words)].join("|")})`, "i");
    const offenders = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((line, i) => ({ where: `${f.slice(src.length + 1)}:${i + 1}`, line }))
        .filter(({ line }) => pattern.test(line)),
    );
    expect(offenders).toEqual([]);
  });

  it("agent-specific environment variables are read through the adapters", () => {
    expect(projectDirHints({ CLAUDE_PROJECT_DIR: "/somewhere" })).toEqual(["/somewhere"]);
    expect(projectDirHints({})).toEqual([]);
    expect(inAgentShell({ CLAUDECODE: "1" })).toBe(true);
    expect(inAgentShell({})).toBe(false);
  });
});
