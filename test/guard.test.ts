// Phase 10, item 4: changehop stops an edit once when another agent is on the same file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { adaptersFor } from "../src/adapters/index.js";
import { publishChange, approveChange } from "../src/core/changes.js";
import { addWorktree, git, makeRepo, writeFile } from "./helpers.js";
import { launch, RENAME } from "./run-helpers.js";

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "app.js"), "let a = 1;\n");
  writeFile(join(repo, "other.js"), "let b = 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch, adapters: adaptersFor(["claude-code", "cursor", "antigravity", "codex"]) });
  return { repo, db: openDatabase(join(repo, ".changehop", "changehop.db")) };
}

async function hook(repo: string, event: string, agent: string, input: unknown, opts: { env?: Record<string, string>; surface?: string } = {}) {
  let out = "";
  let err = "";
  const args = ["hook", event, "--agent", agent, ...(opts.surface ? ["--surface", opts.surface] : []), "--worktree", repo];
  const code = await main(args, { cwd: repo, env: { CHANGEHOP_NOTIFY_COMMAND: "true", ...opts.env }, out: (t) => (out += t), err: (t) => (err += t), readInput: async () => JSON.stringify(input) } as Io);
  return { code, out: out.trim(), err };
}

const claude = (repo: string, file: string, session = "s1") => ({ session_id: session, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: join(repo, file) } });
const antigravity = (repo: string, file: string, id = "a1") => ({ conversationId: id, toolCall: { name: "edit_file", args: { Path: join(repo, file) } } });
const desktop = (repo: string, file: string, id = "d1") => ({ conversation_id: id, cursor_version: "2.0.0", tool_name: "Write", tool_input: { file_path: join(repo, file) } });
const grok = (repo: string, file: string, id = "g1") => ({ sessionId: id, toolName: "search_replace", toolInput: { file_path: join(repo, file) } });
const codex = (repo: string, file: string, id = "x1") => ({ session_id: id, cwd: repo, tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch` } });

describe("two agents, one checkout", () => {
  it("stops the second agent once, with the reason in its own format, then lets it go on", async () => {
    const { repo } = setup();
    expect(await hook(repo, "guard", "claude-code", claude(repo, "app.js"))).toMatchObject({ code: 0, out: "" });

    const ag = JSON.parse((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js"))).out);
    expect(ag.decision).toBe("deny");
    expect(ag.reason).toContain("Claude Code is editing app.js in this checkout");
    expect(JSON.parse((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js"))).out)).toEqual({});

    const dt = JSON.parse((await hook(repo, "guard", "cursor", desktop(repo, "app.js"))).out);
    expect(dt).toMatchObject({ permission: "deny", agent_message: expect.stringContaining("app.js"), user_message: expect.stringContaining("app.js") });
    expect(JSON.parse((await hook(repo, "guard", "cursor", desktop(repo, "app.js"))).out)).toEqual({ permission: "allow" });

    const cx = JSON.parse((await hook(repo, "guard", "codex", codex(repo, "app.js"))).out);
    expect(cx.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("app.js") });
    expect((await hook(repo, "guard", "codex", codex(repo, "app.js"))).out).toBe("");
  });

  it("grok's terminal and Claude Code answer in their formats", async () => {
    const { repo } = setup();
    await hook(repo, "guard", "antigravity", antigravity(repo, "app.js"));
    const g = JSON.parse((await hook(repo, "guard", "cursor", grok(repo, "app.js"), { surface: "terminal", env: { GROK_HOOK_EVENT: "pre_tool_use" } })).out);
    expect(g).toMatchObject({ decision: "deny", reason: expect.stringContaining("Antigravity is editing app.js") });
    const c = JSON.parse((await hook(repo, "guard", "claude-code", claude(repo, "app.js"))).out);
    expect(c.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("does not stop an agent on its own files, on other files, or after the other agent's turn ended", async () => {
    const { repo } = setup();
    await hook(repo, "guard", "claude-code", claude(repo, "app.js"));
    expect((await hook(repo, "guard", "claude-code", claude(repo, "app.js", "s2"))).out).toBe("");
    expect((await hook(repo, "guard", "antigravity", antigravity(repo, "other.js"))).out).toBe("{}");
    writeFile(join(repo, "app.js"), "let a = 2;\n");
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
    // The other session of the same agent is still going: its files stay claimed.
    expect(JSON.parse((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js", "a0"))).out).decision).toBe("deny");
    await hook(repo, "stop", "claude-code", { session_id: "s2", hook_event_name: "Interrupt" });
    expect((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js"))).out).toBe("{}");
  });

  it("forgets an edit from a turn that never ended after an hour", async () => {
    const { repo, db } = setup();
    await hook(repo, "guard", "claude-code", claude(repo, "app.js"));
    db.prepare("UPDATE file_claims SET at = ?").run(new Date(Date.now() - 61 * 60_000).toISOString());
    expect((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js"))).out).toBe("{}");
  });

  it("stores paths only, and a hook it cannot read lets the edit go on and says so", async () => {
    const { repo, db } = setup();
    await hook(repo, "guard", "claude-code", { ...claude(repo, "app.js"), tool_input: { file_path: join(repo, "app.js"), new_string: "TOPSECRETTEXT" } });
    expect(readFileSync(join(repo, ".changehop", "changehop.db")).includes("TOPSECRETTEXT")).toBe(false);
    const r = await hook(repo, "guard", "cursor", { conversation_id: "d1", cursor_version: "2.0.0", tool_name: "Write", tool_input: {} });
    expect(JSON.parse(r.out)).toEqual({ permission: "allow" });
    const row = db.prepare("SELECT last_outcome, last_note FROM hook_runs WHERE event = 'guard' AND agent_id = 'cursor'").get();
    expect(row).toMatchObject({ last_outcome: "failed", last_note: expect.stringContaining("no file") });
  });
});

describe("two agents, two worktrees", () => {
  it("stops the second agent when the other branch changed the file and it is not merged here", async () => {
    const { repo } = setup();
    const wt = addWorktree(repo, "feature");
    init({ cwd: wt, env: {}, launch });
    await hook(wt, "guard", "claude-code", claude(wt, "app.js"));
    // Claimed, but not changed: the copies are the same, so there is nothing to lose.
    expect((await hook(repo, "guard", "antigravity", antigravity(repo, "app.js", "a0"))).out).toBe("{}");
    await hook(repo, "stop", "antigravity", { conversationId: "a0", terminationReason: "USER_CANCELED" });
    writeFile(join(wt, "app.js"), "let a = 3;\n");
    git(wt, "commit", "-qam", "change");
    await hook(wt, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
    const r = JSON.parse((await hook(repo, "guard", "cursor", desktop(repo, "app.js"))).out);
    expect(r.agent_message).toContain("Claude Code changed app.js on the branch feature");
    git(repo, "merge", "-q", "feature");
    expect(JSON.parse((await hook(repo, "guard", "cursor", desktop(repo, "app.js", "d2"))).out)).toEqual({ permission: "allow" });
  });
});

describe("installing it", () => {
  it("every agent gets the hook, doctor knows it, and remove takes it out", async () => {
    const { repo } = setup();
    const read = (f: string) => JSON.parse(readFileSync(join(repo, f), "utf8"));
    expect(read(".claude/settings.local.json").hooks.PreToolUse[0]).toMatchObject({ matcher: "Write|Edit|MultiEdit|NotebookEdit" });
    expect(read(".cursor/hooks.json").hooks.preToolUse[0]).toMatchObject({ matcher: "Write|Delete" });
    expect(read(".grok/hooks/changehop.json").hooks.PreToolUse[0]).toMatchObject({ matcher: "search_replace|write|Delete" });
    expect(read(".agents/hooks.json")["changehop-guard"].PreToolUse[0]).toMatchObject({ matcher: "write_file|edit_file" });
    expect(read(".codex/hooks.json").hooks.PreToolUse[0]).toMatchObject({ matcher: "apply_patch" });
    let out = "";
    await main(["doctor"], { cwd: repo, env: {}, out: (t) => (out += t), err: (t) => (out += t) });
    expect(out).toContain("guard hook: has not run yet");
    for (const a of adaptersFor(["claude-code", "cursor", "antigravity", "codex"])) a.remove!(repo);
    expect(git(repo, "status", "--porcelain")).not.toMatch(/\.claude|\.cursor|\.grok|\.agents|\.codex/);
  });
});

describe("the desktop app runs Claude Code's hooks too", () => {
  it("they do nothing there: no turn, no delivery, no claim for Claude Code, and the edit is allowed", async () => {
    const { repo, db } = setup();
    approveChange(db, publishChange({ db, agentId: "antigravity", worktree: repo, root: repo }, { ...RENAME, files: ["app.js"] }).change.seq);
    const inDesktop = { cursor_version: "2.0.0", conversation_id: "d1", session_id: "d1" };
    expect((await hook(repo, "deliver", "claude-code", { ...inDesktop, hook_event_name: "sessionStart" })).out).toBe("");
    expect(db.prepare("SELECT count(*) AS n FROM deliveries").get()).toEqual({ n: 0 });
    await hook(repo, "stop", "claude-code", inDesktop);
    expect(db.prepare("SELECT count(*) AS n FROM sessions WHERE agent_id = 'claude-code'").get()).toEqual({ n: 0 });
    // Claude Code's copy of the hook and Grok Build's own both run for one edit: Grok must not be stopped by itself.
    expect(JSON.parse((await hook(repo, "guard", "claude-code", desktop(repo, "app.js"))).out)).toEqual({ permission: "allow" });
    expect(JSON.parse((await hook(repo, "guard", "cursor", desktop(repo, "app.js"))).out)).toEqual({ permission: "allow" });
    let out = "";
    await main(["doctor"], { cwd: repo, env: {}, out: (t) => (out += t), err: (t) => (out += t) });
    expect(out).toContain("also run by Grok Build, where it does nothing, as it should");
  });
});
