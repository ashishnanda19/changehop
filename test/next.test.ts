// Phase 22: the next step. When one agent says it is done, changehop has the
// hand-over ready; one yes starts the next agent on a branch of its own. A
// stand-in `agy` on PATH behaves as Antigravity's docs say: a refused tool
// call does not change its exit code.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { addDecision } from "../src/core/context.js";
import { MIGRATIONS, openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listRuns } from "../src/core/runs.js";
import { setCommand } from "../src/core/projectcmds.js";
import { findUnpublished } from "../src/core/unpublished.js";
import { askedView } from "../src/app/asked.js";
import { recordRequest, reportWork, setCapture, workView } from "../src/core/work.js";
import { git, makeRepo, tempDir, until, writeFile } from "./helpers.js";

const AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "login") { console.log("Signed in as someone@example.com"); process.exit(process.env.FAKE_SIGNED_OUT ? 1 : 0); }
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), own: Object.keys(process.env).filter((k) => k.startsWith("CHANGEHOP_")), secret: fs.existsSync(".env") }));
const field = process.env.FAKE_FIELD || "amount";
const finish = () => {
  if (process.env.FAKE_REFUSED) console.error("Tool command(npm install) requires approval and was auto-denied.");
  if (process.env.FAKE_EDIT !== "no") { fs.mkdirSync("web", { recursive: true }); fs.writeFileSync("web/orders.js", 'const r = await fetch("/api/orders");\\nconst orders = await r.json();\\nexport const total = orders[0].' + field + ';\\n'); }
  console.log(JSON.stringify({ conversation_id: "x", status: process.env.FAKE_STATUS || "SUCCESS", response: "Built [orders.js](file:///a/b/web/orders.js), see [docs](https://example.com).", num_turns: 1 }));
};
if (process.env.FAKE_SLEEP) setTimeout(finish, Number(process.env.FAKE_SLEEP) * 1000); else finish();
`;

function shop(command = "test -f server.js") {
  const repo = makeRepo();
  writeFile(join(repo, "README.md"), "# Shop\n\nA small shop for bakeries.\n");
  writeFile(join(repo, ".gitignore"), ".env\n");
  writeFile(join(repo, ".env"), "TOKEN=zebra-Quartz-9184\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const { dbPath } = init({ cwd: repo, env: {} });
  const tools = tempDir();
  mkdirSync(join(tools, "bin"));
  mkdirSync(join(tools, "home"));
  writeFileSync(join(tools, "bin", "agy"), AGY);
  chmodSync(join(tools, "bin", "agy"), 0o755);
  const env: Record<string, string> = { PATH: `${join(tools, "bin")}:${process.env.PATH}`, HOME: join(tools, "home"), FAKE_LOG: join(tools, "log.json"), CHANGEHOP_NOTIFY_COMMAND: join(tools, "bin", "notify") };
  writeFileSync(join(tools, "bin", "notify"), `#!/bin/sh\nprintf '%s | ' "$@" >> ${join(tools, "notices.txt")}\n`);
  chmodSync(join(tools, "bin", "notify"), 0o755);
  const db = openDatabase(dbPath);
  setCapture(db, true);
  setCommand(db, { kind: "test", folder: "", command, timeoutSec: 60, afterAgent: true });
  return { repo, db, env, home: join(tools, "home"), notices: () => (existsSync(join(tools, "notices.txt")) ? readFileSync(join(tools, "notices.txt"), "utf8") : ""), started: () => (existsSync(env.FAKE_LOG!) ? (JSON.parse(readFileSync(env.FAKE_LOG!, "utf8")) as { args: string[]; cwd: string; own: string[]; secret: boolean }) : null) };
}
type Shop = ReturnType<typeof shop>;

async function changehop(s: Shop, args: string[], answers: string[] = [], opts: { env?: Record<string, string>; input?: object; person?: boolean } = {}) {
  let out = "";
  const queue = [...answers];
  const person = opts.person ?? true;
  const code = await main(args, {
    cwd: s.repo, env: { ...s.env, ...opts.env }, interactive: person, terminalInput: person, color: false, out: (t) => (out += t), err: (t) => (out += t),
    readInput: async () => JSON.stringify(opts.input ?? {}), ask: async (q) => ((out += q), queue.shift() ?? ""),
  } as Io);
  return { code, out, left: queue.length };
}

/** Claude Code builds a backend in one turn, as its hooks tell it, and its receipt is made. */
async function backend(s: Shop, prompt = "Add an API for the orders") {
  const hook = (event: string, input: object) => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", s.repo], [], { input: { session_id: "one", ...input } });
  await hook("prompt", { hook_event_name: "UserPromptSubmit", prompt });
  writeFile(join(s.repo, "server.js"), 'import express from "express";\nconst app = express();\napp.get("/api/orders", (req, res) => res.json([{ id: 1, amount: 5 }]));\napp.listen(3000);\n');
  reportWork({ db: s.db, agentId: "claude-code", worktree: s.repo }, { items: [{ request: "q1", did: "Added GET /api/orders.", files: ["server.js"] }] });
  await hook("stop", { hook_event_name: "Stop", stop_hook_active: true });
  await changehop(s, ["receipt-run", "1"]);
}
const files = (db: Db, repo: string) => git(repo, "diff", "--name-only", listRuns(db)[0]!.baseCommit, listRuns(db)[0]!.branch).trim().split("\n").filter(Boolean);

describe("the next step", () => {
  it("done when (stand-in): one yes, and Antigravity builds the frontend on a branch, from a brief that stands alone", async () => {
    const s = shop();
    expect((await changehop(s, ["next", "antigravity"])).out).toMatch(/When another agent says it is done here/);
    addDecision(s.db, { decision: "Money is kept in cents", why: "Rounding." });
    await backend(s);
    expect(s.notices()).toMatch(/Antigravity can go on.*changehop next/);
    expect(s.started()).toBeNull(); // nothing starts by itself

    expect((await changehop(s, ["status"])).out).toMatch(/Next in this folder: Antigravity, ready/);
    const r = await changehop(s, ["next"], ["yes"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Add an API for the orders");
    expect(r.out).toContain("test: passed");
    expect(r.out).not.toContain("someone@example.com");
    const { args, cwd, own, secret } = s.started()!;
    const brief = args[args.indexOf("-p") + 1]!;
    for (const part of ["Add an API for the orders", "Added GET /api/orders.", "server.js", "GET /api/orders", "amount", "Money is kept in cents", "changehop/antigravity-step1"]) expect(brief).toContain(part);
    expect(brief).not.toContain("zebra");
    expect(brief).not.toMatch(/publish them with publish_change|Unfinished\n- Nothing/); // the backend is not its to publish
    expect(brief.length).toBeLessThan(12_001);
    expect([cwd.startsWith(join(s.repo, "")), own, secret]).toEqual([false, [], false]);

    // The uncommitted backend is where the branch starts; the branch adds only the agent's file.
    expect(git(s.repo, "show", "changehop/antigravity-step1:server.js")).toContain("/api/orders");
    expect(files(s.db, s.repo)).toEqual(["web/orders.js"]);
    expect(existsSync(join(s.repo, "web"))).toBe(false);
    expect(r.out).toContain("web/orders.js");
    expect(r.out).toMatch(/Nothing was merged|did not merge anything/);
    expect((await changehop(s, ["next"])).out).toMatch(/No next step/);
    for (const c of ["runs", "status", "timeline", "log"]) expect((await changehop(s, [c])).out, c).not.toMatch(/cnull|c0\b|undefined/);
  });

  it("starts it with no more than it needs, and passes on the person's own refusals", async () => {
    const s = shop();
    mkdirSync(join(s.home, ".gemini/antigravity-cli"), { recursive: true });
    writeFileSync(join(s.home, ".gemini/antigravity-cli/settings.json"), JSON.stringify({ permissions: { allow: ["command(*)"], ask: ["command(npm)"], deny: ["command(docker)"] } }));
    await changehop(s, ["next", "antigravity", "Build the page for the orders"]);
    await backend(s);
    await changehop(s, ["next"], ["yes"]);
    const { args } = s.started()!;
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args[args.indexOf("--mode") + 1]).toBe("accept-edits");
    const own = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(own).toMatchObject({ enableTerminalSandbox: true, toolPermission: "proceed-in-sandbox", allowNonWorkspaceAccess: false });
    expect(own.permissions.allow).toEqual(["mcp(changehop/*)"]);
    expect(own.permissions.ask).toEqual(["command(npm)"]);
    expect(own.permissions.deny).toEqual(expect.arrayContaining(["command(git push)", "command(docker)"]));
    expect(args[args.indexOf("-p") + 1]).toContain("Build the page for the orders");
  });

  it("can be named after the work is done, too, and asks once", async () => {
    const s = shop();
    await backend(s);
    const r = await changehop(s, ["next", "antigravity", "Build the page"], ["yes", "never asked"]);
    expect(r.left).toBe(1);
    expect(files(s.db, s.repo)).toEqual(["web/orders.js"]);
  });

  it("starts nothing without a yes, and shows the whole brief on request", async () => {
    const s = shop();
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const r = await changehop(s, ["next"], ["b", ""]);
    expect(r.out).toContain("API map");
    expect(r.out).toContain("Nothing was started.");
    expect(s.started()).toBeNull();
    expect(git(s.repo, "branch", "--list", "changehop/*").trim()).toBe("");
    expect((await changehop(s, ["next"], [""])).out).toContain("Add an API for the orders"); // still ready
  });

  it("only a person can name or start it, and it needs a sign-in", async () => {
    const s = shop();
    expect((await changehop(s, ["next", "antigravity"], [], { person: false })).out).toContain("so that a person confirms it");
    expect((await changehop(s, ["next", "antigravity"], [], { env: { CLAUDECODE: "1" } })).out).toContain("Only a person can");
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const r = await changehop(s, ["next"], ["yes"], { env: { FAKE_SIGNED_OUT: "1" } });
    expect(r.out).toMatch(/not signed in/);
    expect(r.out).toContain("agy login");
    expect(s.started()).toBeNull();
  });

  it("does not get ready by the next agent's own work, and off takes it away", async () => {
    const s = shop();
    await changehop(s, ["next", "claude-code"]);
    await backend(s);
    expect(s.notices()).not.toContain("can go on");
    await changehop(s, ["next", "antigravity"]);
    await changehop(s, ["next", "off"]);
    expect((await changehop(s, ["next"])).out).toMatch(/No next step/);
  });

  it("says so when the code changed after the receipt, and hands over the code as it is now", async () => {
    const s = shop();
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    writeFile(join(s.repo, "notes.js"), "export const by = 'the person';\n");
    const r = await changehop(s, ["next"], ["yes"]);
    expect(r.out).toMatch(/notes\.js changed after/);
    expect(git(s.repo, "show", "changehop/antigravity-step1:notes.js")).toContain("the person");
  });
});

// changehop's hook in the started agent sees changehop's own brief as a prompt.
describe("what changehop told the agent is not something the person asked", () => {
  const run = async (task: string[], prompt?: string) => {
    const s = shop();
    await changehop(s, ["next", "antigravity", ...task]);
    await backend(s, prompt);
    await changehop(s, ["next"], ["yes"]);
    const { args, cwd } = s.started()!;
    const brief = args[args.indexOf("-p") + 1]!;
    const noted = (text: string, at = listRuns(s.db)[0]!.startedAt) => {
      const q = recordRequest(s.db, { agentId: "antigravity", worktree: listRuns(s.db)[0]!.worktree, text, source: "hook", conversation: "two" })!;
      s.db.prepare("UPDATE requests SET created_at = ? WHERE seq = ?").run(at, q.seq);
      return q.id;
    };
    const texts = () => workView(s.db).find((a) => a.agentId === "antigravity")!.requests.map((q) => q.text);
    return { s, brief, cwd, noted, texts };
  };

  it("one line stands for the brief, everywhere, and the stored text stays", async () => {
    const { s, brief, noted, texts } = await run([]);
    noted(brief);
    expect(texts()).toEqual(["Continue Claude Code's work: Add an API for the orders"]);
    const { asked } = askedView(s.db, [s.repo]);
    expect(asked.map((a) => [a.by, a.text])).toEqual([["changehop", "Continue Claude Code's work: Add an API for the orders"], ["person", "Add an API for the orders"]]);
    for (const c of ["requests", "story", "timeline"]) expect((await changehop(s, [c])).out, c).not.toContain("You go on from the work of");
    expect((s.db.prepare("SELECT text FROM requests ORDER BY seq DESC LIMIT 1").get() as { text: string }).text).toContain("You go on from the work of");
  });

  it("the person's own words for the step are shown as they are", async () => {
    const { brief, noted, texts } = await run(["Build the page for the orders"]);
    noted(brief);
    expect(texts()).toEqual(["Build the page for the orders"]);
  });

  it("a long request is cut at a word", async () => {
    const { brief, noted, texts } = await run([], "Add an API for the orders in server.js: who ordered, which items, how much, and whether it is paid. Only the backend.");
    noted(brief);
    expect(texts()).toEqual(["Continue Claude Code's work: Add an API for the orders in server.js\u2026"]);
  });

  it("what a person types in that folder stays theirs, also words that begin like a brief", async () => {
    const { brief, noted, texts } = await run([]);
    noted("Make the total bold");
    noted(brief, "2099-01-01T00:00:00.000Z");
    expect(texts()).toEqual([expect.stringContaining("You go on from the work of"), "Make the total bold"]);
  });
});

describe("what counts as done", () => {
  const go = async (env: Record<string, string>, command?: string) => {
    const s = shop(command);
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    return { s, r: await changehop(s, ["next"], ["yes"], { env }) };
  };

  it.each([
    ["no file changed, whatever it says", { FAKE_EDIT: "no" }, /changed no files/, 2],
    ["its status is not SUCCESS, although it exits 0", { FAKE_STATUS: "WAITING" }, /WAITING/, 1],
    ["it reads a field that the backend does not send", { FAKE_FIELD: "price" }, /web\/orders\.js:3.*price/s, 1],
  ])("not when %s", async (_, env, says, code) => {
    const { s, r } = await go(env as Record<string, string>);
    expect(r.out).toMatch(says as RegExp);
    expect(r.code, r.out).toBe(code);
    // It can be started again, on a new branch.
    expect((await changehop(s, ["next"], ["y"])).out).toContain("changehop/antigravity-step1-2");
  });

  it("not when the person's command fails on the branch", async () => {
    const { r } = await go({}, "test ! -f web/orders.js");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/test: failed/);
  });

  it("says what it was not allowed to do", async () => {
    const { r } = await go({ FAKE_REFUSED: "1" });
    expect(r.out).toMatch(/not allowed to\n.*npm install/);
  });

  it("Ctrl-C ends the agent, too", async () => {
    const s = shop();
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const before = process.listeners("SIGINT");
    const going = changehop(s, ["next"], ["yes"], { env: { FAKE_SLEEP: "30" } });
    await until(() => s.started() !== null, "the agent to start");
    for (const l of process.listeners("SIGINT")) if (!before.includes(l)) l("SIGINT");
    expect((await going).out).toContain("You stopped it.");
    expect(listRuns(s.db)[0]!.status).toBe("failed");
    expect(process.listeners("SIGINT")).toEqual(before);
  });

  it("`changehop stop` ends it", async () => {
    const s = shop();
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const going = changehop(s, ["next"], ["yes"], { env: { FAKE_SLEEP: "30" } });
    await until(() => s.started() !== null, "the agent to start");
    expect((await changehop(s, ["stop"], [], { person: false })).out).toContain("r1");
    const r = await going;
    expect(r.out).toMatch(/stopped/i);
    expect(listRuns(s.db)[0]!.status).toBe("failed");
  });
});

describe("the branch", () => {
  it("has the folder's installed packages, and none of changehop's setup files or links", async () => {
    const s = shop("node -e 'require(`left`)'");
    writeFile(join(s.repo, ".gitignore"), ".env\nnode_modules/\n.changehop/\n");
    writeFile(join(s.repo, "node_modules/left/index.js"), "module.exports = 1;\n");
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const r = await changehop(s, ["next"], ["y"]);
    expect(r.code, r.out).toBe(0);
    const inBranch = git(s.repo, "ls-tree", "-r", "--name-only", "changehop/antigravity-step1").trim().split("\n");
    expect(inBranch).toEqual([".gitignore", "README.md", "server.js", "web/orders.js"]);
    // Removing the run does not follow the link.
    await changehop(s, ["run", "--clean", "r1"], ["y"]);
    expect(existsSync(join(s.repo, "node_modules/left/index.js"))).toBe(true);
  });

  it("does not make the next agent answer for the API the first one wrote; the person's folder still asks for it", async () => {
    const s = shop();
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const r = await changehop(s, ["next"], ["y"]);
    expect(r.out).toContain("Built orders.js, see [docs](https://example.com).");
    const [run] = listRuns(s.db);
    expect(findUnpublished(s.db, s.repo, run!.worktree).items).toEqual([]);
    const here = () => findUnpublished(s.db, s.repo, s.repo).items.map((i) => i.endpoint);
    expect(here()).toEqual(["GET /api/orders"]);
    git(s.repo, "add", "server.js");
    git(s.repo, "commit", "-q", "-m", "orders");
    git(s.repo, "merge", "-q", "--no-edit", run!.branch);
    expect(here()).toEqual(["GET /api/orders"]);
    // What the next agent itself does to the API still counts.
    writeFile(join(run!.worktree, "server.js"), 'import express from "express";\nconst app = express();\napp.get("/api/carts", (req, res) => res.json([]));\n');
    expect(findUnpublished(s.db, s.repo, run!.worktree).items.map((i) => i.endpoint)).toEqual(["GET /api/carts", "GET /api/orders"]);
  });

  it("is made only when the person's own rules for the agent can be read", async () => {
    const s = shop();
    writeFile(join(s.home, ".gemini/antigravity-cli/settings.json"), "{ not json");
    await changehop(s, ["next", "antigravity"]);
    await backend(s);
    const r = await changehop(s, ["next"], ["y"]);
    expect(r.out).toContain("does not know what you forbid");
    expect(s.started()).toBeNull();
  });
});

it("a project with runs from before keeps them, and what points to them", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.function("bridge_route_key", { deterministic: true }, (a, b) => `${String(a)} ${String(b)}`);
  for (const m of MIGRATIONS.slice(0, 29)) db.exec(m);
  db.exec("INSERT INTO agents (id, display_name, registered_at) VALUES ('antigravity', 'Antigravity', '2026-01-01')");
  db.exec("INSERT INTO changes (seq, from_agent, summary, reason, git_branch, created_at) VALUES (1, 'antigravity', 'x', 'y', 'main', '2026-01-01')");
  db.exec("INSERT INTO agent_runs (seq, change_seq, agent_id, branch, worktree, base_commit, started_at, status, owner_pid) VALUES (4, 1, 'antigravity', 'b', '/w', 'abc', '2026-01-01', 'done', 7)");
  db.exec("INSERT INTO auto_decisions (at, change_seq, run_seq, action, reason) VALUES ('2026-01-01', 1, 4, 'ran', 'because')");
  db.exec("BEGIN");
  db.exec(MIGRATIONS[29]!);
  db.exec("COMMIT");
  expect(listRuns(db)[0]).toMatchObject({ id: "r4", changeSeq: 1, stepSeq: null });
  expect(db.prepare("SELECT run_seq, reason FROM auto_decisions").all()).toEqual([{ run_seq: 4, reason: "because" }]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(() => db.exec("DELETE FROM agent_runs")).toThrow(/FOREIGN KEY/);
});
