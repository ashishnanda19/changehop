// Phase 26: what a yes from the phone starts, and what queues an alert for it (stand-in agents).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { allowStep, loadJob } from "../src/core/jobs.js";
import { publishChange } from "../src/core/changes.js";
import { joinPhone, openAlerts, type Phone } from "../src/core/phone.js";
import { openStep } from "../src/core/steps.js";
import { git } from "./helpers.js";
import { changehop, DAY, page, plan, PRICE, run, shop, type Shop } from "./jobshop.js";

const PACKAGE = '{"type":"module","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1.0.0"}}\n';
const withPhone = (s: Shop) => (joinPhone(s.db, { publicKey: "key" } as Phone), s);
const alerts = (s: Shop) => openAlerts(s.db).map((a) => a.kind);

/** Step 1 adds a package nobody allowed, whatever it is told; step 2 goes on from it. */
async function waiting(s: Shop, first: Record<string, string> = { "package.json": PACKAGE, "price.js": PRICE }) {
  await plan(s, ["antigravity: Write price.js", "antigravity: Write day.js"]);
  await run(s, { 1: [first] });
  expect(s.steps().map((x) => x.status)).toEqual(["question", "skipped"]);
}

describe("allowing a step's work", () => {
  it("puts it on the job's branch after checking it there, and the next agent starts", async () => {
    const s = withPhone(shop());
    await waiting(s);
    expect(alerts(s)).toContain("needs");
    expect(alerts(s)).not.toContain("ended");
    expect(await page(s)).toMatch(/changehop job allow 1/);
    const main = git(s.repo, "rev-parse", "main");
    const r = await changehop(s, ["job", "allow", "1"], ["y"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/new packages|package/);
    expect(s.steps().map((x) => x.status)).toEqual(["waiting", "waiting"]);
    await run(s, { 2: [{ "day.js": DAY }] });
    expect(s.steps().map((x) => x.status)).toEqual(["done", "done"]);
    expect([s.on("price.js"), s.on("day.js"), s.on("package.json")]).toEqual([PRICE.trim(), DAY.trim(), PACKAGE.trim()]);
    expect(loadJob(s.db)!.status).toBe("done");
    expect(await page(s)).toMatch(/you allowed/i);
    expect(git(s.repo, "rev-parse", "main")).toBe(main);
    expect(alerts(s).at(-1)).toBe("ended");
    expect(git(s.repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("does not put it there when a command fails on the branch, and says so", async () => {
    const s = shop();
    await waiting(s, { "package.json": PACKAGE, "price.js": "export const price = (n) => n;\n" });
    await changehop(s, ["job", "allow", "1"], ["y"]);
    await run(s, {});
    expect(s.steps().map((x) => x.status)).toEqual(["question", "skipped"]);
    expect(s.steps()[0]!.why).toMatch(/You allowed it[\s\S]*test failed/);
    expect(s.on("price.js")).toBeNull();
    expect(loadJob(s.db)!.status).toBe("incomplete");
  });

  it("needs a person, a step that waits for exactly that, and a job that was not stopped", async () => {
    const s = shop();
    await waiting(s);
    expect((await changehop(s, ["job", "allow", "1"], ["y"], { env: { CLAUDECODE: "1" } })).out).toMatch(/person/);
    expect((await changehop(s, ["job", "allow", "1"], ["n"])).out).toMatch(/Nothing was allowed/);
    expect((await changehop(s, ["job", "allow", "2"], ["y"])).out).toMatch(/does not wait/);
    expect((await changehop(s, ["job", "allow", "9"], ["y"])).out).toMatch(/no step 9/);
    expect(s.steps().map((x) => x.status)).toEqual(["question", "skipped"]);
    s.db.prepare("UPDATE jobs SET status = 'stopped'").run();
    expect(() => allowStep(s.db, loadJob(s.db)!, 1)).toThrow(/stopped/);
  });

  it("does not count the time until the yes", async () => {
    const s = shop();
    await waiting(s);
    const long = 5 * 3_600_000;
    const ago = (iso: string) => new Date(Date.parse(iso) - long).toISOString();
    const j = loadJob(s.db)!;
    s.db.prepare("UPDATE jobs SET created_at = ?, finished_at = ?").run(ago(j.createdAt), ago(j.finishedAt!));
    await changehop(s, ["job", "allow", "1"], ["y"]);
    await run(s, { 2: [{ "day.js": DAY }] });
    expect(s.steps().map((x) => x.status)).toEqual(["done", "done"]);
  });
});

describe("starting the next step", () => {
  it("`next-run` starts nothing without a yes that is written down, and only once with it", async () => {
    const s = shop();
    s.db.prepare("INSERT INTO next_steps (worktree, to_agent, created_at, status) VALUES (?, 'antigravity', '2026-01-01T00:00:00.000Z', 'ready')").run(s.repo);
    const seq = openStep(s.db, s.repo)!.seq;
    const r = await changehop(s, ["next-run", String(seq)]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/said yes/);
    expect(s.started(1)).toBe(false);
  });
});

describe("the alert", () => {
  const publish = (s: Shop) => publishChange({ db: s.db, agentId: "claude-code", worktree: s.repo, root: s.repo }, { summary: "Renamed the zebra", reason: "r", files: [join(s.repo, "README.md")], endpoints: [{ method: "GET", path: "/a", request_shape: "none", response_shape: "{ id: number }", breaking: true }] });

  it("is queued when a change waits, also with notifications off, and holds only its kind", async () => {
    const s = withPhone(shop());
    await changehop(s, ["notify", "off"], ["y"]);
    publish(s);
    expect(alerts(s)).toEqual(["waiting"]);
    expect(JSON.stringify(s.db.prepare("SELECT * FROM phone_alerts").all())).not.toMatch(/zebra|claude/i);
  });

  it("is not queued in a project the phone is not on for, and is dropped after six hours", () => {
    const s = shop();
    publish(s);
    expect(alerts(s)).toEqual([]);
    withPhone(s);
    s.db.prepare("INSERT INTO phone_alerts (at, kind) VALUES (?, 'ended')").run(new Date(Date.now() - 7 * 3_600_000).toISOString());
    expect(alerts(s)).toEqual([]);
  });
});
