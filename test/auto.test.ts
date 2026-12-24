// Phase 6 C: manual and automatic modes. A fake `claude` on PATH stands in for the
// real CLI (see run-helpers.ts); Grok Build publishes, Claude Code receives.
import { existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoRules, decideAutomatically, getMode, listDecisions, spawnAutoRun } from "../src/core/auto.js";
import { approveChange, loadChange, publishChange, type Change } from "../src/core/changes.js";
import type { Db } from "../src/core/db.js";
import { removeCommand } from "../src/core/projectcmds.js";
import { worktreesHome } from "../src/core/runs.js";
import { formatPublished } from "../src/mcp/format.js";
import { listUpdates } from "../src/core/updates.js";
import { git, writeFile } from "./helpers.js";
import { BIN, changehop, RENAME, setup } from "./run-helpers.js";

let savedNotify: string | undefined;
beforeAll(() => {
  // Nothing in these tests may pop up a real notification.
  savedNotify = process.env.CHANGEHOP_NOTIFY_COMMAND;
  process.env.CHANGEHOP_NOTIFY_COMMAND = "true";
});
afterAll(() => {
  if (savedNotify === undefined) delete process.env.CHANGEHOP_NOTIFY_COMMAND;
  else process.env.CHANGEHOP_NOTIFY_COMMAND = savedNotify;
});

/** A repo in automatic mode, turned on by the person; nothing published yet. */
async function automatic() {
  const s = setup({ publish: false });
  const on = await changehop(s.repo, ["mode", "automatic"], s.env, ["yes"]);
  expect(on.out, on.out).toContain("Automatic mode is on.");
  const started: number[] = [];
  const publish = (input: unknown, agentId = "cursor", worktree = s.repo) =>
    publishChange({ db: s.db, agentId, worktree, root: s.repo, decide: (c) => decideAutomatically(s.db, c, { root: s.repo, worktree, env: s.env, startAutoRun: (seq) => started.push(seq) }) }, input);
  return { ...s, publish, started };
}

function rulesFor(db: Db, repo: string, env: Record<string, string>, change: Change) {
  return autoRules(db, change, { root: repo, worktree: repo, env }).map((m) => m.rule);
}

const endpoint = (method: string, path: string, response = "{ ok: boolean }") => ({ method, path, request_shape: "none", response_shape: response, breaking: false });

describe("manual mode (the default)", () => {
  it("decides nothing: a published change waits for the person", () => {
    const { repo, db, env } = setup({ publish: false });
    expect(getMode(db)).toBe("manual");
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    const r = publishChange({ db, agentId: "cursor", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, { root: repo, worktree: repo, env, startAutoRun: () => { throw new Error("must not run"); } }) }, RENAME);
    expect(r.change.status).toBe("pending");
    expect(r.auto).toBeUndefined();
    expect(listDecisions(db)).toEqual([]);
  });
});

describe("the rules (code, not a model)", () => {
  it("an ordinary field rename matches none; risky changes each match their rule", async () => {
    const { repo, db, env, publish } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    const ordinary = publish(RENAME);
    expect(ordinary.auto?.action, JSON.stringify(ordinary.auto)).toBe("approved");

    const check = (input: Record<string, unknown>) => {
      writeFile(join(repo, "backend/app.js"), `// ${Math.random()}\n` + readFileSync(join(repo, "backend/app.js"), "utf8"));
      const r = publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, { reason: "x", files: ["backend/app.js"], ...input });
      return rulesFor(db, repo, env, r.change);
    };
    expect(check({ summary: "Remove a user.", endpoints: [endpoint("DELETE", "/api/users/:id")] })).toContain("deletes-data");
    expect(check({ summary: "Purge old rows nightly.", endpoints: [endpoint("POST", "/api/jobs")] })).toContain("deletes-data");
    expect(check({ summary: "Add a nickname column.", endpoints: [], schema: [{ table: "users", change: "add nickname text", breaking: false }] })).toContain("schema");
    expect(check({ summary: "New token endpoint.", endpoints: [endpoint("POST", "/api/auth/token")] })).toContain("sensitive");
    expect(check({ summary: "Users get passwordHash.", endpoints: [endpoint("GET", "/api/users/:id", "{ passwordHash: string }")] })).toContain("sensitive");
    expect(check({ summary: "Add checkout.", endpoints: [endpoint("POST", "/api/checkout")] })).toContain("sensitive");
    expect(check({ summary: "Read the mail key.", endpoints: [], env: [{ name: "MAIL_KEY", action: "added", why: "mail" }] })).toContain("sensitive");
    expect(check({ summary: "Add zod.", endpoints: [], dependencies: [{ name: "zod", action: "added", version: "^3", why: "validation" }] })).toContain("dependencies");
    // Words inside other words do not count: authorName is not auth, dropdown is not drop.
    expect(check({ summary: "Books get authorName for the dropdown.", endpoints: [endpoint("GET", "/api/books", "{ authorName: string }")] })).toEqual([]);
  });

  it("asks when it cannot verify: no test command, no agent it can start, a warning from git", async () => {
    const { repo, db, env } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    const c = publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, RENAME).change;
    expect(rulesFor(db, repo, env, c)).toEqual([]);
    // A file listed that git says did not change: changehop's check warns, so it cannot be verified.
    const warned = publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, { ...RENAME, summary: "Also frontend.", files: ["frontend/app.js"] }).change;
    expect(warned.warnings.length).toBeGreaterThan(0);
    expect(rulesFor(db, repo, env, warned)).toContain("unverified");
    // An agent app may start changehop with a short PATH: the CLI found when the person turned automatic mode on is used.
    // (A folder with only node in it: the real CLI may sit next to node, and must not run here.)
    const nodeOnly = mkdtempSync(join(tmpdir(), "changehop-node-"));
    symlinkSync(process.execPath, join(nodeOnly, "node"));
    const shortPath = { ...env, PATH: `${nodeOnly}:/usr/bin:/bin` };
    expect(autoRules(db, c, { root: repo, worktree: repo, env: shortPath }).map((m) => m.why)).toEqual([]);
    // Not there at all: no receiving agent can be started.
    db.prepare("DELETE FROM settings WHERE key LIKE 'run_program_%'").run();
    expect(autoRules(db, c, { root: repo, worktree: repo, env: shortPath }).map((m) => m.why).join(" ")).toContain("changehop can start none of the agents that receive it");
    removeCommand(db, "test", "");
    expect(autoRules(db, c, { root: repo, worktree: repo, env }).map((m) => m.why).join(" ")).toContain("no test command is set");
  });

  it("a change published from a run's worktree, or past the hourly limit, waits for the person", async () => {
    const { repo, db, env } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    const c = publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, RENAME).change;
    const runWorktree = join(worktreesHome(repo, env), "changehop-claude-code-c1");
    expect(autoRules(db, c, { root: repo, worktree: runWorktree, env }).map((m) => m.rule)).toContain("from-a-run");
    const insert = db.prepare("INSERT INTO agent_runs (change_seq, agent_id, mode, branch, worktree, base_commit, started_at, status) VALUES (?, 'claude-code', 'automatic', 'b', 'w', 'x', ?, 'done')");
    for (let i = 0; i < 6; i++) insert.run(c.seq, new Date().toISOString());
    expect(rulesFor(db, repo, env, c)).toContain("limit");
  });

  it("a risky change waits, and the publishing agent and the log say why", async () => {
    const { repo, env, db, publish, started } = await automatic();
    const r = publish({ summary: "Drop the sessions table.", reason: "Unused.", endpoints: [endpoint("DELETE", "/api/sessions")], files: ["backend/app.js"] });
    expect(r.change.status).toBe("pending");
    expect(r.auto?.action).toBe("asked");
    expect(started).toEqual([]);
    const text = formatPublished(r);
    expect(text).toContain("This project is in automatic mode, but c1 waits for human approval because it may delete data (DELETE /api/sessions)");
    expect(text).toContain("touches authentication, payments or secrets");
    const [asked] = listDecisions(db);
    expect(asked).toMatchObject({ action: "asked", changeSeq: 1 });
    expect(asked!.reason).toContain("may delete data");
    expect((await changehop(repo, ["pending"], env)).out).toContain("Why it waits: automatic mode left it for you: it may delete data (DELETE /api/sessions)");
  });
});

describe("automatic mode", () => {
  it("done when (stand-in): a field rename is approved by changehop, Claude Code updates the frontend on a new branch, the tests pass, nothing is merged", async () => {
    const { repo, db, env, publish, started } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    const r = publish(RENAME);
    expect(r.change.status).toBe("approved");
    expect(formatPublished(r)).toContain("matched none of its rules, so changehop approved it");
    expect(started).toEqual([1]);

    const ran = await changehop(repo, ["auto-run", "c1"], env);
    expect(ran.code, ran.out).toBe(0);
    expect(ran.out).toContain("r1: your commands passed on changehop/claude-code-c1.");
    expect(ran.out).toContain("changehop could not start Antigravity");
    const run = db.prepare("SELECT mode, status, verify_exit, branch FROM agent_runs").get();
    expect(run).toEqual({ mode: "automatic", status: "done", verify_exit: 0, branch: "changehop/claude-code-c1" });
    expect(git(repo, "show", "changehop/claude-code-c1:frontend/app.js")).toContain("u.fullName");
    // Never merged: the person's checkout and branch are as they were.
    expect(readFileSync(join(repo, "frontend/app.js"), "utf8")).toContain("u.name");
    expect(git(repo, "branch", "--merged", "HEAD")).not.toContain("changehop/claude-code-c1");
    expect(getMode(db)).toBe("automatic");
    // Newest first: the person hears about the agent that cannot be started before the run, not after it.
    expect(listDecisions(db).map((d) => d.action)).toEqual(["ran", "could-not-run", "approved", "mode"]);
    // Once per change: a second auto-run starts nothing.
    await changehop(repo, ["auto-run", "c1"], env);
    expect((db.prepare("SELECT count(*) AS n FROM agent_runs").get() as { n: number }).n).toBe(1);

    const log = await changehop(repo, ["auto"], env);
    expect(log.out).toContain("approved  c1: It matched none of the rules, so changehop approved it.");
    expect(log.out).toContain("ran  c1 r1: Your commands passed on changehop/claude-code-c1.");
  });

  it("when a test fails it stops: back to manual, the branch kept, and it says so", async () => {
    const { repo, db, env, publish } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    publish(RENAME);
    const ran = await changehop(repo, ["auto-run", "c1"], { ...env, FAKE_EDIT: "no" });
    expect(ran.out).toContain("r1: your commands failed on changehop/claude-code-c1.");
    expect(getMode(db)).toBe("manual");
    const [stopped] = listDecisions(db);
    expect(stopped).toMatchObject({ action: "stopped", changeSeq: 1, runSeq: 1 });
    expect(stopped!.reason).toContain("changehop stopped automatic mode: r1 (Claude Code on c1): your commands failed. The branch changehop/claude-code-c1 and its worktree are kept for you.");
    const notice = db.prepare("SELECT value FROM settings WHERE key = 'notify_last'").get() as { value: string } | undefined;
    expect(notice?.value).toContain('"ok":true');
    // Manual now: the next change waits.
    writeFile(join(repo, "backend/app.js"), "// later\n" + readFileSync(join(repo, "backend/app.js"), "utf8"));
    expect(publish({ ...RENAME, summary: "Later." }).change.status).toBe("pending");
    expect((await changehop(repo, ["mode"], env)).out).toContain("Manual mode");
  });

  it("the background path: an approval starts `changehop auto-run` by itself", async () => {
    const { repo, db, env } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    publishChange({ db, agentId: "cursor", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, { root: repo, worktree: repo, env: { ...process.env, ...env }, startAutoRun: (seq) => spawnAutoRun(repo, seq, { ...process.env, ...env }, { command: process.execPath, args: [BIN] }) }) }, RENAME);
    let status = "";
    for (let i = 0; i < 100 && status !== "done" && status !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      status = (db.prepare("SELECT status FROM agent_runs").get() as { status: string } | undefined)?.status ?? "";
    }
    expect(status, existsSync(join(repo, ".changehop", "auto-run.log")) ? readFileSync(join(repo, ".changehop", "auto-run.log"), "utf8") : "no log").toBe("done");
    expect(readFileSync(join(repo, ".changehop", "auto-run.log"), "utf8")).toContain("Starting Claude Code on c1");
  });

  it("changehop stop works from any shell, and stops a run that is going", async () => {
    const { repo, db, env, publish } = await automatic();
    writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
    publish(RENAME);
    const going = changehop(repo, ["auto-run", "c1"], { ...env, FAKE_SLEEP: "30" });
    let pid: number | null = null;
    for (let i = 0; i < 100 && !pid; i++) {
      await new Promise((r) => setTimeout(r, 100));
      pid = (db.prepare("SELECT pid FROM agent_runs").get() as { pid: number | null } | undefined)?.pid ?? null;
    }
    expect(pid).not.toBeNull();
    const stopped = await changehop(repo, ["stop"], { ...env, CHANGEHOP_AGENT: "cursor" });
    expect(stopped.out).toContain("Stopped automatic mode: the project is in manual mode now.");
    expect(stopped.out).toContain("Stopped r1 (changehop/claude-code-c1)");
    const done = await going;
    expect(done.out).toContain("r1 was stopped: Stopped by `changehop stop`.");
    expect(db.prepare("SELECT status, summary FROM agent_runs").get()).toEqual({ status: "failed", summary: "Stopped by `changehop stop`." });
    expect(() => process.kill(pid!, 0)).toThrow();
    expect(getMode(db)).toBe("manual");
  });

  it("changehop undo takes back an automatic approval: rejected, what it replaced comes back, the run's branch removed", async () => {
    const s = setup();
    // c1 was approved by the person. Automatic mode on; c2 replaces it.
    expect(loadChange(s.db, 1)!.status).toBe("approved");
    await changehop(s.repo, ["mode", "automatic"], s.env, ["yes"]);
    writeFile(join(s.repo, "backend/app.js"), readFileSync(join(s.repo, "backend/app.js"), "utf8").replace("fullName:", "displayName:"));
    const c2 = publishChange({ db: s.db, agentId: "cursor", worktree: s.repo, root: s.repo, decide: (c) => decideAutomatically(s.db, c, { root: s.repo, worktree: s.repo, env: s.env, startAutoRun: () => undefined }) }, { ...RENAME, summary: "GET /api/users/:id returns displayName.", endpoints: [{ ...RENAME.endpoints[0]!, response_shape: "{ id: number; displayName: string }" }] });
    expect(c2.change.status).toBe("approved");
    expect(loadChange(s.db, 1)!.status).toBe("superseded");
    await changehop(s.repo, ["auto-run", "c2"], { ...s.env, FAKE_EDIT: "no" });
    expect(git(s.repo, "branch", "--list", "changehop/claude-code-c2")).toContain("changehop/claude-code-c2");

    // Only the person; c1 was the person's own approval, not changehop's.
    expect((await changehop(s.repo, ["undo", "c2"], { ...s.env, CHANGEHOP_AGENT: "cursor" }, ["y"])).out).toContain("Only a person can undo an automatic approval");
    expect((await changehop(s.repo, ["undo", "c1"], s.env, ["y"])).out).toContain("c1 was not approved automatically");

    const undone = await changehop(s.repo, ["undo", "c2"], s.env, ["y"]);
    expect(undone.code, undone.out).toBe(0);
    expect(undone.out).toContain("Undid c2: it is rejected now.");
    expect(undone.out).toContain("c1 came back.");
    expect(loadChange(s.db, 2)!.status).toBe("rejected");
    expect(loadChange(s.db, 2)!.rejectReason).toBe("Approved automatically, then undone by the person.");
    expect(loadChange(s.db, 1)!.status).toBe("approved");
    expect(listUpdates(s.db, "claude-code").map((u) => u.id)).toEqual(["c1"]);
    expect(git(s.repo, "branch", "--list", "changehop/claude-code-c2").trim()).toBe("");
    expect((await changehop(s.repo, ["undo", "c2"], s.env, ["y"])).out).toContain("c2 was already undone.");
  });

  it("changehop mode automatic: only a person, needs a test command, refuses with a passphrase; manual from anywhere", async () => {
    const { repo, db, env } = setup({ publish: false });
    expect((await changehop(repo, ["mode", "automatic"], { ...env, CHANGEHOP_AGENT: "cursor" }, ["yes"])).out).toContain("Only a person can turn on automatic mode");
    removeCommand(db, "test", "");
    expect((await changehop(repo, ["mode", "automatic"], env, ["yes"])).out).toContain("No test command is set");
    const shown = await changehop(repo, ["mode", "automatic"], { ...env, PATH: "/usr/bin:/bin" }, ["yes"]);
    expect(shown.out).toContain("No test command is set");

    const s = setup({ publish: false });
    const plan = await changehop(s.repo, ["mode", "automatic"], s.env, ["no"]);
    expect(plan.out).toContain("A change waits for you, even in automatic mode, when:");
    expect(plan.out).toContain("Claude Code: Claude Code runs on your API key");
    expect(plan.out).toContain("Grok Build: changehop cannot start it");
    expect(plan.out).toContain("Nothing changed: still manual.");
    expect(getMode(s.db)).toBe("manual");
    await changehop(s.repo, ["mode", "automatic"], s.env, ["yes"]);
    expect(getMode(s.db)).toBe("automatic");
    expect((await changehop(s.repo, ["mode", "manual"], { ...s.env, CHANGEHOP_AGENT: "cursor" })).out).toContain("Manual mode: nothing is sent or run without your approval.");
    expect(getMode(s.db)).toBe("manual");
    // An agent cannot make changehop run anything by calling auto-run itself.
    approveChange(s.db, publishChange({ db: s.db, agentId: "cursor", worktree: s.repo, root: s.repo }, RENAME).change.seq);
    const sneaky = await changehop(s.repo, ["auto-run", "c1"], { ...s.env, CHANGEHOP_AGENT: "cursor" });
    expect(sneaky.out).toContain("Automatic mode is off, so changehop started nothing for c1.");
    expect((s.db.prepare("SELECT count(*) AS n FROM agent_runs").get() as { n: number }).n).toBe(0);
  });
});
