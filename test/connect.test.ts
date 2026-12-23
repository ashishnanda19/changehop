// Phase 5: `changehop connect <id>` sets up any MCP agent that has no adapter.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { listAgents } from "../src/core/agents.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { makeRepo } from "./helpers.js";

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function changehop(repo: string, args: string[]) {
  let out = "";
  const io: Io = { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "y" };
  const code = await main(args, io);
  return { code, out };
}

/** The JSON server entry `changehop connect` printed. */
const printedJson = (out: string) => JSON.parse(out.match(/\n(\{\n {2}"changehop": [\s\S]*?\n\})\n/)![1]!).changehop;

describe("changehop connect", () => {
  it("registers an agent with no adapter, writes the rules, and prints the server config in JSON, TOML and plain form", async () => {
    const repo = makeRepo();
    const r = await changehop(repo, ["connect", "my-agent", "--name", "My Agent"]);
    expect(r.code, r.out).toBe(0);
    expect(listAgents(openDatabase(join(repo, ".changehop", "changehop.db"))).find((a) => a.id === "my-agent")?.displayName).toBe("My Agent");
    expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toContain("get_updates");

    const entry = printedJson(r.out);
    expect(entry.env).toEqual({ CHANGEHOP_AGENT: "my-agent", CHANGEHOP_WORKTREE: repo });
    expect(entry.args.at(-1)).toBe("mcp");
    expect(r.out).toContain("[mcp_servers.changehop]");
    expect(r.out).toContain(`CHANGEHOP_AGENT=my-agent CHANGEHOP_WORKTREE=${repo}`);
    // It says plainly what such an agent does not get.
    expect(r.out).toContain("no reminder to publish when it stops");
    expect(r.out).toContain("only when it calls get_updates");
    expect(r.out).toContain("cannot tell its shell from yours");
    expect(r.out).toContain("ADAPTERS.md");
  });

  it("the printed config starts a server that knows the agent and gives it approved changes", async () => {
    const repo = makeRepo();
    const entry = printedJson((await changehop(repo, ["connect", "my-agent", "--name", "My Agent"])).out);
    const client = new Client({ name: "my-agent", version: "0" });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH ?? "", ...entry.env }, stderr: "pipe" }));
    clients.push(client);
    const call = async (name: string) => ((await client.callTool({ name, arguments: {} })).content as Array<{ text: string }>)[0]!.text;
    expect(await call("ping")).toContain("You are: my-agent (My Agent)");

    await changehop(repo, ["init", "--agents", "claude-code"]);
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const c = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users now have fullName instead of name.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.js"] },
    ).change;
    approveChange(db, c.seq);
    db.close();
    expect(await call("get_updates")).toContain("c1");
  });

  it("refuses bad ids, and sends agents that have an adapter to changehop init", async () => {
    const repo = makeRepo();
    expect((await changehop(repo, ["connect", "My Agent"])).out).toContain("lowercase letters, digits and dashes");
    expect((await changehop(repo, ["connect"])).out).toContain("changehop connect <id>");
    const known = await changehop(repo, ["connect", "cursor"]);
    expect(known.code).not.toBe(0);
    expect(known.out).toContain("Use `changehop init --agents cursor`");
  });

  it("--no-rules leaves AGENTS.md alone; running again only updates the name", async () => {
    const repo = makeRepo();
    await changehop(repo, ["connect", "my-agent", "--no-rules"]);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    expect(listAgents(openDatabase(join(repo, ".changehop", "changehop.db"))).find((a) => a.id === "my-agent")?.displayName).toBe("my-agent");
    await changehop(repo, ["connect", "my-agent", "--no-rules", "--name", "Mine"]);
    expect(listAgents(openDatabase(join(repo, ".changehop", "changehop.db"))).filter((a) => a.id === "my-agent").map((a) => a.displayName)).toEqual(["Mine"]);
  });
});
