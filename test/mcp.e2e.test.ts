// End-to-end: start the real built server over stdio, as an agent would.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { init } from "../src/core/init.js";
import { addWorktree, makeRepo, tempDir } from "./helpers.js";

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

async function connect(env: Record<string, string>, cwd?: string): Promise<{ client: Client; stderr: () => string }> {
  const transport = new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    env: { ...(process.env as Record<string, string>), ...env },
    ...(cwd ? { cwd } : {}),
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (d) => (stderr += String(d)));
  const client = new Client({ name: "changehop-test", version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return { client, stderr: () => stderr };
}

async function ping(client: Client) {
  const result = await client.callTool({ name: "ping", arguments: {} });
  const content = result.content as Array<{ type: string; text: string }>;
  return { text: content[0]!.text, isError: result.isError === true };
}

describe("MCP server over stdio", () => {
  it("lists the ping tool", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const { client } = await connect({ CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: repo });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("ping");
  });

  it("both agents can ping at the same time and see each other", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const claude = await connect({ CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: repo });
    const cursor = await connect({ CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: repo });

    const [a, b] = await Promise.all([ping(claude.client), ping(cursor.client)]);
    expect(a.isError).toBe(false);
    expect(a.text).toContain("You are: claude-code (Claude Code)");
    expect(a.text).toContain(`Repo root: ${repo}`);
    expect(a.text).toContain(join(repo, ".changehop", "changehop.db"));
    expect(a.text).toContain("branch main");
    expect(b.text).toContain("You are: cursor (Grok Build)");

    // After both have pinged, each sees the other as connected.
    const again = await ping(cursor.client);
    expect(again.text).toMatch(/claude-code \(Claude Code\): last seen \d{4}-/);
  });

  it("agents in different worktrees share one database and report their own branch", async () => {
    const repo = makeRepo();
    const wt = addWorktree(repo, "frontend-work");
    init({ cwd: repo, env: {}, launch });
    const cursor = await connect({ CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: wt });
    const { text } = await ping(cursor.client);
    expect(text).toContain(`Your checkout: ${wt} (branch frontend-work)`);
    expect(text).toContain(`Repo root: ${repo}`);
    expect(text).toContain(join(repo, ".changehop", "changehop.db"));
  });

  it("works from the agent's folder when CHANGEHOP_WORKTREE is not set", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const { client } = await connect({ CHANGEHOP_AGENT: "cursor" }, repo);
    expect((await ping(client)).isError).toBe(false);
  });

  it("returns a fix-it message when CHANGEHOP_AGENT is unknown", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const { client, stderr } = await connect({ CHANGEHOP_AGENT: "Cursor", CHANGEHOP_WORKTREE: repo });
    const result = await ping(client);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Did you mean "cursor"');
    expect(result.text).toContain("What to do next:");
    expect(stderr()).toContain("setup problem");
  });

  it("returns a fix-it message when changehop init has not been run", async () => {
    const repo = makeRepo();
    const { client } = await connect({ CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: repo });
    const result = await ping(client);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not set up[\s\S]*changehop init/);
  });

  it("returns a fix-it message outside a git repo", async () => {
    const { client } = await connect({ CHANGEHOP_AGENT: "cursor" }, tempDir());
    const result = await ping(client);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("git init");
  });
});
