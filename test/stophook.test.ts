// Phase 1, item 4: a Stop hook, installed by `changehop init`, asks the agent to publish backend changes nobody published.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { git, tempDir } from "./helpers.js";

const DEMO = fileURLToPath(new URL("../demo/", import.meta.url));
const launch = { command: process.execPath, args: ["/opt/my tools/changehop/bin/changehop.js", "mcp"] };

function demo(before?: (repo: string) => void) {
  const repo = tempDir("changehop-stop-");
  cpSync(DEMO, repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
  before?.(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "demo");
  const result = init({ cwd: repo, env: {}, launch });
  return { repo, result };
}

const json = (repo: string, file: string) => JSON.parse(readFileSync(join(repo, file), "utf8"));

function renameField(repo: string) {
  const path = join(repo, "backend/store.js");
  writeFileSync(path, readFileSync(path, "utf8").replace(/\bname: "/g, 'fullName: "').replace("{ id: nextUserId++, name, email }", "{ id: nextUserId++, fullName: name, email }"));
}

async function stop(repo: string, agent: string, input: unknown) {
  let out = "";
  let err = "";
  const code = await main(["hook", "stop", "--agent", agent, "--worktree", repo], {
    cwd: repo,
    env: {},
    out: (t) => (out += t),
    err: (t) => (err += t),
    readInput: async () => JSON.stringify(input),
  } as Io);
  return { code, out, err };
}

const claudeInput = (extra = {}) => ({ session_id: "s1", hook_event_name: "Stop", stop_hook_active: false, cwd: "/x", ...extra });

describe("changehop init installs a Stop hook for each agent", () => {
  it("writes each agent's hook file in its documented format", () => {
    const { repo } = demo();
    const command = `"${process.execPath}" "/opt/my tools/changehop/bin/changehop.js" hook stop`;
    const deliver = (agent: string) => `"${process.execPath}" "/opt/my tools/changehop/bin/changehop.js" hook deliver --agent ${agent} --worktree "${repo}"`;
    const guard = (agent: string) => `"${process.execPath}" "/opt/my tools/changehop/bin/changehop.js" hook guard --agent ${agent} --worktree "${repo}"`;
    const claudeDeliver = [{ hooks: [{ type: "command", command: deliver("claude-code"), timeout: 10 }] }];
    expect(json(repo, ".claude/settings.local.json")).toEqual({
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: `${command} --agent claude-code --worktree "${repo}"`, timeout: 30 }] }],
        // Phase 9: a turn cut short (StopFailure) is only recorded.
        StopFailure: [{ hooks: [{ type: "command", command: `"${process.execPath}" "/opt/my tools/changehop/bin/changehop.js" hook checkpoint --agent claude-code --worktree "${repo}"`, timeout: 10 }] }],
        Interrupt: [{ hooks: [{ type: "command", command: `"${process.execPath}" "/opt/my tools/changehop/bin/changehop.js" hook checkpoint --agent claude-code --worktree "${repo}"`, timeout: 10 }] }],
        // Phase 10: before an edit, for the files another agent is on.
        PreToolUse: [{ matcher: "Write|Edit|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: guard("claude-code"), timeout: 10 }] }],
        SessionStart: claudeDeliver,
        UserPromptSubmit: claudeDeliver,
      },
    });
    expect(json(repo, ".cursor/hooks.json")).toEqual({
      version: 1,
      hooks: {
        stop: [{ command: `${command} --agent cursor --worktree "${repo}"`, timeout: 30, loop_limit: 1 }],
        sessionStart: [{ command: deliver("cursor"), timeout: 10 }],
        postToolUse: [{ command: deliver("cursor"), timeout: 10 }],
        preToolUse: [{ command: guard("cursor"), timeout: 10, matcher: "Write|Delete" }],
      },
    });
    const agDeliver = [{ type: "command", command: deliver("antigravity"), timeout: 10 }];
    expect(json(repo, ".agents/hooks.json")).toEqual({
      "changehop-publish-check": { Stop: [{ type: "command", command: `${command} --agent antigravity --worktree "${repo}"`, timeout: 30 }] },
      "changehop-guard": { PreToolUse: [{ matcher: "write_file|edit_file", hooks: [{ type: "command", command: guard("antigravity"), timeout: 10 }] }] },
      "changehop-deliver": { SessionStart: agDeliver, PreInvocation: agDeliver },
    });
  });

  it("keeps the hooks and settings already there, and is unchanged when run again", () => {
    const { repo } = demo((r) => {
      mkdirSync(join(r, ".claude"), { recursive: true });
      writeFileSync(join(r, ".claude/settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "x" }] }] } }));
      mkdirSync(join(r, ".cursor"), { recursive: true });
      writeFileSync(join(r, ".cursor/hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [{ command: "./mine.sh" }], afterFileEdit: [{ command: "./fmt.sh" }] } }));
      mkdirSync(join(r, ".agents"), { recursive: true });
      writeFileSync(join(r, ".agents/hooks.json"), JSON.stringify({ lint: { PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "./lint.sh" }] }] } }));
    });
    const claude = json(repo, ".claude/settings.local.json");
    expect(claude.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(claude.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: "x" }] }, expect.objectContaining({ matcher: "Write|Edit|MultiEdit|NotebookEdit" })]);
    expect(claude.hooks.Stop.map((g: { hooks: Array<{ command: string }> }) => g.hooks[0]!.command)).toEqual(["say done", expect.stringContaining("hook stop --agent claude-code")]);
    const cursor = json(repo, ".cursor/hooks.json");
    expect(cursor.hooks.afterFileEdit).toEqual([{ command: "./fmt.sh" }]);
    expect(cursor.hooks.stop.map((h: { command: string }) => h.command)).toEqual(["./mine.sh", expect.stringContaining("hook stop --agent cursor")]);
    expect(Object.keys(json(repo, ".agents/hooks.json"))).toEqual(["lint", "changehop-publish-check", "changehop-guard", "changehop-deliver"]);

    const again = init({ cwd: repo, env: {}, launch });
    for (const file of [".claude/settings.local.json", ".cursor/hooks.json", ".agents/hooks.json"]) {
      expect(again.files.find((f) => f.path === join(repo, file))?.action).toBe("unchanged");
    }
    expect(json(repo, ".claude/settings.local.json").hooks.Stop).toHaveLength(2);
  });

  it("refuses a hook file that is not valid JSON instead of overwriting it", () => {
    const repo = tempDir("changehop-stop-bad-");
    git(repo, "init", "-q", "-b", "main");
    mkdirSync(join(repo, ".cursor"), { recursive: true });
    writeFileSync(join(repo, ".cursor/hooks.json"), "{ nope");
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/\.cursor\/hooks\.json is not valid JSON/);
    expect(readFileSync(join(repo, ".cursor/hooks.json"), "utf8")).toBe("{ nope");
  });
});

describe("changehop hook stop", () => {
  it("stays quiet when nothing changed", async () => {
    const { repo } = demo();
    expect(await stop(repo, "claude-code", claudeInput())).toEqual({ code: 0, out: "", err: "" });
  });

  it("asks Claude Code to publish, once for the same changes", async () => {
    const { repo } = demo();
    renameField(repo);
    const first = await stop(repo, "claude-code", claudeInput());
    expect(first.code).toBe(0);
    const reply = JSON.parse(first.out);
    expect(reply.decision).toBe("block");
    expect(reply.reason).toContain("The backend code changed, but no published change says so:");
    expect(reply.reason).toContain("GET /api/users changed in the code (backend/store.js): its response removes name and adds fullName.");
    expect(reply.reason).toContain("publish_change");
    expect(reply.reason).toContain("changehop will not ask again about these same changes.");
    expect((await stop(repo, "claude-code", claudeInput())).out).toBe("");
  });

  it("asks again when the changes are different", async () => {
    const { repo } = demo();
    renameField(repo);
    await stop(repo, "claude-code", claudeInput());
    const path = join(repo, "backend/app.js");
    writeFileSync(path, readFileSync(path, "utf8").replace('app.get("/api/users/:id"', 'app.get("/api/people/:id"'));
    expect(JSON.parse((await stop(repo, "claude-code", claudeInput())).out).reason).toContain("GET /api/people/:id is new in the code");
  });

  it("never asks while the agent is already continuing because of a stop hook", async () => {
    const { repo } = demo();
    renameField(repo);
    expect((await stop(repo, "claude-code", claudeInput({ stop_hook_active: true }))).out).toBe("");
    expect((await stop(repo, "cursor", { conversation_id: "c", status: "completed", loop_count: 1 })).out).toBe("");
    expect((await stop(repo, "antigravity", { conversationId: "c", fullyIdle: true, continuationActive: true })).out).toBe("");
    // Not asked yet, so the first normal stop still asks.
    expect((await stop(repo, "claude-code", claudeInput())).out).not.toBe("");
  });

  it("answers Grok Build and Antigravity in their own formats", async () => {
    const { repo } = demo();
    renameField(repo);
    const c = JSON.parse((await stop(repo, "cursor", { conversation_id: "c", status: "completed", loop_count: 0 })).out);
    expect(Object.keys(c)).toEqual(["followup_message"]);
    expect(c.followup_message).toContain("No published change says so.");
    const a = JSON.parse((await stop(repo, "antigravity", { conversationId: "c", fullyIdle: true, continuationActive: false })).out);
    expect(a.decision).toBe("continue");
    expect(a.reason).toContain("No published change says so.");
  });

  it("tells the agent to look for changehop's tools again: they can load after a session began", async () => {
    const { repo } = demo();
    renameField(repo);
    const a = JSON.parse((await stop(repo, "antigravity", { conversationId: "c", fullyIdle: true, continuationActive: false })).out);
    expect(a.reason).toMatch(/changehop's tools are not in your list.*look for them again now/);
  });

  it("does not ask Grok Build when its run was aborted, or Antigravity when the person cancelled", async () => {
    const { repo } = demo();
    renameField(repo);
    expect((await stop(repo, "cursor", { status: "aborted", loop_count: 0 })).out).toBe("");
    expect((await stop(repo, "antigravity", { terminationReason: "USER_CANCELED", continuationActive: false })).out).toBe("");
  });

  it("stays quiet once the change is published", async () => {
    const { repo } = demo();
    renameField(repo);
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      {
        summary: "Users have fullName instead of name.",
        reason: "Test.",
        files: ["backend/store.js"],
        endpoints: ["GET /api/users", "POST /api/users", "GET /api/users/:id"].map((e) => {
          const [method, path] = e.split(" ");
          return { method, path, request_shape: method === "POST" ? "{ name: string; email: string }" : "none", response_shape: "{ id: number; fullName: string; email: string }", breaking: true };
        }),
      },
    );
    db.close();
    expect((await stop(repo, "claude-code", claudeInput())).out).toBe("");
  });

  it("reports a failure on stderr with a non-zero exit, which every agent treats as no answer", async () => {
    const { repo } = demo();
    const r = await stop(repo, "claude-code", "not an object");
    expect(r.out).toBe("");
    const bad = await main(["hook", "stop", "--agent", "claude-code", "--worktree", repo], { cwd: repo, env: {}, out: () => {}, err: () => {}, readInput: async () => "{ broken" } as Io);
    expect(bad).toBe(1);
    const unknown = await stop(repo, "nobody", claudeInput());
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain(`does not know an agent called "nobody"`);
  });
});
