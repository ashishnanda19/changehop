// A whole job from the Mac app (SPEC.md, "A whole job from the app").
import { describe, expect, it } from "vitest";
import { JOB_MINUTES, jobFolders, jobSteps, loadJob } from "../src/core/jobs.js";
import { rememberProject } from "../src/core/install.js";
import { listCommands, setCommand } from "../src/core/projectcmds.js";
import { DEFAULT_TRIES } from "../src/core/tries.js";
import { App } from "./app-helpers.js";
import { tempDir } from "./helpers.js";
import { DAY, plan, PRICE, run, shop } from "./jobshop.js";

async function open(paired = true) {
  const s = shop({ "web/index.html": "<p>\n" });
  Object.assign(s.env, { CHANGEHOP_KEYS_DIR: tempDir(), CHANGEHOP_STATE_DIR: tempDir() });
  rememberProject(s.env, s.repo, s.repo);
  const app = new App(s.env);
  await app.hello();
  if (paired) await app.act("pair", s.repo, { publicKey: app.key.publicKey });
  return { s, app };
}
const step = (task: string, more: object = {}) => ({ agent: "antigravity", task, folders: [], after: [], ...more });
const DRAFT = { task: "Show prices and days", steps: [step("Write price.js"), step("Write day.js", { after: [1] })], minutes: 60, tries: 2, allow: [] };

describe("a job started in the Mac app", () => {
  it("tells the form who can do a step, where, and within what", async () => {
    const { s, app } = await open();
    const form = await app.call("job.form", s.repo);
    expect(form.agents.find((a: { id: string }) => a.id === "antigravity")).toMatchObject({ name: "Antigravity", why: null });
    expect(form.agents.find((a: { id: string }) => a.id === "claude-code")).toMatchObject({ why: null });
    expect(form.agents.find((a: { id: string }) => a.id === "cursor")?.why ?? "cannot").toMatch(/./);
    expect(form.folders).toEqual(["test", "web"]);
    expect(form).toMatchObject({ minutes: JOB_MINUTES, tries: DEFAULT_TRIES, maxSteps: 12 });
    expect(form.allowable.map((a: { id: string }) => a.id)).toContain("packages");
  });

  it("shows the plan, starts exactly that with one signature, and runs like any other", async () => {
    const { s, app } = await open();
    const shown = await app.call("job.plan", s.repo, DRAFT);
    expect(shown.steps.map((x: { when: string }) => x.when)).toEqual(["starts at once", "after step 1"]);
    expect(shown.uses[0].text).toMatch(/at most 4 times.*quota/);
    expect(shown.checks).toMatch(/npm test/);
    expect(shown.how.join(" ")).not.toMatch(/`/);
    expect(loadJob(s.db)).toBeNull();
    const done = await app.act("job.start", s.repo, { ...DRAFT, seen: shown.seen });
    expect(done.text).toMatch(/Job 1 has begun/);
    expect(loadJob(s.db)).toMatchObject({ status: "running", minutes: 60, tries: 2, task: DRAFT.task });
    await run(s, { 1: [{ "price.js": PRICE }], 2: [{ "day.js": DAY }] });
    expect(loadJob(s.db)!.status).toBe("done");
    expect(s.on("day.js")).toBe(DAY.trim());
  });

  it("starts nothing when the plan reads differently now, or was never shown", async () => {
    const { s, app } = await open();
    const { seen } = await app.call("job.plan", s.repo, DRAFT);
    await expect(app.act("job.start", s.repo, { ...DRAFT, tries: 9, seen })).rejects.toThrow(/changed after you looked/);
    setCommand(s.db, { ...listCommands(s.db)[0]!, command: "true" });
    await expect(app.act("job.start", s.repo, { ...DRAFT, seen })).rejects.toThrow(/changed after you looked/);
    expect(loadJob(s.db)).toBeNull();
  });

  it("refuses what the command line refuses", async () => {
    const { s, app } = await open();
    const draft = (more: object) => app.call("job.plan", s.repo, { ...DRAFT, ...more });
    await expect(draft({ task: " " })).rejects.toThrow(/task needs/);
    await expect(draft({ steps: [] })).rejects.toThrow(/at least one step/);
    await expect(draft({ steps: [step("")] })).rejects.toThrow(/Step 1 has no text/);
    await expect(draft({ steps: [step("x", { folders: ["../other"] })] })).rejects.toThrow(/not a folder of this project/);
    await expect(draft({ steps: [step("x", { after: [1] })] })).rejects.toThrow(/cannot come after/);
    await expect(draft({ steps: [step("x", { agent: "someone" })] })).rejects.toThrow(/cannot do a step/);
    await expect(draft({ steps: Array.from({ length: 13 }, () => step("x")) })).rejects.toThrow(/at most 12/);
    await expect(draft({ minutes: 9999 })).rejects.toThrow(/from 1 to 360/);
    await expect(draft({ allow: ["everything"] })).rejects.toThrow(/does not know/);
    await plan(s, ["antigravity: Write price.js"]);
    await expect(draft({})).rejects.toThrow(/still running/);
  });

  it("shows how to open an agent's own session from the start, until it is there", async () => {
    const { s, app } = await open();
    const draft = { ...DRAFT, steps: [step("Write price.js"), step("Write day.js", { agent: "claude-code", after: [1] })] };
    const { seen } = await app.call("job.plan", s.repo, draft);
    await app.act("job.start", s.repo, { ...draft, seen });
    const { job } = await app.call("job", s.repo);
    expect(job.windows).toEqual([{ agent: { id: "claude-code", name: "Claude Code" }, command: expect.stringMatching(/^cd .+ && claude "/) }]);
    expect(jobFolders(s.db, 1)).toHaveLength(1);
    expect(jobSteps(s.db, 1).map((x) => x.status)).toEqual(["waiting", "waiting"]);
    await app.call("stop", s.repo);
    expect((await app.call("job", s.repo)).job.windows).toEqual([]);
  });

  it("needs the unlocked app and a signature", async () => {
    const locked = await open(false);
    for (const call of ["job.form", "job.plan"]) await expect(locked.app.call(call, locked.s.repo, DRAFT)).rejects.toThrow();
    await expect(locked.app.begin("job.start", locked.s.repo, DRAFT)).rejects.toThrow();
  });
});
