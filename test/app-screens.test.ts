// Phase 13, step 13d: what the Mac app's screens for requests, setup, projects and notifications need from the core.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approveChange } from "../src/core/changes.js";
import { listProjects } from "../src/core/install.js";
import { notifyWaiting, sendNotification } from "../src/core/notify.js";
import { ackUpdate } from "../src/core/updates.js";
import { recordRequest, reportWork, setCapture } from "../src/core/work.js";
import { recordTurn } from "../src/core/memory.js";
import { listCommands, setCommand } from "../src/core/projectcmds.js";
import { openReceipt, runReceipts } from "../src/core/receipt.js";
import { App, project, ready, type Made } from "./app-helpers.js";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

const ask = (m: Made, text: string, agentId = "claude-code") => recordRequest(m.db, { agentId, worktree: m.repo, text, source: "hook", conversation: `s-${agentId}` })!;
const report = (m: Made, items: unknown[], agentId = "claude-code") => reportWork({ db: m.db, agentId, worktree: m.repo }, { items });

describe("asked and done", () => {
  it("puts each request with what was said, what git shows, and what nobody asked for", async () => {
    const m = project();
    setCapture(m.db, true);
    const q = ask(m, "Let people cancel an order");
    writeFile(join(m.repo, "backend/cancel.js"), "cancel();\n");
    writeFile(join(m.repo, "backend/theme.js"), "dark();\n");
    writeFile(join(m.repo, "backend/quiet.js"), "quiet();\n");
    report(m, [
      { did: "Added cancelling", files: ["backend/cancel.js"], request: q.id },
      { did: "Wrote about it", files: ["README.md"], request: q.id },
      { did: "Changed the colours", files: ["backend/theme.js"], request: null },
    ]);
    m.publish({ files: ["backend/theme.js"] });
    const app = await ready(m);
    const r = await app.call("requests", m.repo);
    expect(r).toMatchObject({ capture: true, older: 0 });
    expect(r.asked).toHaveLength(1);
    const [a] = r.asked;
    expect(a).toMatchObject({ id: q.id, agent: { id: "claude-code", name: "Claude Code" }, text: "Let people cancel an order", source: "hook", state: "extra", tag: "1 extra" });
    expect(a.results.map((x: { kind: string; tag: string }) => [x.kind, x.tag])).toEqual([
      ["said", "Git shows the change"],
      ["said", "Git shows no change"],
      ["extra", "You did not ask for this"],
      ["unsaid", "Not explained"],
    ]);
    const [cancel, , theme, quiet] = a.results;
    expect(cancel).toMatchObject({ text: "Added cancelling", files: [{ path: "backend/cancel.js", confirmed: true }], undo: null });
    // The change that touched the same file, and words the person can paste.
    expect(theme).toMatchObject({ change: "c1", undo: expect.stringContaining("Changed the colours") });
    expect(theme.undo).toContain("backend/theme.js");
    expect(theme.undo).toContain("c1");
    expect(quiet).toMatchObject({ files: [{ path: "backend/quiet.js" }], text: expect.stringContaining("did not say why") });
  });

  it("says plainly when nothing was done, when work may still come, and when git cannot tell", async () => {
    const m = project();
    setCapture(m.db, true);
    ask(m, "First thing");
    ask(m, "Second thing");
    const app = await ready(m);
    const { asked } = await app.call("requests", m.repo);
    expect(asked.map((a: { text: string; state: string; tag: string }) => [a.text, a.state, a.tag])).toEqual([
      ["Second thing", "open", "Not reported yet"],
      ["First thing", "nothing", "No work"],
    ]);
    // A tree git no longer has: never "done", never "not done".
    m.db.prepare("UPDATE requests SET git_tree = NULL").run();
    report(m, [{ did: "Did the second", files: ["backend/app.js"], request: "q2" }]);
    const [second] = (await app.call("requests", m.repo)).asked;
    expect(second).toMatchObject({ state: "reported", results: [{ tag: "Git cannot tell", files: [{ confirmed: null }] }] });
  });

  it("files nobody explained are listed apart when two agents share the folder, without those an agent reported", async () => {
    const m = project();
    setCapture(m.db, true);
    ask(m, "Backend work");
    ask(m, "Frontend work", "cursor");
    writeFile(join(m.repo, "backend/told.js"), "told();\n");
    writeFile(join(m.repo, "backend/untold.js"), "untold();\n");
    report(m, [{ did: "Told", files: ["backend/told.js"], request: "q1" }]);
    const app = await ready(m);
    const r = await app.call("requests", m.repo);
    expect(r.unattributed).toEqual([{ worktree: m.repo, files: ["backend/untold.js"] }]);
  });

  it("keeps the newest 100 requests and says how many more there are", async () => {
    const m = project();
    for (let i = 0; i < 103; i++) recordRequest(m.db, { agentId: "cursor", worktree: m.repo, text: `Ask ${i}`, source: "typed" });
    const app = await ready(m);
    const r = await app.call("requests", m.repo);
    expect(r.asked).toHaveLength(100);
    expect(r.asked[0].text).toBe("Ask 102");
    expect(r.older).toBe(3);
  });
});

describe("setup", () => {
  it("marks what Repair setup can fix, and repairing fixes it", async () => {
    const m = project();
    const app = await ready(m);
    type Line = { mark: string; repair?: boolean; fix?: string };
    const lines = async (): Promise<Line[]> => (await app.call("doctor", m.repo)).sections.flatMap((s: { lines: Line[] }) => s.lines);
    rmSync(join(m.repo, ".mcp.json"));
    const broken = (await lines()).filter((l) => l.mark === "problem" && l.repair);
    expect(broken.length).toBeGreaterThan(0);
    for (const l of await lines()) if (l.mark !== "problem") expect(l.repair).toBeUndefined();
    await app.call("repair", m.repo);
    expect(existsSync(join(m.repo, ".mcp.json"))).toBe(true);
    expect((await lines()).filter((l) => l.mark === "problem" && l.repair)).toEqual([]);
  });

  it("the plan for a project that is there already says what adding an agent changes", async () => {
    const m = project();
    setCapture(m.db, true);
    const app = await ready(m);
    const fresh = makeRepo();
    await app.call("project.add", null, { folder: fresh, agents: ["claude-code"] });
    const plan = await app.call("project.plan", null, { folder: m.repo, agents: ["codex"] });
    expect(plan.already).toBe(true);
    const r = await app.call("project.add", null, { folder: m.repo, agents: ["codex"] });
    expect(new Set(r.files.filter((f: { action: string }) => f.action !== "unchanged").map((f: { path: string }) => f.path))).toEqual(new Set(plan.files.map((f: { path: string }) => f.path)));
    const row = (await app.call("projects")).projects.find((p: { path: string }) => p.path === m.repo);
    expect(row.agents.map((a: { id: string }) => a.id)).toContain("codex");
    expect(row.agents.map((a: { id: string }) => a.id)).toContain("claude-code");
  });
});

describe("a project whose folder is gone", () => {
  it("can be taken off the list by a person, and only then", async () => {
    const m = project();
    const other = project({ env: m.env });
    const app = await ready(m);
    await expect(app.call("project.forget", m.repo)).rejects.toThrow("still there");
    m.db.close();
    renameSync(m.repo, join(tempDir(), "elsewhere"));
    const locked = new App(m.env);
    await locked.hello();
    await expect(locked.call("project.forget", m.repo)).rejects.toThrow("locked");
    await expect(app.call("project.forget", "/nowhere/at/all")).rejects.toThrow("does not know this project");
    expect(await app.call("project.forget", m.repo)).toMatchObject({ path: m.repo });
    expect(listProjects(m.env).map((p) => p.root)).toEqual([other.repo]);
  });
});

describe("notifications", () => {
  async function showing(m: Made) {
    const app = await ready(m);
    await app.call("notifications.ready", null, { on: true });
    app.events.length = 0;
    return app;
  }
  const notices = (app: App) => app.events.filter((e) => e.event === "notice");

  it("names the change or the run a click opens, and no terminal command", async () => {
    const m = project();
    const app = await showing(m);
    const c = m.publish();
    notifyWaiting(m.db, c, undefined, m.env);
    sendNotification(m.db, "changehop: Cursor applied c1", "r3 on a branch.", m.env, { changeSeq: 1, runSeq: 3, terminal: "See changehop runs." });
    app.session.tick();
    const [waiting, ran] = notices(app);
    expect(waiting).toMatchObject({ change: "c1", run: null, body: expect.stringContaining("Zebra") });
    expect(waiting.body).not.toContain("changehop pending");
    expect(ran).toMatchObject({ change: "c1", run: "r3", body: "r3 on a branch." });
    // Locked: nothing says what it is about.
    const locked = new App(m.env);
    await locked.hello();
    await locked.call("notifications.ready", null, { on: true });
    locked.session.tick();
    locked.session.tick();
    for (const n of notices(locked)) expect(n).toMatchObject({ change: null, run: null });
    app.session.close();
    locked.session.close();
  });

  it("without the app, the text still says what to type", () => {
    const m = project();
    const log = join(m.env.CHANGEHOP_STATE_DIR!, "shown.txt");
    const script = join(m.env.CHANGEHOP_STATE_DIR!, "notify.sh");
    writeFileSync(script, `#!/bin/sh\necho "$2" >> "${log}"\n`, { mode: 0o755 });
    m.env.CHANGEHOP_NOTIFY_COMMAND = script;
    notifyWaiting(m.db, m.publish(), undefined, m.env);
    expect(readFileSync(log, "utf8")).toContain("Review it with changehop pending or the dashboard.");
  });

  it("each kind can be turned on and off", async () => {
    const m = project();
    const app = await showing(m);
    const kinds = async () => (await app.call("settings", m.repo)).notifications;
    expect(await kinds()).toEqual({ waiting: true, runs: true, late: false, receipts: true });
    await app.call("notifications", m.repo, { kind: "waiting", on: false });
    await app.call("notifications", m.repo, { kind: "late", on: true });
    expect(await kinds()).toEqual({ waiting: false, runs: true, late: true, receipts: true });
    await expect(app.call("notifications", m.repo, { kind: "everything", on: true })).rejects.toThrow("kind of notification");
    notifyWaiting(m.db, m.publish(), undefined, m.env);
    app.session.tick();
    expect(notices(app)).toEqual([]);
    app.session.close();
  });

  it("says once that an update is not picked up after an hour, only when asked to, and not when it was", async () => {
    const m = project();
    let now = Date.now();
    const app = await ready(m, { now: () => now });
    await app.call("notifications.ready", null, { on: true });
    m.publish();
    m.publish();
    approveChange(m.db, 1);
    approveChange(m.db, 2);
    ackUpdate(m.db, "cursor", "c2");
    for (const id of ["c1", "c2"]) ackUpdate(m.db, "antigravity", id);
    // The app looks now and then, not every second.
    const later = (minutes: number) => {
      now += minutes * 60_000;
      app.session.tick();
      app.session.tick();
      return notices(app).filter((n) => n.title.includes("picked up"));
    };
    expect(later(90)).toEqual([]);
    await app.call("notifications", m.repo, { kind: "late", on: true });
    const said = later(10);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ change: "c1", title: expect.stringContaining("c1"), body: expect.stringMatching(/has not confirmed c1, approved 2 hours ago/) });
    expect(said[0].body).not.toContain("c2");
    expect(later(60)).toHaveLength(1);
    await app.call("notice.done", m.repo, { id: said[0].id, shown: true });
    // A new start of the app does not say it again.
    app.session.close();
    const again = new App(m.env, app.key, { now: () => now });
    await again.hello();
    await again.act("unlock", null);
    await again.call("notifications.ready", null, { on: true });
    now += 60 * 60_000;
    again.session.tick();
    again.session.tick();
    expect(notices(again).filter((n) => n.title.includes("picked up"))).toEqual([]);
    again.session.close();
  });
});

describe("the receipt", () => {
  const FAILS = "echo 'not ok 1 - can be cancelled'; exit 1";
  function finished(m: Made): number {
    setCapture(m.db, true);
    setCommand(m.db, { kind: "test", folder: "", command: FAILS, timeoutSec: 60, afterAgent: true });
    ask(m, "Let people cancel an order");
    writeFile(join(m.repo, "backend/cancel.js"), "cancel();\n");
    writeFile(join(m.repo, "backend/theme.js"), "dark();\n");
    recordTurn(m.db, "claude-code", m.repo, { session: "s-claude-code", ended: "finished", lastMessage: "All done, tests pass." });
    return openReceipt(m.db, { agentId: "claude-code", worktree: m.repo, session: "s-claude-code", background: false, env: {} })!;
  }

  it("comes with the request it is about, also while the commands run", async () => {
    const m = project();
    const seq = finished(m);
    const app = await ready(m);
    let [r] = (await app.call("requests", m.repo)).receipts;
    expect(r).toMatchObject({ seq, running: true, requests: ["q1"], agent: { name: "Claude Code" }, message: "All done, tests pass." });
    runReceipts(m.db, m.repo, {});
    [r] = (await app.call("requests", m.repo)).receipts;
    expect(r).toMatchObject({ seq, running: false, short: "test failed, 1 file nothing you asked points to" });
    expect(r.look[0]).toMatchObject({ text: expect.stringContaining("test: failed"), lines: ["not ok 1 - can be cancelled"] });
    expect(r.look[1]).toMatchObject({ text: expect.stringContaining("backend/theme.js"), lines: [] });
    expect(r.notProven.at(-1)).toContain("what you wanted");
  });

  it("tells the app where a notification leads, and nothing while it is locked", async () => {
    const m = project();
    const app = await ready(m);
    await app.call("notifications.ready", null, { on: true });
    app.session.tick();
    const seq = finished(m);
    runReceipts(m.db, m.repo, app.env);
    app.session.tick();
    const e = app.events.find((x) => x.event === "notice")!;
    expect(e).toMatchObject({ receipt: seq, title: "changehop: Claude Code says it is done" });
    expect(e.body).toContain("test failed");
    expect(e.body).not.toContain("cancel an order");
    app.session.close();
  });

  it("a command set in the app runs after an agent too, and receipts can be turned off", async () => {
    const m = project();
    setCommand(m.db, { kind: "test", folder: "", command: "npm test", timeoutSec: 60 });
    const app = await ready(m);
    expect((await app.call("commands", m.repo)).commands[0].afterAgent).toBe(false);
    await app.act("command.set", m.repo, { kind: "test", command: "npm test" });
    expect(listCommands(m.db)[0]!.afterAgent).toBe(true);
    expect((await app.call("settings", m.repo))).toMatchObject({ receipts: true, notifications: { receipts: true } });
    await app.call("receipts", m.repo, { on: false });
    expect((await app.call("settings", m.repo)).receipts).toBe(false);
  });
});
