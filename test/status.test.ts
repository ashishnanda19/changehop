// Phase 10, items 2, 3, 5 and 6: what each agent is doing, why a change waits, and no agent waking another.
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { autoRules, decideAutomatically, listDecisions } from "../src/core/auto.js";
import { approveChange, loadChange, publishChange, rejectChange } from "../src/core/changes.js";
import { guardEdit } from "../src/core/claims.js";
import { recordTurn, saveProgress } from "../src/core/memory.js";
import { agentStatus } from "../src/core/status.js";
import { worktreesHome } from "../src/core/runs.js";
import { recordRequest, setCapture } from "../src/core/work.js";
import { git, writeFile } from "./helpers.js";
import { changehop, RENAME, setup } from "./run-helpers.js";

const touch = (repo: string) => writeFile(join(repo, "backend/app.js"), `${readFileSync(join(repo, "backend/app.js"), "utf8")}// x\n`);

describe("changehop status", () => {
  it("says what each agent is doing now, what is unfinished and what is blocked", async () => {
    const { repo, db, env } = setup();
    setCapture(db, true);
    recordRequest(db, { agentId: "claude-code", worktree: repo, text: "Show full names", source: "hook", conversation: "s1" });
    guardEdit(db, { agentId: "claude-code", worktree: repo, session: "s1", paths: ["frontend/app.js"], env });
    saveProgress({ db, agentId: "antigravity", worktree: repo }, { goal: "Dark theme", next: ["Pick the colours"], questions: ["Blue or green?"] });
    recordTurn(db, "antigravity", repo, { session: "a1", ended: "cut", why: "rate_limit" });
    touch(repo);
    publishChange({ db, agentId: "antigravity", worktree: repo, root: repo }, { ...RENAME, summary: "Orders get a total.", endpoints: [{ ...RENAME.endpoints[0], path: "/api/orders/:id" }] });

    const { out, code } = await changehop(repo, ["status"], env);
    expect(code, out).toBe(0);
    const part = (name: string) => out.split(/\n(?=\S)/).find((p) => p.startsWith(name))!;
    expect(part("Claude Code")).toMatch(/Now:\s+editing frontend\/app\.js/);
    expect(part("Claude Code")).toContain('on q1 "Show full names"');
    expect(part("Claude Code")).toMatch(/Unfinished:[\s\S]*has not applied c1/);
    expect(part("Antigravity")).toMatch(/last turn was cut short \(rate_limit\)/);
    expect(part("Antigravity")).toMatch(/Unfinished:[\s\S]*Dark theme[\s\S]*Pick the colours/);
    expect(part("Antigravity")).toMatch(/Blocked:[\s\S]*Blue or green\?/);
    expect(part("Antigravity")).toMatch(/c2 \(breaking\) waits for you: the project is in manual mode/);
    expect(part("Grok Build")).toMatch(/Now:\s+not seen here yet/);
    // How each agent gets a change.
    expect(part("Claude Code")).toMatch(/Gets changes:\s+you can start it on its own branch/);
    expect(part("Antigravity")).toMatch(/Gets changes:.*cannot start it/);
  });

  it("says it in a few words too, for a small screen", () => {
    const { repo, db, env } = setup();
    const short = (id: string) => agentStatus(db, env).find((a) => a.agentId === id)!.short;
    expect(short("cursor")).toBe("Not used yet");
    recordTurn(db, "antigravity", repo, { session: "a1", ended: "finished" });
    db.prepare("UPDATE sessions SET last_at = ? WHERE agent_id = 'antigravity'").run(new Date(Date.now() - 17 * 3600_000).toISOString());
    expect(short("antigravity")).toBe("Last active 17 hours ago");
    recordTurn(db, "antigravity", repo, { session: "a1", ended: "cut", why: "rate_limit" });
    expect(short("antigravity")).toMatch(/^Cut short /);
    setCapture(db, true);
    recordRequest(db, { agentId: "claude-code", worktree: repo, text: "Show full names", source: "hook", conversation: "s1" });
    expect(short("claude-code")).toBe("Working on your request");
    guardEdit(db, { agentId: "claude-code", worktree: repo, session: "s1", paths: ["frontend/app.js"], env });
    expect(short("claude-code")).toBe("Editing app.js");
    guardEdit(db, { agentId: "claude-code", worktree: repo, session: "s1", paths: ["backend/app.js"], env });
    expect(short("claude-code")).toBe("Editing 2 files");
  });

  it("shows refusals, a stopped edit and a failed run as blocked", async () => {
    const { repo, db, env } = setup({ approve: false });
    rejectChange(db, 1, "use camelCase");
    guardEdit(db, { agentId: "claude-code", worktree: repo, session: "s1", paths: ["frontend/app.js"], env });
    expect(guardEdit(db, { agentId: "antigravity", worktree: repo, session: "a1", paths: ["frontend/app.js"], env })).toContain("Claude Code");
    db.prepare("INSERT INTO agent_runs (change_seq, agent_id, mode, branch, worktree, base_commit, started_at, finished_at, status, verify_exit) VALUES (1, 'claude-code', 'manual', 'changehop/claude-code-c1', '/gone', 'x', ?, ?, 'done', 1)").run(new Date().toISOString(), new Date().toISOString());
    const { out } = await changehop(repo, ["status"], env);
    expect(out).toContain("you refused c1, and it has not read that yet");
    expect(out).toMatch(/was stopped before editing frontend\/app\.js, which Claude Code was editing/);
    expect(out).toContain("r1: your commands failed on changehop/claude-code-c1");
  });

  it("is for the person: an agent's shell gets no details", async () => {
    const { repo, env } = setup({ approve: false });
    const { out, code } = await changehop(repo, ["status"], { ...env, CLAUDECODE: "1" });
    expect(code).toBe(1);
    expect(out).not.toContain("fullName");
  });
});

describe("why a change waits", () => {
  it("one sentence in manual mode, and for a change from before automatic mode", async () => {
    const { repo, env } = setup({ approve: false });
    expect((await changehop(repo, ["pending"], env)).out).toContain("Why it waits: the project is in manual mode, so every change waits for your yes.");
    await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    expect((await changehop(repo, ["pending"], env)).out).toContain("Why it waits: it was published before automatic mode was turned on, so changehop did not decide it.");
  });

  it("in automatic mode, its first reason in one sentence, and how many more", async () => {
    const { repo, db, env } = setup({ publish: false });
    await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    publishChange({ db, agentId: "cursor", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, { root: repo, worktree: repo, env, startAutoRun: () => undefined }) }, { ...RENAME, summary: "Drop the login table.", schema: [{ table: "login", change: "dropped", breaking: true }] });
    const line = (await changehop(repo, ["pending"], env)).out.split("\n").find((l) => l.includes("Why it waits:"))!;
    expect(line).toMatch(/Why it waits: automatic mode left it for you: it may delete data \(.*\), and \d more reasons?\.$/);
  });
});

describe("agents cannot keep waking each other", () => {
  it("the done-when chain: rename, automatic approval, tested frontend update; what the run publishes waits", async () => {
    const { repo, db, env } = setup({ publish: false });
    await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    const notes = join(env.HOME, "notes.txt");
    const notifier = join(env.HOME, "notify.sh");
    writeFileSync(notifier, `#!/bin/sh\necho "$1 | $2" >> "${notes}"\n`);
    chmodSync(notifier, 0o755);
    const loud = { ...env, CHANGEHOP_NOTIFY_COMMAND: notifier };
    const ctx = { root: repo, worktree: repo, env: loud, startAutoRun: () => undefined };
    const r = publishChange({ db, agentId: "cursor", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, ctx) }, RENAME);
    expect(r.auto?.action, JSON.stringify(r.auto)).toBe("approved");
    const ran = await changehop(repo, ["auto-run", "c1"], loud);
    expect(ran.out).toContain("your commands passed on changehop/claude-code-c1");
    expect(git(repo, "show", "changehop/claude-code-c1:frontend/app.js")).toContain("u.fullName");
    // The agent changehop cannot start: the person is told to open it.
    expect(readFileSync(notes, "utf8")).toMatch(/Antigravity.*c1/);
    // Running it again starts nobody twice.
    await changehop(repo, ["auto-run", "c1"], loud);
    expect(db.prepare("SELECT count(*) AS n FROM agent_runs").get()).toEqual({ n: 1 });
    // What a run publishes waits for the person.
    touch(repo);
    const back = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { ...RENAME, endpoints: [{ ...RENAME.endpoints[0], path: "/api/teams/:id" }] }).change;
    expect(autoRules(db, back, { root: repo, worktree: join(worktreesHome(repo, env), "changehop-claude-code-c1"), env }).map((m) => m.rule)).toContain("from-a-run");
    expect(loadChange(db, back.seq)!.status).toBe("pending");
  });

  it("automatic mode starts only agents the change is sent to", async () => {
    const { repo, db, env } = setup({ publish: false });
    writeFile(join(repo, "docs/guide.md"), "# Guide\n");
    writeFile(join(repo, "changehop.config.json"), JSON.stringify({ lanes: { cursor: ["backend"], antigravity: ["frontend"], "claude-code": ["docs"] } }));
    git(repo, "add", "docs", "changehop.config.json");
    git(repo, "commit", "-qm", "lanes");
    await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    const r = publishChange({ db, agentId: "cursor", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, { root: repo, worktree: repo, env, startAutoRun: () => undefined }) }, RENAME);
    // Claude Code could be started, but nothing of its uses the endpoint; Antigravity's does and cannot be started.
    expect(r.auto?.action).toBe("asked");
    expect(listDecisions(db)[0]!.reason).toContain("changehop can start none of the agents that receive it (Antigravity)");
    approveChange(db, r.change.seq);
  });
});
