import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listAgents } from "../src/core/agents.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { formatInit } from "../src/cli/main.js";
import { addWorktree, git, makeRepo, tempDir, writeFile } from "./helpers.js";

const launch = { command: "/usr/local/bin/node", args: ["/opt/changehop/bin/changehop.js", "mcp"] };

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("changehop init", () => {
  it("creates the database, registers every agent and ignores .changehop/", () => {
    const repo = makeRepo();
    const result = init({ cwd: repo, env: {}, launch });

    expect(result.databaseCreated).toBe(true);
    expect(existsSync(join(repo, ".changehop", "changehop.db"))).toBe(true);
    const db = openDatabase(result.dbPath);
    expect(listAgents(db).map((a) => a.id)).toEqual(["claude-code", "cursor", "antigravity"]);
    db.close();

    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toContain(".changehop/");
    // The database never shows up as an untracked file.
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).not.toContain(".changehop");
  });

  it("writes an MCP config for each agent with its own CHANGEHOP_AGENT", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });

    const claude = readJson(join(repo, ".mcp.json")).mcpServers.changehop;
    expect(claude).toEqual({ type: "stdio", ...launch, env: { CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: repo } });

    const cursor = readJson(join(repo, ".cursor", "mcp.json")).mcpServers.changehop;
    expect(cursor).toEqual({ type: "stdio", ...launch, env: { CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: repo } });
  });

  it("keeps other MCP servers and settings already in the configs", () => {
    const repo = makeRepo();
    writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({ mcpServers: { other: { command: "x" } }, extra: true }),
    );
    init({ cwd: repo, env: {}, launch });
    const config = readJson(join(repo, ".mcp.json"));
    expect(config.extra).toBe(true);
    expect(Object.keys(config.mcpServers).sort()).toEqual(["changehop", "other"]);
  });

  it("never overwrites an existing \"changehop\" server that changehop did not write", () => {
    const repo = makeRepo();
    const theirs = { mcpServers: { changehop: { command: "some-other-tool", args: ["serve"] } } };
    writeFile(join(repo, ".cursor", "mcp.json"), JSON.stringify(theirs));
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/will not overwrite[\s\S]*Rename or remove/);
    expect(readJson(join(repo, ".cursor", "mcp.json"))).toEqual(theirs);
  });

  it("refreshes its own entry when changehop or Node moved", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch: { command: "/old/node", args: ["/old/changehop/bin/changehop.js", "mcp"] } });
    const again = init({ cwd: repo, env: {}, launch });
    const configs = again.files.filter((f) => f.path.endsWith("mcp.json"));
    expect(configs.map((f) => f.action)).toEqual(["updated", "updated"]);
    expect(readJson(join(repo, ".mcp.json")).mcpServers.changehop.command).toBe(launch.command);
  });

  it("is safe to run twice and keeps existing data", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    db.exec("UPDATE agents SET last_seen_at = 'kept' WHERE id = 'cursor'");
    db.close();

    const again = init({ cwd: repo, env: {}, launch });
    expect(again.databaseCreated).toBe(false);
    expect(again.gitignore.action).toBe("unchanged");
    expect(again.files.every((f) => f.action === "unchanged")).toBe(true);
    const db2 = openDatabase(again.dbPath);
    expect(listAgents(db2).find((a) => a.id === "cursor")!.lastSeenAt).toBe("kept");
    db2.close();
    expect(readFileSync(join(repo, ".gitignore"), "utf8").match(/\.changehop\//g)).toHaveLength(1);
  });

  it("appends to an existing .gitignore without a trailing newline", () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".gitignore"), "node_modules/");
    init({ cwd: repo, env: {}, launch });
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toMatch(/^node_modules\/\n[\s\S]*\.changehop\/\n$/);
  });

  it("stops with a next step when a config is not valid JSON, without touching it", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".cursor", "mcp.json"), "{ not json");
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/not valid JSON[\s\S]*changehop init/);
    expect(readFileSync(join(repo, ".cursor", "mcp.json"), "utf8")).toBe("{ not json");
  });

  it("in a linked worktree, writes configs there but uses the main database", () => {
    const repo = makeRepo();
    const wt = addWorktree(repo, "frontend");
    const result = init({ cwd: wt, env: {}, launch });

    expect(result.root).toBe(repo);
    expect(result.dbPath).toBe(join(repo, ".changehop", "changehop.db"));
    expect(existsSync(join(wt, ".changehop"))).toBe(false);
    expect(readJson(join(wt, ".cursor", "mcp.json")).mcpServers.changehop.env.CHANGEHOP_WORKTREE).toBe(wt);
    expect(formatInit(result)).toContain("linked worktree");
  });

  it("explains what to do outside a git repo", () => {
    expect(() => init({ cwd: tempDir(), env: {}, launch })).toThrow(/git init/);
  });

  it("prints next steps for both agents", () => {
    const text = formatInit(init({ cwd: makeRepo(), env: {}, launch }));
    expect(text).toContain("Claude Code:");
    expect(text).toContain("Grok Build:");
    expect(text).toContain("ping");
  });
});
