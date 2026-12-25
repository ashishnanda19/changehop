// Phase 12: the guided `changehop init`, and export and import of project memory.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/cli/hook.js";
import { main, type Io } from "../src/cli/main.js";
import { listAgents } from "../src/core/agents.js";
import { openDatabase } from "../src/core/db.js";
import { addDecision } from "../src/core/decisions.js";
import { doctor } from "../src/core/doctor.js";
import { listMemories, saveProgress, soloEnabled } from "../src/core/memory.js";
import { captureEnabled } from "../src/core/work.js";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

const dbOf = (repo: string) => openDatabase(join(repo, ".changehop", "changehop.db"));

/** Answers in order; Enter ("") once they run out. */
async function cli(repo: string, args: string[], answers: string[] = [], over: Partial<Io> & { home?: string } = {}) {
  let out = "";
  const asked: string[] = [];
  const { home = tempDir(), ...rest } = over;
  const code = await main(args, {
    cwd: repo,
    env: { PATH: "/usr/bin:/bin", HOME: home },
    interactive: true,
    out: (t) => (out += t),
    err: (t) => (out += t),
    ask: async (q) => (asked.push(q), answers.shift() ?? ""),
    ...rest,
  });
  return { code, out, asked };
}

function homeWith(...folders: string[]): string {
  const home = tempDir();
  for (const f of folders) mkdirSync(join(home, f), { recursive: true });
  return home;
}

describe("guided init", () => {
  it("needs only Enter: it sets up the agents found on this computer and keeps nothing extra", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init"], [], { home: homeWith(".claude", ".codex") });
    expect(r.code).toBe(0);
    expect(r.asked.length).toBeLessThanOrEqual(3);
    expect(r.out).toMatch(/1\. Claude Code +\(found on this computer\)/);
    const db = dbOf(repo);
    expect(listAgents(db).map((a) => a.id)).toEqual(["claude-code", "codex"]);
    expect([soloEnabled(db), captureEnabled(db)]).toEqual([false, false]);
    db.close();
    expect(existsSync(join(repo, ".cursor"))).toBe(false);
    const steps = r.out.split("Next:")[1]!.match(/^ {2}\d\./gm)!;
    expect(steps.length).toBeLessThanOrEqual(6);
    expect(r.out).toContain("changehop doctor");
    // Later, a plain init refreshes these two only, and asks nothing.
    const again = await cli(repo, ["init"]);
    expect(again.asked).toEqual([]);
    expect(existsSync(join(repo, ".cursor"))).toBe(false);
  });

  it("one agent at a time, with a yes: solo mode and capture are on, and their hooks installed", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init"], ["1 2", "1", "y"]);
    const db = dbOf(repo);
    expect([soloEnabled(db), captureEnabled(db)]).toEqual([true, true]);
    db.close();
    expect(r.out).toMatch(/Shared: what you type to the agents[\s\S]*on this computer/);
    expect(readFileSync(join(repo, ".claude/settings.local.json"), "utf8")).toContain("hook prompt");
  });

  it("side by side: writes the folders file, and says what is wrong with an answer instead of asking for ever", async () => {
    const repo = makeRepo();
    writeFile(join(repo, "backend/app.js"), "x\n");
    writeFile(join(repo, "frontend/app.js"), "x\n");
    const r = await cli(repo, ["init"], ["claude-code, grok-build, antigravity", "2", "./backend/", "../elsewhere", "backend"]);
    expect(JSON.parse(readFileSync(join(repo, "changehop.config.json"), "utf8"))).toEqual({ lanes: { "claude-code": ["backend"] } });
    expect(r.out).toMatch(/no folder "\.\.\/elsewhere"/);
    expect(r.out).toMatch(/backend is already Claude Code's/);
    expect(r.asked.join("")).not.toMatch(/Turn this on/);
    expect((await cli(repo, ["lanes"])).out).toContain("backend");
    // Taking changehop out leaves that shared file, and says so.
    expect((await cli(repo, ["remove"], ["n"])).out).toMatch(/Kept .*changehop\.config\.json/);
    expect(existsSync(join(repo, "changehop.config.json"))).toBe(true);
  });

  it("an answer it does not understand means the default, never a yes", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init"], ["banana", "9", "sure"], { home: homeWith(".claude") });
    expect(r.out).toMatch(/"banana" is not a list of numbers/);
    const db = dbOf(repo);
    expect(listAgents(db).map((a) => a.id)).toEqual(["claude-code"]);
    expect(soloEnabled(db)).toBe(false);
    db.close();
  });

  it("asks nothing with --yes, --agents, without a terminal, or in an agent's shell", async () => {
    for (const [args, over] of [
      [["init", "--yes"], {}],
      [["init", "--agents", "claude-code"], {}],
      [["init"], { interactive: false }],
      [["init"], { env: { PATH: process.env.PATH, HOME: tempDir(), CLAUDECODE: "1" } }],
    ] as Array<[string[], Partial<Io>]>) {
      const r = await cli(makeRepo(), args, [], over);
      expect([r.code, r.asked]).toEqual([0, []]);
      expect(r.out).toContain("Next steps:");
    }
  });

  it("--guided asks again in a project already set up", async () => {
    const repo = makeRepo();
    await cli(repo, ["init"], ["1", "y"]);
    const r = await cli(repo, ["init", "--guided"], ["2"]);
    expect(r.asked.length).toBeGreaterThan(0);
    expect(r.out).toMatch(/Still set up from before: Claude Code/);
    expect(r.out).toMatch(/still keeps what you type.*capture off/);
  });
});

describe("memory export and import", () => {
  async function withNotes() {
    const repo = makeRepo();
    await cli(repo, ["init", "--agents", "claude-code,grok-build"]);
    writeFile(join(repo, "src/pay.js"), "export const a = 1;\n");
    const db = dbOf(repo);
    saveProgress({ db, agentId: "claude-code", worktree: repo }, { goal: "Ship refunds", done: ["Added the route"], next: ["Test it"], decisions: [{ decision: "Refunds are async", why: "The bank is slow", files: ["src/pay.js"] }] });
    saveProgress({ db, agentId: "cursor", worktree: repo }, { failed: [{ tried: "Polling the bank", why: "Rate limits" }] });
    addDecision(db, { decision: "Use cents everywhere", why: "No rounding" });
    db.close();
    return repo;
  }

  it("moves notes and decisions to another copy of the project, once", async () => {
    const repo = await withNotes();
    const file = join(tempDir(), "notes.json");
    const out = await cli(repo, ["memory", "export", file]);
    expect(out.out).toMatch(/Exported 5 notes and 1 decision to /);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain(repo);

    const other = makeRepo();
    await cli(other, ["init", "--agents", "claude-code,grok-build"]);
    writeFile(join(other, "src/pay.js"), "export const a = 2;\n");
    const no = await cli(other, ["memory", "import", file], ["n"]);
    expect(no.out).toMatch(/would add 5 notes and 1 decision[\s\S]*Ship refunds[\s\S]*only a file you trust[\s\S]*Nothing was imported/);
    const r = await cli(other, ["memory", "import", file], ["y"]);
    expect(r.out).toMatch(/Imported 5 notes and 1 decision/);
    const list = (await cli(other, ["memory"])).out;
    expect(list).toMatch(/Refunds are async[\s\S]*may be outdated: src\/pay\.js changed/);
    const db = dbOf(other);
    const all = listMemories(db);
    expect(all.find((m) => m.text === "Test it")!.goalSeq).toBe(all.find((m) => m.kind === "goal")!.seq);
    expect(all.every((m) => m.worktree === other)).toBe(true);
    db.close();
    expect((await cli(other, ["decisions"])).out).toContain("Use cents everywhere");
    expect((await cli(other, ["memory", "import", file], ["y"])).out).toMatch(/Nothing new to import.*6 already here/);
  });

  it("never overwrites a file, and says so when there is nothing to export", async () => {
    const repo = await withNotes();
    expect((await cli(repo, ["memory", "export"])).out).toContain("changehop-memory.json");
    expect((await cli(repo, ["memory", "export"])).out).toMatch(/already exists[\s\S]*What to do next/);
    const empty = makeRepo();
    await cli(empty, ["init", "--yes"]);
    expect((await cli(empty, ["memory", "export"])).out).toMatch(/nothing to export/);
    expect(existsSync(join(empty, "changehop-memory.json"))).toBe(false);
  });

  it("refuses anything that is not a clean export, and stores none of it", async () => {
    const repo = await withNotes();
    const file = join(tempDir(), "n.json");
    await cli(repo, ["memory", "export", file]);
    const good = JSON.parse(readFileSync(file, "utf8"));
    const other = makeRepo();
    await cli(other, ["init", "--agents", "claude-code"]);
    const attempt = async (change: (d: typeof good) => unknown) => {
      const d = structuredClone(good);
      writeFileSync(file, JSON.stringify(change(d) ?? d));
      return (await cli(other, ["memory", "import", file], ["y"])).out;
    };
    expect(await attempt((d) => void (d.notes[0].text = "key AKIAABCDEFGHIJKLMNOP"))).toMatch(/looks like it contains an AWS access key/);
    expect(await attempt((d) => void (d.notes[0].files = [{ path: "../../etc/passwd", hash: "x" }]))).toMatch(/outside the project/);
    expect(await attempt((d) => void (d.approvals = []))).toMatch(/does not accept/);
    expect(await attempt((d) => void (d.version = 99))).toMatch(/newer changehop/);
    expect(await attempt(() => [1])).toMatch(/not a changehop memory export/);
    writeFileSync(file, "{");
    expect((await cli(other, ["memory", "import", file], ["y"])).out).toMatch(/not valid JSON/);
    expect((await cli(other, ["memory", "import", "nope.json"], ["y"])).out).toMatch(/There is no file/);
    const db = dbOf(other);
    expect(listMemories(db)).toEqual([]);
    db.close();
    // Notes of an agent that is not set up here are left out, and it says so.
    expect(await attempt(() => undefined)).toMatch(/Left out: 1 from cursor, which is not set up here/);
  });

  it("is for the person only", async () => {
    const repo = await withNotes();
    const agent = { env: { PATH: process.env.PATH, HOME: tempDir(), CLAUDECODE: "1" } };
    expect((await cli(repo, ["memory", "export"], [], agent)).out).toMatch(/Only a person can/);
    expect((await cli(repo, ["memory", "import", "x.json"], [], agent)).out).toMatch(/Only a person can/);
  });
});

describe("hook times in changehop doctor", () => {
  it("shows the last and the slowest, and says when a hook is slower than the aim", async () => {
    const repo = makeRepo();
    await cli(repo, ["init", "--agents", "claude-code"]);
    const fire = (ms: number) => runHook({ event: "deliver", agent: "claude-code", worktree: repo, input: '{"session_id":"s"}', env: {}, elapsed: () => ms });
    await fire(320);
    await fire(180);
    const lines = () => doctor({ cwd: repo, env: { PATH: process.env.PATH } }).sections.flatMap((s) => s.lines.map((l) => l.text)).join("\n");
    expect(lines()).toMatch(/deliver hook: last ran .*\(2 times, took 180 ms, slowest 320 ms\)/);
    expect(lines()).not.toContain("slower than");
    await fire(900);
    expect(lines()).toMatch(/deliver hook: slower than the 500 ms changehop aims for/);
  });
});
