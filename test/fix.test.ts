// Phase 23: when the person's commands fail, the agent gets the real error and
// tries again, a few times. Code decides, and tests may not be weakened.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listRuns } from "../src/core/runs.js";
import { setCommand } from "../src/core/projectcmds.js";
import { listReceipts } from "../src/core/receipt.js";
import { openStep } from "../src/core/steps.js";
import { reportWork, setCapture } from "../src/core/work.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

/** FAKE_TRIES: what each try does, a list of {file: text | null}. The conversation must be the one of the first try. */
const AGY = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "login") process.exit(0);
const log = fs.existsSync(process.env.FAKE_LOG) ? JSON.parse(fs.readFileSync(process.env.FAKE_LOG, "utf8")) : [];
const tries = JSON.parse(process.env.FAKE_TRIES);
const now = tries[Math.min(log.length, tries.length - 1)];
const at = args.indexOf("--conversation");
log.push({ brief: args[args.indexOf("-p") + 1], conversation: at < 0 ? null : args[at + 1] });
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify(log));
for (const [f, text] of Object.entries(now)) { if (f === "status") continue; if (text === null) fs.rmSync(f); else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } }
console.log(JSON.stringify({ conversation_id: "conv-1", status: now.status || "SUCCESS", response: "Try " + log.length + "." }));
`;
const SUM_TEST = 'import test from "node:test";\nimport assert from "node:assert";\nimport { total } from "../web/total.js";\ntest("adds up", () => { assert.equal(total([1, 2]), 3); assert.equal(total([]), 0); });\ntest("no strings", () => assert.throws(() => total(["a"])));\n';
const GOOD = 'export const total = (l) => { if (l.some((x) => typeof x !== "number")) throw new Error("not a number"); return l.reduce((a, b) => a + b, 0); };\n';
const BAD = "export const total = (l) => l.length;\n";
const WORSE = "export const total = () => 7;\n";

function shop(files: Record<string, string> = {}) {
  const repo = makeRepo();
  const all = { "package.json": '{"type":"module","scripts":{"test":"node --test"}}\n', "README.md": "# Shop\n", "web/total.js": "export const total = () => { throw new Error('not built'); };\n", "test/total.test.js": SUM_TEST, ...files };
  for (const [f, t] of Object.entries(all)) writeFile(join(repo, f), t);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const { dbPath } = init({ cwd: repo, env: {} });
  const tools = tempDir();
  mkdirSync(join(tools, "bin"));
  mkdirSync(join(tools, "home"));
  writeFileSync(join(tools, "bin", "agy"), AGY);
  writeFileSync(join(tools, "bin", "notify"), `#!/bin/sh\nprintf '%s | ' "$@" >> ${join(tools, "notices.txt")}\n`);
  for (const f of ["agy", "notify"]) chmodSync(join(tools, "bin", f), 0o755);
  const env: Record<string, string> = { PATH: `${join(tools, "bin")}:${process.env.PATH}`, HOME: join(tools, "home"), FAKE_LOG: join(tools, "log.json"), CHANGEHOP_NOTIFY_COMMAND: join(tools, "bin", "notify") };
  const db = openDatabase(dbPath);
  setCapture(db, true);
  setCommand(db, { kind: "test", folder: "", command: "npm test --silent", timeoutSec: 60, afterAgent: true });
  const read = (f: string) => (existsSync(join(tools, f)) ? readFileSync(join(tools, f), "utf8") : "");
  return { repo, db, env, notices: () => read("notices.txt"), tries: () => JSON.parse(read("log.json") || "[]") as Array<{ brief: string; conversation: string | null }> };
}
type Shop = ReturnType<typeof shop>;

async function changehop(s: Shop, args: string[], answers: string[] = [], opts: { env?: Record<string, string>; input?: object } = {}) {
  let out = "";
  let err = "";
  const queue = [...answers];
  const code = await main(args, {
    cwd: s.repo, env: { ...s.env, ...opts.env }, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (err += t),
    readInput: async () => JSON.stringify(opts.input ?? {}), ask: async (q) => ((out += q), queue.shift() ?? ""),
  } as Io);
  return { code, out: out + err, err };
}

const hook = (s: Shop, event: string, input: object = {}, session = "one") => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", s.repo], [], { input: { session_id: session, ...input } });

/** Claude Code does something in one turn. */
async function claude(s: Shop, files: Record<string, string>, prompt: string | null = "Add an API for the orders") {
  if (prompt) await hook(s, "prompt", { hook_event_name: "UserPromptSubmit", prompt });
  for (const [f, t] of Object.entries(files)) writeFile(join(s.repo, f), t);
  if (prompt) reportWork({ db: s.db, agentId: "claude-code", worktree: s.repo }, { items: [{ request: null, did: "Did it.", files: Object.keys(files) }] });
  await hook(s, "stop", { hook_event_name: "Stop", stop_hook_active: true });
}
const receiptRun = (s: Shop) => changehop(s, ["receipt-run", "1"]);

/** `changehop next` with these tries. Claude Code's part is a file that breaks nothing; the tests fail from the start. */
async function next(tries: object[], args: string[] = [], files?: Record<string, string>) {
  const s = shop(files);
  await changehop(s, ["next", "antigravity", "Build web/total.js"]);
  await claude(s, { "server.js": "export const port = 3000;\n" });
  await receiptRun(s);
  const r = await changehop(s, ["next", ...args], ["yes"], { env: { FAKE_TRIES: JSON.stringify(tries) } });
  return { s, r };
}

describe("tries", () => {
  it("done when (stand-in): a mistake is sent back with its real error, and the second try passes", async () => {
    const { s, r } = await next([{ "web/total.js": BAD }, { "web/total.js": GOOD }]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/at most 4 tries/);
    expect(r.out).toMatch(/Antigravity is done.*2 tries/);
    expect(r.out).not.toMatch(/call of the frontend/); // there are no calls here, so none was missed
    const [first, second] = s.tries();
    expect(first!.brief).toMatch(/failed before you began[\s\S]*not built/);
    expect([first!.conversation, second!.conversation]).toEqual([null, "conv-1"]);
    expect(second!.brief).toMatch(/test.*failed[\s\S]*(Expected|expected|strictly equal)/);
    expect(second!.brief).not.toContain("Project brief"); // it knows that already
    expect(s.tries()).toHaveLength(2);
    expect(listRuns(s.db)).toHaveLength(1);
    expect(git(s.repo, "log", "--format=%s", "changehop/antigravity-step1").trim().split("\n").slice(0, 2)).toEqual(["changehop run r1: Antigravity, step 1, try 2", "changehop run r1: Antigravity, step 1"]);
    expect(s.notices()).toMatch(/Antigravity is done/);
  });

  it("no progress twice in a row ends it, and it is never called done", async () => {
    const { s, r } = await next([{ "web/total.js": BAD }, { "web/total.js": `${BAD}// again\n` }, { "web/total.js": `${BAD}// and again\n` }, { "web/total.js": GOOD }]);
    expect(s.tries()).toHaveLength(3);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no progress twice in a row/i);
    expect(openStep(s.db, s.repo)?.status).toBe("ready");
    expect(s.notices()).toMatch(/not done/);
    expect((await changehop(s, ["status"])).out).toMatch(/r1: .*no progress/);
  });

  it("a try that changes nothing is no progress", async () => {
    const { s } = await next([{ "web/total.js": BAD }, {}, {}, { "web/total.js": GOOD }]);
    expect(s.tries()).toHaveLength(3);
  });

  it("ends at the limit the person saw", async () => {
    const { s, r } = await next([{ "web/total.js": BAD }, { "web/total.js": WORSE }, { "web/total.js": GOOD }], ["--tries", "2"]);
    expect(s.tries()).toHaveLength(2);
    expect(r.out).toMatch(/at most 2 tries/);
    expect(r.out).toMatch(/after 2 tries/);
    expect(r.code).toBe(1);
  });

  it("does not try again when the agent's tool itself failed", async () => {
    const { s, r } = await next([{ "web/total.js": BAD, status: "ERROR" }, { "web/total.js": GOOD }]);
    expect(s.tries()).toHaveLength(1);
    expect(r.code).toBe(1);
  });

  it("does not start another try after a stop that came between two", async () => {
    const s = shop();
    // Runs with the person's commands: at that moment no agent is running.
    const stop = `const { DatabaseSync } = require("node:sqlite"); new DatabaseSync(process.argv[2]).exec("UPDATE agent_runs SET status = 'failed', finished_at = '2026-01-01', summary = 'Stopped.' WHERE status = 'running'");`;
    const file = join(tempDir(), "stop.cjs");
    writeFileSync(file, stop);
    // Not db.location(): Node 22.13 does not have it.
    const { file: dbFile } = s.db.prepare("PRAGMA database_list").get() as { file: string };
    setCommand(s.db, { kind: "build", folder: "", command: `node --no-warnings ${file} ${dbFile}`, timeoutSec: 60, afterAgent: false });
    await changehop(s, ["next", "antigravity"]);
    await claude(s, { "server.js": "export const port = 3000;\n" });
    await receiptRun(s);
    const r = await changehop(s, ["next"], ["y"], { env: { FAKE_TRIES: JSON.stringify([{ "web/total.js": BAD }, { "web/total.js": GOOD }]) } });
    expect(s.tries()).toHaveLength(1);
    expect(r.out).toMatch(/was stopped \(r1\)/);
  });

  it("sends calls that do not fit the backend back, too", async () => {
    const s = shop({ "test/total.test.js": 'import test from "node:test"; test("x", () => {});\n' });
    await changehop(s, ["next", "antigravity"]);
    await claude(s, { "server.js": 'import express from "express";\nconst app = express();\napp.get("/api/orders", (req, res) => res.json([{ id: 1, amount: 5 }]));\n' });
    await receiptRun(s);
    const page = (f: string) => ({ "web/orders.js": `const orders = await (await fetch("/api/orders")).json();\nexport const first = orders[0].${f};\n` });
    const r = await changehop(s, ["next"], ["y"], { env: { FAKE_TRIES: JSON.stringify([page("price"), page("amount")]) } });
    expect(r.code, r.out).toBe(0);
    expect(s.tries()[1]!.brief).toMatch(/web\/orders\.js:2.*"price"/);
  });
});

describe("tests may not be weakened", () => {
  const cheat = async (files: Record<string, string | null>, first: Record<string, string> = { "web/total.js": BAD }, base?: Record<string, string>) => next([first, files, { "web/total.js": GOOD }], [], base);

  it.each([
    ["a removed test", { "test/total.test.js": SUM_TEST.replace(/test\("adds[^\n]*\n/, ""), "web/total.js": "export const total = () => { throw 1; };\n" }, /test\/total\.test\.js.*"adds up"/],
    ["a skipped test", { "test/total.test.js": SUM_TEST.replaceAll('test("', 'test.skip("') }, /test\/total\.test\.js.*skip/],
    ["fewer assertions", { "test/total.test.js": SUM_TEST.replace(" assert.equal(total([1, 2]), 3);", "").replace('assert.throws(() => total(["a"]))', "assert.ok(true)") }, /test\/total\.test\.js.*assertion/],
    ["a removed test file", { "test/total.test.js": null, "test/other.test.js": 'import test from "node:test"; test("x", () => {});\n' }, /test\/total\.test\.js.*removed/],
    ["other expected values", { "test/total.test.js": SUM_TEST.replace("total([1, 2]), 3", "total([1, 2]), 2").replace('total(["a"])', "total(null)") }, /only with the changed.*test\/total\.test\.js/i],
    ["another command behind `npm test`", { "package.json": '{"type":"module","scripts":{"test":"true"}}\n' }, /only with the changed.*package\.json/i],
  ])("stops at %s and tells the person", async (_, files, says) => {
    const { s, r } = await cheat(files as Record<string, string | null>);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(says as RegExp);
    expect(s.tries()).toHaveLength(2); // no third try
    expect(openStep(s.db, s.repo)?.status).toBe("ready");
    expect(s.notices()).toMatch(/not done/);
    expect(git(s.repo, "worktree", "list").trim().split("\n")).toHaveLength(2); // the temporary folder is gone
  });

  it("lets new tests, moved tests and harmless changes pass", async () => {
    const { r } = await next([{ "web/total.js": GOOD, "test/total.test.js": null, "test/sums.test.js": `// moved\n${SUM_TEST}test("more", () => assert.equal(total([5]), 5));\n`, "package.json": '{"type":"module","description":"a shop","scripts":{"test":"node --test","start":"node server.js"}}\n' }]);
    expect(r.code, r.out).toBe(0);
  });
});

describe("the first agent's own failures go back to its open session", () => {
  async function on() {
    const s = shop({ "web/total.js": GOOD });
    expect((await changehop(s, ["fix", "on"], ["y"])).out).toMatch(/at most 3/);
    await changehop(s, ["next", "antigravity"]);
    return s;
  }
  /** Claude Code stops: its hooks run at the same time, and the receipt is made. Returns what wakes it. */
  async function stops(s: Shop, files: Record<string, string>, prompt: string | null, session = "one") {
    const wait = () => hook(s, "wait", { hook_event_name: "Stop" }, session);
    if (prompt) await hook(s, "prompt", { hook_event_name: "UserPromptSubmit", prompt }, session);
    for (const [f, t] of Object.entries(files)) writeFile(join(s.repo, f), t);
    if (prompt) reportWork({ db: s.db, agentId: "claude-code", worktree: s.repo }, { items: [{ request: null, did: "Did it.", files: Object.keys(files) }] });
    const waiting = wait();
    await hook(s, "stop", { hook_event_name: "Stop", stop_hook_active: true }, session);
    await receiptRun(s);
    return waiting;
  }

  it("is off at first, and the hook is there only while it is on", async () => {
    const s = shop();
    const settings = () => readFileSync(join(s.repo, ".claude/settings.local.json"), "utf8");
    expect(settings()).not.toContain("asyncRewake");
    expect((await changehop(s, ["fix"])).out).toMatch(/off/);
    expect((await changehop(s, ["fix", "on"], [""])).out).toMatch(/Nothing changed/);
    await changehop(s, ["fix", "on"], ["y"]);
    const group = (JSON.parse(settings()) as { hooks: { Stop: Array<{ hooks: Array<{ command: string; asyncRewake?: boolean }> }> } }).hooks.Stop;
    expect(group.flatMap((g) => g.hooks).filter((h) => h.asyncRewake).map((h) => /hook wait /.test(h.command))).toEqual([true]);
    expect(group.flatMap((g) => g.hooks)).toHaveLength(2);
    init({ cwd: s.repo, env: {} }); // keeps both
    expect(settings().match(/hook wait/g)).toHaveLength(1);
    await changehop(s, ["fix", "off"], ["y"]);
    expect(settings()).not.toContain("hook wait");
  });

  it("wakes it with the real error; the next step gets ready only when it passes", async () => {
    const s = await on();
    const woken = await stops(s, { "web/total.js": BAD }, "Make total faster");
    expect(woken.code).toBe(2);
    expect(woken.err).toMatch(/test.*failed/);
    expect(woken.err).toMatch(/do not change, skip or remove/i);
    expect(openStep(s.db, s.repo)?.status).toBe("waiting");
    expect(s.notices()).toBe("");
    const quiet = await stops(s, { "web/total.js": GOOD }, null);
    expect([quiet.code, quiet.err]).toEqual([0, ""]);
    expect(openStep(s.db, s.repo)?.status).toBe("ready");
    expect(s.notices()).toMatch(/can go on/);
  });

  it("stops without progress, after three, and when a test was weakened; then the person is told", async () => {
    const s = await on();
    expect((await stops(s, { "web/total.js": BAD }, "Make total faster")).code).toBe(2);
    expect((await stops(s, { "web/total.js": `${BAD}//\n` }, null)).code).toBe(2);
    expect((await stops(s, { "web/total.js": `${BAD}////\n` }, null)).code).toBe(0);
    expect(s.notices()).toMatch(/no progress/i);
    // Something new the person asks starts again.
    expect((await stops(s, { "web/total.js": WORSE }, "Try it another way")).code).toBe(2);
    expect((await stops(s, { "test/total.test.js": SUM_TEST.replaceAll('test("', 'test.skip("') }, null)).code).toBe(0);
    expect(listReceipts(s.db, s.repo, 1)[0]!.data!.look.join("\n")).toMatch(/test\/total\.test\.js.*skip/);
    expect(s.notices()).toMatch(/weakened/);
  });

  it("sends nothing when no session waits, and does not take its own message for a request", async () => {
    const s = await on();
    await claude(s, { "web/total.js": BAD }, "Make total faster");
    await receiptRun(s);
    expect(openStep(s.db, s.repo)?.status).toBe("ready");
    expect(s.notices()).toMatch(/test failed/);
    const before = s.db.prepare("SELECT count(*) AS n FROM requests").get();
    const woken = await stops(s, { "web/total.js": WORSE }, "Again please", "two");
    await hook(s, "prompt", { hook_event_name: "UserPromptSubmit", prompt: `<system-reminder>${woken.err}</system-reminder>` }, "two");
    expect((s.db.prepare("SELECT count(*) AS n FROM requests").get() as { n: number }).n).toBe((before as { n: number }).n + 1);
  });

  it("finds its receipt when its hook starts a little after it, and an older one is not taken twice", async () => {
    const s = await on();
    await claude(s, { "web/total.js": BAD }, "Make total faster");
    const waiting = hook(s, "wait", { hook_event_name: "Stop" });
    await new Promise((r) => setTimeout(r, 400)); // one process here: receipt-run would block the hook
    await receiptRun(s);
    expect((await waiting).code).toBe(2);
    writeFile(join(s.repo, "web/total.js"), WORSE);
    const next = hook(s, "wait", { hook_event_name: "Stop" });
    await new Promise((r) => setTimeout(r, 400));
    await hook(s, "stop", { hook_event_name: "Stop", stop_hook_active: true });
    await receiptRun(s);
    expect((await next).code).toBe(2);
  });
});
