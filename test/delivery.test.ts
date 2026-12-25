// Phase 4: approved updates delivered by the agents' hooks at session and task start.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { ackUpdate, notPickedUp } from "../src/core/updates.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { defaultLaunch } from "../src/core/self.js";
import { setCapture } from "../src/core/work.js";
import { makeRepo, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["/opt/my tools/changehop/bin/changehop.js", "mcp"] };
const json = (repo: string, file: string) => JSON.parse(readFileSync(join(repo, file), "utf8"));

const rename = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }],
  files: ["backend/app.js"],
};

function setup(useLaunch = launch) {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), "// app\n");
  init({ cwd: repo, env: {}, launch: useLaunch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publishApproved = (from = "claude-code") => {
    const c = publishChange({ db, agentId: from, worktree: repo, root: repo }, rename).change;
    approveChange(db, c.seq);
    return c;
  };
  return { repo, db, publishApproved };
}

async function hook(repo: string, agent: string, input: unknown) {
  let out = "";
  let err = "";
  const code = await main(["hook", "deliver", "--agent", agent, "--worktree", repo], { cwd: repo, env: {}, out: (t) => (out += t), err: (t) => (err += t), readInput: async () => JSON.stringify(input) } as Io);
  return { code, out: out.trim(), err };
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

const commands = (list: unknown[]): string[] => list.flatMap((x) => {
  const e = x as { command?: string; hooks?: Array<{ command: string }> };
  return e.hooks ? e.hooks.map((h) => h.command) : e.command ? [e.command] : [];
});

describe("changehop init installs delivery hooks, separate from capture", () => {
  it("adds a deliver hook at session and task start for each agent, and no prompt capture", () => {
    const { repo } = setup();
    const claude = json(repo, ".claude/settings.local.json").hooks;
    expect(commands(claude.SessionStart)).toEqual([expect.stringMatching(/changehop\.js" hook deliver --agent claude-code --worktree /)]);
    expect(commands(claude.UserPromptSubmit)).toEqual([expect.stringMatching(/hook deliver --agent claude-code/)]);
    const cursor = json(repo, ".cursor/hooks.json").hooks;
    expect(commands(cursor.sessionStart)).toEqual([expect.stringMatching(/hook deliver --agent cursor/)]);
    expect(commands(cursor.postToolUse)).toEqual([expect.stringMatching(/hook deliver --agent cursor/)]);
    expect(cursor.beforeSubmitPrompt).toBeUndefined();
    const ag = json(repo, ".agents/hooks.json")["changehop-deliver"];
    expect(commands(ag.SessionStart)).toEqual([expect.stringMatching(/hook deliver --agent antigravity/)]);
    expect(commands(ag.PreInvocation)).toEqual([expect.stringMatching(/hook deliver --agent antigravity/)]);
    for (const file of [".claude/settings.local.json", ".cursor/hooks.json", ".agents/hooks.json"]) {
      expect(readFileSync(join(repo, file), "utf8")).not.toContain("hook prompt");
    }
  });
});

describe("delivering approved updates", () => {
  it("Grok Build gets the update once per session, at session start or after its first tool call", async () => {
    const { repo, db, publishApproved } = setup();
    expect((await hook(repo, "cursor", { session_id: "s1", hook_event_name: "sessionStart" })).out).toBe("{}");
    const c = publishApproved();
    const first = await hook(repo, "cursor", { session_id: "s1", hook_event_name: "sessionStart" });
    const context = JSON.parse(first.out).additional_context as string;
    expect(context).toMatch(/^Approved updates from other agents are waiting for you \(delivered by changehop's hook, so you did not need to ask\)/);
    expect(context).toContain(`${c.id}  BREAKING  from claude-code`);
    expect(context).toContain("New response: { id: number; fullName: string }");
    expect(context).toContain(`call ack_update with its id`);
    expect((await hook(repo, "cursor", { conversation_id: "s1", hook_event_name: "postToolUse" })).out).toBe("{}");
    expect(JSON.parse((await hook(repo, "cursor", { conversation_id: "s2", hook_event_name: "postToolUse" })).out).additional_context).toContain(c.id);
    const waiting = notPickedUp(db).find((p) => p.agentId === "cursor")!;
    expect(waiting.deliveredAt).toMatch(/^\d{4}-/);
    ackUpdate(db, "cursor", c.id);
    // Applied: from now on it is a part of what is built (Phase 18), not an update.
    const after = JSON.parse((await hook(repo, "cursor", { session_id: "s3", hook_event_name: "sessionStart" })).out).additional_context as string;
    expect(after).toContain(`Built:\n- Users now have fullName instead of name. (${c.id})`);
    expect(after).not.toContain("Approved updates");
  });

  it("Claude Code gets it as additionalContext for the event that ran, and the prompt is never stored", async () => {
    const { repo, db, publishApproved } = setup();
    setCapture(db, true);
    const c = publishApproved("cursor");
    const r = await hook(repo, "claude-code", { session_id: "a", hook_event_name: "UserPromptSubmit", prompt: "fix the profile page password=hunter2hunter2" });
    const out = JSON.parse(r.out).hookSpecificOutput;
    expect(out.hookEventName).toBe("UserPromptSubmit");
    expect(out.additionalContext).toContain(c.id);
    expect(r.out).not.toContain("hunter2");
    expect((db.prepare("SELECT count(*) AS n FROM requests").get() as { n: number }).n).toBe(0);
    const s = JSON.parse((await hook(repo, "claude-code", { session_id: "b", hook_event_name: "SessionStart", source: "startup" })).out).hookSpecificOutput;
    expect(s.hookEventName).toBe("SessionStart");
    expect((await hook(repo, "claude-code", { session_id: "b", hook_event_name: "UserPromptSubmit", prompt: "x" })).out).toBe("");
  });

  it("Antigravity gets a system message once per conversation, even though PreInvocation fires before every model call", async () => {
    const { repo, publishApproved } = setup();
    const c = publishApproved();
    const input = { conversationId: "k1", hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "do it" };
    const first = JSON.parse((await hook(repo, "antigravity", input)).out);
    expect(first.injectSteps[0].systemMessage.systemMessage).toContain(c.id);
    expect((await hook(repo, "antigravity", { ...input, invocationNum: 1 })).out).toBe("{}");
  });

  it("delivers nothing that is not approved, and never the agent's own changes", async () => {
    const { repo, db } = setup();
    publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, rename);
    expect((await hook(repo, "cursor", { session_id: "s1" })).out).toBe("{}");
    approveChange(db, 1);
    expect((await hook(repo, "claude-code", { session_id: "s1", hook_event_name: "UserPromptSubmit" })).out).not.toContain("Approved updates");
  });

  it("says when a handoff is waiting", async () => {
    const { repo, db } = setup();
    const { saveHandoff } = await import("../src/core/context.js");
    saveHandoff(db, { to: "cursor", brief: "b" });
    expect(JSON.parse((await hook(repo, "cursor", { session_id: "s1" })).out).additional_context).toContain("The person handed work to you: call the changehop get_context tool first.");
  });

  it("caps a long delivery and says to call get_updates", async () => {
    const { repo, db } = setup();
    for (let i = 0; i < 12; i++) {
      const c = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { ...rename, summary: `Change ${i}.`, endpoints: [{ ...rename.endpoints[0]!, path: `/api/thing${i}/:id`, response_shape: `{ ${"field: string; ".repeat(110)} }` }] }).change;
      approveChange(db, c.seq);
    }
    const context = JSON.parse((await hook(repo, "cursor", { session_id: "s1" })).out).additional_context as string;
    expect(context.length).toBeLessThanOrEqual(8000);
    expect(context).toMatch(/and \d+ more updates \(c\d+.*\): call the changehop get_updates tool for them\.$/s);
  });
});

describe("changehop delivery on|off", () => {
  it("only a person turns it off; off removes the hooks and old hooks print nothing", async () => {
    const { repo, publishApproved } = setup();
    expect((await cli(repo, ["delivery"])).out).toContain("Delivery is on");
    expect((await cli(repo, ["delivery", "off"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    const off = await cli(repo, ["delivery", "off"], { ask: answers("y") });
    expect(off.out).toContain("Delivery is off.");
    expect(json(repo, ".claude/settings.local.json").hooks.SessionStart).toBeUndefined();
    expect(json(repo, ".cursor/hooks.json").hooks.sessionStart).toBeUndefined();
    expect(json(repo, ".agents/hooks.json")["changehop-deliver"]).toBeUndefined();
    expect(json(repo, ".claude/settings.local.json").hooks.Stop).toBeDefined(); // other hooks stay
    publishApproved();
    expect((await hook(repo, "cursor", { session_id: "s1" })).out).toBe("{}");
    const on = await cli(repo, ["delivery", "on"], { ask: answers("y") });
    expect(on.out).toContain("Delivery is on.");
    expect(json(repo, ".cursor/hooks.json").hooks.sessionStart).toBeDefined();
  });
});

describe("the installed command, run the way the agent runs it", () => {
  it("Claude Code's UserPromptSubmit command through sh delivers the update", () => {
    const { repo, publishApproved } = setup(defaultLaunch());
    const c = publishApproved("cursor");
    const command = commands(json(repo, ".claude/settings.local.json").hooks.UserPromptSubmit)[0]!;
    const out = execFileSync("sh", ["-c", command], { cwd: repo, input: JSON.stringify({ session_id: "z", hook_event_name: "UserPromptSubmit", prompt: "hi" }), encoding: "utf8", env: { ...process.env, CLAUDECODE: "1" } });
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain(c.id);
  });
});

describe("approved but not picked up, after a hook delivered it", () => {
  it("changehop pending says when the hook delivered it", async () => {
    const { repo, publishApproved } = setup();
    publishApproved();
    await hook(repo, "cursor", { session_id: "s1" });
    expect((await cli(repo, ["pending"])).out).toMatch(/Grok Build has not picked up c1 \(breaking, approved just now\)\. It has never connected to changehop\. Its hook delivered it just now; not acknowledged yet\./);
  });
});
