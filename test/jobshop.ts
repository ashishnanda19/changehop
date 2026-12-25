// A project, stand-in agents and the commands of a job, for test/job.test.ts and test/longjob.test.ts.
// Antigravity is a stand-in program; Claude Code's part is played with the same hooks its open session runs.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { jobSteps } from "../src/core/jobs.js";
import { setCommand } from "../src/core/projectcmds.js";
import { bridgeBinPath } from "../src/core/self.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

export type Try = Record<string, string | null | number>;

/** FAKE_JOB: for each step the files of each try; "says", "ms" and "fail" are not files. */
const AGY = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "login") process.exit(0);
if (args[1] === "/usage") { console.log(fs.existsSync(process.env.FAKE_LOG + "/usage") ? fs.readFileSync(process.env.FAKE_LOG + "/usage", "utf8") : "{}"); process.exit(0); }
const step = process.cwd().match(/step(\\d+)/)[1];
const dir = process.env.FAKE_LOG;
const n = fs.readdirSync(dir).filter((f) => f.startsWith(step + "-") && f.endsWith("start")).length + 1;
const at = args.indexOf("--conversation");
fs.writeFileSync(path.join(dir, step + "-" + n + ".start"), JSON.stringify({ at: Date.now(), brief: args[args.indexOf("-p") + 1], conversation: at < 0 ? null : args[at + 1] }));
const tries = JSON.parse(process.env.FAKE_JOB)[step];
const now = tries[Math.min(n, tries.length) - 1];
setTimeout(() => {
  for (const [f, text] of Object.entries(now)) { if (["says", "ms", "fail"].includes(f)) continue; if (text === null) fs.rmSync(f); else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } }
  fs.writeFileSync(path.join(dir, step + "-" + n + ".end"), String(Date.now()));
  if (now.fail) { console.log(JSON.stringify({ conversation_id: "conv-" + step, status: "ERROR", error: now.fail })); process.exit(1); }
  console.log(JSON.stringify({ conversation_id: "conv-" + step, status: "SUCCESS", response: now.says || "Did step " + step + "." }));
}, now.ms || 0);
`;
const has = (file: string, body: string) => `if (existsSync(new URL("../${file}", import.meta.url))) ${body}\n`;
const TESTS = `import test from "node:test";\nimport assert from "node:assert";\nimport { existsSync } from "node:fs";\ntest("runs", () => assert.ok(true));\n${has("price.js", 'test("price", async () => assert.equal((await import("../price.js")).price(5), "5,00 EUR"));')}${has("day.js", 'test("day", async () => assert.equal((await import("../day.js")).day(1), "Mon"));')}`;
export const PRICE = 'export const price = (n) => n.toFixed(2).replace(".", ",") + " EUR";\n';
export const DAY = 'export const day = (n) => ["Sun", "Mon"][n];\n';

export function shop(files: Record<string, string> = {}) {
  const repo = makeRepo();
  for (const [f, t] of Object.entries({ "package.json": '{"type":"module","scripts":{"test":"node --test"}}\n', "README.md": "# Shop\n", "test/shop.test.js": TESTS, ...files })) writeFile(join(repo, f), t);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const { dbPath } = init({ cwd: repo, env: {} });
  const tools = tempDir();
  for (const d of ["bin", "home", "log"]) mkdirSync(join(tools, d));
  writeFileSync(join(tools, "bin", "agy"), AGY);
  writeFileSync(join(tools, "bin", "notify"), `#!/bin/sh\nprintf '%s | ' "$@" >> ${join(tools, "notices.txt")}\n`);
  for (const f of ["agy", "notify"]) chmodSync(join(tools, "bin", f), 0o755);
  const env: Record<string, string> = { PATH: `${join(tools, "bin")}:${process.env.PATH}`, HOME: join(tools, "home"), FAKE_LOG: join(tools, "log"), CHANGEHOP_NOTIFY_COMMAND: join(tools, "bin", "notify") };
  const db = openDatabase(dbPath);
  setCommand(db, { kind: "test", folder: "", command: "npm test --silent", timeoutSec: 60, afterAgent: true });
  const log = (step: number, n: number) => JSON.parse(readFileSync(join(tools, "log", `${step}-${n}.start`), "utf8")) as { at: number; brief: string; conversation: string | null };
  return {
    repo, db, env, log, usage: (text: string) => writeFileSync(join(tools, "log", "usage"), text), ended: (step: number, n: number) => Number(readFileSync(join(tools, "log", `${step}-${n}.end`), "utf8")), started: (step: number, n = 1) => existsSync(join(tools, "log", `${step}-${n}.start`)),
    notices: () => (existsSync(join(tools, "notices.txt")) ? readFileSync(join(tools, "notices.txt"), "utf8") : ""),
    steps: () => jobSteps(db, 1), on: (file: string) => { try { return git(repo, "show", `changehop/job1:${file}`); } catch { return null; } },
  };
}
export type Shop = ReturnType<typeof shop>;

export async function changehop(s: Shop, args: string[], answers: string[] = [], opts: { env?: Record<string, string>; input?: object } = {}) {
  let out = "";
  let err = "";
  const queue = [...answers];
  const code = await main(args, {
    cwd: s.repo, env: { ...s.env, ...opts.env }, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (err += t),
    readInput: async () => JSON.stringify(opts.input ?? {}), ask: async (q) => ((out += q), queue.shift() ?? ""),
  } as Io);
  return { code, out: out + err, err };
}

/** Say yes to a job with these steps. */
export async function plan(s: Shop, steps: string[], more: string[] = []) {
  const r = await changehop(s, ["job", "Show prices and days", ...steps.flatMap((x) => ["--step", x]), ...more], ["yes"]);
  expect(r.code, r.out).toBe(0);
  return r.out;
}
export const run = (s: Shop, tries: Record<number, Try[]>) => changehop(s, ["job-run", "1"], [], { env: { FAKE_JOB: JSON.stringify(tries) } });
export const page = async (s: Shop) => (await changehop(s, ["job"])).out;

/** Claude Code's open session in the job's folder. `turns`: the files it writes each time it is given something to do. */
export async function claude(s: Shop, turns: Array<Record<string, string> & { says?: string }>) {
  const folder = (s.db.prepare("SELECT worktree FROM job_folders").get() as { worktree: string }).worktree;
  const hook = (event: string, input: object) => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", folder], [], { input: { session_id: "one", ...input } });
  const got: string[] = [];
  const work = async (message: string) => {
    if (message && /changehop job 1, step/.test(message)) {
      got.push(message);
      const { says, ...files } = turns.shift() ?? {};
      for (const [f, t] of Object.entries(files)) writeFile(join(folder, f), t as string);
      await hook("stop", { hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: says ?? "Did it." });
    } else await hook("stop", { hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Ready." });
  };
  const first = await hook("deliver", { hook_event_name: "UserPromptSubmit", prompt: "Do your steps of the changehop job." });
  if (!/changehop job 1, step/.test(first.out)) expect(first.out).toMatch(/not ready yet/);
  await work(first.out);
  for (;;) {
    const woken = await hook("wait", { hook_event_name: "Stop" });
    if (woken.code !== 2) return got;
    await work(woken.err);
  }
}

/** The process of a job, as a real one that can be killed or stopped. */
export function jobProcess(s: Shop, tries: Record<number, Try[]>) {
  const p = spawn(process.execPath, [bridgeBinPath(), "job-run", "1"], { cwd: s.repo, env: { ...s.env, FAKE_JOB: JSON.stringify(tries) }, stdio: "ignore" });
  const gone = new Promise<void>((r) => p.on("exit", () => r()));
  return { pid: p.pid!, gone, kill: async (signal: NodeJS.Signals = "SIGKILL") => (p.kill(signal), await gone) };
}
