// Phase 7: changehop was called bridge. A project bridge set up keeps working: its
// data stays in .bridge/, its old agent configs still start the server, and
// `changehop init` replaces what bridge wrote without leaving duplicates.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { ADAPTERS } from "../src/adapters/index.js";
import { main, type Io } from "../src/cli/main.js";
import { keyFile } from "../src/core/approval.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { withLegacyEnv } from "../src/core/location.js";
import { makeRepo, tempDir } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };

const CONFIGS = [".mcp.json", ".cursor/mcp.json", ".agents/mcp_config.json", "CLAUDE.md", ".claude/settings.local.json", ".cursor/hooks.json", ".agents/hooks.json", ".gitignore", ".cursor/rules/changehop.mdc", ".agents/rules/changehop.md"];

/** A repository as `bridge init` left it: data in .bridge/bridge.db, configs naming bridge. */
function oldProject() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { summary: "Users get fullName.", reason: "x", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ fullName: string }", breaking: true }], files: ["README.md"] });
  db.close();
  for (const f of CONFIGS) {
    const path = join(repo, f);
    if (!existsSync(path)) continue;
    const old = readFileSync(path, "utf8")
      .replaceAll("bin/changehop.js", "bin/bridge.js")
      .replaceAll('"changehop"', '"bridge"')
      .replaceAll(`"changehop-`, `"bridge-`)
      .replaceAll("CHANGEHOP_", "BRIDGE_")
      .replaceAll("changehop:", "bridge:")
      .replaceAll("`changehop init`", "`bridge init`")
      .replaceAll("# changehop", "# bridge")
      .replaceAll(".changehop/", ".bridge/");
    // bridge had no guard hook: an old project has none to replace.
    const without = f === ".agents/hooks.json" ? JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(old)).filter(([name]) => name !== "bridge-guard")), null, 2) : old;
    writeFileSync(path.replace(/changehop(\.mdc?)$/, "bridge$1"), without);
    if (/changehop\.mdc?$/.test(f)) spawnSync("rm", [path]);
  }
  renameSync(join(repo, ".changehop"), join(repo, ".bridge"));
  renameSync(join(repo, ".bridge", "changehop.db"), join(repo, ".bridge", "bridge.db"));
  return repo;
}

const clients: Client[] = [];
afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
});

async function cli(cwd: string, args: string[]) {
  let out = "";
  const io: Io = { cwd, env: { CHANGEHOP_NOTIFY_COMMAND: "true" }, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "n" };
  return { code: await main(args, io), out };
}

describe("a project set up by bridge, changehop's old name", () => {
  it("keeps its data in .bridge/, and bridge's old configs still start the server", async () => {
    const repo = oldProject();
    expect(readFileSync(join(repo, ".mcp.json"), "utf8")).toContain("bin/bridge.js");

    const log = await cli(repo, ["log"]);
    expect(log.code, log.out).toBe(0);
    expect(log.out).toContain("Users get fullName.");
    expect(existsSync(join(repo, ".changehop"))).toBe(false);

    // Grok Build starts the server exactly as bridge's config says: bin/bridge.js, BRIDGE_AGENT.
    const entry = JSON.parse(readFileSync(join(repo, ".cursor", "mcp.json"), "utf8")).mcpServers.bridge;
    expect(entry.env.BRIDGE_AGENT).toBe("cursor");
    const client = new Client({ name: "cursor", version: "0" });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...entry.env }, stderr: "pipe" }));
    clients.push(client);
    const ping = ((await client.callTool({ name: "ping", arguments: {} })).content as Array<{ text: string }>)[0]!.text;
    expect(ping).toContain("You are: cursor (Grok Build)");
    expect(ping).toContain(join(".bridge", "bridge.db"));

    // An old hook command still runs.
    const hook = JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8")).hooks.SessionStart[0].hooks[0].command as string;
    expect(hook).toContain("bridge.js");
    const ran = spawnSync("sh", ["-c", hook], { input: "{}", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } });
    expect(ran.status, ran.stderr).toBe(0);
  });

  it("changehop init replaces what bridge wrote, with no duplicates, and leaves the data where it is", async () => {
    const repo = oldProject();
    const r = await cli(repo, ["init"]);
    expect(r.code, r.out).toBe(0);
    for (const f of [".mcp.json", ".cursor/mcp.json", ".agents/mcp_config.json"]) {
      const servers = JSON.parse(readFileSync(join(repo, f), "utf8")).mcpServers;
      expect(Object.keys(servers), f).toEqual(["changehop"]);
      expect(servers.changehop.args[0]).toMatch(/bin\/changehop\.js$/);
    }
    const claude = readFileSync(join(repo, "CLAUDE.md"), "utf8");
    expect(claude.match(/changehop:start/g)).toHaveLength(1);
    expect(claude).not.toContain("bridge:start");
    expect(existsSync(join(repo, ".cursor", "rules", "bridge.mdc"))).toBe(false);
    expect(existsSync(join(repo, ".cursor", "rules", "changehop.mdc"))).toBe(true);
    expect(existsSync(join(repo, ".agents", "rules", "bridge.md"))).toBe(false);
    for (const f of [".claude/settings.local.json", ".cursor/hooks.json", ".agents/hooks.json"]) {
      const text = readFileSync(join(repo, f), "utf8");
      expect(text, f).not.toContain("bridge.js");
      expect(text, f).not.toContain("BRIDGE_");
    }
    const settings = JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"));
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);

    // The data stayed in .bridge/ and still has the change; nothing new was made.
    expect(existsSync(join(repo, ".changehop"))).toBe(false);
    expect((await cli(repo, ["log"])).out).toContain("Users get fullName.");
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).not.toContain(".changehop");
    // A second init changes nothing.
    expect((await cli(repo, ["init"])).out).not.toMatch(/updated|created/);
  });

  it("Codex: bridge's TOML block and AGENTS.md section become changehop's, once", () => {
    const repo = makeRepo();
    mkdirSync(join(repo, ".codex"));
    writeFileSync(join(repo, ".codex", "config.toml"), 'model = "x"\n\n# bridge:start (managed by `bridge init`; edits inside are replaced)\n[mcp_servers.bridge]\ncommand = "node"\nargs = ["/old/bin/bridge.js", "mcp"]\nenv = { BRIDGE_AGENT = "codex" }\n# bridge:end\n');
    writeFileSync(join(repo, "AGENTS.md"), "# Mine\n\n<!-- bridge:start (managed by `bridge init`; edits inside are replaced) -->\nold rules\n<!-- bridge:end -->\n");
    init({ cwd: repo, env: {}, launch, adapters: ADAPTERS.filter((a) => a.id === "codex") });
    const toml = readFileSync(join(repo, ".codex", "config.toml"), "utf8");
    expect(toml).toContain('model = "x"');
    expect(toml).toContain("[mcp_servers.changehop]");
    expect(toml).not.toContain("mcp_servers.bridge");
    expect(toml).not.toContain("bridge:start");
    const agents = readFileSync(join(repo, "AGENTS.md"), "utf8");
    expect(agents).toContain("# Mine");
    expect(agents).not.toContain("old rules");
    expect(agents.match(/changehop:start/g)).toHaveLength(1);
  });

  it("reads BRIDGE_ variables when the CHANGEHOP_ ones are not set, and finds bridge's approval keys", () => {
    expect(withLegacyEnv({ BRIDGE_AGENT: "cursor", BRIDGE_ROOT: "/a", CHANGEHOP_ROOT: "/b" })).toMatchObject({ CHANGEHOP_AGENT: "cursor", CHANGEHOP_ROOT: "/b" });
    const home = tempDir("changehop-home-");
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(keyFile({})).toBe(join(home, ".config", "changehop", "approval-keys.json"));
      mkdirSync(join(home, ".config", "bridge"), { recursive: true });
      writeFileSync(join(home, ".config", "bridge", "approval-keys.json"), "{}");
      expect(keyFile({})).toBe(join(home, ".config", "bridge", "approval-keys.json"));
    } finally {
      process.env.HOME = saved;
    }
  });
});
