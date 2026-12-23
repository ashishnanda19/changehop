// Phase 6 B: bridge starts the other agent's own CLI on an approved change, on its own
// branch and worktree, runs the person's commands and reports. A fake `claude` on PATH
// stands in for the real one: it answers `auth status`, records how it was started,
// and edits the frontend the way the update says.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { setCommand } from "../src/core/projectcmds.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/bridge.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: process.env.FAKE_AUTH || "api_key", email: "someone@example.com" }));
  process.exit(0);
}
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), bridgeVars: Object.keys(process.env).filter((k) => k.startsWith("BRIDGE_")) }));
const finish = () => {
  if (process.env.FAKE_EDIT !== "no") {
    const f = "frontend/app.js";
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("u.name", "u.fullName"));
  }
  console.log(JSON.stringify({ result: "Changed frontend/app.js to read fullName.", is_error: false, total_cost_usd: 0.12 }));
};
if (process.env.FAKE_SLEEP) setTimeout(finish, Number(process.env.FAKE_SLEEP) * 1000); else finish();
`;

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users/:id", (req, res) => res.json({ id: 1, name: "Ada" }));\napp.listen(3000);\n');
  writeFile(join(repo, "frontend/app.js"), 'const u = await (await fetch("/api/users/1")).json();\ndocument.title = u.name;\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".bridge", "bridge.db"));
  // Cursor changes the backend (uncommitted) and publishes; the person approves.
  writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
  const c = publishChange(
    { db, agentId: "cursor", worktree: repo, root: repo },
    { summary: "GET /api/users/:id returns fullName instead of name.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.js"] },
  ).change;
  approveChange(db, c.seq);
  setCommand(db, { kind: "test", folder: "", command: "grep -q u.fullName frontend/app.js && grep -q fullName backend/app.js", timeoutSec: 60 });

  const tools = mkdtempSync(join(tmpdir(), "bridge-fake-"));
  mkdirSync(join(tools, "bin"));
  writeFileSync(join(tools, "bin", "claude"), FAKE);
  chmodSync(join(tools, "bin", "claude"), 0o755);
  const home = join(tools, "home");
  mkdirSync(home);
  const log = join(tools, "log.json");
  const env = { PATH: `${join(tools, "bin")}:${process.env.PATH}`, HOME: home, FAKE_LOG: log, BRIDGE_NOTIFY_COMMAND: "true" };
  return { repo, db, env, home, log, change: c };
}

async function bridge(repo: string, args: string[], env: Record<string, string>, answers: string[] = []) {
  let out = "";
  const queue = [...answers];
  const io: Io = { cwd: repo, env, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async (q: string) => { out += q; return queue.shift() ?? "n"; } };
  const code = await main(args, io);
  return { code, out };
}

describe("bridge run", () => {
  it("done when (stand-in): Claude Code applies the approved change on its own branch, and the person's test passes", async () => {
    const { repo, db, env, home, log } = setup();
    const r = await bridge(repo, ["run", "claude-code"], env, ["yes"]);
    expect(r.code, r.out).toBe(0);
    // The plan, shown before anything starts.
    expect(r.out).toContain("Branch: bridge/claude-code-c1");
    expect(r.out).toContain("billed as API usage, capped at $2.00 for this run");
    expect(r.out).toContain("Claude Code may edit files in the worktree without asking");
    expect(r.out).toContain("bridge runs Claude Code only with an API key");
    expect(r.out).toContain("Login: an API key");
    expect(r.out).not.toContain("someone@example.com");
    // The report.
    expect(r.out).toContain("Claude Code finished: Changed frontend/app.js to read fullName.");
    expect(r.out).toContain("Cost reported by Claude Code: $0.12");
    expect(r.out).toContain("Changed on the branch: frontend/app.js");
    expect(r.out).toMatch(/test: passed/);
    expect(r.out).toContain("bridge did not merge anything");

    // How the CLI was started: in the worktree, with the brief, the cap and bridge's own MCP config.
    const started = JSON.parse(readFileSync(log, "utf8"));
    const worktree = started.cwd as string;
    expect(worktree.startsWith(join(realpathSync(home), ".bridge", "worktrees"))).toBe(true);
    expect(started.args[0]).toBe("-p");
    expect(started.args[1]).toContain('call the bridge ack_update tool with id "c1"');
    expect(started.args[1]).toContain("fullName");
    expect(started.args).toEqual(expect.arrayContaining(["--max-budget-usd", "2.00", "--mcp-config", join(worktree, ".mcp.json"), "--strict-mcp-config", "--permission-mode", "acceptEdits"]));
    expect(started.bridgeVars).toEqual([]);

    // The branch holds only the agent's edit, on top of the code c1 was published from.
    expect(git(repo, "show", "--name-only", "--format=%s", "bridge/claude-code-c1").trim().split("\n")).toEqual(["bridge run r1: Claude Code applied c1", "", "frontend/app.js"]);
    expect(git(repo, "show", "bridge/claude-code-c1:backend/app.js")).toContain("fullName");
    // The person's checkout is untouched.
    expect(readFileSync(join(repo, "frontend/app.js"), "utf8")).toContain("u.name");
    const run = db.prepare("SELECT status, cost_usd, verify_exit FROM agent_runs").get() as { status: string; cost_usd: number; verify_exit: number };
    expect(run).toEqual({ status: "done", cost_usd: 0.12, verify_exit: 0 });
    expect((await bridge(repo, ["runs"], env)).out).toContain("r1  Claude Code on c1: done; your commands passed");
  });

  it("says plainly when the person's test fails, and keeps the branch to look at", async () => {
    const { repo, env } = setup();
    const r = await bridge(repo, ["run", "claude-code", "c1"], { ...env, FAKE_EDIT: "no" }, ["yes"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("The agent changed no files.");
    expect(r.out).toMatch(/test: failed/);
    expect(r.out).toContain("Your commands failed on bridge/claude-code-c1. The branch and worktree are kept for you to look at");
  });

  it("stops the agent at the time limit", async () => {
    const { repo, db, env } = setup();
    const r = await bridge(repo, ["run", "claude-code", "--timeout", "1"], { ...env, FAKE_SLEEP: "5" }, ["yes"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Claude Code was stopped after 1 s (the time limit).");
    expect((db.prepare("SELECT status FROM agent_runs").get() as { status: string }).status).toBe("timeout");
  });

  it("refuses: a subscription login, an agent it cannot start, an unapproved change, an agent's shell", async () => {
    const { repo, db, env } = setup();
    const sub = await bridge(repo, ["run", "claude-code"], { ...env, FAKE_AUTH: "claude.ai" }, ["yes"]);
    expect(sub.code).not.toBe(0);
    expect(sub.out).toContain("Claude Code is signed in with a Claude subscription login. bridge starts Claude Code only with an API key");
    expect(sub.out).not.toContain("someone@example.com");

    expect((await bridge(repo, ["run", "cursor"], env)).out).toContain("bridge cannot start Cursor by itself");

    writeFile(join(repo, "backend/app.js"), "// another change\n");
    publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, { summary: "Drop users.", reason: "x", endpoints: [{ method: "DELETE", path: "/api/users/:id", request_shape: "none", response_shape: "none", breaking: false }], files: ["backend/app.js"] });
    expect((await bridge(repo, ["run", "claude-code", "c2"], env)).out).toContain("c2 is pending, not approved");

    expect((await bridge(repo, ["run", "claude-code"], { ...env, CLAUDECODE: "1" })).out).toContain("Only a person can");
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 0 });
  });

  it("starts nothing without a yes; the first run in a project needs the word yes", async () => {
    const { repo, db, env } = setup();
    const r = await bridge(repo, ["run", "claude-code"], env, ["y"]);
    expect(r.out).toContain("Type yes to go on");
    expect(r.out).toContain("Nothing was started.");
    expect(git(repo, "branch", "--list", "bridge/*").trim()).toBe("");
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 0 });
  });

  it("a second run gets its own branch; --clean removes a run's worktree and unmerged branch after a yes", async () => {
    const { repo, env } = setup();
    await bridge(repo, ["run", "claude-code"], { ...env, FAKE_EDIT: "no" }, ["yes"]);
    const second = await bridge(repo, ["run", "claude-code"], env, ["y"]);
    expect(second.out).toContain("Branch: bridge/claude-code-c1-2");
    const worktree = JSON.parse(readFileSync(env.FAKE_LOG, "utf8")).cwd as string;
    const clean = await bridge(repo, ["run", "--clean", "r2"], env, ["y"]);
    expect(clean.code, clean.out).toBe(0);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, "branch", "--list", "bridge/claude-code-c1-2").trim()).toBe("");
    expect(git(repo, "branch", "--list", "bridge/claude-code-c1").trim()).not.toBe("");
  });
});
