// Phase 4: a desktop notification when a change is waiting.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { lastNotification, notifyCommand, setNotify } from "../src/core/notify.js";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const original = process.env.CHANGEHOP_NOTIFY_COMMAND;
afterEach(() => {
  process.env.CHANGEHOP_NOTIFY_COMMAND = original;
});

/** A notifier that writes its two arguments to a file. */
function fakeNotifier(exitCode = 0): string {
  const dir = tempDir();
  const log = join(dir, "log.txt");
  const script = join(dir, "notify.sh");
  writeFileSync(script, `#!/bin/sh\nprintf '%s|%s\\n' "$1" "$2" >> "${log}"\nexit ${exitCode}\n`);
  chmodSync(script, 0o755);
  process.env.CHANGEHOP_NOTIFY_COMMAND = script;
  return log;
}

const change = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }],
  files: ["backend/app.js"],
};

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), "// app\n");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (raw: unknown = change) => publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, raw);
  return { repo, db, publish };
}

async function cli(repo: string, args: string[], extra: Partial<Io> = {}) {
  let out = "";
  const code = await main(args, { cwd: repo, env: { CHANGEHOP_NOTIFY_COMMAND: process.env.CHANGEHOP_NOTIFY_COMMAND }, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra });
  return { code, out };
}

describe("a desktop notification when a change is waiting", () => {
  it("notifies once per publish, with the id, the agent, breaking and the summary", () => {
    const log = fakeNotifier();
    const { db, publish } = setup();
    publish();
    expect(readFileSync(log, "utf8")).toBe(
      "changehop: a change is waiting|c1 from Claude Code (breaking): Users now have fullName instead of name. Review it with changehop pending or the dashboard.\n",
    );
    expect(lastNotification(db)).toMatchObject({ ok: true, error: null });
  });

  it("sends nothing when it is off, or when the change was dropped", () => {
    const log = fakeNotifier();
    const { db, publish } = setup();
    setNotify(db, false);
    publish();
    expect(existsSync(log)).toBe(false);
    setNotify(db, true);
    approveChange(db, 1);
    // A change, then its undo: the undo leaves the API as approved, so it is dropped and only the first notifies.
    publish({ ...change, endpoints: [{ ...change.endpoints[0]!, response_shape: "{ id: number; name: string }" }] });
    expect(publish({ ...change, reverts: ["c2"] }).dropped).not.toBeNull();
    expect(readFileSync(log, "utf8").trim().split("\n").map((l) => l.split("|")[1]!.split(" ")[0])).toEqual(["c2"]);
  });

  it("records a failure, and changehop pending says so", async () => {
    fakeNotifier(3);
    const { db, repo, publish } = setup();
    publish();
    expect(lastNotification(db)).toMatchObject({ ok: false });
    expect((await cli(repo, ["pending"])).out).toContain("The last desktop notification failed");
  });

  it("uses osascript on macOS and notify-send on Linux, with the text as arguments", () => {
    const mac = notifyCommand({}, "darwin")!;
    expect(mac.command).toBe("osascript");
    const args = mac.args("t \"x\"", "b'y");
    expect(args.slice(-2)).toEqual(["t \"x\"", "b'y"]);
    expect(args.join(" ")).toContain("display notification (item 2 of argv) with title (item 1 of argv)");
    expect(notifyCommand({}, "linux")!.args("t", "b")).toEqual(["--app-name=changehop", "t", "b"]);
    expect(notifyCommand({}, "win32")).toBeNull();
    expect(notifyCommand({ CHANGEHOP_NOTIFY_COMMAND: "/x/y" }, "win32")!.command).toBe("/x/y");
  });

  it("`changehop notify` shows the state; only a person turns it off or sends a test", async () => {
    const log = fakeNotifier();
    const { repo } = setup();
    expect((await cli(repo, ["notify"])).out).toMatch(/Desktop notifications are on/);
    expect((await cli(repo, ["notify", "off"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    expect((await cli(repo, ["notify", "test"])).out).toContain("changehop sent a test notification");
    expect(readFileSync(log, "utf8")).toContain("changehop: test|");
    expect((await cli(repo, ["notify", "off"])).out).toContain("Desktop notifications are off");
    expect((await cli(repo, ["notify"])).out).toMatch(/Desktop notifications are off/);
  });
});
