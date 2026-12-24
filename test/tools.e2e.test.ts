// End-to-end over stdio: the four tools, used by two real server processes,
// the way Claude Code and Grok Build use them.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { approveChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { makeRepo } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function agent(name: string, repo: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp"],
    env: { ...(process.env as Record<string, string>), CHANGEHOP_AGENT: name, CHANGEHOP_WORKTREE: repo },
    stderr: "pipe",
  });
  const client = new Client({ name: `test-${name}`, version: "0" });
  await client.connect(transport);
  clients.push(client);
  return async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    return { text: (r.content as Array<{ text: string }>)[0]!.text, isError: r.isError === true };
  };
}

/** The human's `changehop approve`, without the terminal prompt. */
function approveAll(repo: string) {
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const pending = db.prepare("SELECT seq FROM changes WHERE status = 'pending' ORDER BY seq").all() as Array<{ seq: number }>;
  for (const { seq } of pending) approveChange(db, seq);
  db.close();
}

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch: { command: process.execPath, args: [BIN, "mcp"] } });
  return repo;
}

const renameChange = {
  summary: "GET /api/users/:id and GET /api/users now return fullName instead of name.",
  reason: "Product wants full names everywhere.",
  endpoints: [
    { method: "GET", path: "/api/users", request_shape: "none", response_shape: "Array<{ id: number; fullName: string; email: string }>", breaking: true },
    { method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string; email: string }", breaking: true },
  ],
  files: ["backend/app.js", "backend/store.js"],
};

describe("the four tools over stdio", () => {
  it("has no tool that can approve or reject", async () => {
    const repo = setup();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "mcp"],
      env: { ...(process.env as Record<string, string>), CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: repo },
    });
    const client = new Client({ name: "t", version: "0" });
    await client.connect(transport);
    clients.push(client);
    const { tools } = await client.listTools();
    for (const t of tools) {
      expect(`${t.name} ${JSON.stringify(t.inputSchema)}`).not.toMatch(/approv|reject|status/i);
    }
    const claude = await agent("claude-code", repo);
    await claude("publish_change", renameChange);
    for (const name of ["approve", "approve_change", "reject", "reject_change"]) {
      const r = await claude(name, { id: "c1" });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(`There is no changehop tool called "${name}"`);
    }
    // Extra fields cannot sneak a status in either.
    const sneaky = await claude("publish_change", { ...renameChange, status: "approved" });
    expect(sneaky.isError).toBe(true);
    expect(sneaky.text).toContain("Unknown field status");
    const db = new DatabaseSync(join(repo, ".changehop", "changehop.db"));
    expect(db.prepare("SELECT DISTINCT status FROM changes").all()).toEqual([{ status: "pending" }]);
    db.close();
  });

  it("pending and rejected changes never reach the other agent over MCP", async () => {
    const repo = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);
    await claude("publish_change", renameChange);
    await claude("publish_change", { ...renameChange, summary: "Second.", endpoints: [{ ...renameChange.endpoints[0]!, path: "/api/orders" }] });

    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const { rejectChange } = await import("../src/core/changes.js");
    rejectChange(db, 2, "Keep the old orders route");
    db.close();

    expect((await cursor("get_updates")).text).toContain("No new updates");
    for (const id of ["c1", "c2"]) {
      const details = await cursor("get_details", { id });
      expect(details.isError).toBe(true);
      expect(details.text).not.toContain("fullName");
      expect((await cursor("ack_update", { id })).isError).toBe(true);
    }
    expect((await cursor("get_details", { id: "c1" })).text).toContain("waiting for human approval");
    expect((await cursor("get_details", { id: "c2" })).text).toContain("was rejected");

    const own = await claude("get_updates");
    expect(own.text).toContain("c2  YOUR CHANGE WAS REJECTED: Keep the old orders route");
    expect(own.text).not.toMatch(/\bc1\b/);
  });

  it("advertises all tools, with publish_change's required fields in its schema", async () => {
    const repo = setup();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "mcp"],
      env: { ...(process.env as Record<string, string>), CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: repo },
    });
    const client = new Client({ name: "t", version: "0" });
    await client.connect(transport);
    clients.push(client);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["ping", "publish_change", "get_updates", "get_context", "get_details", "ack_update", "report_work", "save_progress"]);
    const report = tools.find((t) => t.name === "report_work")!;
    expect(JSON.stringify(report.inputSchema)).toContain('"required":["did","files","request"]');
    const publish = tools.find((t) => t.name === "publish_change")!;
    expect(publish.inputSchema.required).toEqual(["summary", "reason", "files"]); // endpoints may be left out when the change lists schema, types, dependencies or env items
    expect(JSON.stringify(publish.inputSchema)).toContain('"required":["method","path","request_shape","response_shape","breaking"]');
    expect(client.getInstructions()).toContain("Never run `changehop approve`");
  });

  it("claude-code publishes, cursor reads, applies and acknowledges", async () => {
    const repo = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);

    const published = await claude("publish_change", renameChange);
    expect(published.isError).toBe(false);
    expect(published.text).toContain("Published c1. It is waiting for human approval");
    expect(published.text).toContain("Do not run `changehop approve`");
    expect((await cursor("get_updates")).text).toContain("No new updates");

    approveAll(repo);
    expect((await claude("get_updates")).text).toContain("No new updates");

    const updates = await cursor("get_updates");
    expect(updates.text).toContain("1 update to handle");
    expect(updates.text).toMatch(/c1 {2}BREAKING {2}from claude-code, branch main, commit [0-9a-f]{7}/);
    expect(updates.text).toContain("GET /api/users  BREAKING");
    expect(updates.text).toContain("GET /api/users/:id  BREAKING");
    expect(updates.text).toContain("New response: { id: number; fullName: string; email: string }");
    expect(updates.text).toContain(`What changed: ${renameChange.summary}`);
    expect(updates.text).toContain("Files, only if you need more than the shapes above: backend/app.js, backend/store.js");
    expect(updates.text).not.toContain(renameChange.reason);

    const details = await cursor("get_details", { id: "c1" });
    expect(details.text).toContain("Response: { id: number; fullName: string; email: string }");
    expect(details.text).toContain("Reason: Product wants full names everywhere.");
    expect(details.text).toContain("Files changed by claude-code (may not be in your checkout): backend/app.js, backend/store.js");
    expect(details.text).toContain("Next: update your code to match, then call ack_update with id c1.");

    const ack = await cursor("ack_update", { id: "c1" });
    expect(ack.text).toContain("Acknowledged c1.");
    expect(ack.text).toContain("No updates left.");
    expect((await cursor("get_updates")).text).toContain("No new updates");
    expect((await cursor("get_details", { id: "c1" })).text).toContain("You acknowledged this at");
  });

  it("refuses incomplete input with a message naming the missing field", async () => {
    const repo = setup();
    const claude = await agent("claude-code", repo);
    const { endpoints, ...noEndpoints } = renameChange;
    const result = await claude("publish_change", noEndpoints);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("publish_change was not saved: Missing field: endpoints");
    expect(result.text).toContain("What to do next:");
    expect(endpoints).toHaveLength(2);
  });

  it("explains a bad id", async () => {
    const repo = setup();
    const cursor = await agent("cursor", repo);
    const result = await cursor("ack_update", {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain('ack_update needs a change id like "c12", but got nothing');
  });

  it("two processes publishing and reading at the same time lose nothing", async () => {
    const repo = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);
    const N = 25;
    const change = (who: string, i: number) => ({
      ...renameChange,
      summary: `${who} change ${i}.`,
      endpoints: [{ ...renameChange.endpoints[0]!, path: `/api/${who}/${i}`, breaking: false }],
    });

    const results = await Promise.all([
      ...Array.from({ length: N }, (_, i) => claude("publish_change", change("claude", i))),
      ...Array.from({ length: N }, (_, i) => cursor("publish_change", change("cursor", i))),
      ...Array.from({ length: N }, () => cursor("get_updates")),
    ]);
    expect(results.filter((r) => r.isError).map((r) => r.text)).toEqual([]);

    const db = new DatabaseSync(join(repo, ".changehop", "changehop.db"));
    const rows = db.prepare("SELECT from_agent, count(*) AS n, count(DISTINCT seq) AS d FROM changes GROUP BY from_agent ORDER BY from_agent").all();
    expect(rows).toEqual([
      { from_agent: "claude-code", n: N, d: N },
      { from_agent: "cursor", n: N, d: N },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM change_endpoints").get()).toEqual({ n: 2 * N });
    db.close();
    approveAll(repo);

    // Each side sees exactly the other's changes, then acknowledges them all at once.
    const forGrok = (await cursor("get_updates")).text;
    expect(forGrok).toContain(`${N} updates to handle`);
    expect(forGrok).not.toContain("cursor change");
    const updateIds = [...forGrok.matchAll(/^(c\d+) /gm)].map((m) => m[1]!);
    const acks = await Promise.all([
      ...updateIds.map((id) => cursor("ack_update", { id })),
      ...Array.from({ length: N }, () => claude("get_updates")),
    ]);
    expect(acks.filter((r) => r.isError)).toEqual([]);
    expect((await cursor("get_updates")).text).toContain("No new updates");
    expect((await claude("get_updates")).text).toContain(`${N} updates to handle`);
    // 50 publishes over stdio take about 25 s on their own, before and after Phase 1;
    // with the whole suite running in parallel that can pass the 30 s default.
  }, 60_000);
});

describe("save_progress over stdio (Phase 9)", () => {
  it("saves an agent's notes, which its get_context then starts from", async () => {
    const repo = setup();
    const claude = await agent("claude-code", repo);
    const saved = await claude("save_progress", { goal: "Let people cancel an order", next: ["Add the Cancel button"], decisions: [{ decision: "A cancelled order keeps its total", why: "refunds are separate" }] });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain("Saved: 1 goal, 1 next, 1 decision (m1, m2, m3).");
    const context = await claude("get_context");
    expect(context.text).toContain("Goal (m1, noted by you): Let people cancel an order");
    expect(context.text).toContain("A cancelled order keeps its total. Why: refunds are separate");
    const bad = await claude("save_progress", { goal: "x", nonsense: true });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("save_progress was not saved");
  });
});
