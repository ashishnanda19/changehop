// The Mac app's Home shows the job (SPEC.md, "The Mac app, simpler and like the website").
import { describe, expect, it } from "vitest";
import { loadJob } from "../src/core/jobs.js";
import { rememberProject } from "../src/core/install.js";
import { App } from "./app-helpers.js";
import { tempDir } from "./helpers.js";
import { plan, PRICE, run, shop } from "./jobshop.js";

const NEEDS_YES = { 1: [{ "package.json": '{"type":"module","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1.0.0"}}\n', "price.js": PRICE }] };

async function open(paired = true) {
  const s = shop();
  Object.assign(s.env, { CHANGEHOP_KEYS_DIR: tempDir(), CHANGEHOP_STATE_DIR: tempDir() });
  rememberProject(s.env, s.repo, s.repo);
  const app = new App(s.env);
  await app.hello();
  if (paired) await app.act("pair", s.repo, { publicKey: app.key.publicKey });
  return { s, app };
}

describe("the job in the Mac app", () => {
  it("is hidden until the person has unlocked, and is null when there is none", async () => {
    const locked = await open(false);
    await expect(locked.app.call("job", locked.s.repo)).rejects.toThrow();
    const { s, app } = await open();
    expect(await app.call("job", s.repo)).toEqual({ job: null });
  });

  it("shows its steps, and Allow is a signed yes to exactly the work shown", async () => {
    const { s, app } = await open();
    await plan(s, ["antigravity: Write price.js", "antigravity: Write day.js"]);
    await run(s, NEEDS_YES);
    const { job } = await app.call("job", s.repo);
    expect(job).toMatchObject({ seq: 1, task: "Show prices and days", done: 0, steps: 2, asks: 1 });
    expect(job.list.map((x: { status: string }) => x.status)).toEqual(["question", "skipped"]);
    // The person can look at the work before they allow it.
    expect(job.list[0].see).toMatch(/^git diff changehop\/job1\.\.\.\S+$/);
    expect(job.list[1].see).toBeNull();
    await expect(app.act("job.allow", s.repo, { job: 1, step: 1, seen: "x" })).rejects.toThrow(/changed after you looked/);
    expect((await app.act("job.allow", s.repo, { job: 1, step: 1, seen: job.list[0].allow })).text).toMatch(/goes on/);
    expect(s.steps()[0]!.allowedAt).not.toBeNull();
  });

  it("does not say that a paused job goes on, when one of its steps is allowed", async () => {
    const { s, app } = await open();
    await plan(s, ["antigravity: Write price.js", "antigravity: Write day.js"]);
    await run(s, NEEDS_YES);
    s.db.prepare("UPDATE jobs SET status = 'running', finished_at = NULL, paused_at = ?").run(new Date().toISOString());
    const { job } = await app.call("job", s.repo);
    expect((await app.act("job.allow", s.repo, { job: 1, step: 1, seen: job.list[0].allow })).text).toMatch(/still paused: Continue/);
    expect(loadJob(s.db)!.status).toBe("paused");
  });

  it("goes on after a pause, and stops, without a proof", async () => {
    const { s, app } = await open();
    await plan(s, ["antigravity: Write price.js"]);
    await expect(app.call("job.continue", s.repo)).rejects.toThrow(/No job is paused/);
    s.db.prepare("UPDATE jobs SET paused_at = ?").run(new Date().toISOString());
    expect((await app.call("job", s.repo)).job.status).toBe("paused");
    expect((await app.call("job.continue", s.repo)).text).toMatch(/goes on/);
    await app.call("stop", s.repo);
    expect(loadJob(s.db)!.status).toBe("stopped");
  });
});
