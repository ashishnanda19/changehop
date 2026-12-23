// Phase 7: changehop comes out as cleanly as it went in. `changehop remove` takes its
// setup out of one folder, `changehop uninstall` out of every folder it set up;
// both keep everything that is not changehop's, and ask before deleting data.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { listProjects } from "../src/core/install.js";
import { init } from "../src/core/init.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };

const fakeHome = mkdtempSync(join(tmpdir(), "changehop-home-"));

async function cli(cwd: string, args: string[], answers: string[], env: Record<string, string> = {}) {
  let out = "";
  const queue = [...answers];
  // A throwaway home: uninstall looks in ~/.config and ~/.bridge, and must never see the developer's.
  const io: Io = { cwd, env: { HOME: fakeHome, PATH: process.env.PATH ?? "", CHANGEHOP_NOTIFY_COMMAND: "true", CHANGEHOP_STATE_DIR: process.env.CHANGEHOP_STATE_DIR!, CHANGEHOP_KEYS_DIR: process.env.CHANGEHOP_KEYS_DIR!, ...env }, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async (q) => ((out += q), queue.shift() ?? "n") };
  return { code: await main(args, io), out };
}

/** Set up for every agent, with capture and delivery hooks on. */
async function setUp(repo: string) {
  init({ cwd: repo, env: {}, launch, adapters: undefined });
  await cli(repo, ["init", "--agents", "claude-code,cursor,antigravity,codex"], []);
}

describe("changehop remove", () => {
  it("leaves a repository exactly as it was before init", async () => {
    const repo = makeRepo();
    await setUp(repo);
    expect(git(repo, "status", "--porcelain")).not.toBe("");
    expect(listProjects().some((p) => p.worktree === repo)).toBe(true);

    const r = await cli(repo, ["remove"], ["y"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Took changehop's setup out of");
    expect(r.out).toContain("Delete it? This cannot be undone.");
    expect(git(repo, "status", "--porcelain", "--ignored")).toBe("");
    expect(listProjects().some((p) => p.worktree === repo)).toBe(false);
    expect((await cli(repo, ["remove"], ["y"])).out).toContain("nothing to take out");
  });

  it("keeps everything that is not changehop's, and the data unless you say yes", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "mine", args: [] } } }, null, 2) + "\n");
    writeFileSync(join(repo, "CLAUDE.md"), "# Mine\n\nKeep this.\n");
    mkdirSync(join(repo, ".claude"));
    writeFileSync(join(repo, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }, null, 2) + "\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "mine");
    await setUp(repo);
    await cli(repo, ["capture", "on"], ["y"]);

    const r = await cli(repo, ["remove"], ["n"]);
    expect(r.out).toContain("Kept it.");
    expect(JSON.parse(readFileSync(join(repo, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { mine: { command: "mine", args: [] } } });
    expect(readFileSync(join(repo, "CLAUDE.md"), "utf8")).toBe("# Mine\n\nKeep this.\n");
    expect(JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"))).toEqual({ permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } });
    expect(existsSync(join(repo, ".cursor"))).toBe(false);
    expect(existsSync(join(repo, ".agents"))).toBe(false);
    expect(existsSync(join(repo, ".codex"))).toBe(false);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    // The data stayed, still ignored by git.
    expect(existsSync(join(repo, ".changehop", "changehop.db"))).toBe(true);
    // Only the .gitignore line for the data it kept.
    expect(git(repo, "status", "--porcelain")).toBe("?? .gitignore");
  });
});

describe("changehop uninstall", () => {
  it("takes changehop out of every folder it set up, asking about data and keys", async () => {
    const one = makeRepo();
    const two = makeRepo();
    await setUp(one);
    await setUp(two);
    const keys = tempDir("changehop-keys-");
    writeFileSync(join(keys, "approval-keys.json"), "{}");
    const elsewhere = tempDir("changehop-elsewhere-");

    const r = await cli(elsewhere, ["uninstall"], ["y", "y", "y"], { CHANGEHOP_KEYS_DIR: keys });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`       ${one}`);
    expect(r.out).toContain(`       ${two}`);
    expect(r.out).toContain("Leave changehop itself: it runs from");
    expect(r.out).toContain("Delete it? This cannot be undone.");
    for (const repo of [one, two]) expect(git(repo, "status", "--porcelain", "--ignored"), repo).toBe("");
    expect(existsSync(keys)).toBe(false);
    expect(listProjects()).toEqual([]);
  });

  it("changes nothing when you say no", async () => {
    const repo = makeRepo();
    await setUp(repo);
    const r = await cli(repo, ["uninstall"], ["n"]);
    expect(r.out).toContain("Nothing was changed.");
    expect(existsSync(join(repo, ".mcp.json"))).toBe(true);
    expect((await cli(repo, ["uninstall"], [], { CHANGEHOP_AGENT: "cursor" })).out).toContain("Only a person can uninstall changehop");
  });
});
