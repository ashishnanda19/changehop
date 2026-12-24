// Phase 8, item 3: `changehop doctor` checks the install, each agent's config,
// and whether each hook has actually run, and says how to fix what is broken.
import { readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { git, makeRepo, tempDir } from "./helpers.js";
import { BIN } from "./run-helpers.js";

// The real bin, as after a real install: the same command `changehop doctor` expects.
const launch = { command: process.execPath, args: [BIN, "mcp"] };

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  return repo;
}

async function cli(repo: string, args: string[], env: Record<string, string> = {}, input = "{}") {
  let out = "";
  // Only Node and the system tools on PATH: doctor must not ask this machine's real agent CLIs
  // (Node's own folder may hold them too, such as /usr/local/bin/claude).
  const code = await main(args, { cwd: repo, env: { PATH: `${nodeOnly()}:/usr/bin:/bin`, ...env }, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), readInput: async () => input } as Io);
  return { code, out };
}

const doctor = (repo: string, env: Record<string, string> = {}) => cli(repo, ["doctor"], env);

/** A new folder with only `node` in it (temp folders are removed after each test). */
function nodeOnly(): string {
  const dir = tempDir("changehop-node-only-");
  symlinkSync(process.execPath, join(dir, "node"));
  return dir;
}

/** Every file under the repo with its content, to show doctor changed nothing. */
function snapshot(repo: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === ".git") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (!path.endsWith(".db") && !path.includes(".db-")) out[relative(repo, path)] = readFileSync(path, "utf8");
    }
  };
  walk(repo);
  return out;
}

/** Run every hook changehop installed for each agent once, as the agents would. */
async function runAllHooks(repo: string) {
  for (const [agent, events] of [["claude-code", ["stop", "deliver"]], ["cursor", ["stop", "deliver"]], ["antigravity", ["stop", "deliver"]]] as const) {
    for (const event of events) await cli(repo, ["hook", event, "--agent", agent, "--worktree", repo]);
  }
  const grok = { GROK_HOOK_EVENT: "stop" };
  for (const event of ["stop", "deliver"]) await cli(repo, ["hook", event, "--agent", "cursor", "--surface", "terminal", "--worktree", repo], grok, JSON.stringify({ stopHookActive: false, reason: "end_turn" }));
  // Before an edit: each agent names the file in its own way.
  const file = join(repo, "README.md");
  for (const [agent, input] of [["claude-code", { tool_input: { file_path: file } }], ["cursor", { cursor_version: "2.0.0", tool_input: { file_path: file } }], ["antigravity", { toolCall: { args: { Path: file } } }]] as const) {
    await cli(repo, ["hook", "guard", "--agent", agent, "--worktree", repo], {}, JSON.stringify(input));
  }
  await cli(repo, ["hook", "guard", "--agent", "cursor", "--surface", "terminal", "--worktree", repo], { GROK_HOOK_EVENT: "pre_tool_use" }, JSON.stringify({ toolInput: { file_path: file } }));
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  db.prepare("UPDATE agents SET last_seen_at = ?").run(new Date().toISOString());
  db.close();
}

describe("changehop doctor", () => {
  it("on a fresh setup: the install and configs are fine, and hooks that never ran are not called fine", async () => {
    const repo = setup();
    const r = await doctor(repo);
    expect(r.out).toContain("Install");
    expect(r.out).toMatch(/✓ changehop \d+\.\d+\.\d+ on Node \d+/);
    expect(r.out).toContain("✓ .gitignore ignores .changehop/");
    expect(r.out).toContain("Claude Code");
    expect(r.out).toContain("Grok Build");
    expect(r.out).toContain("Antigravity");
    expect(r.out).toMatch(/✓ config: .*\.mcp\.json.* as `changehop init` writes them/);
    expect(r.out).toContain("? stop hook: has not run yet");
    expect(r.out).toMatch(/\? guard hook: has not run yet\n\s+Fix: ask Claude Code to edit a file/);
    expect(r.out).toContain("Grok Build's terminal (grok)");
    expect(r.out).toContain("/hooks-trust");
    expect(r.out).toContain("? MCP server: has not called changehop yet");
    expect(r.code).toBe(2);
  });

  it("once every hook ran and every agent called, all is fine: exit 0", async () => {
    const repo = setup();
    await runAllHooks(repo);
    const r = await doctor(repo);
    expect(r.out).toMatch(/✓ stop hook: last ran just now \(1 time\)/);
    expect(r.out).toContain("✓ MCP server: last called just now");
    expect(r.out).not.toContain("?");
    expect(r.out).not.toContain("✗");
    expect(r.code).toBe(0);
  });

  it("a missing or edited config is a problem, with the fix", async () => {
    const repo = setup();
    await runAllHooks(repo);
    rmSync(join(repo, ".cursor", "mcp.json"));
    const settings = join(repo, ".claude", "settings.local.json");
    writeFileSync(settings, readFileSync(settings, "utf8").replace(/hook stop/, "hook stopp"));
    const r = await doctor(repo);
    expect(r.out).toContain("✗ config: .cursor/mcp.json is missing");
    expect(r.out).toContain("✗ config: .claude/settings.local.json is not what `changehop init` writes");
    expect(r.out).toContain("Fix: run `changehop init` in this folder");
    expect(r.code).toBe(1);
  });

  it("a setup is right however its hooks came in: solo mode or capture turned on after init", async () => {
    const repo = setup();
    const said = await main(["solo", "on"], { cwd: repo, env: { PATH: `${nodeOnly()}:/usr/bin:/bin` }, interactive: true, terminalInput: true, color: false, out: () => {}, err: () => {}, ask: async () => "y" } as Io);
    expect(said).toBe(0);
    const r = await doctor(repo);
    expect(r.out).not.toContain("is not what `changehop init` writes");
    // A real difference in the same file is still found.
    const settings = join(repo, ".claude", "settings.local.json");
    writeFileSync(settings, readFileSync(settings, "utf8").replace(/hook prompt/, "hook promptt"));
    expect((await doctor(repo)).out).toContain("✗ config: .claude/settings.local.json is not what `changehop init` writes");
  });

  it("changes nothing in the project", async () => {
    const repo = setup();
    rmSync(join(repo, ".grok", "config.toml"));
    const before = snapshot(repo);
    const status = git(repo, "status", "--porcelain", "--ignored");
    await doctor(repo);
    expect(snapshot(repo)).toEqual(before);
    expect(git(repo, "status", "--porcelain", "--ignored")).toBe(status);
  });

  it("a hook that failed shows its error; one skipped inside grok is shown as expected", async () => {
    const repo = setup();
    await runAllHooks(repo);
    // Not JSON: the hook fails, as an agent with a broken hook input would.
    await cli(repo, ["hook", "deliver", "--agent", "claude-code", "--worktree", repo], {}, "not json");
    // grok runs Claude Code's hook file too: changehop's hook does nothing there.
    await cli(repo, ["hook", "stop", "--agent", "claude-code", "--worktree", repo], { GROK_HOOK_EVENT: "stop" });
    const r = await doctor(repo);
    expect(r.out).toContain("✗ deliver hook: its last run failed (just now): The hook's input is not JSON");
    expect(r.out).toContain("also run by Grok Build's terminal (grok), where it does nothing, as it should");
    expect(r.code).toBe(1);
  });

  it("outside a changehop project it says to run init", async () => {
    const repo = makeRepo();
    const r = await doctor(repo);
    expect(r.out).toContain("✗ changehop is not set up in this repository");
    expect(r.out).toContain("Fix: run `changehop init`");
    expect(r.code).toBe(1);
  });

  it("is listed in help", async () => {
    const r = await cli(tempDir(), ["help"]);
    expect(r.out).toMatch(/^  doctor +Check the install/m);
  });
});
