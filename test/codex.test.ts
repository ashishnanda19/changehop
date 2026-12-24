// Phase 5: the Codex adapter (untested with a real Codex, opt-in).
// Formats from learn.chatgpt.com/docs (where developers.openai.com/codex redirects), checked 2026-12-23.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { adaptersFor, inAgentShell } from "../src/adapters/index.js";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { setCapture } from "../src/core/work.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

const codex = () => adaptersFor(["codex"]);
const read = (repo: string, file: string) => readFileSync(join(repo, file), "utf8");
const hooksOf = (repo: string) => JSON.parse(read(repo, ".codex/hooks.json")).hooks;
const sh = (command: string, input: unknown) => spawnSync("sh", ["-c", command], { input: JSON.stringify(input), encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });

/** The changehop table from .codex/config.toml, read the way TOML reads it (basic strings are JSON-compatible here). */
function bridgeTable(repo: string) {
  const text = read(repo, ".codex/config.toml");
  const block = text.slice(text.indexOf("[mcp_servers.changehop]"), text.indexOf("# changehop:end"));
  const value = (key: string) => JSON.parse(block.match(new RegExp(`^${key} = (.+)$`, "m"))![1]!);
  const env = block.match(/^env = \{ (.+) \}$/m)![1]!;
  return {
    command: value("command") as string,
    args: value("args") as string[],
    env: Object.fromEntries([...env.matchAll(/(\w+) = ("(?:[^"\\]|\\.)*")/g)].map((m) => [m[1]!, JSON.parse(m[2]!)])) as Record<string, string>,
  };
}

async function changehop(repo: string, args: string[]) {
  let out = "";
  const io: Io = { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "y" };
  const code = await main(args, io);
  return { code, out };
}

describe("Codex adapter", () => {
  it("is opt-in and untested: a plain init leaves it out, the help and the init output say so", async () => {
    const repo = makeRepo();
    await changehop(repo, ["init", "--yes"]);
    expect(existsSync(join(repo, ".codex"))).toBe(false);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    expect((await changehop(repo, ["help"])).out).toContain("codex (untested) only when listed");

    const r = await changehop(repo, ["init", "--agents", "codex"]);
    expect(r.out).toContain("Codex: untested. changehop has not been tried with a real Codex; tell me what fails.");
    expect(r.out).toContain("/hooks");
    // Once listed, a plain init refreshes it.
    writeFileSync(join(repo, ".codex/config.toml"), "");
    await changehop(repo, ["init"]);
    expect(read(repo, ".codex/config.toml")).toContain("[mcp_servers.changehop]");
  });

  it("writes the MCP server into .codex/config.toml between markers, keeping the person's settings", async () => {
    const repo = makeRepo();
    writeFile(join(repo, ".codex/config.toml"), 'model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-server"\n');
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    const text = read(repo, ".codex/config.toml");
    expect(text.startsWith('model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-server"\n')).toBe(true);
    expect(text).toMatch(/# changehop:start[^\n]*\n\[mcp_servers\.changehop\]\n/);
    expect(bridgeTable(repo)).toEqual({ command: process.execPath, args: [BIN, "mcp"], env: { CHANGEHOP_AGENT: "codex", CHANGEHOP_WORKTREE: repo } });
    // Running again changes nothing.
    const again = init({ cwd: repo, env: {}, launch, adapters: codex() });
    expect(again.files.find((f) => f.path.endsWith("config.toml"))!.action).toBe("unchanged");
    expect(read(repo, ".codex/config.toml")).toBe(text);
  });

  it("quotes paths with spaces, quotes and backslashes so TOML reads them back", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch: { command: '/opt/my "node"/bin\\node', args: ["/opt/my tools/changehop.js", "mcp"] }, adapters: codex() });
    expect(bridgeTable(repo).command).toBe('/opt/my "node"/bin\\node');
    expect(bridgeTable(repo).args).toEqual(["/opt/my tools/changehop.js", "mcp"]);
  });

  it("refuses to replace a changehop server it did not write", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".codex/config.toml"), '[mcp_servers.changehop]\ncommand = "something-else"\n');
    expect(() => init({ cwd: repo, env: {}, launch, adapters: codex() })).toThrow(/already has an MCP server named "changehop"/);
  });

  it("puts changehop's rules in AGENTS.md and keeps the rest", () => {
    const repo = makeRepo();
    writeFile(join(repo, "AGENTS.md"), "# Team notes\n\nUse tabs.\n");
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    const text = read(repo, "AGENTS.md");
    expect(text.startsWith("# Team notes\n\nUse tabs.\n")).toBe(true);
    expect(text).toContain("get_updates");
  });

  it("the server Codex starts from config.toml answers as Codex", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    const t = bridgeTable(repo);
    const client = new Client({ name: "codex", version: "0" });
    await client.connect(new StdioClientTransport({ command: t.command, args: t.args, env: { PATH: process.env.PATH ?? "", ...t.env }, stderr: "pipe" }));
    clients.push(client);
    const r = await client.callTool({ name: "ping", arguments: {} });
    expect((r.content as Array<{ text: string }>)[0]!.text).toMatch(/Codex/);
  });

  it("its stop hook asks once to publish, and not while Codex is already continuing", () => {
    const repo = makeRepo();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "app");
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([]));\n');
    const stop = hooksOf(repo).Stop[0].hooks[0];
    expect(stop.timeout).toBe(30);
    expect(sh(stop.command, { session_id: "s1", hook_event_name: "Stop", stop_hook_active: true, cwd: repo }).stdout.trim()).toBe("");
    const out = JSON.parse(sh(stop.command, { session_id: "s1", hook_event_name: "Stop", stop_hook_active: false, cwd: repo }).stdout);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("publish_change");
  });

  it("delivers approved updates at SessionStart and UserPromptSubmit, once per session", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch, adapters: adaptersFor(["claude-code", "codex"]) });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const c = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users now have fullName instead of name.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.js"] },
    ).change;
    approveChange(db, c.seq);
    db.close();
    const hooks = hooksOf(repo);
    const start = JSON.parse(sh(hooks.SessionStart[0].hooks[0].command, { session_id: "s1", hook_event_name: "SessionStart", source: "startup", cwd: repo }).stdout);
    expect(start.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(start.hookSpecificOutput.additionalContext).toContain("c1");
    expect(sh(hooks.UserPromptSubmit[0].hooks[0].command, { session_id: "s1", hook_event_name: "UserPromptSubmit", prompt: "hi", cwd: repo }).stdout.trim()).toBe("");
    const next = JSON.parse(sh(hooks.UserPromptSubmit[0].hooks[0].command, { session_id: "s2", hook_event_name: "UserPromptSubmit", prompt: "hi", cwd: repo }).stdout);
    expect(next.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
  });

  it("with capture on, records the prompt and every file in an apply_patch edit", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    setCapture(db, true);
    db.close();
    init({ cwd: repo, env: {}, launch, adapters: codex() });
    const hooks = hooksOf(repo);
    const prompt = hooks.UserPromptSubmit.find((g: { hooks: Array<{ command: string }> }) => g.hooks[0]!.command.includes("hook prompt")).hooks[0].command;
    const said = JSON.parse(sh(prompt, { session_id: "s1", hook_event_name: "UserPromptSubmit", prompt: "Add a nickname field", cwd: repo }).stdout);
    expect(said.hookSpecificOutput.additionalContext).toContain("q1");
    const edit = hooks.PostToolUse.find((g: { matcher?: string }) => g.matcher === "apply_patch");
    const patch = "*** Begin Patch\n*** Update File: backend/store.js\n@@\n-a\n+b\n*** Add File: frontend/nick.js\n+x\n*** Update File: old.js\n*** Move to: new.js\n*** End Patch\n";
    sh(edit.hooks[0].command, { session_id: "s1", hook_event_name: "PostToolUse", tool_name: "apply_patch", tool_input: { command: patch }, cwd: join(repo, "backend") });
    const check = openDatabase(join(repo, ".changehop", "changehop.db"));
    const rows = check.prepare("SELECT path FROM file_edits ORDER BY path").all() as Array<{ path: string }>;
    check.close();
    // Patch paths are relative to the cwd Codex reports.
    expect(rows.map((r) => r.path)).toEqual(["backend/backend/store.js", "backend/frontend/nick.js", "backend/new.js", "backend/old.js"]);
  });

  it("reads skills from .agents/skills and does not claim to know its shell", () => {
    const [a] = codex();
    expect(a!.skills).toEqual({ install: ".agents/skills", reads: [".agents/skills"] });
    expect(a!.isAgentShell).toBeUndefined();
    expect(inAgentShell({ CODEX_HOME: "/x" })).toBe(false);
  });
});
