// Phase 13, step 13a: what the Mac app can read and do once a person has proved to be there.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_LINE } from "../src/app/serve.js";
import { main } from "../src/cli/main.js";
import { setPassphrase, untrustedApprovals } from "../src/core/approval.js";
import { getMode, logDecision, setMode } from "../src/core/auto.js";
import { approveChange, loadChange } from "../src/core/changes.js";
import { getContext } from "../src/core/context.js";
import { addToStory } from "../src/core/projectstory.js";
import { addDecision, listDecisions } from "../src/core/decisions.js";
import { listProjects } from "../src/core/install.js";
import { lastNotification, notifyWaiting, sendNotification } from "../src/core/notify.js";
import { setCommand } from "../src/core/projectcmds.js";
import { listUpdates } from "../src/core/updates.js";
import { App, project, ready, type Made } from "./app-helpers.js";
import { git, makeRepo, tempDir, until, writeFile } from "./helpers.js";
import { BIN } from "./run-helpers.js";

const status = (m: Made, seq = 1) => loadChange(m.db, seq)!.status;

async function cli(m: Made, args: string[], extra: Record<string, unknown> = {}) {
  let out = "";
  const code = await main(args, { cwd: m.repo, env: m.env, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra });
  return { code, out };
}

describe("reading", () => {
  it("shows a waiting change with everything the decision needs", async () => {
    const m = project();
    m.publish({ summary: "fullName instead of name.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }] });
    const app = await ready(m);
    const s = await app.call("summary", m.repo);
    expect(s).toMatchObject({ mode: "manual", waiting: 1, locked: false, changes: [{ id: "c1", breaking: true, about: "GET /api/users/:id", from: { name: "Claude Code" } }] });
    const c = await app.call("change", m.repo, { id: "c1" });
    expect(c).toMatchObject({ id: "c1", reason: "Giraffe reason.", files: ["backend/app.js"], tests: null, testsNote: "No test command is set, so nothing was run.", canUndo: false });
    expect(c.breaks).toMatchObject([{ file: "frontend/app.js", line: 1 }]);
    expect(c.targets.length).toBeGreaterThan(0);
    for (const [call, params] of [["changes", {}], ["code", { id: "c1" }], ["mode", {}], ["runs", {}], ["requests", {}], ["memory", {}], ["doctor", {}], ["commands", {}], ["settings", {}], ["project.removal", {}]] as const) {
      expect(await app.call(call, m.repo, params)).toBeTypeOf("object");
    }
  });

  it("compares fields with the last approved version, and says nothing where there is none", async () => {
    const m = project();
    const users = (response_shape: string) => ({ endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape, breaking: true }] });
    m.publish(users("{ id: number; name: string; age: number }"));
    approveChange(m.db, 1);
    m.publish(users("{ id: number; age?: number; fullName: string }"));
    m.publish({ endpoints: [{ method: "GET", path: "/api/raw", request_shape: "none", response_shape: "User[]", breaking: false }] });
    const app = await ready(m);
    const [e] = (await app.call("change", m.repo, { id: "c2" })).endpoints;
    expect(e).toMatchObject({ comparedWith: "c1", note: expect.stringContaining("removes name; adds fullName; changes the type of age"), request: { fields: [] } });
    expect(e.response.fields).toEqual([
      { name: "id", type: "number", state: "same", was: null },
      { name: "name", type: "string", state: "removed", was: null },
      { name: "age", type: "number (optional)", state: "changed", was: "number" },
      { name: "fullName", type: "string", state: "added", was: null },
    ]);
    const [raw] = (await app.call("change", m.repo, { id: "c3" })).endpoints;
    expect(raw).toMatchObject({ comparedWith: null, response: { text: "User[]", fields: null } });
  });

  it("Show code leaves out secrets and secret files", async () => {
    const m = project();
    const token = `ghp_${"a1B2".repeat(9)}`;
    writeFile(join(m.repo, ".env"), "SHOP_PASSWORD=kangaroo-court-77\n");
    appendFileSync(join(m.repo, "backend/app.js"), `const t = "${token}"; const p = "kangaroo-court-77";\n`);
    m.publish();
    const app = await ready(m);
    const r = await app.call("code", m.repo, { id: "c1" });
    expect(r.files[0].diff).toContain("+const t =");
    expect(r.files[0].note).toContain("looked like a secret was removed");
    expect(app.sent.join("\n")).not.toContain(token);
    expect(app.sent.join("\n")).not.toContain("kangaroo-court-77");
  });

  it("answers every mistake with a problem and a next step, and goes on", async () => {
    const m = project();
    const app = await ready(m);
    for (const line of ["not json", "[1]", "null", "x".repeat(MAX_LINE + 1)]) await app.session.handle(line);
    const bad = app.sent.slice(-4).map((l) => JSON.parse(l));
    for (const a of bad) expect(a).toEqual({ id: null, ok: false, error: { problem: expect.stringMatching(/./), next: expect.stringMatching(/./) } });
    for (const [call, params] of [["change", {}], ["change", { id: "c99" }], ["code", { id: "zz" }], ["run", { id: "r9" }], ["brief", {}], ["capture", {}], ["memory.keep", { id: "m9" }], ["nonsense", {}]] as const) {
      await expect(app.call(call, m.repo, params)).rejects.toMatchObject({ problem: expect.stringMatching(/./), next: expect.stringMatching(/./) });
    }
    expect(await app.call("summary", m.repo)).toMatchObject({ waiting: 0 });
  });
});

describe("deciding", () => {
  it("rejects with a note that only the publisher sees", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const r = await app.act("reject", m.repo, { id: "c1", seen, note: "Keep name." });
    expect(r).toMatchObject({ backTo: { name: "Claude Code" } });
    expect(loadChange(m.db, 1)).toMatchObject({ status: "rejected", rejectReason: "Keep name." });
    expect(listUpdates(m.db, "cursor")).toEqual([]);
  });

  it("never picks a side: a contradiction must be named, and the loser is refused", async () => {
    const m = project();
    const route = (shape: string) => ({ endpoints: [{ method: "GET", path: "/api/x", request_shape: "none", response_shape: shape, breaking: true }] });
    m.publish(route("{ a: string }"));
    m.publish(route("{ a: number }"), "cursor");
    const app = await ready(m);
    const { seen, contradictions } = await app.call("change", m.repo, { id: "c1" });
    expect(contradictions).toMatchObject([{ id: "c2" }]);
    await expect(app.begin("approve", m.repo, { id: "c1", seen })).rejects.toThrow("c1 contradicts c2");
    const b = await app.begin("approve", m.repo, { id: "c1", seen, over: ["c2"], to: "all" });
    expect(b.say).toContain("refuse c2");
    const r = await app.act("approve", m.repo, { id: "c1", seen, over: ["c2"], to: "all" });
    expect(r.refused).toEqual(["c2"]);
    expect([status(m, 1), status(m, 2)]).toEqual(["approved", "rejected"]);
  });

  it("sends only to the agents chosen, and to one more later", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    let { seen } = await app.call("change", m.repo, { id: "c1" });
    await expect(app.begin("approve", m.repo, { id: "c1", seen, to: ["claude-code"] })).rejects.toThrow("the one that published the change");
    await expect(app.begin("approve", m.repo, { id: "c1", seen, to: ["nobody"] })).rejects.toThrow("an agent this project does not have");
    await app.act("approve", m.repo, { id: "c1", seen, to: [] });
    expect(listUpdates(m.db, "cursor")).toEqual([]);
    ({ seen } = await app.call("change", m.repo, { id: "c1" }));
    await app.act("send", m.repo, { id: "c1", seen, to: "cursor" });
    expect(listUpdates(m.db, "cursor").map((u) => u.id)).toEqual(["c1"]);
  });

  it("hands off exactly the brief that was shown, and no other", async () => {
    const m = project();
    const app = await ready(m);
    await expect(app.begin("handoff", m.repo, { seen: "made up" })).rejects.toThrow("has not shown this brief");
    const b = await app.call("brief", m.repo, { to: "cursor", task: "Add a pay button" });
    addDecision(m.db, { decision: "Added after the brief was read" });
    await app.act("handoff", m.repo, { seen: b.seen });
    const got = getContext({ db: m.db, agentId: "cursor", worktree: m.repo, root: m.repo }, {});
    expect(got).toContain("Add a pay button");
    expect(got.match(/Handoff from the person[\s\S]*/)![0]).not.toContain("Added after the brief was read");
  });

  it("a brief names waiting changes, so the person is told", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const b = await app.call("brief", m.repo, { to: "cursor", from: "claude-code" });
    if (b.text.includes("Zebra")) expect(b.reveals).toMatchObject([{ id: "c1" }]);
    else expect(b.reveals).toEqual([]);
    // Its own waiting change is no news to the agent that published it.
    const own = await app.call("brief", m.repo, { to: "claude-code" });
    expect(own.text).toContain("Zebra");
    expect(own.reveals).toEqual([]);
  });
});

describe("memory and decisions", () => {
  const withDecision = async (pass?: string) => {
    const m = project();
    if (pass) setPassphrase(m.db, pass, null);
    m.publish({ decisions: [{ decision: "Dates are ISO strings", why: "One format" }] });
    const app = new App(m.env);
    await app.hello();
    await app.pair(m.repo, pass ? { passphrase: pass } : {});
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    await app.act("approve", m.repo, { id: "c1", seen, to: "all" }, pass ? { passphrase: pass } : {});
    return { m, app };
  };

  it("correcting a change's decision keeps the change, and its signature, as approved", async () => {
    const { m, app } = await withDecision("correct horse battery");
    const [d] = (await app.call("memory", m.repo)).decisions;
    expect(d).toMatchObject({ byYou: false, change: "c1", text: "Dates are ISO strings" });
    const r = await app.act("decision.edit", m.repo, { ref: d.ref, seen: d.seen, text: "Dates are epoch milliseconds" });
    expect(listDecisions(m.db)).toMatchObject([{ id: r.ref, by: "person", decision: "Dates are epoch milliseconds", why: "One format" }]);
    expect((await app.call("change", m.repo, { id: "c1" })).decisions).toMatchObject([{ decision: "Dates are ISO strings" }]);
    expect(untrustedApprovals(m.db)).toEqual([]);
    const context = getContext({ db: m.db, agentId: "cursor", worktree: m.repo, root: m.repo }, { section: "decisions" });
    expect(context).toContain("epoch milliseconds");
    expect(context).not.toContain("ISO strings");
    // Deleting the correction does not bring the wrong one back.
    const [mine] = (await app.call("memory", m.repo)).decisions;
    await app.act("decision.delete", m.repo, { ref: mine.ref, seen: mine.seen });
    expect(listDecisions(m.db)).toEqual([]);
  });

  it("deleting a change's decision hides it; one edited meanwhile is refused", async () => {
    const { m, app } = await withDecision();
    const own = addDecision(m.db, { decision: "Money is cents" });
    const list = (await app.call("memory", m.repo, { query: "dates" })).decisions;
    expect(list).toHaveLength(1);
    await app.act("decision.delete", m.repo, { ref: list[0].ref, seen: list[0].seen });
    expect(listDecisions(m.db).map((d) => d.id)).toEqual([own.id]);
    expect((await app.call("change", m.repo, { id: "c1" })).decisions).toHaveLength(1);
    const [mine] = (await app.call("memory", m.repo)).decisions;
    m.db.prepare("UPDATE decisions SET decision = 'Money is floats' WHERE seq = ?").run(own.seq);
    await expect(app.act("decision.delete", m.repo, { ref: mine.ref, seen: mine.seen })).rejects.toThrow("The decision changed after you looked at it");
    await expect(app.act("decision.edit", m.repo, { ref: mine.ref, seen: mine.seen, text: "x" })).rejects.toThrow("The decision changed after you looked at it");
  });

  it("refuses to save a secret in a correction, and does not repeat it", async () => {
    const { m, app } = await withDecision();
    const [d] = (await app.call("memory", m.repo)).decisions;
    await expect(app.act("decision.edit", m.repo, { ref: d.ref, seen: d.seen, text: "Use password=hunter2hunter2" })).rejects.toThrow("looks like it contains");
    expect(listDecisions(m.db)[0]!.decision).toBe("Dates are ISO strings");
  });

  it("shows the whole story, and corrects and deletes a line about the past", async () => {
    const { m, app } = await withDecision();
    const p = addToStory(m.db, "built", "A price list", undefined, m.repo);
    const read = async (query = "") => (await app.call("memory", m.repo, { query })).story as Array<{ id: string; part: string; text: string; source: string; change: string | null; seen: string | null }>;
    const lines = await read();
    expect(lines.map((l) => l.part)).toEqual(["built", "built", "decision"]);
    expect(lines.find((l) => l.id === "c1")).toMatchObject({ change: "c1", seen: null });
    expect(lines.find((l) => l.text === "Dates are ISO strings")).toMatchObject({ change: "c1", source: expect.stringMatching(/^change c1 by /) });
    const [found] = await read("price");
    expect(found).toMatchObject({ id: p.id, byYou: true });
    await app.act("past.edit", m.repo, { id: p.id, seen: found!.seen, text: "A price list as PDF", why: null });
    const [now] = await read("price");
    expect(now!.text).toBe("A price list as PDF");
    await expect(app.act("past.delete", m.repo, { id: p.id, seen: found!.seen })).rejects.toThrow("changed after you looked at it");
    await app.act("past.delete", m.repo, { id: p.id, seen: now!.seen });
    expect(await read("price")).toEqual([]);
    expect((await app.call("story.keep", m.repo, { id: "c1" })).id).toBe("c1");
  });

  it("does not touch a line about the past that still waits", async () => {
    const { m, app } = await withDecision();
    const { id } = addToStory(m.db, "built", "A price list", undefined, m.repo);
    m.db.exec("UPDATE past_lines SET state = 'waiting'");
    const r = await app.call("memory", m.repo);
    expect(r.waiting).toBe(1);
    expect(JSON.stringify(r)).not.toContain("price list");
    for (const act of ["past.edit", "past.delete"]) await expect(app.act(act, m.repo, { id, seen: "x", text: "y" })).rejects.toThrow("still waits for you");
    await expect(app.call("story.keep", m.repo, { id })).rejects.toThrow("There is no line");
  });

  it("the command line can do the same, for a person only", async () => {
    const { m } = await withDecision();
    const own = addDecision(m.db, { decision: "Money is cents", why: "No rounding" });
    expect((await cli(m, ["decisions"])).out).toContain(`d${own.seq}`);
    expect((await cli(m, ["decision", "edit", own.id, "Money is integer cents"])).out).toContain(`Saved as ${own.id}: Money is integer cents (why: No rounding).`);
    const theirs = listDecisions(m.db).find((d) => d.by === "c1")!;
    expect((await cli(m, ["decision", "delete", `d${theirs.seq}`], { ask: async () => "n" })).out).toContain("Nothing changed.");
    expect((await cli(m, ["decision", "delete", `d${theirs.seq}`], { ask: async () => "y" })).out).toContain("No agent is given");
    expect(listDecisions(m.db).map((d) => d.id)).toEqual([own.id]);
    expect((await cli(m, ["decision", "delete", own.id], { ask: async () => "y", env: { ...m.env, CLAUDECODE: "1" } })).out).toContain("coding agent's shell");
    expect((await cli(m, ["decision", "delete", own.id, "--files", "a"])).code).toBe(1);
    expect((await cli(m, ["decision", "edit", "d99", "x"])).out).toContain("There is no decision d99");
    expect(listDecisions(m.db)).toHaveLength(1);
  });
});

describe("the mode", () => {
  it("automatic mode says what is missing, one thing at a time, and manual needs no proof", async () => {
    const m = project();
    const app = await ready(m);
    await expect(app.call("mode.plan", m.repo)).rejects.toThrow("No test command is set");
    await app.act("command.set", m.repo, { kind: "test", command: "node --version" });
    setPassphrase(m.db, "correct horse battery", null);
    await expect(app.call("mode.plan", m.repo)).rejects.toThrow("An approval passphrase is set");
    await expect(app.begin("mode.automatic", m.repo, { seen: "x" })).rejects.toThrow("An approval passphrase is set");
    expect(getMode(m.db)).toBe("manual");
    setMode(m.db, "automatic", "test");
    const locked = new App(m.env);
    await locked.hello();
    expect(await locked.call("stop", m.repo)).toMatchObject({ wasAutomatic: true, mode: "manual" });
    setMode(m.db, "automatic", "test");
    await locked.call("mode.manual", m.repo);
    expect(getMode(m.db)).toBe("manual");
  });

  it("runs the person's commands without holding up Stop, and says what they did", async () => {
    const m = project();
    const app = await ready(m, { self: { command: process.execPath, args: [BIN] } });
    const started = join(m.env.CHANGEHOP_STATE_DIR!, "started");
    const go = join(m.env.CHANGEHOP_STATE_DIR!, "go");
    setCommand(m.db, { kind: "test", folder: "", command: `touch "${started}"; while [ ! -f "${go}" ]; do sleep 0.05; done; exit 3`, timeoutSec: 30 });
    const running = app.call("test", m.repo);
    await until(() => existsSync(started), "the tests to start");
    await expect(app.call("test", m.repo)).rejects.toThrow("already running");
    expect(await app.call("stop", m.repo)).toMatchObject({ mode: "manual" });
    writeFileSync(go, "");
    expect(await running).toMatchObject({ exitCode: 1, text: "Your commands failed.", run: { ok: false } });
  });
});

describe("undo", () => {
  it("is offered for automatic approvals that can still be undone, and for nothing else", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    await app.act("approve", m.repo, { id: "c1", seen });
    expect((await app.call("mode", m.repo)).decisions).toEqual([]);
    // As changehop marks what it approved by itself.
    m.db.prepare("UPDATE changes SET auto_approved = 1 WHERE seq = 1").run();
    logDecision(m.db, { action: "approved", changeSeq: 1, reason: "Nothing in it is risky." });
    logDecision(m.db, { action: "ran", changeSeq: 1, reason: "Started an agent." });
    const said = async () => (await app.call("mode", m.repo)).decisions.map((d: { action: string; canUndo: boolean }) => [d.action, d.canUndo]);
    expect(await said()).toEqual([["ran", false], ["approved", true]]);
    const now = await app.call("change", m.repo, { id: "c1" });
    expect(now.canUndo).toBe(true);
    expect(await app.act("undo", m.repo, { id: "c1", seen: now.seen })).toMatchObject({ id: "c1", text: expect.stringContaining("Undid c1") });
    expect(await said()).toEqual([["undone", false], ["ran", false], ["approved", false]]);
  });
});

describe("projects", () => {
  it("shows every file before it writes one, then adds the project", async () => {
    const m = project();
    const app = await ready(m);
    const fresh = makeRepo();
    writeFile(join(fresh, "package.json"), '{"scripts":{"test":"node --test"}}\n');
    const plan = await app.call("project.plan", null, { folder: fresh, agents: ["claude-code", "cursor"] });
    expect(git(fresh, "status", "--porcelain").trim()).toBe("?? package.json");
    expect(existsSync(join(fresh, ".changehop"))).toBe(false);
    expect(listProjects(m.env).map((p) => p.root)).not.toContain(fresh);
    const r = await app.call("project.add", null, { folder: fresh, agents: ["claude-code", "cursor"] });
    const written = r.files.filter((f: { action: string }) => f.action !== "unchanged").map((f: { path: string }) => f.path);
    expect(new Set(written)).toEqual(new Set(plan.files.map((f: { path: string }) => f.path)));
    expect((await app.call("projects")).projects.map((p: { path: string }) => p.path)).toContain(r.path);
    await expect(app.call("project.add", null, { folder: tempDir(), agents: ["claude-code"] })).rejects.toThrow();
    await expect(app.call("project.add", null, { folder: fresh, agents: [] })).rejects.toThrow("at least one agent");
  });

  it("finds a moved project again, and does not take another folder for it", async () => {
    const m = project();
    const app = await ready(m);
    const moved = join(tempDir(), "moved");
    m.db.close();
    renameSync(m.repo, moved);
    expect((await app.call("projects")).projects).toMatchObject([{ path: m.repo, found: false, problem: { next: expect.stringContaining("Locate") } }]);
    await expect(app.call("project.locate", m.repo, { folder: makeRepo() })).rejects.toThrow("changehop's data is not in");
    const r = await app.call("project.locate", m.repo, { folder: moved });
    const list = (await app.call("projects")).projects;
    expect(list).toMatchObject([{ path: r.path, found: true, pairing: "here" }]);
  });

  it("the removal preview deletes nothing; removing keeps the data unless asked", async () => {
    const m = project();
    const app = await ready(m);
    const before = git(m.repo, "status", "--porcelain", "--ignored");
    const config = readFileSync(join(m.repo, ".mcp.json"), "utf8");
    const plan = await app.call("project.removal", m.repo);
    expect(plan.files.map((f: { path: string }) => f.path)).toContain(join(m.repo, ".mcp.json"));
    expect(git(m.repo, "status", "--porcelain", "--ignored")).toBe(before);
    expect(readFileSync(join(m.repo, ".mcp.json"), "utf8")).toBe(config);
    await expect(app.act("project.remove", m.repo, { seen: "something else" })).rejects.toThrow("What would be removed changed");
    m.db.close();
    await app.act("project.remove", m.repo, { seen: plan.seen });
    expect(existsSync(join(m.repo, ".mcp.json"))).toBe(false);
    expect(existsSync(join(m.repo, ".changehop", "changehop.db"))).toBe(true);
    expect(listProjects(m.env)).toEqual([]);
  });

  it("removing with the data deletes it", async () => {
    const m = project();
    const app = await ready(m);
    const { seen } = await app.call("project.removal", m.repo);
    m.db.close();
    await app.act("project.remove", m.repo, { seen, data: true });
    expect(existsSync(join(m.repo, ".changehop"))).toBe(false);
  });

  it("one broken project does not hide the others", async () => {
    const one = project();
    const two = project({ env: one.env });
    const app = await ready(one);
    two.db.close();
    for (const f of ["changehop.db", "changehop.db-wal", "changehop.db-shm"]) rmSync(join(two.repo, ".changehop", f), { force: true });
    writeFileSync(join(two.repo, ".changehop", "changehop.db"), "this is not a database, and long enough to be read as a header of one.........................");
    const list = (await app.call("projects")).projects;
    expect(list.find((p: { path: string }) => p.path === one.repo)).toMatchObject({ problem: null, waiting: 0 });
    expect(list.find((p: { path: string }) => p.path === two.repo).problem).toMatchObject({ problem: expect.any(String), next: expect.any(String) });
  });
});

describe("events and notifications", () => {
  it("says when something changed, once, and stays quiet otherwise", async () => {
    const m = project();
    const app = await ready(m);
    app.session.tick();
    app.events.length = 0;
    app.session.tick();
    expect(app.events).toEqual([]);
    m.publish();
    app.session.tick();
    app.session.tick();
    expect(app.events).toMatchObject([{ event: "changed", project: m.repo, waiting: 1, text: expect.stringMatching(/./) }]);
    // Its own writes too.
    app.events.length = 0;
    await app.call("decision.add", m.repo, { text: "Money is cents" });
    app.session.tick();
    expect(app.events).toHaveLength(1);
  });

  it("the app gets the notification instead of the system, without contents while locked", async () => {
    const m = project();
    m.env.CHANGEHOP_NOTIFY_COMMAND = "false";
    const c = m.publish();
    const app = new App(m.env);
    await app.hello();
    await app.call("notifications.ready", null, { on: true });
    notifyWaiting(m.db, c, undefined, m.env);
    expect(lastNotification(m.db)).toMatchObject({ handed: true });
    app.session.tick();
    const [n] = app.events.filter((e) => e.event === "notice");
    expect(n).toMatchObject({ project: m.repo, change: null });
    expect(app.sent.join("\n")).not.toMatch(/Zebra/);
    expect(await app.call("notice.done", m.repo, { id: n.id, shown: true })).toEqual({ known: true });
    expect(lastNotification(m.db)).toMatchObject({ ok: true });
    expect(await app.call("notice.done", m.repo, { id: n.id, shown: true })).toEqual({ known: false });
    await app.pair(m.repo);
    notifyWaiting(m.db, c, undefined, m.env);
    app.session.tick();
    expect(app.events.at(-1)).toMatchObject({ event: "notice", change: "c1", body: expect.stringContaining("Zebra") });
    app.session.close();
  });

  it("changehop shows it itself when the app could not, and when the app is gone or crashed", async () => {
    const m = project();
    const log = join(m.env.CHANGEHOP_STATE_DIR!, "shown.txt");
    const script = join(m.env.CHANGEHOP_STATE_DIR!, "notify.sh");
    writeFileSync(script, `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 });
    m.env.CHANGEHOP_NOTIFY_COMMAND = script;
    const shown = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
    const app = new App(m.env);
    await app.hello();
    await app.call("notifications.ready", null, { on: true });
    sendNotification(m.db, "one", "b", m.env);
    app.session.tick();
    expect(shown()).toEqual([]);
    await app.call("notice.done", m.repo, { id: app.events.at(-1).id, shown: false });
    expect(shown()).toEqual(["one"]);
    app.session.close();
    sendNotification(m.db, "two", "b", m.env);
    // A crash leaves the file behind; its process id may be another program's by now.
    const other = spawn("sleep", ["30"]);
    mkdirSync(m.env.CHANGEHOP_STATE_DIR!, { recursive: true });
    writeFileSync(join(m.env.CHANGEHOP_STATE_DIR!, "app.json"), JSON.stringify({ pid: other.pid, at: "then" }));
    sendNotification(m.db, "three", "b", m.env);
    other.kill();
    expect(shown()).toEqual(["one", "two", "three"]);
  });
});

describe("changehop app", () => {
  it("says whether it is paired, and `serve` is not for a terminal", async () => {
    const m = project();
    expect((await cli(m, ["app"])).out).toContain("not paired on this computer");
    await ready(m);
    const r = await cli(m, ["app"]);
    expect(r.out).toContain("is paired since");
    expect(r.out).toContain(`It can approve changes in ${m.repo}.`);
    m.db.prepare("UPDATE app_key SET public_key = 'AAAA'").run();
    expect((await cli(m, ["app"])).out).toContain("another key is stored");
    expect((await cli(m, ["doctor"])).out).toContain("not the one paired on this Mac");
    expect((await cli(m, ["app", "serve"])).out).toContain("not a command to type");
    expect((await cli(m, ["app", "nonsense"])).code).toBe(1);
  });

  it("the real process ends when the app closes the pipe, or on SIGTERM, and says it no longer shows notifications", async () => {
    const m = project();
    const file = join(m.env.CHANGEHOP_STATE_DIR!, "app.json");
    for (const end of [(c: ReturnType<typeof spawn>) => c.stdin!.end(), (c: ReturnType<typeof spawn>) => c.kill("SIGTERM")]) {
      const child = spawn(process.execPath, [BIN, "app", "serve"], { cwd: "/", env: { ...m.env, PATH: "/usr/bin:/bin" } });
      const done = new Promise((resolve) => child.on("exit", resolve));
      child.stdin.write('{"id":1,"call":"hello","params":{"protocol":1}}\n{"id":2,"call":"notifications.ready","params":{"on":true}}\n');
      await until(() => existsSync(file), "the app's file");
      sendNotification(m.db, "handed", "b", m.env);
      expect(lastNotification(m.db)).toMatchObject({ handed: true });
      end(child);
      expect(await done).toBe(0);
      expect(existsSync(file)).toBe(false);
    }
  });

  it("an approval made in the app is the same as one made in the terminal", async () => {
    const m = project();
    m.publish();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    await app.act("approve", m.repo, { id: "c1", seen, to: "all" });
    approveChange(m.db, 2);
    const strip = (seq: number) => {
      const { status, approvedAutomatically, rejectReason } = loadChange(m.db, seq) as unknown as Record<string, unknown>;
      return { status, approvedAutomatically, rejectReason };
    };
    expect(strip(1)).toEqual(strip(2));
    expect(spawnSync(process.execPath, [BIN, "log"], { cwd: m.repo, env: m.env, encoding: "utf8" }).status).toBe(0);
  });
});
