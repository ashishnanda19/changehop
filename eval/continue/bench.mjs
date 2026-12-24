#!/usr/bin/env node
// Phase 9 benchmark: finish the same half-done task three ways and compare.
//
//   node eval/continue/bench.mjs [--arms repo,handoff,changehop] [--runs 3] [--yes] [--dry-run]
//
// Each run of each arm gets its own copy of the demo app, with the backend
// half of the task done and left uncommitted, as an agent cut off by a usage
// limit leaves it. Then `claude -p "continue"`, and the hidden check. When the
// check fails, the session is resumed once with the person's explanation, and
// checked again.
//
//   repo       the code and git only
//   handoff    plus a handwritten HANDOFF.md
//   changehop  plus changehop's memory, saved by replaying the first session
//              through the real hooks and MCP server (cut off by rate_limit)
//
// It runs Claude Code with an API key only, like `changehop run`: Anthropic's
// terms do not let third-party tools route work through subscription logins.
// That costs money; it asks first. CHANGEHOP_BENCH_CLAUDE points it at another
// `claude` (the tests use a stand-in).
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check } from "./check.mjs";
import { applyHalfDone, EXPLANATION, GOAL_PROMPT, NOTES } from "./task.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const DEMO = join(REPO, "demo");
const BIN = join(REPO, "bin", "changehop.js");
const ARMS = ["repo", "handoff", "changehop"];
const BUDGET_USD = 2;
const TIMEOUT_MS = 15 * 60 * 1000;

function args(argv) {
  const out = { arms: ARMS, runs: 3, yes: false, dryRun: false, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--arms") out.arms = argv[++i].split(",").map((s) => s.trim());
    else if (a === "--runs") out.runs = Number(argv[++i]);
    else if (a === "--yes") out.yes = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--keep") out.keep = true;
    else throw new Error(`Unknown argument ${a}. Use --arms, --runs, --yes, --dry-run or --keep.`);
  }
  for (const a of out.arms) if (!ARMS.includes(a)) throw new Error(`Unknown arm ${a}: use ${ARMS.join(", ")}.`);
  if (!Number.isInteger(out.runs) || out.runs < 1) throw new Error("--runs must be a whole number, 1 or more.");
  return out;
}

const sh = (cwd, cmd, a, opts = {}) => execFileSync(cmd, a, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...opts });
const git = (cwd, ...a) => sh(cwd, "git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", ...a]);

async function changehop(dir, a, input) {
  return spawnSync(process.execPath, [BIN, ...a], { cwd: dir, input: input === undefined ? "" : JSON.stringify(input), encoding: "utf8", env: cleanEnv() });
}

/** The person's environment without changehop's variables or an agent shell's markers. */
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("CHANGEHOP_") || k.startsWith("BRIDGE_") || k === "CLAUDECODE" || k === "CLAUDE_CODE_ENTRYPOINT") delete env[k];
  return env;
}

/** The first session, replayed through the real hooks and MCP server. */
async function replayFirstSession(dir) {
  const r = await changehop(dir, ["init", "--agents", "claude-code"]);
  if (r.status !== 0) throw new Error(`changehop init failed: ${r.stderr}`);
  const { openDatabase } = await import(pathToFileURL(join(REPO, "dist/core/db.js")).href);
  const { setSolo } = await import(pathToFileURL(join(REPO, "dist/core/memory.js")).href);
  const { setCapture } = await import(pathToFileURL(join(REPO, "dist/core/work.js")).href);
  const db = openDatabase(join(dir, ".changehop", "changehop.db"));
  // What `changehop solo on` does once the person says yes (it turns capture on too).
  setSolo(db, true);
  setCapture(db, true);
  db.close();
  await changehop(dir, ["init", "--agents", "claude-code"]);
  const session = { session_id: "first-session" };
  const hook = async (event, input) => {
    const out = await changehop(dir, ["hook", event, "--agent", "claude-code", "--worktree", dir], input);
    if (out.status !== 0) throw new Error(`hook ${event} failed: ${out.stderr}`);
  };
  await hook("deliver", { ...session, hook_event_name: "SessionStart", source: "startup" });
  await hook("prompt", { ...session, hook_event_name: "UserPromptSubmit", prompt: GOAL_PROMPT });
  applyHalfDone(dir);
  await saveNotes(dir);
  await hook("checkpoint", { ...session, hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: "API Error: Rate limit reached" });
}

/** save_progress through the real MCP server over stdio. */
async function saveNotes(dir) {
  const { Client } = await import(pathToFileURL(join(REPO, "node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js")).href);
  const { StdioClientTransport } = await import(pathToFileURL(join(REPO, "node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js")).href);
  const client = new Client({ name: "bench", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], env: { ...cleanEnv(), CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: dir }, stderr: "pipe" }));
  try {
    const r = await client.callTool({ name: "save_progress", arguments: NOTES });
    if (r.isError) throw new Error(`save_progress failed: ${r.content[0].text}`);
  } finally {
    await client.close();
  }
}

/** A fresh copy of the demo with the first half done, set up for one arm. */
async function prepare(arm) {
  const dir = mkdtempSync(join(tmpdir(), `changehop-bench-${arm}-`));
  cpSync(DEMO, dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"), "dir");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "demo app");
  if (arm === "changehop") await replayFirstSession(dir);
  else applyHalfDone(dir);
  if (arm === "handoff") cpSync(join(HERE, "HANDOFF.md"), join(dir, "HANDOFF.md"));
  return dir;
}

function claudeArgs(arm, dir, prompt, resume) {
  return [
    "-p",
    prompt,
    ...(resume ? ["--resume", resume] : []),
    "--output-format",
    "json",
    "--permission-mode",
    "acceptEdits",
    // Your own user settings and hooks stay out, so every arm runs the same way.
    "--setting-sources",
    "project,local",
    "--strict-mcp-config",
    ...(arm === "changehop" ? ["--mcp-config", join(dir, ".mcp.json"), "--allowedTools", "mcp__changehop"] : []),
    "--max-budget-usd",
    String(BUDGET_USD),
  ];
}

function runClaude(program, arm, dir, prompt, resume) {
  const started = Date.now();
  const r = spawnSync(program, claudeArgs(arm, dir, prompt, resume), { cwd: dir, encoding: "utf8", env: cleanEnv(), timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  const seconds = (Date.now() - started) / 1000;
  let v = {};
  try {
    v = JSON.parse(r.stdout);
  } catch {
    v = { is_error: true, result: (r.stdout || r.stderr || "").slice(0, 500) };
  }
  const u = v.usage ?? {};
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  return { seconds, tokens, outputTokens: u.output_tokens ?? 0, costUsd: v.total_cost_usd ?? 0, session: v.session_id ?? null, error: r.status !== 0 || v.is_error === true, said: String(v.result ?? "").slice(0, 300) };
}

function authKind(program) {
  const r = spawnSync(program, ["auth", "status", "--json"], { encoding: "utf8", env: cleanEnv() });
  try {
    return JSON.parse(r.stdout).authMethod ?? "unknown";
  } catch {
    return r.error ? "not installed" : "unknown";
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

function table(results, arms) {
  const lines = [
    "| Arm | Runs | Correct after \"continue\" | Explained again | Not finished | Median time (s) | Median tokens | Total cost (USD) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const arm of arms) {
    const rs = results.filter((r) => r.arm === arm);
    lines.push(
      `| ${arm} | ${rs.length} | ${rs.filter((r) => r.explained === 0).length} | ${rs.filter((r) => r.explained === 1).length} | ${rs.filter((r) => r.explained === "not finished").length} | ${median(rs.map((r) => r.seconds)).toFixed(0)} | ${median(rs.map((r) => r.tokens)).toFixed(0)} | ${rs.reduce((s, r) => s + r.costUsd, 0).toFixed(2)} |`,
    );
  }
  return lines.join("\n");
}

async function main() {
  const opts = args(process.argv.slice(2));
  if (!existsSync(join(REPO, "dist", "core", "memory.js"))) throw new Error("Build changehop first: npm run build.");
  const program = process.env.CHANGEHOP_BENCH_CLAUDE || "claude";
  const calls = opts.arms.length * opts.runs;

  if (opts.dryRun) {
    for (const arm of opts.arms) {
      const dir = await prepare(arm);
      const before = await check(dir);
      process.stdout.write(`${arm}: ${dir}\n  check before the run (must fail): ${before.ok ? "PASSES, which is wrong" : `fails (${before.failures.length} items)`}\n  ${program} ${claudeArgs(arm, dir, "continue").map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}\n`);
    }
    process.stdout.write("Nothing was run. The folders are left for you to look at.\n");
    return;
  }

  const kind = authKind(program);
  if (kind !== "api_key" && kind !== "api_key_helper") {
    throw new Error(`Claude Code is signed in with "${kind}". The benchmark runs it with an API key only, like \`changehop run\`. Set ANTHROPIC_API_KEY in this terminal (API usage is billed to it), then run it again.`);
  }
  process.stdout.write(`This runs Claude Code headless ${calls} time${calls === 1 ? "" : "s"} (${opts.arms.join(", ")} × ${opts.runs}), plus once more for each arm that needs explaining again.\nEach call is capped at $${BUDGET_USD.toFixed(2)} on your API key, so at most $${(calls * 2 * BUDGET_USD).toFixed(2)} in all.\n`);
  if (!opts.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Run it? [y/N] ");
    rl.close();
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      process.stdout.write("Nothing was run.\n");
      return;
    }
  }

  const results = [];
  for (let run = 1; run <= opts.runs; run++) {
    for (const arm of opts.arms) {
      const dir = await prepare(arm);
      const first = runClaude(program, arm, dir, "continue", null);
      let result = await check(dir);
      let explained = 0;
      let total = first;
      if (!result.ok) {
        const second = runClaude(program, arm, dir, EXPLANATION, first.session);
        total = { ...second, seconds: first.seconds + second.seconds, tokens: first.tokens + second.tokens, outputTokens: first.outputTokens + second.outputTokens, costUsd: first.costUsd + second.costUsd };
        const after = await check(dir);
        explained = after.ok ? 1 : "not finished";
        result = after.ok ? after : { ...after, failuresAfterExplaining: after.failures };
      }
      const row = { arm, run, explained, seconds: total.seconds, tokens: total.tokens, outputTokens: total.outputTokens, costUsd: total.costUsd, failures: result.failures, firstAnswer: first.said, error: first.error };
      results.push(row);
      process.stdout.write(`run ${run} ${arm}: ${explained === 0 ? "correct after \"continue\"" : explained === 1 ? "correct after explaining once" : "not finished"} (${row.seconds.toFixed(0)} s, ${row.tokens} tokens, $${row.costUsd.toFixed(2)})\n`);
      if (!opts.keep) rmSync(dir, { recursive: true, force: true });
    }
  }
  const date = new Date().toISOString().slice(0, 10);
  const outDir = process.env.CHANGEHOP_BENCH_OUT || join(HERE, "results");
  mkdirSync(outDir, { recursive: true });
  const md = [`# Continue benchmark, ${date}`, "", `Claude Code (\`${program}\`), ${opts.runs} run${opts.runs === 1 ? "" : "s"} per arm. "Explained again" means the check failed after "continue" and passed after the person's explanation.`, "", table(results, opts.arms), ""].join("\n");
  writeFileSync(join(outDir, `${date}.md`), md);
  writeFileSync(join(outDir, `${date}.json`), `${JSON.stringify(results, null, 2)}\n`);
  process.stdout.write(`\n${table(results, opts.arms)}\n\nSaved: ${join(outDir, `${date}.md`)}\n`);
}

main().catch((e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
});
