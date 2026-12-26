// Phase 2: what the person asked each agent, against what the agent says it did and what git confirms.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { captureEnabled, recordRequest, reportWork, setCapture, workView } from "../src/core/work.js";
import { TOOLS, type ToolContext } from "../src/mcp/server.js";
import { resolveAgent } from "../src/core/agents.js";
import { resolveLocation } from "../src/core/location.js";
import { makeRepo, writeFile } from "./helpers.js";
import { bridgeBinPath } from "../src/core/self.js";

// A made-up key, built from two pieces so that secret scanners do not flag this file.
const FAKE_KEY = "sk_live_" + "51HxQ2abcdefghijklmnopqrstuv";

const launch = { command: process.execPath, args: ["/opt/changehop/bin/changehop.js", "mcp"] };

function setup(opts: { capture?: boolean } = {}) {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  if (opts.capture !== false) setCapture(db, true);
  return { repo, db };
}

function tool(db: Db, repo: string, agent: string) {
  const ctx: ToolContext = { db, agent: resolveAgent(db, agent), location: resolveLocation(repo, { CHANGEHOP_WORKTREE: repo }) };
  return (name: string, args: Record<string, unknown> = {}) => {
    const def = TOOLS.find((t) => t.tool.name === name)!;
    try {
      return def.run(ctx, args);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
  };
}

async function hook(repo: string, event: string, agent: string, input: unknown) {
  let out = "";
  let err = "";
  const code = await main(["hook", event, "--agent", agent, "--worktree", repo], {
    cwd: repo,
    env: {},
    out: (t) => (out += t),
    err: (t) => (err += t),
    readInput: async () => JSON.stringify(input),
  } as Io);
  return { code, out, err };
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

const json = (repo: string, file: string) => JSON.parse(readFileSync(join(repo, file), "utf8"));

describe("capturing what the person asked, only with consent", () => {
  it("changehop init installs no prompt hooks, and capture is off", () => {
    const { repo, db } = setup({ capture: false });
    expect(captureEnabled(db)).toBe(false);
    // Only the delivery hook runs at prompt time; it never records the prompt (Phase 4).
    expect(JSON.stringify(json(repo, ".claude/settings.local.json").hooks.UserPromptSubmit)).not.toContain("hook prompt");
    expect(json(repo, ".cursor/hooks.json").hooks.beforeSubmitPrompt).toBeUndefined();
    expect(json(repo, ".agents/hooks.json")["changehop-capture"]).toBeUndefined();
  });

  it("`changehop capture on` asks a person, installs prompt and edit hooks, keeps other hooks; `off` removes them", async () => {
    const { repo, db } = setup({ capture: false });
    writeFileSync(join(repo, ".cursor/hooks.json"), JSON.stringify({ version: 1, hooks: { ...json(repo, ".cursor/hooks.json").hooks, afterFileEdit: [{ command: "./fmt.sh" }] } }));
    expect((await cli(repo, ["capture", "on"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    expect((await cli(repo, ["capture", "on"], { ask: answers("n") })).out).toContain("Nothing changed. Capture is off.");
    expect(captureEnabled(db)).toBe(false);
    const on = await cli(repo, ["capture", "on"], { ask: answers("y") });
    expect(on.out).toContain("Capture is on.");
    expect(captureEnabled(db)).toBe(true);

    const claude = json(repo, ".claude/settings.local.json").hooks;
    // `changehop capture on` uses this copy of changehop, like `changehop init` does by default.
    expect(claude.UserPromptSubmit.at(-1).hooks[0].command).toBe(`"${process.execPath}" "${bridgeBinPath()}" hook prompt --agent claude-code --worktree "${repo}"`);
    expect(claude.PostToolUse[0]).toMatchObject({ matcher: "Write|Edit|MultiEdit|NotebookEdit" });
    expect(claude.PostToolUse[0].hooks[0].command).toContain("hook edit --agent claude-code");
    expect(claude.Stop).toHaveLength(1);
    const cursor = json(repo, ".cursor/hooks.json").hooks;
    expect(cursor.beforeSubmitPrompt[0].command).toContain("hook prompt --agent cursor");
    expect(cursor.afterFileEdit.map((h: { command: string }) => h.command)).toEqual(["./fmt.sh", expect.stringContaining("hook edit --agent cursor")]);
    const ag = json(repo, ".agents/hooks.json")["changehop-capture"];
    expect(ag.PreInvocation[0].command).toContain("hook prompt --agent antigravity");
    expect(ag.PostToolUse[0].matcher).toBe("write_file|edit_file");

    const off = await cli(repo, ["capture", "off"], { ask: answers("y") });
    expect(off.out).toContain("Capture is off.");
    expect(captureEnabled(db)).toBe(false);
    expect(JSON.stringify(json(repo, ".claude/settings.local.json").hooks.UserPromptSubmit)).not.toContain("hook prompt");
    expect(json(repo, ".cursor/hooks.json").hooks.afterFileEdit).toEqual([{ command: "./fmt.sh" }]);
    expect(json(repo, ".agents/hooks.json")["changehop-capture"]).toBeUndefined();
    expect(json(repo, ".agents/hooks.json")["changehop-publish-check"]).toBeDefined();
  });

  it("records a Claude Code prompt and tells the agent its id", async () => {
    const { repo, db } = setup();
    const r = await hook(repo, "prompt", "claude-code", { session_id: "s1", prompt: "Add a nickname to users.", hook_event_name: "UserPromptSubmit" });
    expect(r.code).toBe(0);
    const reply = JSON.parse(r.out);
    expect(reply.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(reply.hookSpecificOutput.additionalContext).toContain("changehop recorded this request as q1");
    expect(reply.hookSpecificOutput.additionalContext).toContain("report_work");
    const [agent] = workView(db).filter((a) => a.agentId === "claude-code");
    expect(agent!.requests.map((q) => [q.id, q.text, q.source])).toEqual([["q1", "Add a nickname to users.", "hook"]]);
  });

  it("answers Grok Build with continue, and records nothing while capture is off", async () => {
    const { repo, db } = setup({ capture: false });
    const r = await hook(repo, "prompt", "cursor", { conversation_id: "c1", prompt: "Show nicknames." });
    expect(JSON.parse(r.out)).toEqual({ continue: true });
    expect(workView(db).flatMap((a) => a.requests)).toEqual([]);
    setCapture(db, true);
    expect(JSON.parse((await hook(repo, "prompt", "cursor", { conversation_id: "c1", prompt: "Show nicknames." })).out)).toEqual({ continue: true });
    expect(workView(db).flatMap((a) => a.requests.map((q) => q.text))).toEqual(["Show nicknames."]);
  });

  it("records an Antigravity prompt once, though PreInvocation runs before every model call", async () => {
    const { repo, db } = setup();
    const first = JSON.parse((await hook(repo, "prompt", "antigravity", { conversationId: "a", lastUserInput: "Sort the orders.", invocationNum: 0 })).out);
    expect(first.injectSteps[0].systemMessage.systemMessage).toContain("changehop recorded this request as q1");
    expect(JSON.parse((await hook(repo, "prompt", "antigravity", { conversationId: "a", lastUserInput: "Sort the orders.", invocationNum: 1 })).out)).toEqual({});
    await hook(repo, "prompt", "antigravity", { conversationId: "a", lastUserInput: "Now paginate them.", invocationNum: 2 });
    expect(workView(db).flatMap((a) => a.requests.map((q) => q.text))).toEqual(["Now paginate them.", "Sort the orders."]);
  });

  it("removes secrets from a request before storing it", async () => {
    const { repo, db } = setup();
    writeFileSync(join(repo, ".env"), `STRIPE_KEY=${FAKE_KEY}\n`);
    await hook(repo, "prompt", "claude-code", { session_id: "s", prompt: `Use the key ${FAKE_KEY} and password=supersecretvalue123 for payments.` });
    const q = workView(db).flatMap((a) => a.requests)[0]!;
    expect(q.text).not.toContain("sk_live_51HxQ2");
    expect(q.text).not.toContain("supersecretvalue123");
    expect(q.text).toContain("[removed: looked like");
    expect(q.redacted).toBe(true);
    const dump = JSON.stringify(db.prepare("SELECT * FROM requests").all());
    expect(dump).not.toContain("sk_live_51HxQ2");
  });

  it("lets the person type a request in", async () => {
    const { repo, db } = setup({ capture: false });
    const r = await cli(repo, ["request", "add", "--agent", "cursor", "Show", "the", "nickname."]);
    expect(r.out).toContain("Recorded q1 for Grok Build");
    expect(workView(db).flatMap((a) => a.requests.map((q) => [q.text, q.source]))).toEqual([["Show the nickname.", "typed"]]);
  });

  it("never blocks the prompt when something goes wrong", async () => {
    const { repo } = setup();
    const bad = await main(["hook", "prompt", "--agent", "claude-code", "--worktree", repo], { cwd: repo, env: {}, out: () => {}, err: () => {}, readInput: async () => "{ broken" } as Io);
    expect(bad).toBe(1); // not 2, which would block the prompt in Claude Code
  });
});

describe("what the agent did, against what was asked", () => {
  /** The done-when: one thing asked, the agent also changes something else. */
  async function extraChange(report: Array<{ did: string; files: string[]; request: string | null }>) {
    const { repo, db } = setup();
    await hook(repo, "prompt", "claude-code", { session_id: "s", prompt: "Add a nickname field to users." });
    writeFile(join(repo, "backend/store.js"), "export const users = [{ id: 1, name: 'A', nickname: 'a' }];\n");
    await hook(repo, "edit", "claude-code", { tool_name: "Write", tool_input: { file_path: join(repo, "backend/store.js") } });
    writeFileSync(join(repo, "README.md"), "# test repo\n\nNow with a dark theme.\n");
    await hook(repo, "edit", "claude-code", { tool_name: "Edit", tool_input: { file_path: join(repo, "README.md") } });
    const reply = tool(db, repo, "claude-code")("report_work", { items: report });
    return { repo, db, reply, agent: workView(db).find((a) => a.agentId === "claude-code")! };
  }

  it("flags a file the agent changed and did not report", async () => {
    const { reply, agent } = await extraChange([{ did: "Added nickname to users in the store.", files: ["backend/store.js"], request: "q1" }]);
    expect(reply).toContain("git confirms backend/store.js changed");
    expect(reply).toContain("Not reported: README.md changed since your request q1, but no item mentions it.");
    const q = agent.requests[0]!;
    expect(q.items.map((i) => i.did)).toEqual(["Added nickname to users in the store."]);
    expect(q.items[0]!.files).toEqual([{ path: "backend/store.js", confirmed: true }]);
    expect(q.gitChanged).toEqual(["README.md", "backend/store.js"]);
    expect(agent.flags).toEqual([{ kind: "unreported", request: "q1", text: "README.md changed after q1, but Claude Code did not say why.", file: "README.md" }]);
  });

  it("a file the computer itself makes is nobody's work", async () => {
    const { repo, db } = await extraChange([{ did: "Added nickname and a note.", files: ["backend/store.js", "README.md"], request: "q1" }]);
    for (const f of [".DS_Store", "backend/.DS_Store", "Thumbs.db", "desktop.ini", "Icon\r"]) writeFileSync(join(repo, f), "x");
    const agent = workView(db).find((a) => a.agentId === "claude-code")!;
    expect(agent.flags).toEqual([]);
    expect(agent.requests[0]!.gitChanged).toEqual(["README.md", "backend/store.js"]);
  });

  it("flags work the agent says nobody asked for", async () => {
    const { agent } = await extraChange([
      { did: "Added nickname to users in the store.", files: ["backend/store.js"], request: "q1" },
      { did: "Added a dark theme note to the README.", files: ["README.md"], request: null },
    ]);
    expect(agent.flags).toEqual([{ kind: "unasked", request: null, text: "Claude Code: \"Added a dark theme note to the README.\" (README.md). Not part of any request." }]);
  });

  it("does not call work unasked when changehop never recorded what was asked (capture is off, the default)", async () => {
    const { repo, db } = setup({ capture: false });
    writeFile(join(repo, "backend/store.js"), "export const users = [{ id: 1, fullName: 'A' }];\n");
    const reply = tool(db, repo, "claude-code")("report_work", { items: [{ did: "Renamed name to fullName.", files: ["backend/store.js"], request: null }] });
    expect(reply).toContain("Recorded your report (1 item)");
    expect(reply).toContain("changehop did not record what the person asked");
    expect(reply).not.toContain("not part of any request");
    expect(reply).not.toContain("could not check");
    const agent = workView(db).find((a) => a.agentId === "claude-code")!;
    expect(agent.flags).toEqual([]);
    expect(agent.unasked).toEqual([]);
    const { waitingFlagsSection } = await import("../src/dashboard/render.js");
    const { toString } = await import("../src/dashboard/html.js");
    expect(toString(waitingFlagsSection(workView(db), (id) => id))).not.toContain("nobody asked for");
  });

  it("does not measure a new session against a request from an earlier one, once capture is off", async () => {
    const { repo, db } = setup();
    await hook(repo, "deliver", "claude-code", { session_id: "one", hook_event_name: "SessionStart" });
    await hook(repo, "prompt", "claude-code", { session_id: "one", prompt: "Add a nickname field to users." });
    setCapture(db, false);
    await new Promise((r) => setTimeout(r, 5));
    await hook(repo, "deliver", "claude-code", { session_id: "two", hook_event_name: "SessionStart" });
    const reply = tool(db, repo, "claude-code")("report_work", { items: [{ did: "Fixed the footer.", files: ["README.md"], request: null }] });
    expect(reply).toContain("changehop did not record what the person asked");
    expect(workView(db).find((a) => a.agentId === "claude-code")!.flags.filter((f) => f.kind === "unasked")).toEqual([]);
  });

  it("shows the extra change on the dashboard's Waiting and Requests pages", async () => {
    const { repo, db } = await extraChange([{ did: "Added nickname to users in the store.", files: ["backend/store.js"], request: "q1" }]);
    const { waitingFlagsSection, requestsBody } = await import("../src/dashboard/render.js");
    const { toString } = await import("../src/dashboard/html.js");
    const names = (id: string) => ({ "claude-code": "Claude Code", cursor: "Grok Build", antigravity: "Antigravity" })[id] ?? id;
    const waiting = toString(waitingFlagsSection(workView(db), names)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(waiting).toContain("Work nobody asked for");
    expect(waiting).toContain("README.md changed after q1, but Claude Code did not say why.");
    const html = toString(requestsBody(workView(db), { names, csrf: "t" }));
    expect(html).not.toMatch(/href="\/c\/(backend|README)/); // file paths are not links to changes
    const page = toString(requestsBody(workView(db), { names, csrf: "t" })).replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");
    expect(page).toContain("Add a nickname field to users.");
    expect(page).toContain("Claude Code says");
    expect(page).toContain("Added nickname to users in the store.");
    expect(page).toContain("Git confirms");
    expect(page).toContain("README.md changed after q1, but Claude Code did not say why.");
    void repo;
  });

  it("says when git shows no change for a file the agent claims", async () => {
    const { repo, db } = setup();
    recordRequest(db, { agentId: "cursor", worktree: repo, text: "Fix the typo.", source: "typed" });
    const reply = tool(db, repo, "cursor")("report_work", { items: [{ did: "Fixed the typo.", files: ["README.md"], request: "q1" }] });
    expect(reply).toContain("git shows no change to README.md since q1");
    expect(workView(db).find((a) => a.agentId === "cursor")!.requests[0]!.items[0]!.files).toEqual([{ path: "README.md", confirmed: false }]);
  });

  it("flags a request with no work once the agent has moved on", () => {
    const { repo, db } = setup();
    recordRequest(db, { agentId: "cursor", worktree: repo, text: "Add pagination.", source: "typed" });
    expect(workView(db).find((a) => a.agentId === "cursor")!.flags).toEqual([]);
    recordRequest(db, { agentId: "cursor", worktree: repo, text: "Now something else.", source: "typed" });
    expect(workView(db).find((a) => a.agentId === "cursor")!.flags).toEqual([{ kind: "no-work", request: "q1", text: 'Grok Build reported no work for q1 ("Add pagination."), and git shows no change after it.' }]);
  });

  it("in a shared checkout, gives a file to an agent only if its edit hook saw it", async () => {
    const { repo, db } = setup();
    await hook(repo, "prompt", "claude-code", { session_id: "s", prompt: "Backend: add nickname." });
    await hook(repo, "prompt", "cursor", { conversation_id: "c", prompt: "Frontend: show nickname." });
    writeFile(join(repo, "backend/store.js"), "x\n");
    await hook(repo, "edit", "claude-code", { tool_name: "Write", tool_input: { file_path: join(repo, "backend/store.js") } });
    writeFile(join(repo, "frontend/app.js"), "y\n");
    await hook(repo, "edit", "cursor", { file_path: join(repo, "frontend/app.js") });
    writeFile(join(repo, "notes.txt"), "z\n");
    const view = workView(db);
    expect(view.find((a) => a.agentId === "claude-code")!.flags.map((f) => f.text)).toEqual(["backend/store.js changed after q1, but Claude Code did not say why."]);
    expect(view.find((a) => a.agentId === "cursor")!.flags.map((f) => f.text)).toEqual(["frontend/app.js changed after q2, but Grok Build did not say why."]);
    const { unattributed } = await import("../src/core/work.js").then((m) => m.checkoutChanges(db, repo));
    expect(unattributed).toEqual(["notes.txt"]);
  });

  it("refuses a report with a secret, or a request that is not the agent's", () => {
    const { repo, db } = setup();
    recordRequest(db, { agentId: "cursor", worktree: repo, text: "Do a thing.", source: "typed" });
    const call = tool(db, repo, "claude-code");
    expect(call("report_work", { items: [{ did: "Did it.", files: ["README.md"], request: "q1" }] })).toContain("q1 is Grok Build's request, not yours");
    expect(call("report_work", { items: [{ did: "Set password=supersecretvalue123 in config.", files: ["README.md"], request: null }] })).toMatch(/looks like it contains/);
    expect(db.prepare("SELECT count(*) AS n FROM work_reports").get()).toEqual({ n: 0 });
    expect(() => reportWork({ db, agentId: "claude-code", worktree: repo }, { items: [{ did: "x", files: ["../outside.txt"], request: null }] })).toThrow(/inside the repository/);
  });

  it("get_updates lists the agent's open requests with their ids", async () => {
    const { repo, db } = setup();
    await hook(repo, "prompt", "cursor", { conversation_id: "c", prompt: "Show nicknames on the profile." });
    const text = tool(db, repo, "cursor")("get_updates");
    expect(text).toContain('Your open requests: q1 "Show nicknames on the profile."');
    expect(text).toContain("call report_work");
  });

  it("the stop hook asks once for report_work when files changed and nothing was reported", async () => {
    const { repo } = setup();
    await hook(repo, "prompt", "claude-code", { session_id: "s", prompt: "Tidy the README." });
    writeFileSync(join(repo, "README.md"), "# tidy\n");
    const first = await hook(repo, "stop", "claude-code", { stop_hook_active: false });
    expect(JSON.parse(first.out).reason).toContain("call the changehop report_work tool");
    expect(JSON.parse(first.out).reason).toContain("README.md");
    expect((await hook(repo, "stop", "claude-code", { stop_hook_active: false })).out).toBe("");
  });

  it("`changehop requests` hides what the person asked from an agent's shell, but still shows the flags", async () => {
    const { repo } = await extraChange([{ did: "Added nickname to users in the store.", files: ["backend/store.js"], request: "q1" }]);
    const r = await cli(repo, ["requests"], { env: { CLAUDECODE: "1" } });
    expect(r.out).not.toContain("Add a nickname field to users.");
    expect(r.out).toContain("1 request is recorded. What the person asked is hidden here");
    expect(r.out).toContain("! README.md changed after q1, but Claude Code did not say why.");
  });

  it("`changehop requests` shows the same, for the person", async () => {
    const { repo } = await extraChange([{ did: "Added nickname to users in the store.", files: ["backend/store.js"], request: "q1" }]);
    const r = await cli(repo, ["requests"]);
    expect(r.out).toContain('q1  "Add a nickname field to users."');
    expect(r.out).toContain("Claude Code says:");
    expect(r.out).toContain("Git confirms:");
    expect(r.out).toContain("! README.md changed after q1, but Claude Code did not say why.");
  });
});

void mkdirSync;
