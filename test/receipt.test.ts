// Phase 20: the receipt. When an agent says it is done, changehop runs the
// person's own commands by itself and says what was asked, what the agent
// says and what is proven.
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listCommands, setCommand } from "../src/core/projectcmds.js";
import { listReceipts, loadReceipt, type Receipt } from "../src/core/receipt.js";
import { setSolo } from "../src/core/memory.js";
import { reportWork, setCapture } from "../src/core/work.js";
import { git, makeRepo, tempDir, until, writeFile } from "./helpers.js";

const FAKE_KEY = "sk_live_" + "51HbQwErTyUiOpAsDfGhJkLzXcVbNm";

interface Project {
  repo: string;
  dbPath: string;
  with<T>(fn: (db: Db) => T): T;
}

/** `commands`: allowed to run after an agent, as `commands set` asks now. */
function project(commands: Record<string, string> = {}, opts: { capture?: boolean; folder?: string } = {}): Project {
  const repo = makeRepo();
  writeFile(join(repo, "backend/orders.js"), "export function orders() {\n  return all;\n}\n");
  writeFile(join(repo, "backend/config.js"), "export const timeout = 30;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  const { dbPath } = init({ cwd: repo, env: {} });
  const p: Project = {
    repo,
    dbPath,
    with(fn) {
      const db = openDatabase(dbPath);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    },
  };
  p.with((db) => {
    setSolo(db, true);
    setCapture(db, opts.capture ?? true);
    for (const [kind, command] of Object.entries(commands)) setCommand(db, { kind: kind as "test", folder: opts.folder ?? "", command, timeoutSec: 60, afterAgent: true });
  });
  return p;
}

async function run(p: Project, args: string[], opts: { input?: object; env?: Record<string, string>; answers?: string[]; person?: boolean } = {}) {
  let out = "";
  const answers = [...(opts.answers ?? [])];
  const code = await main(args, {
    cwd: p.repo, env: opts.env ?? {}, out: (t) => (out += t), err: (t) => (out += t), interactive: opts.person ?? true, terminalInput: opts.person ?? true, color: false,
    readInput: async () => JSON.stringify(opts.input ?? {}), ask: async (q) => ((out += q), answers.shift() ?? ""),
  } as Io);
  return { code, out };
}

const hook = async (p: Project, event: string, agent: string, input: object) => {
  const r = await run(p, ["hook", event, "--agent", agent, "--worktree", p.repo], { input, ...(process.env.CHANGEHOP_NO_BACKGROUND ? {} : { env: process.env as Record<string, string> }) });
  if (r.code !== 0) throw new Error(r.out);
};

const claude = {
  id: "claude-code",
  ask: (p: Project, prompt: string, session = "one") => hook(p, "prompt", "claude-code", { session_id: session, hook_event_name: "UserPromptSubmit", prompt }),
  edit: async (p: Project, file: string, text: string, session = "one") => {
    await hook(p, "guard", "claude-code", { session_id: session, tool_name: "Write", tool_input: { file_path: join(p.repo, file) }, hook_event_name: "PreToolUse" });
    writeFile(join(p.repo, file), text);
  },
  stop: (p: Project, more: object = {}, session = "one") => hook(p, "stop", "claude-code", { session_id: session, hook_event_name: "Stop", stop_hook_active: true, ...more }),
};
const antigravity: typeof claude = {
  id: "antigravity",
  ask: (p, prompt, session = "one") => hook(p, "prompt", "antigravity", { conversationId: session, hookEventName: "PreInvocation", lastUserInput: prompt }),
  edit: async (p, file, text, session = "one") => {
    await hook(p, "guard", "antigravity", { conversationId: session, toolCall: { name: "write_file", args: { Path: join(p.repo, file) } }, hookEventName: "PreToolUse" });
    writeFile(join(p.repo, file), text);
  },
  stop: (p, more = {}, session = "one") => hook(p, "stop", "antigravity", { conversationId: session, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", continuationActive: true, ...more }),
};

const waiting = (p: Project) => p.with((db) => listReceipts(db)).filter((r) => r.status === "waiting");
/** What changehop's own process does after the hook. */
async function finish(p: Project): Promise<Receipt> {
  const r = waiting(p).at(0);
  if (!r) throw new Error("No receipt was started");
  const done = await run(p, ["receipt-run", String(r.seq)]);
  expect(done.code, done.out).toBe(0);
  return p.with((db) => loadReceipt(db, r.seq)!);
}

const itemCount = "export function orders() {\n  return all.map((o) => ({ ...o, itemCount: o.items.length }));\n}\n";
const FAILS = "echo '2 passed'; echo 'orders.test.js: expected 3, got 2'; exit 1";

for (const agent of [claude, antigravity]) {
  describe(`${agent.id} says it is done`, () => {
    it("shows the failed command and the extra file, with nobody running anything", async () => {
      const p = project({ test: FAILS, build: "exit 0" });
      await agent.ask(p, "Add an itemCount to the orders endpoint");
      await agent.edit(p, "backend/orders.js", itemCount);
      await agent.edit(p, "backend/config.js", "export const timeout = 5;\n");
      p.with((db) => reportWork({ db, agentId: agent.id, worktree: p.repo }, { items: [{ did: "Added itemCount, all tests pass", files: ["backend/orders.js", "backend/config.js"], request: "q1" }] }));
      await agent.stop(p);
      const r = await finish(p);

      expect(r.status).toBe("done");
      expect(r.data!.asked).toEqual([{ id: "q1", text: "Add an itemCount to the orders endpoint" }]);
      expect(r.data!.says[0]!.did).toBe("Added itemCount, all tests pass");
      expect(r.data!.changed).toEqual(["backend/config.js", "backend/orders.js"]);
      // The agent said that the file serves the request; the question stays.
      expect(r.data!.outside).toEqual([{ file: "backend/config.js", seen: true }]);
      expect(r.data!.commands.map((c) => [c.kind, c.ok])).toEqual([["test", false], ["build", true]]);

      const { out } = await run(p, ["receipt"]);
      expect(out).toMatch(/Look at this[\s\S]*test: failed \(exit code 1\)[\s\S]*expected 3, got 2/);
      expect(out).toMatch(/backend\/config\.js[^\n]*nothing you asked points to it\. Did you want this\?/);
      expect(out).toMatch(/Proven[\s\S]*build: passed/);
      expect(out).toMatch(/Not proven[\s\S]*what you wanted/);
      expect(out).not.toMatch(/(?<!not )proven: test/i);
    });
  });
}

describe("when there is a receipt", () => {
  it("not for a turn that changed nothing, was stopped, or was cut off", async () => {
    const p = project({ test: "exit 0" });
    await claude.ask(p, "What does orders do?");
    await claude.stop(p);
    await antigravity.ask(p, "Change orders");
    await antigravity.edit(p, "backend/orders.js", itemCount);
    await antigravity.stop(p, { terminationReason: "USER_CANCELED" });
    await antigravity.stop(p, { terminationReason: "MAX_INVOCATIONS" });
    expect(waiting(p)).toEqual([]);
  });

  it("a stopped turn's work is in the receipt of the next one that finishes", async () => {
    const p = project();
    await antigravity.ask(p, "Add an itemCount to orders");
    await antigravity.edit(p, "backend/orders.js", itemCount);
    await antigravity.stop(p, { terminationReason: "USER_CANCELED" });
    await antigravity.ask(p, "continue");
    await antigravity.stop(p);
    const r = await finish(p);
    expect(r.data!.changed).toEqual(["backend/orders.js"]);
    expect(r.data!.asked.map((q) => q.text)).toEqual(["Add an itemCount to orders"]);
  });

  it("only what is new since the last finished turn", async () => {
    const p = project();
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    await finish(p);
    await claude.stop(p);
    expect(waiting(p)).toEqual([]);
    // The person's own edit between two turns is not the agent's.
    writeFile(join(p.repo, "mine.txt"), "mine\n");
    await claude.ask(p, "Shorten the timeout in config");
    await claude.edit(p, "backend/config.js", "export const timeout = 5;\n");
    await claude.stop(p);
    const r = await finish(p);
    expect(r.data!.changed).toEqual(["backend/config.js"]);
    expect(r.data!.asked.map((q) => q.id)).toEqual(["q2"]);
  });

  it("not while changehop asks the agent to go on", async () => {
    const p = project();
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p, { stop_hook_active: false });
    expect(waiting(p)).toEqual([]);
    await claude.stop(p);
    expect(waiting(p)).toHaveLength(1);
  });

  it("when the agent claims work and git shows none", async () => {
    const p = project({ test: "exit 0" });
    await claude.ask(p, "Add an itemCount to orders");
    p.with((db) => reportWork({ db, agentId: "claude-code", worktree: p.repo }, { items: [{ did: "Added itemCount", files: ["backend/orders.js"], request: "q1" }] }));
    await claude.stop(p);
    const r = await finish(p);
    expect(r.data!.notShown).toEqual(["backend/orders.js"]);
    expect((await run(p, ["receipt"])).out).toMatch(/Look at this[\s\S]*backend\/orders\.js[^\n]*git shows no change/);
  });

  it("not where changehop runs an agent itself, and not when it is off", async () => {
    const p = project();
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    p.with((db) => {
      db.prepare("INSERT INTO changes (seq, from_agent, created_at, summary, reason, git_branch, status) VALUES (1, 'claude-code', '2026-12-25T00:00:00Z', 's', 'r', 'b', 'approved')").run();
      db.prepare("INSERT INTO agent_runs (change_seq, agent_id, branch, worktree, base_commit, started_at, status) VALUES (1, 'claude-code', 'b', ?, 'x', '2026-12-25T00:00:00Z', 'running')").run(p.repo);
    });
    await claude.stop(p);
    expect(waiting(p)).toEqual([]);
    p.with((db) => db.prepare("DELETE FROM agent_runs").run());
    await run(p, ["receipt", "off"], { answers: ["y"] });
    await claude.edit(p, "backend/orders.js", `${itemCount}// more\n`);
    await claude.stop(p);
    expect(waiting(p)).toEqual([]);
  });
});

describe("the person's yes", () => {
  it("a command confirmed for verify only does not run after an agent, until the person says so", async () => {
    const p = project();
    const mark = join(tempDir(), "ran");
    p.with((db) => setCommand(db, { kind: "test", folder: "", command: `touch ${mark}`, timeoutSec: 60 }));
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    const r = await finish(p);
    expect(existsSync(mark)).toBe(false);
    expect(r.data!.commands).toEqual([]);
    expect(r.data!.notProven.join("\n")).toContain("`changehop receipt on`");

    const agent = await run(p, ["receipt", "on"], { env: { CLAUDECODE: "1" }, answers: ["y"] });
    expect(agent.code).not.toBe(0);
    expect(p.with(listCommands)[0]!.afterAgent).toBe(false);
    const no = await run(p, ["receipt", "on"], { answers: [""] });
    expect(no.out).toContain(`touch ${mark}`);
    expect(no.out).toContain("without asking you again");
    expect(p.with(listCommands)[0]!.afterAgent).toBe(false);
    await run(p, ["receipt", "on"], { answers: ["y"] });
    expect(p.with(listCommands)[0]!.afterAgent).toBe(true);
  });

  it("commands set asks for both at once", async () => {
    const p = project();
    const r = await run(p, ["commands", "set", "test", "npm test"], { answers: ["y"] });
    expect(r.out).toContain("after an agent says it is done");
    expect(r.out).toContain("without asking you again");
    expect(p.with(listCommands)[0]!.afterAgent).toBe(true);
  });

  it("the guided setup offers the commands it finds, and Enter means no", async () => {
    for (const [answer, set] of [["y", true], ["", false]] as const) {
      const repo = makeRepo();
      writeFile(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
      let out = "";
      // `git` alone has one commit, so the setup asks nothing about the past here or is answered with Enter.
      const ask = async (q: string) => ((out += q), /done\? \[y\/N\]/.test(q) ? answer : "");
      const code = await main(["init"], { cwd: repo, env: { HOME: tempDir(), PATH: process.env.PATH }, out: (t) => (out += t), err: (t) => (out += t), interactive: true, terminalInput: true, color: false, ask } as Io);
      expect(code, out).toBe(0);
      expect(out).toContain("npm test");
      const db = openDatabase(join(repo, ".changehop", "changehop.db"));
      expect(listCommands(db).map((c) => c.afterAgent)).toEqual(set ? [true] : []);
      db.close();
    }
  });
});

describe("what it does not claim", () => {
  const change = async (p: Project, prompt = "Add an itemCount to orders") => {
    await claude.ask(p, prompt);
    await claude.edit(p, "backend/orders.js", itemCount);
  };

  it("no commands, no capture: it says so, and asks about no file", async () => {
    const p = project({}, { capture: false });
    await hook(p, "deliver", "claude-code", { session_id: "one", hook_event_name: "SessionStart", source: "startup" });
    await change(p);
    await claude.stop(p, { last_assistant_message: "Done, all good" });
    const r = await finish(p);
    expect(r.data!.asked).toEqual([]);
    expect(r.data!.outside).toEqual([]);
    expect(r.data!.message).toBeNull();
    const { out } = await run(p, ["receipt"]);
    expect(out).toContain("changehop capture on");
    expect(out).toContain("changehop commands detect");
  });

  it("the last message stands in for a missing report, without secrets", async () => {
    const p = project();
    await change(p);
    await claude.stop(p, { last_assistant_message: `Done. I used ${FAKE_KEY}.` });
    const r = await finish(p);
    expect(r.data!.message).toContain("Done. I used");
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  });

  it("a command that could not start is not a failed test", async () => {
    const p = project({ test: "no-such-program-here --all" });
    await change(p);
    await claude.stop(p);
    const r = await finish(p);
    expect(r.data!.commands[0]).toMatchObject({ ok: false, couldNotRun: true });
    expect(r.data!.notProven.join("\n")).toMatch(/test could not run/);
    expect(r.data!.look.join("\n")).not.toContain("test: failed");
  });

  it("code no command covers, and a test file changed in the same turn", async () => {
    const p = project({ test: "exit 0" }, { folder: "backend" });
    await change(p);
    await claude.edit(p, "backend/orders.test.js", "test('orders', () => {});\n");
    await claude.edit(p, "web/orders.js", "orders();\n");
    await claude.stop(p);
    const said = (await finish(p)).data!.notProven.join("\n");
    expect(said).toMatch(/web\/orders\.js[^\n]*none of your commands/);
    expect(said).toMatch(/backend\/orders\.test\.js[^\n]*same turn/);
  });

  it("files that changed while the commands ran", async () => {
    const p = project({ test: "echo '// later' >> backend/orders.js" });
    await change(p);
    await claude.stop(p);
    expect((await finish(p)).data!.notProven.join("\n")).toMatch(/backend\/orders\.js changed while your commands ran/);
  });

  it("the agent's own background tasks", async () => {
    for (const [agent, more] of [[claude, { background_tasks: [{ id: "1", type: "shell", status: "running" }] }], [antigravity, { fullyIdle: false }]] as const) {
      const p = project();
      await agent.ask(p, "Add an itemCount to orders");
      await agent.edit(p, "backend/orders.js", itemCount);
      await agent.stop(p, more);
      expect((await finish(p)).data!.notProven.join("\n"), agent.id).toMatch(/still had running in the background/);
    }
  });

  it("whose change it was, when two agents work in one folder", async () => {
    const p = project();
    await antigravity.ask(p, "Shorten the timeout");
    await change(p);
    await antigravity.edit(p, "backend/config.js", "export const timeout = 5;\n");
    await claude.stop(p);
    const r = await finish(p);
    expect(r.data!.changed).toEqual(["backend/orders.js"]);
    expect(r.data!.outside).toEqual([]);
    expect(r.data!.notProven.join("\n")).toMatch(/backend\/config\.js[^\n]*Antigravity/);
  });
});

describe("why a command failed", () => {
  it("shows the lines that say it, not the end of the output", async () => {
    const said = join(tempDir(), "out.txt");
    const lines = [...Array(40).keys()].map((i) => `# line ${i + 1}`);
    writeFile(said, ["\u001b[31mnot ok 1 - order has an itemCount\u001b[0m", `  error: 'Expected 3, got 2 (key ${FAKE_KEY})'`, "    at Test.start (node:internal:944:17)", ...lines, "# pass 0", "# fail 1", ""].join("\n"));
    const p = project({ test: `cat ${said}; exit 1` });
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    const r = await finish(p);
    expect(r.data!.commands[0]!.why).toEqual(["not ok 1 - order has an itemCount", expect.stringContaining("Expected 3, got 2")]);
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
    const { out } = await run(p, ["receipt"]);
    expect(out).toContain("not ok 1 - order has an itemCount");
    expect(out).not.toContain("# line 40");
  });
});

describe("its own process", () => {
  it("runs without the agent waiting, and tells the person only when there is something to look at", async () => {
    const said = join(tempDir(), "said");
    const notifier = join(tempDir(), "notify");
    writeFile(notifier, `#!/bin/sh\nprintf '%s | %s\\n' "$1" "$2" >> "${said}"\n`);
    chmodSync(notifier, 0o755);
    const before = process.env.CHANGEHOP_NOTIFY_COMMAND;
    process.env.CHANGEHOP_NOTIFY_COMMAND = notifier;
    delete process.env.CHANGEHOP_NO_BACKGROUND;
    try {
      const p = project({ test: "exit 0" });
      const done = () => p.with((db) => listReceipts(db)).filter((r) => r.status === "done").length;
      await claude.ask(p, "Add an itemCount to orders");
      await claude.edit(p, "backend/orders.js", itemCount);
      await claude.stop(p);
      await until(() => done() === 1, "the first receipt");
      expect(existsSync(said)).toBe(false);

      // A document nobody asked about is in the receipt, and no reason to interrupt.
      await claude.ask(p, "Sort orders by date");
      await claude.edit(p, "backend/orders.js", itemCount.replace("all.map", "all.sort(byDate).map"));
      await claude.edit(p, "NOTES.md", "How to deploy\n");
      await claude.stop(p);
      await until(() => done() === 2, "the second receipt");
      expect(p.with((db) => listReceipts(db))[0]!.data!.outside.map((x) => x.file)).toEqual(["NOTES.md"]);
      expect(existsSync(said)).toBe(false);

      p.with((db) => setCommand(db, { kind: "test", folder: "", command: `sleep 1; ${FAILS}`, timeoutSec: 60, afterAgent: true }));
      await claude.ask(p, "Rename itemCount in orders to count");
      await claude.edit(p, "backend/orders.js", itemCount.replace("itemCount", "count"));
      await claude.stop(p);
      expect(done()).toBe(2); // the hook has answered; the command still runs
      await until(() => existsSync(said) && done() === 3, "the notification");
      const text = readFileSync(said, "utf8");
      expect(text).toContain("Claude Code");
      expect(text).toContain("test failed");
      expect(text).not.toContain("Rename itemCount");
    } finally {
      process.env.CHANGEHOP_NOTIFY_COMMAND = before;
      process.env.CHANGEHOP_NO_BACKGROUND = "1";
    }
  });

  it("one after the other in a worktree; an older turn of the same conversation is not run any more", async () => {
    const p = project({ test: "exit 0" });
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    await claude.ask(p, "And a comment in orders");
    await claude.edit(p, "backend/orders.js", `${itemCount}// orders\n`);
    await claude.stop(p);
    const [second, first] = p.with((db) => listReceipts(db));
    // One process takes both; the other then finds nothing to do.
    await run(p, ["receipt-run", String(first!.seq)]);
    expect(waiting(p)).toEqual([]);
    expect((await run(p, ["receipt-run", String(second!.seq)])).code).toBe(0);
    p.with((db) => {
      expect(loadReceipt(db, first!.seq)!.data!.commands).toEqual([]);
      expect(loadReceipt(db, first!.seq)!.data!.notProven.join("\n")).toMatch(/went on/);
      expect(loadReceipt(db, second!.seq)!.data!.commands).toHaveLength(1);
    });
  });

  it("says so when it was stopped before the commands finished", async () => {
    const p = project({ test: "exit 0" });
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    p.with((db) => db.prepare("UPDATE receipts SET status = 'running', pid = 999999, started_at = created_at").run());
    const { out } = await run(p, ["receipt"]);
    expect(out).toMatch(/did not finish/);
    expect(out).toContain("backend/orders.js");
    // And the next one is not held up by it.
    await claude.ask(p, "And a comment in orders");
    await claude.edit(p, "backend/orders.js", `${itemCount}// orders\n`);
    await claude.stop(p);
    expect((await finish(p)).status).toBe("done");
  });
});

describe("changehop receipt", () => {
  it("hides the request and the output in an agent's shell", async () => {
    const p = project({ test: FAILS });
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    await finish(p);
    const { out } = await run(p, ["receipt"], { env: { CLAUDECODE: "1" }, person: false });
    expect(out).toContain("test: failed");
    expect(out).not.toContain("Add an itemCount");
    expect(out).not.toContain("expected 3");
  });

  it("lists them, shows one, and says when there is none", async () => {
    const p = project();
    expect((await run(p, ["receipt"])).out).toContain("No receipt yet");
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    const r = await finish(p);
    expect((await run(p, ["receipt", "list"])).out).toMatch(new RegExp(`${r.seq}\\s.*Claude Code`));
    expect((await run(p, ["receipt", String(r.seq)])).out).toContain("Add an itemCount");
    expect((await run(p, ["receipt", "99"])).code).toBe(1);
  });

  it("the project's folder is gone: nothing breaks", async () => {
    const p = project({ test: "exit 0" });
    await claude.ask(p, "Add an itemCount to orders");
    await claude.edit(p, "backend/orders.js", itemCount);
    await claude.stop(p);
    rmSync(join(p.repo, "backend"), { recursive: true });
    expect((await finish(p)).status).toBe("done");
  });
});
