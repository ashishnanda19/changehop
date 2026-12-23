// Phase 3: the handoff brief, get_context, and the decision log.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { addDecision, getContext, listDecisions, projectBrief } from "../src/core/context.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { recordRequest } from "../src/core/work.js";
import { git, makeRepo } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const DEMO = join(import.meta.dirname, "..", "demo");

function setup() {
  const repo = makeRepo();
  cpSync(DEMO, repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "demo");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const as = (agentId: string) => ({ db, root: repo, worktree: repo, agentId });
  const publish = (raw: Record<string, unknown>) =>
    publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { summary: "Orders can be paid.", reason: "Checkout.", files: ["backend/app.js"], endpoints: [], ...raw }).change;
  return { repo, db, as, publish };
}

async function cli(repo: string, args: string[], extra: Partial<Io> = {}) {
  let out = "";
  const code = await main(args, { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra });
  return { code, out };
}

const answers = (...list: string[]) => {
  const q = [...list];
  return async () => q.shift() ?? "";
};

const backendSize = (repo: string) => ["backend/app.js", "backend/store.js", "backend/server.js"].reduce((n, f) => n + readFileSync(join(repo, f), "utf8").length, 0);

describe("the brief", () => {
  it("says where, what is built, the API map and the key files, without pasting code", () => {
    const { repo, as } = setup();
    const brief = projectBrief(as("cursor"));
    expect(brief).toMatch(/Where: branch main, commit [0-9a-f]{7}/);
    expect(brief).toContain("Backend: 6 routes in backend/app.js.");
    expect(brief).toContain("Frontend: 3 API calls in frontend/app.js.");
    expect(brief).toContain("Packages: express ^5.3.0.");
    expect(brief).toMatch(/POST\s+\/api\/orders\s+backend\/app\.js:69\s+→ \{ id: number; userId/);
    expect(brief).toContain("backend/store.js (35 lines): data and helpers the route handlers use (6 routes)");
    expect(brief).toContain("frontend/app.js (94 lines): 3 API calls (lines 34, 57, 79)");
    expect(brief).toContain("frontend/index.html (34 lines)");
    expect(brief).toContain("package.json (13 lines)");
    expect(brief).toContain('get_context with endpoint: "POST /api/orders"');
    // Points to code; does not paste it.
    expect(brief).not.toContain("validItems");
    expect(brief).not.toContain("res.status(");
    expect(brief.split("\n").length).toBeLessThanOrEqual(100);
    expect(brief.length).toBeLessThan(backendSize(repo));
  });

  it("puts what matches the task first", () => {
    const { as } = setup();
    const brief = projectBrief({ ...as("cursor"), task: "Add a pay button to each order" });
    const relevant = brief.split("Most relevant to your task")[1]!.split("\n\n")[0]!;
    expect(relevant).toContain("POST /api/orders");
    expect(relevant).toContain("GET /api/orders/:id");
    expect(relevant).toContain("frontend/app.js:34");
    expect(relevant).not.toContain("/api/users");
  });

  it("shows only approved changes, items and decisions, and the person's decisions", () => {
    const { db, as, publish } = setup();
    const c = publish({ env: [{ name: "STRIPE_SECRET_KEY", action: "added" }], decisions: [{ decision: "Amounts are integer cents", why: "No float rounding." }] });
    addDecision(db, { decision: "Payments go through the backend only", why: "The key must never reach the browser.", files: [] });
    let brief = projectBrief(as("cursor"));
    expect(brief).toContain("Payments go through the backend only. Why: The key must never reach the browser.");
    expect(brief).not.toContain("Amounts are integer cents");
    expect(brief).not.toContain("STRIPE_SECRET_KEY");
    expect(brief).toContain("Waiting for the person's approval: 1 change (not shown until approved).");
    approveChange(db, c.seq);
    brief = projectBrief(as("cursor"));
    expect(brief).toContain(`Amounts are integer cents. Why: No float rounding. (${c.id})`);
    expect(brief).toContain(`${c.id}: Environment variable added: STRIPE_SECRET_KEY.`);
    expect(brief).toContain(`Approved updates you have not applied: ${c.id}`);
  });

  it("lists the agent's own open requests, never another agent's", () => {
    const { db, repo, as } = setup();
    recordRequest(db, { agentId: "cursor", worktree: repo, text: "Add a pay button to the orders list", source: "typed" });
    recordRequest(db, { agentId: "claude-code", worktree: repo, text: "Secret backend plan", source: "typed" });
    const brief = projectBrief(as("cursor"));
    expect(brief).toContain('Your open requests: q1 "Add a pay button to the orders list"');
    expect(brief).not.toContain("Secret backend plan");
  });
});

describe("uncommitted files in the brief", () => {
  it("lists real edits as unfinished, and counts changehop's own setup files apart", () => {
    const { repo, as } = setup();
    let brief = projectBrief(as("cursor"));
    expect(brief).toMatch(/Where: branch main, commit [0-9a-f]{7}; no uncommitted work \(\d+ changehop setup files not committed\)\./);
    expect(brief).not.toContain("Uncommitted files:");
    writeFileSync(join(repo, "frontend/app.js"), readFileSync(join(repo, "frontend/app.js"), "utf8") + "\n// pay button\n");
    brief = projectBrief(as("cursor"));
    expect(brief).toMatch(/; 1 uncommitted file \(and \d+ changehop setup files\)\./);
    expect(brief).toContain("- Uncommitted files: frontend/app.js.");
  });
});

describe("get_context: ask for more", () => {
  it("one endpoint: where it is, its shapes, who calls it and what it uses", () => {
    const { as } = setup();
    const text = getContext(as("cursor"), { endpoint: "POST /api/orders" });
    expect(text).toContain("POST /api/orders: defined in backend/app.js lines 69-76");
    expect(text).toContain("Request (from the code): { userId: unknown; items: unknown }");
    expect(text).toContain("Response (from the code): { id: number;");
    expect(text).toContain("No approved version yet");
    expect(text).toContain("Called from: frontend/app.js:57");
    expect(text).toContain("Uses: backend/store.js");
  });

  it("an unknown endpoint names the ones that exist", () => {
    const { as } = setup();
    expect(() => getContext(as("cursor"), { endpoint: "POST /api/payments" })).toThrow(/no route POST \/api\/payments.*POST \/api\/orders/s);
  });

  it("one file: its size, the routes in it or using it, and the calls in it", () => {
    const { as } = setup();
    const store = getContext(as("cursor"), { file: "backend/store.js" });
    expect(store).toContain("backend/store.js: 35 lines.");
    expect(store).toContain("The handlers of these routes use it: GET /api/orders, POST /api/orders, GET /api/orders/:id, GET /api/users, POST /api/users, GET /api/users/:id");
    const front = getContext(as("cursor"), { file: "frontend/app.js" });
    expect(front).toContain("API calls: line 34 GET /api/orders, line 57 POST /api/orders, line 79 GET /api/users");
    expect(() => getContext(as("cursor"), { file: "../etc/passwd" })).toThrow(/inside the repository/);
  });

  it("a section in full", () => {
    const { as } = setup();
    expect(getContext(as("cursor"), { section: "api" })).toContain("Array<{ id: number; userId: number; items: Array<{ product: string; quantity: number; unitPrice: number }>; total: number; status: string }>");
    expect(() => getContext(as("cursor"), { section: "everything" })).toThrow(/section must be one of api, files, decisions, work, changes/);
  });
});

describe("the decision log", () => {
  it("`changehop decision add` records a person's decision; `changehop decisions` lists it", async () => {
    const { repo, db } = setup();
    const r = await cli(repo, ["decision", "add", "Money is integer cents", "--why", "No float rounding", "--files", "backend/store.js"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Recorded d1: Money is integer cents");
    expect(listDecisions(db)[0]).toMatchObject({ id: "d1", by: "person", decision: "Money is integer cents", why: "No float rounding", files: ["backend/store.js"] });
    expect((await cli(repo, ["decisions"])).out).toMatch(/d1 +Money is integer cents. Why: No float rounding. Files: backend\/store.js/);
  });

  it("refuses secrets, and refuses to run from an agent's shell", async () => {
    const { repo } = setup();
    expect((await cli(repo, ["decision", "add", "Use password=hunter2hunter2 for staging"])).out).toMatch(/looks like it contains/);
    expect((await cli(repo, ["decision", "add", "x"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
  });
});

describe("changehop handoff", () => {
  it("shows the brief, asks, and the next agent's first get_context returns it once", async () => {
    const { repo, db, as } = setup();
    recordRequest(db, { agentId: "claude-code", worktree: repo, text: "Start the payments backend", source: "typed" });
    const asked: string[] = [];
    const r = await cli(repo, ["handoff", "cursor", "--from", "claude-code", "--task", "Add a pay button to each order"], { ask: async (q) => (asked.push(q), "y") });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Project brief for Grok Build");
    expect(r.out).toContain('Claude Code\'s session: q1 "Start the payments backend"');
    expect(asked).toEqual(["Give this brief to Grok Build? [y/N] "]);
    expect(r.out).toContain("Call the changehop get_context tool and continue from the handoff.");
    const first = getContext(as("cursor"), {});
    expect(first).toMatch(/^Handoff from the person/);
    expect(first).toContain("Task: Add a pay button to each order");
    expect(first).toContain("Start the payments backend");
    const second = getContext(as("cursor"), {});
    expect(second).not.toContain("Handoff from the person");
    expect(second).not.toContain("Start the payments backend");
  });

  it("stores nothing when the person says no, and refuses an agent's shell", async () => {
    const { repo, as } = setup();
    const no = await cli(repo, ["handoff", "cursor"], { ask: answers("n") });
    expect(no.out).toContain("Nothing was handed off.");
    expect(getContext(as("cursor"), {})).not.toContain("Handoff from the person");
    expect((await cli(repo, ["handoff", "cursor"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    expect((await cli(repo, ["handoff", "nobody"], { ask: answers("y") })).out).toMatch(/no agent called "nobody"/i);
  });
});

describe("the get_context MCP tool", () => {
  it("is listed, returns the brief, and get_updates says when a handoff is waiting", async () => {
    const { repo, db } = setup();
    const { callTool, setUp, TOOLS } = await import("../src/mcp/server.js");
    const { saveHandoff } = await import("../src/core/context.js");
    expect(TOOLS.map((t) => t.tool.name)).toContain("get_context");
    const s = setUp(repo, { CHANGEHOP_AGENT: "cursor", CHANGEHOP_ROOT: repo, CHANGEHOP_WORKTREE: repo });
    const say = (name: string, args: unknown = {}) => (callTool(s, name, args).content[0] as { text: string }).text;
    expect(say("get_context", { endpoint: "GET /api/users" })).toContain("GET /api/users: defined in backend/app.js lines 42-42.");
    saveHandoff(db, { to: "cursor", brief: "the brief" });
    expect(say("get_updates")).toContain("The person handed work to you: call get_context first.");
    expect(say("get_context")).toMatch(/^Handoff from the person/);
    expect(say("get_updates")).not.toContain("handed work to you");
  });
});
