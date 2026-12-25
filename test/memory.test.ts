// Phase 9: never start from zero. Turns recorded by the hooks, the agents' own
// notes, solo mode, the short brief, relevance, outdated memories, and the
// project's own instructions.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { briefScope } from "../src/core/briefscope.js";
import { approveChange, publishChange, rejectChange } from "../src/core/changes.js";
import { getContext } from "../src/core/context.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { BRIEF_MAX, isContinuation, keepMemory, listMemories, saveProgress, sessionBrief, setSolo } from "../src/core/memory.js";
import { ackUpdate } from "../src/core/updates.js";
import { recordRequest, setCapture } from "../src/core/work.js";
import { git, tempDir } from "./helpers.js";

const DEMO = fileURLToPath(new URL("../demo/", import.meta.url));
const launch = { command: process.execPath, args: ["/opt/changehop/bin/changehop.js", "mcp"] };

function demo(before?: (repo: string) => void) {
  const repo = tempDir("changehop-memory-");
  cpSync(DEMO, repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
  before?.(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "demo");
  init({ cwd: repo, env: {}, launch });
  return repo;
}

const dbOf = (repo: string) => openDatabase(join(repo, ".changehop", "changehop.db"));

function withDb<T>(repo: string, fn: (db: Db) => T): T {
  const db = dbOf(repo);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function hook(repo: string, event: string, agent: string, input: unknown, env: Record<string, string> = {}, surface?: string) {
  let out = "";
  let err = "";
  const code = await main(["hook", event, "--agent", agent, ...(surface ? ["--surface", surface] : []), "--worktree", repo], {
    cwd: repo,
    env,
    out: (t) => (out += t),
    err: (t) => (err += t),
    readInput: async () => JSON.stringify(input),
  } as Io);
  return { code, out, err };
}

/** Text the hook added to the agent's context (Claude Code's format). */
const added = (out: string) => (out ? (JSON.parse(out) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext ?? "" : "");

function edit(repo: string, file: string, from: RegExp | string, to: string) {
  const path = join(repo, file);
  writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
}

const brief = (repo: string, agentId: string, task: string | null = null) =>
  withDb(repo, (db) => sessionBrief({ ...briefScope(db, repo, repo, agentId), task, currentSession: "new-session" }));

/** One Claude Code session that starts, edits the backend, notes its progress and is cut off by a rate limit. */
async function cutOffClaudeSession(repo: string, notes = true) {
  await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart", source: "startup" });
  edit(repo, "backend/app.js", "app.get(\"/api/users\"", "// cancel orders: work in progress\napp.get(\"/api/users\"");
  if (notes) {
    withDb(repo, (db) =>
      saveProgress(
        { db, agentId: "claude-code", worktree: repo },
        {
          goal: "Let people cancel an order from the orders page",
          done: ["Added POST /api/orders/:id/cancel in the backend"],
          next: ["Add a Cancel button to each order in frontend/app.js", "Show the new status after cancelling"],
          decisions: [{ decision: "A cancelled order keeps its total", why: "refunds are handled separately", files: ["backend/app.js"] }],
          failed: [{ tried: "DELETE /api/orders/:id", why: "it lost the order history" }],
          questions: ["Can a shipped order be cancelled?"],
        },
      ),
    );
  }
  return hook(repo, "checkpoint", "claude-code", { session_id: "s1", hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: "API Error: Rate limit reached" });
}

describe("every turn is recorded by the hooks", () => {
  it("records a turn cut short by a usage limit, and the files the session changed, from git", async () => {
    const repo = demo();
    const r = await cutOffClaudeSession(repo, false);
    expect(r).toEqual({ code: 0, out: "", err: "" });
    const text = brief(repo, "claude-code")!;
    expect(text).toContain("cut off before it finished (rate_limit)");
    expect(text).toMatch(/Files changed in that session \(git\): backend\/app\.js \(\+2 −1\)/);
    expect(text).toContain("The last turn did not finish");
    // Without prompt capture or notes, it says what it does not know.
    expect(text).toContain("Not known: the goal: prompt capture is off");
    // The tools may load after the session began (seen in Antigravity).
    expect(text).toMatch(/tools are not in your list yet, .*look again/);
  });

  it("never copies .env or key files into git's objects when it records a session", async () => {
    const repo = demo();
    // Not ignored: git would list them as untracked files.
    writeFileSync(join(repo, ".gitignore"), "node_modules\n.changehop/\n");
    writeFileSync(join(repo, ".env"), "PAYMENT_KEY=made-up-value-one-4821\n");
    writeFileSync(join(repo, "backend", ".env.local"), "PAYMENT_KEY=made-up-value-two-4821\n");
    writeFileSync(join(repo, "backend", "server.pem"), "made-up-value-three-4821\n");
    writeFileSync(join(repo, ".env.example"), "PAYMENT_KEY=\n");
    await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart" });
    writeFileSync(join(repo, ".env"), "PAYMENT_KEY=made-up-value-four-4821\n");
    writeFileSync(join(repo, "backend", "refunds.js"), "export const refunds = [];\n");
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });

    expect(git(repo, "cat-file", "--batch-all-objects", "--batch")).not.toContain("made-up-value");
    const row = withDb(repo, (db) => db.prepare("SELECT last_tree FROM sessions WHERE session = 's1'").get()) as { last_tree: string };
    const files = git(repo, "ls-tree", "-r", "--name-only", row.last_tree).split("\n");
    // The rest of the work is still recorded, templates included.
    expect(files).toEqual(expect.arrayContaining([".env.example", "backend/refunds.js"]));
    expect(files.filter((f) => /\.env$|\.env\.local$|\.pem$/.test(f))).toEqual([]);
    expect(brief(repo, "claude-code")).toContain("backend/refunds.js (+1 −0)");
  });

  it("records a finished turn from the stop hook, even when the hook then says nothing", async () => {
    const repo = demo();
    await hook(repo, "stop", "claude-code", { session_id: "s2", hook_event_name: "Stop", stop_hook_active: true });
    const row = withDb(repo, (db) => db.prepare("SELECT ended, turns FROM sessions WHERE session = 's2'").get()) as { ended: string; turns: number };
    expect(row).toEqual({ ended: "finished", turns: 1 });
  });

  it("reads how each agent's turn ended from its own hook format", async () => {
    const repo = demo();
    await hook(repo, "stop", "cursor", { conversation_id: "g1", status: "error", loop_count: 0 });
    await hook(repo, "stop", "antigravity", { conversationId: "a1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" });
    await hook(repo, "checkpoint", "cursor", { sessionId: "t1" }, { GROK_HOOK_EVENT: "StopCancelled" }, "terminal");
    const rows = withDb(repo, (db) => db.prepare("SELECT agent_id, session, ended, ended_why FROM sessions ORDER BY session").all());
    expect(rows).toEqual([
      { agent_id: "antigravity", session: "a1", ended: "cut", ended_why: "max_token_budget_exceeded" },
      { agent_id: "cursor", session: "g1", ended: "cut", ended_why: "an error" },
      { agent_id: "cursor", session: "t1", ended: "cancelled", ended_why: null },
    ]);
  });

  it("still briefs on a session stopped mid-turn, when no stop hook ran", async () => {
    const repo = demo();
    await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart" });
    await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "UserPromptSubmit" });
    edit(repo, "frontend/app.js", "async function showOrders", "// half-written cancel button\nasync function showOrders");
    // The person pressed Esc: no Stop, no StopFailure.
    const text = brief(repo, "claude-code")!;
    expect(text).toContain("none of its turns has a recorded end");
    expect(text).toMatch(/Files changed in that session \(git\): frontend\/app\.js \(\+1 −0\)/);
  });

  it("records a turn ended by Claude Code's Interrupt hook as cancelled", async () => {
    const repo = demo();
    const claude = JSON.parse(readFileSync(join(repo, ".claude/settings.local.json"), "utf8"));
    expect(claude.hooks.Interrupt[0].hooks[0].command).toContain("hook checkpoint --agent claude-code");
    await hook(repo, "checkpoint", "claude-code", { session_id: "s1", hook_event_name: "Interrupt" });
    expect(withDb(repo, (db) => db.prepare("SELECT ended FROM sessions WHERE session = 's1'").get())).toEqual({ ended: "cancelled" });
  });

  it("installs the checkpoint hook where the agent has one for turns cut short", () => {
    const repo = demo();
    const claude = JSON.parse(readFileSync(join(repo, ".claude/settings.local.json"), "utf8"));
    expect(claude.hooks.StopFailure[0].hooks[0].command).toContain("hook checkpoint --agent claude-code");
    const grok = JSON.parse(readFileSync(join(repo, ".grok/hooks/changehop.json"), "utf8"));
    expect(Object.keys(grok.hooks)).toEqual(expect.arrayContaining(["Stop", "StopFailure", "StopCancelled"]));
    expect(grok.hooks.StopFailure[0].hooks[0].command).toContain("hook checkpoint --agent cursor --surface terminal");
  });
});

describe("the agents' own notes", () => {
  it("puts the goal, steps, decisions, failed approaches and questions in the next session's brief", async () => {
    const repo = demo();
    await cutOffClaudeSession(repo);
    const text = brief(repo, "claude-code")!;
    expect(text).toContain("Goal (m1, noted by you): Let people cancel an order from the orders page");
    expect(text).toContain("- Added POST /api/orders/:id/cancel in the backend");
    expect(text).toContain("- Add a Cancel button to each order in frontend/app.js");
    expect(text).toContain("A cancelled order keeps its total. Why: refunds are handled separately");
    expect(text).toContain("DELETE /api/orders/:id. Why: it lost the order history");
    expect(text).toContain("Can a shipped order be cancelled?");
  });

  it("replaces the list of next steps on a later save, and closes the goal when finished", () => {
    const repo = demo();
    withDb(repo, (db) => {
      const ctx = { db, agentId: "claude-code", worktree: repo };
      saveProgress(ctx, { goal: "Add cancelling", next: ["backend", "frontend"] });
      saveProgress(ctx, { done: ["backend"], next: ["frontend"] });
      expect(listMemories(db, { kinds: ["next"], open: true }).map((m) => m.text)).toEqual(["frontend"]);
      const r = saveProgress(ctx, { done: ["frontend"], finished: true });
      expect(r.goal?.closedAt).not.toBeNull();
      expect(listMemories(db, { kinds: ["next"], open: true })).toEqual([]);
    });
  });

  it("refuses notes that look like secrets, and stores nothing", () => {
    const repo = demo();
    withDb(repo, (db) => {
      expect(() => saveProgress({ db, agentId: "claude-code", worktree: repo }, { goal: "Fix login", decisions: [{ decision: "Use the key sk_live_" + "abcdefghijklmnopqrstuvwx" }] })).toThrow(/looks like it contains/);
      expect(listMemories(db)).toEqual([]);
      expect(() => saveProgress({ db, agentId: "claude-code", worktree: repo }, {})).toThrow(/nothing in it/);
    });
  });

  it("takes the goal from the person's last request that was not a continuation", () => {
    const repo = demo();
    withDb(repo, (db) => {
      setCapture(db, true);
      recordRequest(db, { agentId: "claude-code", worktree: repo, text: "Add a nickname field to users", source: "hook", conversation: "s1" });
      recordRequest(db, { agentId: "claude-code", worktree: repo, text: "continue", source: "hook", conversation: "s1" });
    });
    return hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" }).then(() => {
      expect(brief(repo, "claude-code", "continue")).toContain("Goal (the person's request q1): Add a nickname field to users");
    });
  });

  it("knows a continuation when it sees one", () => {
    for (const t of ["continue", "Continue.", "go on", "keep going", "resume", "carry on please", "finish it"]) expect(isContinuation(t)).toBe(true);
    for (const t of ["continue with the payments page", "add a cancel button", "fix the next bug"]) expect(isContinuation(t)).toBe(false);
  });
});

describe("solo mode", () => {
  it("keeps another agent's notes out of a brief unless solo mode is on", async () => {
    const repo = demo();
    await cutOffClaudeSession(repo);
    const without = brief(repo, "cursor")!;
    expect(without).not.toContain("cancel an order");
    expect(without).toContain("Claude Code worked in this folder");
    expect(without).toContain("`changehop solo on`");

    withDb(repo, (db) => setSolo(db, true));
    const withSolo = brief(repo, "cursor")!;
    expect(withSolo).toContain("Last session: Claude Code");
    expect(withSolo).toContain("noted by Claude Code");
    expect(withSolo).toContain("Add a Cancel button");
  });

  it("keeps an agent's last message only while capture is on", async () => {
    const repo = demo();
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop", last_assistant_message: "Backend done; frontend next." });
    expect(brief(repo, "claude-code")).not.toContain("Backend done");
    withDb(repo, (db) => setCapture(db, true));
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop", last_assistant_message: "Backend done; frontend next." });
    expect(brief(repo, "claude-code")).toContain('Its last message: "Backend done; frontend next."');
  });

  it("stops asking to publish API changes in solo mode, but asks once for progress notes", async () => {
    const repo = demo();
    await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart" });
    edit(repo, "backend/store.js", /\bname: "/g, 'fullName: "');
    const normal = await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
    expect(normal.out).toContain("publish_change");

    const repo2 = demo();
    withDb(repo2, (db) => setSolo(db, true));
    await hook(repo2, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart" });
    edit(repo2, "backend/store.js", /\bname: "/g, 'fullName: "');
    const solo = await hook(repo2, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
    const reason = (JSON.parse(solo.out) as { reason: string }).reason;
    expect(reason).not.toContain("publish_change");
    expect(reason).toContain("save_progress");
    expect((await hook(repo2, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" })).out).toBe("");
  });

  it("is refused from an agent's shell, and turns capture on when a person says yes", async () => {
    const repo = demo();
    let out = "";
    const run = (env: Record<string, string>, answer = "y") =>
      main(["solo", "on"], { cwd: repo, env, out: (t) => (out += t), err: (t) => (out += t), interactive: true, ask: async () => answer } as Io);
    expect(await run({ CLAUDECODE: "1" })).toBe(1);
    expect(out).toContain("Only a person can turn solo mode on");
    expect(await run({})).toBe(0);
    expect(out).toContain("Solo mode is on. Prompt capture is on too");
    const settings = withDb(repo, (db) => db.prepare("SELECT key, value FROM settings WHERE key IN ('solo', 'capture') ORDER BY key").all());
    expect(settings).toEqual([
      { key: "capture", value: "on" },
      { key: "solo", value: "on" },
    ]);
  });
});

describe("the short brief at the start of a session", () => {
  it("is added once per session by the deliver hook, to updates if any", async () => {
    const repo = demo();
    await cutOffClaudeSession(repo);
    const first = await hook(repo, "deliver", "claude-code", { session_id: "s2", hook_event_name: "SessionStart", source: "startup" });
    expect(added(first.out)).toContain("where the work in this folder left off");
    expect(added(first.out)).toContain("Let people cancel an order");
    const again = await hook(repo, "deliver", "claude-code", { session_id: "s2", hook_event_name: "UserPromptSubmit" });
    expect(added(again.out)).not.toContain("where the work in this folder left off");
  });

  it("reaches a different agent in solo mode: the done-when, with stand-in hooks", async () => {
    const repo = demo();
    withDb(repo, (db) => setSolo(db, true));
    await cutOffClaudeSession(repo);
    // Grok Build's desktop app opens the folder: its sessionStart hook.
    const r = await hook(repo, "deliver", "cursor", { conversation_id: "g1", hook_event_name: "sessionStart" });
    const text = (JSON.parse(r.out) as { additional_context?: string }).additional_context ?? "";
    expect(text).toContain("Last session: Claude Code");
    expect(text).toContain("cut off before it finished (rate_limit)");
    expect(text).toContain("Add a Cancel button to each order in frontend/app.js");
    expect(text).toContain("Tried and failed");
  });

  it("stays under 3,000 characters (under 1,000 tokens) however much is remembered", async () => {
    const repo = demo();
    withDb(repo, (db) => {
      const ctx = { db, agentId: "claude-code", worktree: repo };
      saveProgress(ctx, { goal: "Rework orders, payments and users ".repeat(8).trim() });
      for (let i = 0; i < 30; i++) {
        saveProgress(ctx, {
          done: [`Step ${i} of the orders work, described at some length so that the brief has to cut it down to fit`],
          next: Array.from({ length: 10 }, (_, j) => `Next order step ${i}.${j}, also described at length so that the list is long`),
          decisions: [{ decision: `Order decision ${i}: keep the order total as it was when it was placed`, why: "because refunds are separate and accounting needs the original" }],
          failed: [{ tried: `Order approach ${i} that was tried and did not work out`, why: "it broke the order history for other agents" }],
          questions: [`Order question ${i}: what happens to the order total here?`],
        });
      }
    });
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
    const text = brief(repo, "claude-code", "orders")!;
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text).toContain("Goal");
    expect(text).toContain("Left to do:");
  });

  it("sends nothing when nothing is remembered", () => {
    const repo = demo();
    expect(brief(repo, "claude-code")).toBeNull();
  });
});

describe("only what matters to the task", () => {
  it("brings payment decisions first for payment work", () => {
    const repo = demo();
    withDb(repo, (db) => {
      const ctx = { db, agentId: "claude-code", worktree: repo };
      saveProgress(ctx, { decisions: [{ decision: "Payments are stored in cents", why: "no rounding errors in refunds" }] });
      saveProgress(ctx, { decisions: [{ decision: "User emails are unique", why: "login uses them" }] });
      saveProgress(ctx, { decisions: [{ decision: "Orders keep their total when cancelled", why: "accounting" }] });
      saveProgress(ctx, { failed: [{ tried: "Paying through a redirect page", why: "the payment provider blocked it" }] });
    });
    const text = brief(repo, "claude-code", "Add partial refunds to payments")!;
    expect(text).toContain("Payments are stored in cents");
    expect(text).toContain("Paying through a redirect page");
    // Since Phase 18 other decisions come too, after these.
    for (const other of ["User emails are unique", "Orders keep their total"]) expect(text.indexOf(other)).toBeGreaterThan(text.indexOf("Payments are stored in cents"));
  });

  it("answers get_context section memory, and a task search", () => {
    const repo = demo();
    withDb(repo, (db) => {
      saveProgress({ db, agentId: "claude-code", worktree: repo }, { decisions: [{ decision: "Payments are stored in cents" }, { decision: "User emails are unique" }] });
      const scope = { db, root: repo, worktree: repo, agentId: "claude-code" };
      expect(getContext(scope, { section: "memory" })).toMatch(/m\d decision: User emails are unique[\s\S]*m\d decision: Payments are stored in cents/);
      const found = getContext(scope, { section: "memory", task: "payment refunds" });
      expect(found).toContain("Payments are stored in cents");
      expect(found).not.toContain("User emails");
    });
  });
});

describe("outdated memories, and the person's control", () => {
  it("marks a decision outdated when its file changes, until the person keeps it", () => {
    const repo = demo();
    const seq = withDb(repo, (db) => saveProgress({ db, agentId: "claude-code", worktree: repo }, { decisions: [{ decision: "Users are kept in memory", files: ["backend/store.js"] }] }).saved[0]!.seq);
    expect(brief(repo, "claude-code")).not.toContain("may be outdated");
    edit(repo, "backend/store.js", "const users", "// moved to a database soon\nconst users");
    expect(brief(repo, "claude-code")).toContain(`(m${seq}, may be outdated)`);
    expect(brief(repo, "claude-code")).toMatch(new RegExp(`May be outdated \\(their code changed since\\): m${seq} \\(backend/store\\.js\\)`));
    withDb(repo, (db) => keepMemory(db, seq));
    expect(brief(repo, "claude-code")).not.toContain("may be outdated");
  });

  it("lets the person list, search, edit and delete memories, and hides them from an agent's shell", async () => {
    const repo = demo();
    withDb(repo, (db) => saveProgress({ db, agentId: "claude-code", worktree: repo }, { decisions: [{ decision: "Payments are stored in cents" }] }));
    let out = "";
    const run = (args: string[], env: Record<string, string> = {}) =>
      main(["memory", ...args], { cwd: repo, env, out: (t) => (out += t), err: (t) => (out += t), interactive: true, terminalInput: true, ask: async () => "y" } as Io);

    expect(await run([])).toBe(0);
    expect(out).toContain("m1    decision Payments are stored in cents");
    out = "";
    expect(await run([], { CHANGEHOP_AGENT: "claude-code" })).toBe(0);
    expect(out).toContain("changehop remembers 1 note.");
    expect(out).not.toContain("Payments");
    out = "";
    expect(await run(["search", "payment"])).toBe(0);
    expect(out).toContain("Payments are stored in cents");
    out = "";
    expect(await run(["edit", "m1", "Payments", "are", "stored", "in", "whole", "cents", "--why", "Stripe uses cents"], { CLAUDECODE: "1" })).toBe(1);
    expect(await run(["edit", "m1", "Payments", "are", "stored", "in", "whole", "cents", "--why", "Stripe uses cents"])).toBe(0);
    expect(withDb(repo, (db) => listMemories(db)[0])).toMatchObject({ text: "Payments are stored in whole cents", why: "Stripe uses cents", edited: true });
    out = "";
    expect(await run(["brief", "--agent", "grok-build", "--task", "payments"])).toBe(0);
    // Solo mode is off, so Grok Build may not see Claude Code's note.
    expect(out).toContain("Grok Build's next session here starts with no brief");
    out = "";
    expect(await run(["brief", "--agent", "claude-code", "--task", "payments"])).toBe(0);
    expect(out).toMatch(/What Claude Code's next session here starts with \(\d+ characters, roughly \d+ to \d+ tokens\)[\s\S]*Payments are stored in whole cents/);
    expect(await run(["delete", "m1"])).toBe(0);
    expect(withDb(repo, (db) => listMemories(db))).toEqual([]);
  });
});

describe("the project's own instructions", () => {
  it("quotes the lines that match the task, leaves changehop's own section out, and points to files the agent does not load", () => {
    const repo = demo((r) => writeFileSync(join(r, "CLAUDE.md"), "# Project\n\n- Store every payment amount in cents, never as a float.\n- Keep the user list sorted by name.\n"));
    withDb(repo, (db) => saveProgress({ db, agentId: "claude-code", worktree: repo }, { goal: "Add refunds to payments" }));
    withDb(repo, (db) => setSolo(db, true));
    const forAntigravity = brief(repo, "antigravity", "continue")!;
    expect(forAntigravity).toContain("- CLAUDE.md:3: Store every payment amount in cents, never as a float.");
    expect(forAntigravity).not.toContain("Keep the user list sorted");
    expect(forAntigravity).not.toContain("keep the other agents in sync");
    expect(forAntigravity).toMatch(/also in CLAUDE\.md \(\d+ lines\), which you do not load by yourself/);
    // Claude Code loads CLAUDE.md itself.
    expect(brief(repo, "claude-code", "continue")).not.toContain("which you do not load");
  });
});

describe("notes that mention a change", () => {
  const publish = (db: Db, repo: string, agentId = "claude-code") =>
    publishChange(
      { db, agentId, worktree: repo, root: repo },
      { summary: "Users have fullName.", reason: "Asked for it.", files: ["backend/app.js"], endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ fullName: string }", breaking: true }] },
    ).change;

  async function withNote(repo: string, note: string) {
    await hook(repo, "deliver", "claude-code", { session_id: "s1", hook_event_name: "SessionStart", source: "startup" });
    edit(repo, "backend/store.js", "name:", "fullName:");
    withDb(repo, (db) => saveProgress({ db, agentId: "claude-code", worktree: repo }, { goal: "Rename name to fullName", done: [note], questions: ["The page shows undefined until c1 is applied."] }));
    await hook(repo, "stop", "claude-code", { session_id: "s1", hook_event_name: "Stop" });
  }

  it("says what happened to the change since, in the brief and in the notes", async () => {
    const repo = demo();
    withDb(repo, (db) => publish(db, repo));
    await withNote(repo, "Published c1 (awaiting human approval)");
    expect(brief(repo, "claude-code")).toContain("c1 is waiting for the person's approval");
    withDb(repo, (db) => approveChange(db, 1));
    expect(brief(repo, "claude-code")).toContain("c1 is approved; no agent has applied it yet");
    withDb(repo, (db) => ackUpdate(db, "antigravity", "c1"));
    const text = brief(repo, "claude-code")!;
    expect(text).toContain("newer than the notes");
    expect(text).toContain("c1 is approved and applied by Antigravity");
    const notes = withDb(repo, (db) => getContext({ db, root: repo, worktree: repo, agentId: "claude-code" }, { section: "memory" }));
    expect(notes).toMatch(/awaiting human approval\).*\(now: c1 is approved and applied by Antigravity\)/);
  });

  it("says that a change was rejected, and nothing about ids that are not changes", async () => {
    const repo = demo();
    withDb(repo, (db) => {
      publish(db, repo);
      rejectChange(db, 1, null);
    });
    await withNote(repo, "Published c1, and read about c99");
    const text = brief(repo, "claude-code")!;
    expect(text).toContain("c1 was rejected by the person");
    expect(text).not.toContain("c99 is");
  });

  it("does not tell an agent that another agent's change is waiting", async () => {
    const repo = demo();
    withDb(repo, (db) => publish(db, repo, "antigravity"));
    await withNote(repo, "Something about c1");
    expect(brief(repo, "claude-code")).not.toContain("waiting for the person");
  });
});
