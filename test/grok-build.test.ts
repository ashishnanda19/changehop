// Phase 8, item 1 and 2: Grok Build is now Grok Build. One agent (stored id "cursor"),
// two surfaces: the desktop app reads .cursor/, the terminal `grok` reads .grok/
// and, for compatibility, other agents' files too (SPEC, Phase 8).
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adaptersFor, agentList, inAgentShell } from "../src/adapters/index.js";
import { parseStep } from "../src/cli/job.js";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listAgents } from "../src/core/agents.js";
import { setCapture } from "../src/core/work.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["/opt/my tools/changehop/bin/changehop.js", "mcp"] };
const read = (repo: string, file: string) => readFileSync(join(repo, file), "utf8");

const rename = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }],
  files: ["backend/app.js"],
};

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), "// app\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  return { repo, db };
}

async function hook(repo: string, args: string[], input: unknown, env: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const code = await main(["hook", ...args, "--worktree", repo], { cwd: repo, env, out: (t) => (out += t), err: (t) => (err += t), readInput: async () => JSON.stringify(input) } as Io);
  return { code, out: out.trim(), err };
}

/** The environment `grok` gives every hook it runs (docs: Hooks, Runner-injected variables). */
const inGrok = { GROK_HOOK_EVENT: "post_tool_use", GROK_SESSION_ID: "g1", GROK_WORKSPACE_ROOT: "/w", CLAUDE_PROJECT_DIR: "/w" };

describe("Grok Build, formerly Grok Build", () => {
  it("is called Grok Build, answers to grok-build and grok, and keeps the stored id cursor", () => {
    const [byNew] = adaptersFor(["grok-build"]);
    const [byShort] = adaptersFor(["grok"]);
    const [byOld] = adaptersFor(["cursor"]);
    expect(byNew!.id).toBe("cursor");
    expect(byShort).toBe(byNew);
    expect(byOld).toBe(byNew);
    expect(byNew!.displayName).toBe("Grok Build");
    expect(agentList()).toContain("grok-build");
    expect(agentList()).not.toMatch(/\bcursor\b/);
  });

  it("grok-build works wherever a person types an agent name", async () => {
    const { repo, db } = setup();
    const cli = async (args: string[], answer = "y") => {
      let out = "";
      const code = await main(args, { cwd: repo, env: {}, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => answer } as Io);
      return { code, out };
    };
    expect((await cli(["request", "add", "--agent", "grok-build", "Add a nickname field"])).code).toBe(0);
    expect(db.prepare("SELECT agent_id FROM requests").all()).toEqual([{ agent_id: "cursor" }]);
    expect((await cli(["requests", "--agent", "grok"])).out).toContain("Add a nickname field");
    // Found by running a job with the real grok (Phase 29).
    expect(parseStep("grok-build in web: Show the orders", 1, ["claude-code", "cursor"])).toMatchObject({ agentId: "cursor", folders: ["web"] });
    expect(() => parseStep("nobody: x", 1, ["claude-code", "cursor"])).toThrow('"nobody" cannot do a step here');
    expect((await cli(["job", "Orders", "--step", "nobody: x"])).out).toMatch(/that can: .*grok-build/);
    expect((await cli(["log", "--agent", "grok-build"])).code).toBe(0);
    expect((await cli(["log", "--agent", "nobody"])).out).toMatch(/Use one of: .*grok-build/);
    const handed = await cli(["handoff", "grok-build", "--from", "claude-code"]);
    expect(handed.out).toContain("Handed off. Grok Build gets this brief");
    expect(db.prepare("SELECT to_agent, from_agent FROM handoffs").all()).toEqual([{ to_agent: "cursor", from_agent: "claude-code" }]);
  });

  it("init writes the terminal's own files and keeps the desktop app's .cursor files", () => {
    const { repo, db } = setup();
    expect(listAgents(db).find((a) => a.id === "cursor")?.displayName).toBe("Grok Build");
    // Desktop app: unchanged format.
    const mcp = JSON.parse(read(repo, ".cursor/mcp.json"));
    expect(mcp.mcpServers.changehop.env.CHANGEHOP_AGENT).toBe("cursor");
    expect(existsSync(join(repo, ".cursor/rules/changehop.mdc"))).toBe(true);
    // Terminal: MCP in .grok/config.toml, so grok never takes Claude Code's .mcp.json entry.
    const toml = read(repo, ".grok/config.toml");
    expect(toml).toContain("[mcp_servers.changehop]");
    expect(toml).toContain('CHANGEHOP_AGENT = "cursor"');
    // Terminal hooks: grok's own format, marked as the terminal surface.
    const hooks = JSON.parse(read(repo, ".grok/hooks/changehop.json"));
    const stop = hooks.hooks.Stop[0].hooks[0];
    expect(stop.type).toBe("command");
    expect(stop.command).toMatch(/hook stop --agent cursor --surface terminal --worktree /);
    expect(hooks.hooks.PostToolUse[0].hooks[0].command).toMatch(/hook deliver --agent cursor --surface terminal /);
    // Terminal rules: grok reads the desktop app's, so a copy of its own would cost their tokens twice (Phase 29).
    expect(existsSync(join(repo, ".grok/rules"))).toBe(false);
  });

  it("init takes away the second copy of the rules it wrote for the terminal before, not one of the person's", () => {
    const { repo } = setup();
    const file = join(repo, ".grok/rules/changehop.md");
    writeFile(file, "<!-- managed by `changehop init`; edits are replaced -->\n# changehop\n");
    init({ cwd: repo, env: {}, launch });
    expect(existsSync(file)).toBe(false);
    writeFile(file, "# my own rule\n");
    init({ cwd: repo, env: {}, launch });
    expect(read(repo, ".grok/rules/changehop.md")).toBe("# my own rule\n");
  });

  // Phase 29: seen with the real grok 1.0.116 and 2.0.25 and a stand-in for the model (eval/agents).
  it("a closing session does not turn a turn that was cut short into a finished one", async () => {
    const { repo, db } = setup();
    setCapture(db, true);
    const ended = () => db.prepare("SELECT session, turns, ended, ended_why, last_message FROM sessions ORDER BY session").all().map((r) => ({ ...r }));
    const run = (event: string, name: string, input: object) => hook(repo, [event, "--agent", "cursor", "--surface", "terminal"], input, { ...inGrok, GROK_HOOK_EVENT: name });
    const failed = { hookEventName: "stop_failure", sessionId: "g1", error: "rate_limit", errorDetails: "API error (status 429 Too Many Requests)" };
    await run("checkpoint", "stop_failure", failed);
    await run("stop", "stop", { hookEventName: "stop", sessionId: "g1", reason: "shutdown", stopHookActive: false });
    expect(ended()).toEqual([{ session: "g1", turns: 1, ended: "cut", ended_why: "rate_limit", last_message: null }]);
    await run("checkpoint", "stop_cancelled", { hookEventName: "stop_cancelled", sessionId: "g2", reason: "unknown" });
    await run("stop", "stop", { hookEventName: "stop", sessionId: "g2", reason: "shutdown" });
    expect(ended()[1]).toMatchObject({ session: "g2", turns: 1, ended: "cancelled" });
    await run("stop", "stop", { hookEventName: "stop", sessionId: "g3", reason: "end_turn", stopHookActive: false, lastAssistantMessage: "The page shows orders.", backgroundTasks: [] });
    expect(ended()[2]).toMatchObject({ session: "g3", turns: 1, ended: "finished", last_message: "The page shows orders." });
  });

  it("a closing session gives its files back", async () => {
    const { repo, db } = setup();
    await hook(repo, ["guard", "--agent", "cursor", "--surface", "terminal"], { sessionId: "g1", toolName: "write", toolInput: { file_path: join(repo, "backend/app.js") } }, inGrok);
    const open = () => db.prepare("SELECT count(*) AS n FROM file_claims WHERE released_at IS NULL").get()!.n;
    expect(open()).toBe(1);
    await hook(repo, ["stop", "--agent", "cursor", "--surface", "terminal"], { sessionId: "g1", reason: "shutdown" }, inGrok);
    expect(open()).toBe(0);
  });

  it("sees new and deleted files too, not only changed ones", () => {
    const { repo } = setup();
    const guard = JSON.parse(read(repo, ".grok/hooks/changehop.json")).hooks.PreToolUse[0];
    // The names grok gives its tools in hooks: search_replace, write, and Delete in 2.x.
    for (const name of ["search_replace", "write", "Delete"]) expect(name, name).toMatch(new RegExp(`^(${guard.matcher})$`));
  });

  it("knows its own shell, and not the variable a person can set", () => {
    expect(inAgentShell({ GROK_SESSION_ID: "g1" })).toBe(true);
    expect(inAgentShell({ GROK_AGENT: "grok-build" })).toBe(false);
  });

  it("an old Grok Build setup keeps working: its hooks and server entry still name cursor", async () => {
    const { repo } = setup();
    const desktopHooks = JSON.parse(read(repo, ".cursor/hooks.json"));
    expect(desktopHooks.hooks.stop[0].command).toMatch(/hook stop --agent cursor --worktree /);
    expect(desktopHooks.hooks.stop[0].command).not.toContain("--surface");
    const r = await hook(repo, ["stop", "--agent", "cursor"], { status: "completed", loop_count: 0 });
    expect(r.code).toBe(0);
  });

  it("inside grok, Claude Code's and the desktop app's hooks do nothing, so updates go to the right agent", async () => {
    const { repo, db } = setup();
    const c = publishChange({ db, agentId: "antigravity", worktree: repo, root: repo }, rename).change;
    approveChange(db, c.seq);
    // grok runs .claude/settings.local.json hooks: Claude Code's delivery must not fire.
    const claude = await hook(repo, ["deliver", "--agent", "claude-code"], { sessionId: "g1" }, inGrok);
    expect(claude.code).toBe(0);
    expect(claude.out).toBe("");
    // grok runs .cursor/hooks.json too: the desktop app's format would be wrong there.
    const desktop = await hook(repo, ["deliver", "--agent", "cursor"], { sessionId: "g1" }, inGrok);
    expect(desktop.out).toBe("");
    // Grok's own hook delivers, in grok's format.
    const own = await hook(repo, ["deliver", "--agent", "cursor", "--surface", "terminal"], { sessionId: "g1", hookEventName: "post_tool_use" }, inGrok);
    const reply = JSON.parse(own.out);
    expect(reply.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(reply.hookSpecificOutput.additionalContext).toContain("fullName");
    // Claude Code still gets its own update later, in Claude Code.
    const later = await hook(repo, ["deliver", "--agent", "claude-code"], { session_id: "s1", hook_event_name: "SessionStart" });
    expect(later.out).toContain("fullName");
  });

  it("grok's stop hook asks in grok's format, and not twice in one turn", async () => {
    // The demo app, then a field renamed in the backend that nobody published.
    const repo = tempDir("changehop-grok-stop-");
    cpSync(fileURLToPath(new URL("../demo/", import.meta.url)), repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "demo");
    init({ cwd: repo, env: {}, launch });
    const store = join(repo, "backend/store.js");
    writeFileSync(store, readFileSync(store, "utf8").replace(/\bname: "/g, 'fullName: "').replace("{ id: nextUserId++, name, email }", "{ id: nextUserId++, fullName: name, email }"));
    const asked = await hook(repo, ["stop", "--agent", "cursor", "--surface", "terminal"], { stopHookActive: false, reason: "end_turn" }, inGrok);
    const reply = JSON.parse(asked.out);
    expect(reply.decision).toBe("block");
    expect(reply.reason).toContain("publish_change");
    expect((await hook(repo, ["stop", "--agent", "cursor", "--surface", "terminal"], { stopHookActive: true, reason: "end_turn" }, inGrok)).out).toBe("");
    expect((await hook(repo, ["stop", "--agent", "cursor", "--surface", "terminal"], { stopHookActive: false, reason: "shutdown" }, inGrok)).out).toBe("");
  });

  it("changehop remove takes the terminal's files out again", async () => {
    const { repo } = setup();
    let out = "";
    const code = await main(["remove"], { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "n" } as Io);
    expect(code).toBe(0);
    expect(existsSync(join(repo, ".grok"))).toBe(false);
  });
});

describe("changehop run for Grok Build (untested with the real grok)", () => {
  const runner = adaptersFor(["grok-build"])[0]!.runner!;

  it("runs grok -p headless, with edits but no shell or web, in the worktree", () => {
    const args = runner.args({ brief: "Apply c1.", worktree: "/w/t", timeoutSec: 600, budgetUsd: 2, outputFile: "/w/t/out.txt", scratchDir: "/tmp/s", launch, env: {} });
    expect(runner.program).toBe("grok");
    expect(runner.untested).toBe(true);
    expect(args.slice(0, 2)).toEqual(["-p", "Apply c1."]);
    for (const flag of ["--cwd", "--output-format", "--always-approve", "--trust", "--tools", "--max-turns", "--no-auto-update"]) expect(args).toContain(flag);
    expect(args[args.indexOf("--cwd") + 1]).toBe("/w/t");
    expect(args[args.indexOf("--output-format") + 1]).toBe("json");
    // A list of what it may use: grok has more ways to run a command (monitor, subagents, schedules) and may get others.
    expect(args[args.indexOf("--tools") + 1]!.split(",")).toEqual(["read_file", "list_dir", "grep", "search_replace", "write", "Delete", "todo_write", "search_tool", "use_tool"]);
  });

  it("uses only an API key: an empty GROK_HOME of its own, so grok has no login to fall back on", () => {
    const home = tempDir("changehop-grok-home-");
    const env = runner.env!({ brief: "b", worktree: "/w/t", timeoutSec: 600, budgetUsd: 2, outputFile: "/w/t/out.txt", scratchDir: home, launch, env: {} });
    // The run's own empty folder: never ~/.grok, so grok has no stored login and uses XAI_API_KEY.
    expect(env.GROK_HOME).toBe(home);
    expect(env.GROK_DISABLE_AUTOUPDATER).toBe("1");
    expect(runner.auth!(() => ({ status: 0, stdout: "" }), {}).ok).toBe(false);
    expect(runner.auth!(() => ({ status: 0, stdout: "" }), { XAI_API_KEY: "set" }).ok).toBe(true);
  });

  it("reads grok's JSON result: text, stop reason and cost", () => {
    const done = runner.parse({ stdout: JSON.stringify({ text: "Updated the frontend.", stopReason: "end_turn", total_cost_usd: 0.0127 }), exitCode: 0, outputFileText: null, stderr: "" });
    expect(done).toEqual({ ok: true, summary: "Updated the frontend.", costUsd: 0.0127 });
    const cut = runner.parse({ stdout: JSON.stringify({ text: "Ran out of turns.", stopReason: "max_turns" }), exitCode: 0, outputFileText: null, stderr: "" });
    expect(cut.ok).toBe(false);
    // As grok 1.0.116 and 2.0.25 print it.
    const limited = runner.parse({ stdout: '{"type":"error","message":"rate_limit_exceeded: You have used up your limit"}', exitCode: 1, outputFileText: null, stderr: "" });
    expect(limited).toMatchObject({ ok: false, summary: "rate_limit_exceeded: You have used up your limit" });
    expect(runner.limit!(() => ({ status: 0, stdout: "" }), limited.summary)).toEqual({ until: null });
    expect(runner.limit!(() => ({ status: 0, stdout: "" }), "Internal error")).toBeNull();
    expect(runner.parse({ stdout: "not json", exitCode: 1, outputFileText: null, stderr: "" }).ok).toBe(false);
  });
});
