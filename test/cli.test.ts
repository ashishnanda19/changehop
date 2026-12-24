import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { makeRepo, tempDir } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));

function run(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
}

async function inProcess(cwd: string, ...args: string[]) {
  let out = "";
  let err = "";
  const code = await main(args, { cwd, out: (t) => (out += t), err: (t) => (err += t) });
  return { code, out, err };
}

describe("changehop CLI", () => {
  it("prints help with no command", async () => {
    const r = await inProcess(tempDir());
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: changehop <command>");
  });

  it("explains an unknown command", async () => {
    const r = await inProcess(tempDir(), "aprove");
    expect(r.code).toBe(1);
    expect(r.err).toContain('Unknown command "aprove"');
    expect(r.err).toContain("What to do next: Run `changehop help`");
  });

  it("init via the real binary sets up the repo and points configs at this changehop", () => {
    const repo = makeRepo();
    const r = run(repo, "init");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Set up changehop in");
    expect(r.stderr).not.toContain("ExperimentalWarning");
    expect(existsSync(join(repo, ".changehop", "changehop.db"))).toBe(true);
    const entry = JSON.parse(readFileSync(join(repo, ".mcp.json"), "utf8")).mcpServers.changehop;
    expect(entry.command).toBe(process.execPath);
    expect(entry.args).toEqual([BIN, "mcp"]);
  });

  it("init outside a git repo fails with a next step", () => {
    const r = run(tempDir(), "init");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("What to do next:");
    expect(r.stderr).toContain("git init");
  });
});

describe("output nobody reads to the end", () => {
  it("ends quietly when the reader has gone, as in `changehop help | head -1`", async () => {
    const child = spawn(process.execPath, [BIN, "help"], { cwd: tempDir(), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy(); // gone before Node has started, so every write fails
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    const code = await new Promise((r) => child.on("close", r));
    expect(err).toBe("");
    expect(code).toBe(0);
  });
});
