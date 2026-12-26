// Phase 25: jobs that outlive sleep and a usage limit (a restart: test/restart.test.ts).
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AwakeClock } from "../src/core/awake.js";
import { runJob } from "../src/core/jobrun.js";
import { loadJob } from "../src/core/jobs.js";
import { bridgeBinPath } from "../src/core/self.js";
import { git, until, writeFile } from "./helpers.js";
import { changehop, DAY, jobProcess, page, plan, PRICE, run, shop, type Shop, type Try } from "./jobshop.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usage = (fraction: number, reset: string) => JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ remaining_fraction: fraction, reset_time: reset }] }] } } });
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

describe("the clock", () => {
  it("counts the time a process stood still, and not the time it was busy", async () => {
    const code = `import { awakeClock } from ${JSON.stringify(join(bridgeBinPath(), "../../dist/core/awake.js"))};
      const c = awakeClock({ tick: 50, gap: 700 }); await new Promise((r) => setTimeout(r, 300));
      const end = Date.now() + 1500; while (Date.now() < end); const busy = c.slept();
      console.log("now"); await new Promise((r) => setTimeout(r, 900)); console.log(JSON.stringify({ busy, slept: c.slept(), since: c.sinceWake() })); process.exit(0);`;
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    p.stdout.on("data", (d: Buffer) => (out += d));
    const gone = new Promise((r) => p.on("exit", r));
    await until(() => out.includes("now"), "the clock");
    p.kill("SIGSTOP");
    await wait(2000);
    p.kill("SIGCONT");
    await gone;
    const r = JSON.parse(out.split("\n")[1]!) as { busy: number; slept: number; since: number };
    expect(r.busy).toBe(0);
    expect(r.slept).toBeGreaterThan(1500);
    expect(r.slept).toBeLessThan(3500);
    expect(r.since).toBeLessThan(3000);
  });

  it.runIf(process.platform === "darwin")("keeps the Mac awake while a job runs, and no longer", async () => {
    const s = shop();
    const seen = join(s.env.HOME!, "caffeinate.txt");
    writeFileSync(join(s.env.HOME!, "..", "bin", "caffeinate"), `#!/bin/sh\necho "$@ $$" >> ${seen}\nexec /usr/bin/caffeinate "$@"\n`);
    chmodSync(join(s.env.HOME!, "..", "bin", "caffeinate"), 0o755);
    expect(await plan(s, ["antigravity: a"])).toMatch(/Mac stays awake[\s\S]*lid/);
    const p = jobProcess(s, { 1: [{ "price.js": PRICE, ms: 1500 }] });
    await until(() => existsSync(seen) && s.started(1), "caffeinate");
    const [flags, w, pid, own] = readFileSync(seen, "utf8").trim().split(" ");
    expect([flags, w, pid]).toEqual(["-i", "-w", String(p.pid)]);
    expect(spawnSync("ps", ["-p", own!]).status).toBe(0);
    await p.gone;
    await until(() => spawnSync("ps", ["-p", own!]).status !== 0, "caffeinate to end");
  });
});

describe("sleep", () => {
  /** A clock that says the computer slept, whenever the test wants. */
  function sleeper() {
    let slept = 0;
    let woke = 0;
    const clock: AwakeClock = { slept: () => slept, sinceWake: () => (woke ? Date.now() - woke : Infinity), end: () => {} };
    return { clock, sleep: (ms: number) => ((slept += ms), (woke = Date.now())) };
  }
  const runWith = (s: Shop, tries: Record<number, Try[]>, time: AwakeClock) => runJob(s.db, 1, { root: s.repo, env: { ...s.env, FAKE_JOB: JSON.stringify(tries) }, time });

  it("does not use up the job's time", async () => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity: b"]);
    s.db.prepare("UPDATE jobs SET created_at = ?").run(inMs(-3 * 3_600_000));
    // Three hours ago, and the computer slept as long since then.
    const z = sleeper();
    let asked = 0;
    const time: AwakeClock = { ...z.clock, slept: () => (asked++ ? 3 * 3_600_000 : 0) };
    await runWith(s, { 1: [{ "price.js": PRICE, ms: 4000 }], 2: [{ "day.js": DAY }] }, time);
    expect(s.steps().map((x) => x.status)).toEqual(["done", "done"]);
    expect(loadJob(s.db, 1)!.pausedMs).toBe(3 * 3_600_000);
  });

  it("an agent it cut off goes on in its conversation, and the try does not count", { timeout: 60_000 }, async () => {
    const s = shop();
    await plan(s, ["antigravity: a"], ["--tries", "1"]);
    const z = sleeper();
    const going = runWith(s, { 1: [{ "half.js": "", ms: 1000, fail: "network connection lost" }, { "price.js": PRICE }] }, z.clock);
    await until(() => s.started(1), "the first step");
    z.sleep(60_000);
    await going;
    expect(s.log(1, 2).conversation).toBe("conv-1");
    expect(s.log(1, 2).brief).toMatch(/You were cut off/);
    expect(s.steps()).toMatchObject([{ status: "done", tries: 1 }]);
    expect(s.on("price.js")).toBe(PRICE.trim());
  });

  it("an agent that fails without it is not started again", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    await run(s, { 1: [{ fail: "it broke" }, { "price.js": PRICE }] });
    expect([s.started(1, 2), s.steps()[0]!.status, s.steps()[0]!.why]).toEqual([false, "failed", expect.stringMatching(/it broke/)]);
  });
});

describe("a usage limit", () => {
  it("of an agent changehop starts: the step waits until it is over, and the try does not count", { timeout: 90_000 }, async () => {
    const s = shop();
    await plan(s, ["antigravity: a"], ["--tries", "1"]);
    // Over in 10 seconds (a minute is added for clocks that differ): long enough to see the wait on a busy computer.
    s.usage(usage(0, inMs(-50_000)));
    const going = run(s, { 1: [{ fail: "RESOURCE_EXHAUSTED" }, { "price.js": PRICE }] });
    await until(() => Boolean(s.steps()[0]!.waitsWhy), "the wait");
    expect(await page(s)).toMatch(/Antigravity has reached its usage limit\. It goes on by itself at/);
    await going;
    expect(s.steps()).toMatchObject([{ status: "done", tries: 1, waitsWhy: null }]);
    expect(s.notices()).toMatch(/job 1 waits/);
  });

  it("that lasts for days pauses the job, after what does not depend on it is done", async () => {
    const s = shop();
    s.usage(usage(0, inMs(5 * 86_400_000)));
    await plan(s, ["antigravity: a", "antigravity: b", "antigravity after 0: c"]);
    const tries: Record<number, Try[]> = { 1: [{ fail: "RESOURCE_EXHAUSTED" }, { "price.js": PRICE }], 2: [{ "x.js": "" }], 3: [{ "day.js": DAY, ms: 4000 }] };
    await run(s, tries);
    expect(loadJob(s.db, 1)!.status).toBe("paused");
    expect(s.steps().map((x) => x.status)).toEqual(["running", "waiting", "done"]);
    expect(await page(s)).toMatch(/paused[\s\S]*Antigravity has reached its usage limit, until/);
    expect(s.notices()).toMatch(/job 1 is paused/);
    s.usage(usage(1, inMs(5 * 86_400_000)));
    await changehop(s, ["job", "continue"]);
    await run(s, tries);
    expect(s.steps().map((x) => x.status)).toEqual(["done", "done", "done"]);
  });

  it("of an open session: its turn stays open, and it goes on after the reset", async () => {
    const s = shop();
    await plan(s, ["claude-code: a"]);
    const folder = (s.db.prepare("SELECT worktree FROM job_folders").get() as { worktree: string }).worktree;
    const hook = (event: string, input: object) => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", folder], [], { input: { session_id: "one", ...input } });
    const going = run(s, {});
    await until(() => Boolean(s.db.prepare("SELECT 1 FROM job_turns").get()), "the turn");
    await hook("deliver", { hook_event_name: "UserPromptSubmit", prompt: "Do your steps of the changehop job." });
    await hook("checkpoint", { hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: "You've hit your session limit · resets 3:45pm" });
    await until(() => /job 1 waits/.test(s.notices()), "the notification");
    expect(await page(s)).toMatch(/Claude Code has reached its usage limit \(You've hit your session limit · resets 3:45pm\)/);
    await until(() => loadJob(s.db, 1)!.pausedMs > 2000, "a time that does not count");
    writeFile(join(folder, "price.js"), PRICE);
    await hook("stop", { hook_event_name: "Stop", last_assistant_message: "Wrote price.js." });
    await going;
    expect(s.steps()).toMatchObject([{ status: "done", tries: 1, says: "Wrote price.js.", waitsWhy: null }]);
  });
});
