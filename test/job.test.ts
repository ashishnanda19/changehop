// Phase 24: a whole job after one yes (stand-in agents: test/jobshop.ts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadJob } from "../src/core/jobs.js";
import { setCapture } from "../src/core/work.js";
import { git, until, writeFile } from "./helpers.js";
import { changehop, claude, DAY, page, plan, PRICE, run, shop } from "./jobshop.js";

describe("a whole job", () => {
  it("done when (stand-ins): two agents finish it after one yes, each repairs a failing check, and nothing else is touched", async () => {
    const s = shop();
    writeFile(join(s.repo, "note.txt"), "not committed\n");
    const before = [git(s.repo, "rev-parse", "main"), git(s.repo, "status", "--short")];
    const shown = await plan(s, ["claude-code: Write price(n) in price.js", "antigravity: Write day(n) in day.js"]);
    expect(shown).toMatch(/1\. Claude Code[\s\S]*Write price\(n\)[\s\S]*2\. Antigravity.*after step 1/);
    expect(shown).toMatch(/at most 120 minutes/);
    expect(shown).toMatch(/Off for this job.*new packages.*payments/);
    expect(shown).toMatch(/goes to the next agent without asking you again/);
    expect(shown).toMatch(/cd \S+changehop-job1\S* && claude "/);
    const [, got] = await Promise.all([
      run(s, { 2: [{ "day.js": "export const day = () => 1;\n" }, { "day.js": DAY, says: "Wrote day.js.\nQUESTION: Should it be in German?" }] }),
      claude(s, [{ "price.js": "export const price = (n) => n;\n" }, { "price.js": PRICE, says: "Wrote price.js." }]),
    ]);
    expect(got).toHaveLength(2);
    expect(got[1]).toMatch(/test.*failed[\s\S]*5,00 EUR/);
    expect(s.log(2, 1).brief).toMatch(/What the steps before did[\s\S]*Wrote price\.js/);
    expect(s.log(2, 2)).toMatchObject({ conversation: "conv-2" });
    expect(s.steps().map((x) => [x.status, x.tries])).toEqual([["done", 2], ["done", 2]]);
    expect([s.on("price.js"), s.on("day.js"), s.on("note.txt")]).toEqual([PRICE.trim(), DAY.trim(), "not committed"]);
    expect([git(s.repo, "rev-parse", "main"), git(s.repo, "status", "--short")]).toEqual(before);
    expect(existsSync(join(s.repo, "price.js"))).toBe(false);
    const out = await page(s);
    expect(out).toMatch(/Job 1 is finished/);
    expect(out).toMatch(/Show prices and days/);
    expect(out).toMatch(/✓ 1\. Claude Code[\s\S]*2 tries[\s\S]*✓ 2\. Antigravity/);
    expect(out).toMatch(/test: passed/);
    expect(out).toMatch(/Waits for you[\s\S]*Should it be in German\?/);
    expect(out).toMatch(/git merge --no-edit changehop\/job1/);
    expect(s.notices()).toMatch(/job 1 is finished/i);
    expect(git(s.repo, "branch", "--list", "changehop/*").split("\n").map((b) => b.replace(/^[+* ]+/, ""))).toEqual(["changehop/job1"]);
  });

  it("starts steps that do not depend on each other at the same time, and puts both on the branch", async () => {
    const s = shop();
    expect(await plan(s, ["antigravity: Write price.js", "antigravity after 0: Write day.js"])).toMatch(/2\. Antigravity.*at once/);
    await run(s, { 1: [{ "price.js": PRICE, ms: 2500 }], 2: [{ "day.js": DAY, ms: 2500 }] });
    expect(s.log(2, 1).at).toBeLessThan(s.ended(1, 1));
    expect(s.log(1, 1).at).toBeLessThan(s.ended(2, 1));
    expect([s.on("price.js"), s.on("day.js")]).toEqual([PRICE.trim(), DAY.trim()]);
  });

  it("gives a conflict with another step to the agent, and does not take conflict marks for a result", async () => {
    const s = shop({ "list.txt": "one\n" });
    await plan(s, ["antigravity: a", "antigravity after 0: b"]);
    await run(s, { 1: [{ "list.txt": "one from a\n" }], 2: [{ "list.txt": "one from b\n", ms: 4000 }, {}, { "list.txt": "one from a and b\n" }] });
    expect(s.log(2, 2).brief).toMatch(/list\.txt[\s\S]*same lines|same lines[\s\S]*list\.txt/);
    expect(s.steps().map((x) => x.status)).toEqual(["done", "done"]);
    expect(s.on("list.txt")).toBe("one from a and b");
  });
});

describe("the hooks of the person's own folder", () => {
  it("stay out of a session in the job's folder, which runs them as well", async () => {
    const s = shop();
    setCapture(s.db, true);
    await plan(s, ["claude-code: a"]);
    const folder = (s.db.prepare("SELECT worktree FROM job_folders").get() as { worktree: string }).worktree;
    const main = (event: string, dir: string, input: object) => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", s.repo], [], { env: { CLAUDE_PROJECT_DIR: dir }, input: { session_id: "one", ...input } });
    const count = () => ["requests", "sessions"].map((t) => (s.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n);
    expect((await main("prompt", folder, { hook_event_name: "UserPromptSubmit", prompt: "Do your steps of the changehop job." })).out).toBe("");
    expect((await main("deliver", folder, { hook_event_name: "UserPromptSubmit", prompt: "x" })).out).toBe("");
    expect((await main("stop", folder, { hook_event_name: "Stop" })).out).toBe("");
    expect(count()).toEqual([0, 0]);
    // In their own folder they work as always.
    await main("prompt", s.repo, { hook_event_name: "UserPromptSubmit", prompt: "Something else" });
    expect(count()[0]).toBe(1);
  });
});

describe("what the yes did not allow", () => {
  const PKG = '{"type":"module","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1.0.0"}}\n';

  it("does not get on the branch; what depends on it waits, the rest goes on", async () => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity after 1: b", "antigravity after 0: c"]);
    await run(s, { 1: [{ "package.json": PKG, "price.js": PRICE }], 2: [{ "x.js": "" }], 3: [{ "day.js": DAY }] });
    expect(s.log(1, 2).brief).toMatch(/left-pad[\s\S]*not allow/);
    expect(s.steps().map((x) => x.status)).toEqual(["question", "skipped", "done"]);
    expect(s.started(2)).toBe(false);
    expect([s.on("price.js"), s.on("day.js")]).toEqual([null, DAY.trim()]);
    const out = await page(s);
    expect(out).toMatch(/Job 1 ended, and not everything is done/);
    expect(out).toMatch(/Waits for you[\s\S]*left-pad/);
    expect(s.notices()).toMatch(/1 of 3 steps/);
  });

  it("goes on without it when the agent takes it back, and gets on the branch when allowed", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    await run(s, { 1: [{ "package.json": PKG, "price.js": PRICE }, { "package.json": '{"type":"module","scripts":{"test":"node --test"}}\n' }] });
    expect(s.steps()[0]!.status).toBe("done");
    const t = shop();
    expect(await plan(t, ["antigravity: a"], ["--allow", "packages"])).toMatch(/You allow.*new packages/);
    await run(t, { 1: [{ "package.json": PKG, "price.js": PRICE }] });
    expect(t.steps().map((x) => [x.status, x.tries])).toEqual([["done", 1]]);
  });

  it.each<[string, Record<string, string>, RegExp]>([
    ["another folder", { "server/a.js": "1;\n" }, /server\/a\.js.*outside/],
    ["the database", { "web/db/migrations/2.sql": "ALTER TABLE a ADD b;\n" }, /migrations\/2\.sql.*database/],
    ["deleting data", { "web/a.js": 'await db.exec("DELETE FROM orders");\n' }, /web\/a\.js.*delet/],
    ["login", { "web/login.js": "export const a = 1;\n" }, /web\/login\.js.*login/],
    ["payments", { "web/a.js": 'import Stripe from "stripe";\n' }, /web\/a\.js.*payment/],
    ["secrets", { "web/.env.local": "KEY=1\n" }, /\.env\.local.*secret/],
  ])("sees %s in the diff", async (_, files, says) => {
    const s = shop();
    await plan(s, ["antigravity in web: a"], ["--tries", "1"]);
    await run(s, { 1: [files] });
    expect(s.steps()[0]).toMatchObject({ status: "question" });
    expect(s.steps()[0]!.why).toMatch(says);
  });

  it("does not mistake ordinary code for any of these", async () => {
    const s = shop();
    await plan(s, ["antigravity in web: a"], ["--tries", "1"]);
    await run(s, { 1: [{ "web/orders.js": 'const seen = new Map();\nseen.delete(3);\nexport const row = (o) => `<li role="listitem">${o.paid ? "paid" : "open"} ${o.token ?? ""}</li>`; // the author of the session notes\n' }] });
    expect(s.steps()[0]).toMatchObject({ status: "done" });
  });

  it("an agent that only asks leaves its step to the person", async () => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity: b"]);
    await run(s, { 1: [{ says: "I changed nothing.\nQUESTION: Which currency?" }], 2: [{ "x.js": "" }] });
    expect(s.steps().map((x) => x.status)).toEqual(["question", "skipped"]);
    expect(await page(s)).toMatch(/Which currency\?/);
  });
});

describe("what may wait until the last step", () => {
  it("a command that failed before the job, and calls that do not fit yet", async () => {
    const s = shop({ "test/both.test.js": 'import test from "node:test";\ntest("both", async () => { await import("../a.js"); await import("../b.js"); });\n', "server.js": 'import express from "express";\nconst app = express();\napp.get("/api/orders", (req, res) => res.json([{ id: 1, amount: 5 }]));\n', "web/orders.js": 'const orders = await (await fetch("/api/orders")).json();\nexport const first = orders[0].amount;\n' });
    await plan(s, ["antigravity: a", "antigravity: b"]);
    const renamed = 'import express from "express";\nconst app = express();\napp.get("/api/orders", (req, res) => res.json([{ id: 1, total: 5 }]));\n';
    await run(s, { 1: [{ "a.js": "", "server.js": renamed }], 2: [{ "b.js": "" }, { "web/orders.js": 'const orders = await (await fetch("/api/orders")).json();\nexport const first = orders[0].total;\n' }] });
    expect(s.steps().map((x) => [x.status, x.tries])).toEqual([["done", 1], ["done", 2]]);
    expect(s.log(2, 1).brief).toMatch(/web\/orders\.js:2.*"amount"/);
    expect(s.log(2, 2).brief).toMatch(/web\/orders\.js:2.*"amount"/);
  });
});

describe("limits, stopping and an absent session", () => {
  it("nothing starts without a yes, and a plan that cannot work is refused", async () => {
    const s = shop();
    expect((await changehop(s, ["job", "x", "--step", "antigravity: a"], [""])).out).toMatch(/Nothing was started/);
    expect(loadJob(s.db, 1)).toBeNull();
    for (const [step, says] of [["nobody: a", /nobody/], ["antigravity after 3: a", /step 3/], ["antigravity", /--step/], ["antigravity in ../x: a", /folder/]] as const) {
      const r = await changehop(s, ["job", "x", "--step", step], ["y"]);
      expect([r.code, r.out]).toEqual([1, expect.stringMatching(says)]);
    }
    expect((await changehop(s, ["job", "x", "--step", "antigravity: a", "--allow", "everything"], ["y"])).out).toMatch(/packages, database/);
  });

  it("asks for the steps when none are given", async () => {
    const s = shop();
    const r = await changehop(s, ["job", "Show prices"], ["Write price.js", "3", "web, src", "", "yes"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/Grok Build \(cannot do one now: .*not on your PATH/);
    expect(s.steps()).toMatchObject([{ agentId: "antigravity", task: "Write price.js", folders: ["web", "src"], after: [] }]);
  });

  it("`changehop stop` ends it, and nothing more is started", async () => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity: b"]);
    const going = run(s, { 1: [{ "price.js": PRICE, ms: 60_000 }], 2: [{}] });
    await until(() => s.started(1), "the first step");
    expect((await changehop(s, ["stop"])).out).toMatch(/Stopped job 1/);
    await going;
    expect(loadJob(s.db, 1)!.status).toBe("stopped");
    expect(s.steps().map((x) => x.status)).toEqual(["stopped", "skipped"]);
    expect(s.on("price.js")).toBeNull();
  });

  it("tells the person when the session a step needs is not open, and goes on when it comes", async () => {
    const s = shop();
    await plan(s, ["claude-code: a"]);
    s.db.prepare("UPDATE jobs SET created_at = ?").run(new Date(Date.now() - 600_000).toISOString());
    const going = run(s, {});
    await until(() => /Claude Code/.test(s.notices()), "the notification");
    expect(await page(s)).toMatch(/waits for its session[\s\S]*cd \S+ && claude "/);
    await Promise.all([going, claude(s, [{ "price.js": PRICE }])]);
    expect(s.steps()[0]!.status).toBe("done");
  });

  it("starts nothing after the time is over, or more often than allowed in an hour", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    s.db.prepare("UPDATE jobs SET created_at = ?").run(new Date(Date.now() - 121 * 60_000).toISOString());
    await run(s, { 1: [{ "price.js": PRICE }] });
    expect([s.started(1), s.steps()[0]!.why]).toEqual([false, expect.stringMatching(/time/)]);
    const t = shop();
    await plan(t, ["antigravity: a"], ["--per-hour", "1"]);
    await run(t, { 1: [{ "price.js": "export const price = 1;\n" }, { "price.js": PRICE }] });
    expect([t.started(1, 2), t.steps()[0]!.status, t.steps()[0]!.why]).toEqual([false, "failed", expect.stringMatching(/an hour/)]);
  });
});
