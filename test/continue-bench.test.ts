// Phase 9, item 8: the "continue" benchmark. Its hidden check, and the whole
// harness with a stand-in `claude` (the real CLI is never called in tests).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const BENCH = join(REPO, "eval/continue");

async function demoCopy() {
  const dir = tempDir("changehop-bench-test-");
  cpSync(join(REPO, "demo"), dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
  execFileSync("ln", ["-s", join(REPO, "node_modules"), join(dir, "node_modules")]);
  return dir;
}

describe("the benchmark's hidden check", () => {
  it("fails on the half-done task and passes on a correct finish", async () => {
    const { applyHalfDone, applySolution } = await import(join(BENCH, "task.mjs"));
    const { check } = await import(join(BENCH, "check.mjs"));
    const dir = await demoCopy();
    applyHalfDone(dir);
    const half = await check(dir);
    expect(half.ok).toBe(false);
    expect(half.failures).toContain("the frontend never calls /api/orders/:id/cancel");
    applySolution(dir);
    expect(await check(dir)).toEqual({ ok: true, failures: [] });
  });

  it("fails when the approach that lost order history is used", async () => {
    const { applyHalfDone, applySolution } = await import(join(BENCH, "task.mjs"));
    const { check } = await import(join(BENCH, "check.mjs"));
    const dir = await demoCopy();
    applyHalfDone(dir);
    applySolution(dir);
    const path = join(dir, "backend/app.js");
    writeFileSync(path, readFileSync(path, "utf8").replace('  app.use("/api",', '  app.delete("/api/orders/:id", (_req, res) => res.status(204).end());\n  app.use("/api",'));
    expect((await check(dir)).failures).toContain("a DELETE route for orders was added, the approach that lost order history");
  });
});

/** Acts on what it gets: the brief from the arm's real SessionStart hook, a HANDOFF.md, or the person's explanation. */
const STANDIN = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync, appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "auth") { process.stdout.write(JSON.stringify({ authMethod: "api_key" })); process.exit(0); }
const prompt = args[args.indexOf("-p") + 1];
const cwd = process.cwd();
let brief = "";
const settings = cwd + "/.claude/settings.local.json";
if (existsSync(settings)) {
  const group = JSON.parse(readFileSync(settings, "utf8")).hooks.SessionStart[0];
  const r = spawnSync("sh", ["-c", group.hooks[0].command], { input: JSON.stringify({ session_id: "second", hook_event_name: "SessionStart", source: "startup" }), encoding: "utf8" });
  brief = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";
}
const knows = prompt !== "continue" || existsSync(cwd + "/HANDOFF.md") || brief.includes("Add a Cancel button");
appendFileSync(process.env.STANDIN_LOG, JSON.stringify({ cwd, prompt: prompt.slice(0, 20), brief: brief.includes("cut off before it finished (rate_limit)"), knows, args }) + "\\n");
(async () => {
  if (knows) (await import(process.env.STANDIN_TASK)).applySolution(cwd);
  process.stdout.write(JSON.stringify({ result: knows ? "Done." : "What should I continue?", session_id: "sess-" + Math.random(), total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 10 }, is_error: false }));
})();
`;

describe("the benchmark, with a stand-in claude", () => {
  it("runs the three arms, explains again where needed, and writes the results", () => {
    const dir = tempDir("changehop-bench-run-");
    const fake = join(dir, "claude");
    writeFileSync(fake, STANDIN);
    chmodSync(fake, 0o755);
    const log = join(dir, "log.jsonl");
    writeFileSync(log, "");
    const r = spawnSync(process.execPath, [join(BENCH, "bench.mjs"), "--runs", "1", "--yes"], {
      encoding: "utf8",
      env: { ...process.env, CHANGEHOP_BENCH_CLAUDE: fake, CHANGEHOP_BENCH_OUT: dir, STANDIN_LOG: log, STANDIN_TASK: join(BENCH, "task.mjs") },
      timeout: 120_000,
    });
    // Node warns that node:sqlite is experimental; nothing else may be on stderr.
    expect(r.stderr.split("\n").filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l))).toEqual([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('run 1 repo: correct after explaining once');
    expect(r.stdout).toContain('run 1 handoff: correct after "continue"');
    expect(r.stdout).toContain('run 1 changehop: correct after "continue"');
    const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    // The changehop arm's brief came from its real hook, and said the first session was cut off.
    expect(calls.find((c) => c.cwd.includes("-changehop-"))).toMatchObject({ brief: true, knows: true });
    // Every arm runs with only the project's settings, and the repo arm was resumed with the explanation.
    for (const c of calls) expect(c.args).toEqual(expect.arrayContaining(["--setting-sources", "project,local", "--strict-mcp-config"]));
    expect(calls.filter((c) => c.cwd.includes("-repo-")).map((c) => c.prompt)).toEqual(["continue", "You stopped halfway."]);
    const json = JSON.parse(readFileSync(join(dir, `${new Date().toISOString().slice(0, 10)}.json`), "utf8"));
    expect(json.map((x: { arm: string; explained: unknown }) => [x.arm, x.explained])).toEqual([["repo", 1], ["handoff", 0], ["changehop", 0]]);
  }, 180_000);

  it("refuses a subscription login, like changehop run", () => {
    const dir = tempDir("changehop-bench-auth-");
    const fake = join(dir, "claude");
    writeFileSync(fake, `#!/bin/sh\necho '{"authMethod":"claude.ai"}'\n`);
    chmodSync(fake, 0o755);
    const r = spawnSync(process.execPath, [join(BENCH, "bench.mjs"), "--runs", "1", "--yes"], { encoding: "utf8", env: { ...process.env, CHANGEHOP_BENCH_CLAUDE: fake, CHANGEHOP_BENCH_OUT: dir } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('signed in with "claude.ai"');
  });
});
