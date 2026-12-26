// Phase 25: a job goes on after changehop's process, or the computer, was gone.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forgetSessionsBeforeStart, giveTurn, loadJob, readTurn } from "../src/core/jobs.js";
import { git, tempDir, until, writeFile } from "./helpers.js";
import { changehop, claude, DAY, jobProcess, page, plan, PRICE, run, shop, type Shop, type Try } from "./jobshop.js";

const BAD = "export const price = 1;\n";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const agents = (s: Shop) => spawnSync("pgrep", ["-f", join(s.env.HOME!, "..", "bin", "agy")], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

describe("a restart", () => {
  it("in the middle of a try: it begins again in the same folder, and is not counted twice", async () => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity: b"]);
    const tries: Record<number, Try[]> = { 1: [{ "price.js": BAD }, { ms: 60_000 }, { "price.js": PRICE }], 2: [{ "day.js": DAY }] };
    const p = jobProcess(s, tries);
    await until(() => s.started(1, 2), "the second try");
    const folder = s.steps()[0]!.worktree!;
    writeFile(join(folder, "half.txt"), "half\n");
    await p.kill();
    const paused = await page(s);
    expect(paused).toMatch(/Job 1 is paused[\s\S]*changehop was closed before the job was done[\s\S]*changehop job continue/);
    expect((await changehop(s, ["status"])).out).toMatch(/Job 1 is paused/);
    expect((await changehop(s, ["job", "x", "--step", "antigravity: a"], ["y"])).out).toMatch(/Job 1 is paused/);
    // A check that was cut off leaves a temporary folder of a process that is gone.
    const left = join(tempDir("changehop-code-999999-"), "code");
    git(s.repo, "worktree", "add", "-q", "--detach", left);
    // Nothing else changed while it was paused, and that time does not count.
    s.db.prepare("UPDATE jobs SET created_at = ?, beat_at = ?").run(inMs(-5 * 3_600_000), inMs(-5 * 3_600_000 + 60_000));
    expect((await changehop(s, ["job", "continue"])).out).toMatch(/goes on where it was/);
    const alive = agents(s).length;
    await run(s, tries);
    expect(alive).toBe(1); // The agent outlived changehop: it was ended before the new one began.
    expect(agents(s)).toEqual([]);
    expect(s.log(1, 3)).toMatchObject({ conversation: "conv-1", brief: expect.stringMatching(/You were cut off/) });
    expect(s.steps().map((x) => [x.status, x.tries])).toEqual([["done", 2], ["done", 1]]);
    expect([s.on("price.js"), s.on("half.txt"), s.on("day.js")]).toEqual([PRICE.trim(), "half", DAY.trim()]);
    expect(git(s.repo, "show", "--stat", "--format=", "changehop/job1", "--", ".agents", "GEMINI.md")).toBe("");
    expect(s.db.prepare("SELECT count(*) AS n FROM agent_runs").get()).toEqual({ n: 2 });
    expect(git(s.repo, "worktree", "list")).not.toContain("changehop-code");
    expect((await changehop(s, ["job", "continue"])).out).toMatch(/No job is paused/);
  });

  it.each(["SIGTERM", "SIGHUP"] as const)("that asks programs to end first (%s): the job is paused, and its agent ended", async (signal) => {
    const s = shop();
    await plan(s, ["antigravity: a", "antigravity: b"]);
    const tries: Record<number, Try[]> = { 1: [{ ms: 60_000 }, { "price.js": PRICE }], 2: [{ "day.js": DAY }] };
    const p = jobProcess(s, tries);
    await until(() => s.started(1), "the first step");
    await p.kill(signal);
    expect(await page(s)).toMatch(/Job 1 is paused/);
    expect(s.steps().map((x) => x.status)).toEqual(["running", "waiting"]);
    await until(() => !agents(s).length, "the agent to end");
    await changehop(s, ["job", "continue"]);
    await run(s, tries);
    expect(s.steps().map((x) => [x.status, x.tries])).toEqual([["done", 1], ["done", 1]]);
  });

  it("that ends the agent before changehop: that is not a failed step", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    const tries: Record<number, Try[]> = { 1: [{ ms: 500, fail: "terminated" }, { "price.js": PRICE }] };
    const p = jobProcess(s, tries);
    await until(() => existsSync(join(s.env.FAKE_LOG!, "1-1.end")), "the agent to end");
    await new Promise((r) => setTimeout(r, 1500));
    await p.kill("SIGTERM");
    await changehop(s, ["job", "continue"]);
    await run(s, tries);
    expect(s.steps()).toMatchObject([{ status: "done", tries: 1 }]);
  });

  it("right after a step got on the branch: that step is done", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    await run(s, { 1: [{ "price.js": PRICE }] });
    s.db.prepare("UPDATE jobs SET status = 'running', finished_at = NULL, final = NULL, owner_pid = 999999").run();
    s.db.prepare("UPDATE job_steps SET status = 'running', finished_at = NULL").run();
    expect(await page(s)).toMatch(/paused/);
    await changehop(s, ["job", "continue"]);
    await run(s, { 1: [{ "price.js": BAD }] });
    expect(s.started(1, 2)).toBe(false);
    expect(s.steps()).toMatchObject([{ status: "done", tries: 1 }]);
    expect(await page(s)).toMatch(/Job 1 is finished/);
  });

  it("with an open session: the line that opens it lets the job go on, with the work so far", async () => {
    const s = shop();
    await plan(s, ["claude-code: a"]);
    const p = jobProcess(s, {});
    const folder = (s.db.prepare("SELECT worktree FROM job_folders").get() as { worktree: string }).worktree;
    const open = (session: string) => changehop(s, ["hook", "deliver", "--agent", "claude-code", "--worktree", folder], [], { input: { session_id: session, hook_event_name: "UserPromptSubmit", prompt: "Do your steps of the changehop job." } });
    let first = "";
    await until(() => s.steps()[0]!.branch !== null, "the step");
    await until(() => Boolean(s.db.prepare("SELECT 1 FROM job_turns").get()), "the turn");
    first = (await open("one")).out;
    expect(first).toMatch(/changehop job 1, step 1/);
    writeFile(join(folder, "half.txt"), "half\n");
    await p.kill();
    const [, got] = await Promise.all([wait(300).then(() => run(s, {})), claude(s, [{ "price.js": BAD }, { "price.js": PRICE }])]);
    expect(got[0]).toMatch(/You were cut off/);
    expect(got).toHaveLength(2);
    expect(s.steps()).toMatchObject([{ status: "done", tries: 2 }]);
    expect([s.on("price.js"), s.on("half.txt")]).toEqual([PRICE.trim(), "half"]);
  });

  it("of the computer closes every session: what one of them had begun waits for the next", async () => {
    const s = shop();
    await plan(s, ["claude-code: a"]);
    const turn = giveTurn(s.db, { jobSeq: 1, n: 1, agentId: "claude-code", message: "changehop job 1, step 1. Do it." });
    s.db.prepare("UPDATE job_turns SET taken_at = ?").run(inMs(-60_000));
    forgetSessionsBeforeStart(s.db, 1, Date.now() - 120_000);
    expect(readTurn(s.db, turn).takenAt).not.toBeNull(); // The computer was on all the time.
    forgetSessionsBeforeStart(s.db, 1, Date.now() - 30_000);
    expect(readTurn(s.db, turn).takenAt).toBeNull();
  });

  it("a paused job can be ended, and one that was stopped does not go on", async () => {
    const s = shop();
    await plan(s, ["antigravity: a"]);
    s.db.prepare("UPDATE jobs SET owner_pid = 999999").run();
    expect(await page(s)).toMatch(/paused/);
    expect((await changehop(s, ["job", "stop"])).out).toMatch(/Stopped job 1/);
    expect((await changehop(s, ["job", "continue"])).out).toMatch(/No job is paused/);
    expect(loadJob(s.db, 1)!.status).toBe("stopped");
  });
});
