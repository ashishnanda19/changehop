// Step 4 end to end: Claude Code iterates on an endpoint over MCP, the human
// approves in the CLI, and Grok Build receives only the final shape.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { init } from "../src/core/init.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function agent(name: string, repo: string) {
  const client = new Client({ name, version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "mcp"],
      env: { ...(process.env as Record<string, string>), CHANGEHOP_AGENT: name, CHANGEHOP_WORKTREE: repo },
    }),
  );
  clients.push(client);
  return async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    return { text: (r.content as Array<{ text: string }>)[0]!.text, isError: r.isError === true };
  };
}

async function changehop(repo: string, args: string[]) {
  let out = "";
  const io: Io = { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "y" };
  await main(args, io);
  return out;
}

const APP = `import express from "express";
const app = express();
app.get("/api/users/:id", (req, res) => {
  res.json({ id: 1, name: "Ada", email: "ada@example.com" });
});
app.post("/api/users", (req, res) => {
  res.status(201).json(req.body);
});
`;

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend", "app.js"), APP);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch: { command: process.execPath, args: [BIN, "mcp"] } });
  const edit = (from: string, to: string) => {
    const path = join(repo, "backend", "app.js");
    writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
  };
  return { repo, edit };
}

const endpoint = (response_shape: string, breaking: boolean) => ({
  method: "GET",
  path: "/api/users/:id",
  request_shape: "none",
  response_shape,
  breaking,
});

describe("done when: only the final shape arrives", () => {
  it("three iterations reach Grok Build as one update with the last shape", async () => {
    const { repo, edit } = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);

    edit('name: "Ada"', 'fullName: "Ada"');
    await claude("publish_change", {
      summary: "GET /api/users/:id returns fullName instead of name.",
      reason: "Product wants full names.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string }", true)],
      files: ["backend/app.js"],
    });
    git(repo, "commit", "-qam", "rename");
    edit('email: "ada@example.com"', 'email: "ada@example.com", avatarUrl: ""');
    await claude("publish_change", {
      summary: "GET /api/users/:id also returns avatarUrl.",
      reason: "Profile pictures.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string; avatarUrl: string }", false)],
      files: ["backend/app.js"],
    });
    git(repo, "commit", "-qam", "avatar");
    edit('avatarUrl: ""', 'avatarUrl: "", createdAt: ""');
    const third = await claude("publish_change", {
      summary: "GET /api/users/:id also returns createdAt.",
      reason: "Show join dates.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string; avatarUrl: string; createdAt: string }", false)],
      files: ["backend/app.js"],
    });
    expect(third.text).toContain("It includes your earlier pending c1, c2 for the same endpoints");

    // The human reviews one change, still marked breaking because c1 was.
    const pending = await changehop(repo, ["pending"]);
    expect(pending).toContain("1 change waiting for your approval, 1 breaking.");
    expect(pending).toContain("c1 (breaking): GET /api/users/:id returns fullName instead of name.");
    expect(pending).toContain("GET /api/users/:id: new to the other agents");
    expect(await changehop(repo, ["approve", "c1"])).toContain("c1 was merged into the newer change c3");
    const approved = await changehop(repo, ["approve", "c3"]);
    expect(approved).toContain("Approved c3.");
    expect(approved).toContain("It includes c1, c2, which go out with it as one update.");

    const updates = await cursor("get_updates");
    expect(updates.text).toContain("1 update to handle");
    expect(updates.text).toContain("c1+c2+c3  BREAKING  from claude-code");
    expect(updates.text).toContain("New response: { id: number; fullName: string; email: string; avatarUrl: string; createdAt: string }");
    expect(updates.text).toContain("- c1 (breaking): GET /api/users/:id returns fullName instead of name.");
    expect(updates.text).toContain("Files, only if you need more than the shapes above: backend/app.js");
    expect(updates.text.match(/New response:/g)).toHaveLength(1);

    const details = await cursor("get_details", { id: "c1+c2+c3" });
    expect(details.text).toContain("Response: { id: number; fullName: string; email: string; avatarUrl: string; createdAt: string }");
    expect(details.text).not.toContain("Response: { id: number; fullName: string; email: string }\n");
    expect(details.text.match(/Response:/g)).toHaveLength(1);
    expect(details.text).toContain("BREAKING: callers of the old version stop working");

    expect((await cursor("ack_update", { id: "c1+c2+c3" })).text).toContain("No updates left.");
    expect((await cursor("get_updates")).text).toContain("No new updates");
  });

  it("a change and its undo never reach Grok Build, and the human sees why", async () => {
    const { repo, edit } = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);

    edit('name: "Ada"', 'fullName: "Ada"');
    await claude("publish_change", {
      summary: "Renamed name to fullName.",
      reason: "Try it out.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string }", true)],
      files: ["backend/app.js"],
    });
    await changehop(repo, ["approve", "c1"]);
    git(repo, "commit", "-qam", "rename");
    edit('fullName: "Ada"', 'name: "Ada"');
    const undo = await claude("publish_change", {
      summary: "Back to name.",
      reason: "The mobile app still reads name.",
      endpoints: [endpoint("{ id: number; name: string; email: string }", true)],
      files: ["backend/app.js"],
      reverts: ["c1"],
    });
    expect(undo.text).toContain("It undoes c1. Agents that never applied those will get neither.");
    expect(await changehop(repo, ["pending"])).toContain("Undoes: c1. Agents that never applied it will get neither.");
    await changehop(repo, ["approve", "c2"]);

    const updates = await cursor("get_updates");
    expect(updates.text).toContain("No new updates.");
    expect(updates.text).toContain("- c2 undid c1, which you never applied, so nothing changed for you.");
    expect(await changehop(repo, ["show", "c1"])).toContain("Handled by: Grok Build (skipped: undone before they applied it)");
  });

  it("the agent and the human are told about a route that changed but was not published", async () => {
    const { repo, edit } = setup();
    const claude = await agent("claude-code", repo);
    edit('name: "Ada"', 'fullName: "Ada"');
    edit("res.status(201).json(req.body);", "res.status(201).json({ ...req.body, fullName: req.body.name });");
    const published = await claude("publish_change", {
      summary: "Renamed name to fullName.",
      reason: "Product wants full names.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string }", true)],
      files: ["backend/app.js"],
    });
    expect(published.text).toContain("Check against git (the user will see these too):");
    expect(published.text).toContain("- POST /api/users changed in backend/app.js (line 6) but is not in endpoints.");
    const pending = await changehop(repo, ["pending"]);
    expect(pending).toContain("Check against git:");
    expect(pending).toContain("? POST /api/users changed in backend/app.js (line 6) but is not in endpoints.");
  });

  it("Grok Build on its own branch, without the backend commit, is told the files are not in its checkout", async () => {
    const { repo, edit } = setup();
    const frontend = join(repo, "..", `${repo.split("/").pop()}-frontend`);
    git(repo, "worktree", "add", "-q", "-b", "frontend", frontend, "HEAD");
    const claude = await agent("claude-code", repo);
    edit('name: "Ada"', 'fullName: "Ada"');
    git(repo, "commit", "-qam", "rename");
    await claude("publish_change", {
      summary: "Renamed name to fullName.",
      reason: "Product wants full names.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string }", true)],
      files: ["backend/app.js"],
    });
    await changehop(repo, ["approve", "c1"]);

    const elsewhere = await (await agent("cursor", frontend))("get_updates");
    expect(elsewhere.text).toMatch(/Files changed \(on branch main, commit [0-9a-f]{7}\): backend\/app\.js\. Your checkout's copies differ from what was published/);
    expect(elsewhere.text).toContain("New response: { id: number; fullName: string; email: string }");
    const here = await (await agent("cursor", repo))("get_updates");
    expect(here.text).toContain("Files, only if you need more than the shapes above: backend/app.js");
  });

  it("the same holds when Claude Code published before committing", async () => {
    const { repo, edit } = setup();
    const frontend = join(repo, "..", `${repo.split("/").pop()}-frontend`);
    git(repo, "worktree", "add", "-q", "-b", "frontend", frontend, "HEAD");
    const claude = await agent("claude-code", repo);
    edit('name: "Ada"', 'fullName: "Ada"');
    await claude("publish_change", {
      summary: "Renamed name to fullName.",
      reason: "Product wants full names.",
      endpoints: [endpoint("{ id: number; fullName: string; email: string }", true)],
      files: ["backend/app.js"],
    });
    git(repo, "commit", "-qam", "rename");
    await changehop(repo, ["approve", "c1"]);
    expect((await (await agent("cursor", frontend))("get_updates")).text).toContain("+ uncommitted edits): backend/app.js. Your checkout's copies differ");
    expect((await (await agent("cursor", repo))("get_updates")).text).toContain("Files, only if you need more than the shapes above: backend/app.js");
  });
});
