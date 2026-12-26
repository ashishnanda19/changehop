// Phase 6 B: changehop starts the other agent's own CLI on an approved change, on its own
// branch and worktree, runs the person's commands and reports. A fake `claude` on PATH
// stands in for the real one: it answers `auth status`, records how it was started,
// and edits the frontend the way the update says.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publishChange } from "../src/core/changes.js";
import { listRuns } from "../src/core/runs.js";
import { loadRequest, recordRequest } from "../src/core/work.js";
import { git, writeFile } from "./helpers.js";
import { changehop, setup } from "./run-helpers.js";

describe("changehop run", () => {
  it("done when (stand-in): Claude Code applies the approved change on its own branch, and the person's test passes", async () => {
    const { repo, db, env, home, log } = setup();
    const r = await changehop(repo, ["run", "claude-code"], env, ["yes"]);
    expect(r.code, r.out).toBe(0);
    // The plan, shown before anything starts.
    expect(r.out).toContain("Branch: changehop/claude-code-c1");
    expect(r.out).toContain("billed as API usage, capped at $2.00 for this run");
    expect(r.out).toContain("Claude Code may edit files in the worktree without asking");
    expect(r.out).toContain("changehop runs Claude Code only with an API key");
    expect(r.out).toContain("Login: an API key");
    expect(r.out).not.toContain("someone@example.com");
    // The report.
    expect(r.out).toContain("Claude Code finished: Changed frontend/app.js to read fullName.");
    expect(r.out).toContain("Cost reported by Claude Code: $0.12");
    expect(r.out).toContain("Changed on the branch: frontend/app.js");
    expect(r.out).toMatch(/test: passed/);
    expect(r.out).toContain("changehop did not merge anything");

    // How the CLI was started: in the worktree, with the brief, the cap and changehop's own MCP config.
    const started = JSON.parse(readFileSync(log, "utf8"));
    const worktree = started.cwd as string;
    expect(worktree.startsWith(join(realpathSync(home), ".changehop", "worktrees"))).toBe(true);
    expect(started.args[0]).toBe("-p");
    expect(started.args[1]).toContain('call the changehop ack_update tool with id "c1"');
    expect(started.args[1]).toContain("fullName");
    expect(started.args).toEqual(expect.arrayContaining(["--max-budget-usd", "2.00", "--mcp-config", join(worktree, ".mcp.json"), "--strict-mcp-config", "--permission-mode", "acceptEdits"]));
    expect(started.bridgeVars).toEqual([]);

    // Its hook sees the brief as a prompt: one line stands for it, not a request of the person's.
    const q = recordRequest(db, { agentId: "claude-code", worktree: listRuns(db)[0]!.worktree, text: started.args[1], source: "hook", conversation: "run" })!;
    db.prepare("UPDATE requests SET created_at = ? WHERE seq = ?").run(listRuns(db)[0]!.startedAt, q.seq);
    expect(loadRequest(db, q.seq)).toMatchObject({ by: "changehop", text: expect.stringMatching(/^Apply c1: \S.{0,60}$/) });

    // The branch holds only the agent's edit, on top of the code c1 was published from.
    expect(git(repo, "show", "--name-only", "--format=%s", "changehop/claude-code-c1").trim().split("\n")).toEqual(["changehop run r1: Claude Code applied c1", "", "frontend/app.js"]);
    expect(git(repo, "show", "changehop/claude-code-c1:backend/app.js")).toContain("fullName");
    // The person's checkout is untouched.
    expect(readFileSync(join(repo, "frontend/app.js"), "utf8")).toContain("u.name");
    const run = db.prepare("SELECT status, cost_usd, verify_exit FROM agent_runs").get() as { status: string; cost_usd: number; verify_exit: number };
    expect(run).toEqual({ status: "done", cost_usd: 0.12, verify_exit: 0 });
    expect((await changehop(repo, ["runs"], env)).out).toContain("r1  Claude Code on c1: done; your commands passed");
  });

  it("says plainly when the person's test fails, and keeps the branch to look at", async () => {
    const { repo, env } = setup();
    const r = await changehop(repo, ["run", "claude-code", "c1"], { ...env, FAKE_EDIT: "no" }, ["yes"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("The agent changed no files.");
    expect(r.out).toMatch(/test: failed/);
    expect(r.out).toContain("Your commands failed on changehop/claude-code-c1. The branch and worktree are kept for you to look at");
  });

  it("stops the agent at the time limit", async () => {
    const { repo, db, env } = setup();
    const r = await changehop(repo, ["run", "claude-code", "--timeout", "1"], { ...env, FAKE_SLEEP: "5" }, ["yes"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Claude Code was stopped after 1 s (the time limit).");
    expect((db.prepare("SELECT status FROM agent_runs").get() as { status: string }).status).toBe("timeout");
  });

  it("refuses: a subscription login, an agent it cannot start, an unapproved change, an agent's shell", async () => {
    const { repo, db, env } = setup();
    const sub = await changehop(repo, ["run", "claude-code"], { ...env, FAKE_AUTH: "claude.ai" }, ["yes"]);
    expect(sub.code).not.toBe(0);
    expect(sub.out).toContain("Claude Code is signed in with a Claude subscription login. changehop starts Claude Code only with an API key");
    expect(sub.out).not.toContain("someone@example.com");

    // Grok Build: only with an xAI API key, never with the grok login.
    const noKey = await changehop(repo, ["run", "grok-build"], env);
    expect(noKey.out).toContain("changehop starts Grok Build only with an xAI API key");

    writeFile(join(repo, "backend/app.js"), "// another change\n");
    publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, { summary: "Drop users.", reason: "x", endpoints: [{ method: "DELETE", path: "/api/users/:id", request_shape: "none", response_shape: "none", breaking: false }], files: ["backend/app.js"] });
    expect((await changehop(repo, ["run", "claude-code", "c2"], env)).out).toContain("c2 is pending, not approved");

    expect((await changehop(repo, ["run", "claude-code"], { ...env, CLAUDECODE: "1" })).out).toContain("Only a person can");
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 0 });
  });

  it("starts Grok Build headless with its API key and an empty settings folder of the run's own", async () => {
    const { repo, db, env, home, log } = setup({ from: "claude-code" });
    const r = await changehop(repo, ["run", "grok-build"], { ...env, XAI_API_KEY: "test-key" }, ["yes"]);
    expect(r.out).toContain("Grok Build runs on your xAI API key");
    const seen = JSON.parse(readFileSync(log, "utf8")) as { args: string[]; cwd: string; grokHome: string; grokHomeEmpty: boolean; hasKey: boolean; changehopVars: string[] };
    expect(seen.args.slice(0, 1)).toEqual(["-p"]);
    expect(seen.args[seen.args.indexOf("--cwd") + 1]).toBe(seen.cwd);
    expect(seen.hasKey).toBe(true);
    expect(seen.changehopVars).toEqual([]);
    // grok saw an empty folder of the run's own as its home: no login, no settings of the person's.
    expect(seen.grokHomeEmpty).toBe(true);
    expect(seen.grokHome.startsWith(home)).toBe(false);
    expect(existsSync(seen.grokHome)).toBe(false);
    const run = db.prepare("SELECT status, cost_usd FROM agent_runs").get() as { status: string; cost_usd: number };
    expect(run).toEqual({ status: "done", cost_usd: 0.05 });
    expect(r.code).toBe(0);
  });

  it("starts nothing without a yes; the first run in a project needs the word yes", async () => {
    const { repo, db, env } = setup();
    const r = await changehop(repo, ["run", "claude-code"], env, ["y"]);
    expect(r.out).toContain("Type yes to go on");
    expect(r.out).toContain("Nothing was started.");
    expect(git(repo, "branch", "--list", "changehop/*").trim()).toBe("");
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get()).toEqual({ n: 0 });
  });

  it("a second run gets its own branch; --clean removes a run's worktree and unmerged branch after a yes", async () => {
    const { repo, env } = setup();
    await changehop(repo, ["run", "claude-code"], { ...env, FAKE_EDIT: "no" }, ["yes"]);
    const second = await changehop(repo, ["run", "claude-code"], env, ["y"]);
    expect(second.out).toContain("Branch: changehop/claude-code-c1-2");
    const worktree = JSON.parse(readFileSync(env.FAKE_LOG, "utf8")).cwd as string;
    const clean = await changehop(repo, ["run", "--clean", "r2"], env, ["y"]);
    expect(clean.code, clean.out).toBe(0);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, "branch", "--list", "changehop/claude-code-c1-2").trim()).toBe("");
    expect(git(repo, "branch", "--list", "changehop/claude-code-c1").trim()).not.toBe("");
  });
});
