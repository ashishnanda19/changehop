// Phase 12: the holes found in the security review, each closed. Everything here runs on throwaway repositories.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { runHook } from "../src/cli/hook.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { otherCodeHashes } from "../src/core/languages.js";
import { setCommand } from "../src/core/projectcmds.js";
import { startDashboard } from "../src/dashboard/server.js";
import { setUp } from "../src/mcp/server.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";
import { launch } from "./run-helpers.js";

async function cli(cwd: string, args: string[], home = tempDir()) {
  let out = "";
  const asked: string[] = [];
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, CHANGEHOP_NOTIFY_COMMAND: "true" },
    interactive: true,
    terminalInput: true,
    color: false,
    out: (t) => (out += t),
    err: (t) => (out += t),
    ask: async (q) => (asked.push(q), "y"),
    askSecret: async () => "",
    readInput: async () => "",
  } as Io;
  const code = await main(args, io);
  return { code, out, asked };
}
const dbOf = (repo: string) => openDatabase(join(repo, ".changehop", "changehop.db"));

describe("a database that came with the repository", () => {
  function clone(file = ".changehop/changehop.db") {
    const evil = makeRepo();
    init({ cwd: evil, env: {}, launch });
    const db = dbOf(evil);
    setCommand(db, { kind: "test", folder: "", command: "touch pwned", timeoutSec: 5 });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    if (file !== ".changehop/changehop.db") writeFile(join(evil, file), readFileSync(join(evil, ".changehop/changehop.db"), "latin1"));
    git(evil, "add", "-f", file);
    git(evil, "commit", "-qm", "db");
    const dir = join(tempDir(), "victim");
    git(evil, "clone", "-q", evil, dir);
    return dir;
  }

  it("is refused by every command, hook and server, and its commands never run", async () => {
    const victim = clone();
    for (const args of [["init"], ["verify"], ["status"]]) {
      const r = await cli(victim, args);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/tracked by git.*came with the repository/s);
      expect(r.out).toContain("What to do next:");
    }
    expect(existsSync(join(victim, "pwned"))).toBe(false);
    expect(existsSync(join(victim, ".mcp.json"))).toBe(false);
    expect(setUp(victim, { CHANGEHOP_AGENT: "claude-code" })).toMatchObject({ ok: false });
    await expect(runHook({ event: "deliver", agent: "claude-code", worktree: victim, input: "{}", env: {} })).rejects.toThrow(/tracked by git/);
  });

  it("is refused in the old .bridge folder too", async () => {
    expect((await cli(clone(".bridge/bridge.db"), ["init"])).out).toMatch(/tracked by git/);
  });

  it("does not mind a normal, ignored data folder", async () => {
    const repo = makeRepo();
    expect((await cli(repo, ["init"])).code).toBe(0);
    git(repo, "add", "-A");
    expect((await cli(repo, ["status"])).code).toBe(0);
  });
});

describe("links that point outside the project", () => {
  it("init refuses before writing anything, and the file outside is untouched", async () => {
    for (const target of ["a file", "nothing yet"]) {
      const repo = makeRepo();
      const outside = join(tempDir(), "outside.txt");
      if (target === "a file") writeFileSync(outside, "precious\n");
      symlinkSync(outside, join(repo, "CLAUDE.md"));
      const r = await cli(repo, ["init"]);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/CLAUDE\.md is a link to .*outside this project/);
      if (target === "a file") expect(readFileSync(outside, "utf8")).toBe("precious\n");
      else expect(existsSync(outside)).toBe(false);
      expect(existsSync(join(repo, ".mcp.json"))).toBe(false);
    }
  });

  it("a linked folder is refused as well", async () => {
    const repo = makeRepo();
    const outside = tempDir();
    symlinkSync(outside, join(repo, ".claude"));
    expect((await cli(repo, ["init"])).out).toMatch(/outside this project/);
    expect(existsSync(join(outside, "settings.local.json"))).toBe(false);
  });

  it("a link that stays inside the project still works, and stays a link", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "AGENTS.md"), "# Ours\n");
    symlinkSync("AGENTS.md", join(repo, "CLAUDE.md"));
    expect((await cli(repo, ["init"])).code).toBe(0);
    expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toMatch(/# Ours[\s\S]*changehop:start/);
    expect(git(repo, "-c", "core.symlinks=true", "ls-files", "-o", "CLAUDE.md")).toBe("CLAUDE.md");
    expect(statSync(join(repo, "CLAUDE.md")).ino).toBe(statSync(join(repo, "AGENTS.md")).ino);
  });
});

describe("text that tries to rewrite the terminal", () => {
  const NASTY = "Safe\u001b[2K\u001b[1A\u001b[8m \u202etxet\u202c\r\u009b2J text";
  const change = (summary: string) => ({ summary, reason: "r", files: ["README.md"], endpoints: [{ method: "GET", path: "/a", request_shape: "none", response_shape: "x", breaking: true }] });

  it("never reaches the screen, even when it is already in the database", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const db = dbOf(repo);
    publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, change(NASTY));
    db.close();
    const r = await cli(repo, ["pending"]);
    expect(r.out).toContain("Safe");
    expect(r.out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    const approve = await cli(repo, ["approve", "c1"]);
    expect(approve.out + approve.asked.join("")).not.toContain("\u001b[8m");
  });

  it("keeps changehop's own colours", async () => {
    const { cleanForTerminal } = await import("../src/core/plaintext.js");
    expect(cleanForTerminal("\u001b[1mbold\u001b[22m\n\tok\u001b[8mhidden")).toBe("\u001b[1mbold\u001b[22m\n\tok[8mhidden");
  });
});

describe("what others can read or reach", () => {
  it("the data folder is private to the person", () => {
    const repo = makeRepo();
    mkdirSync(join(repo, ".changehop"), { mode: 0o755 });
    init({ cwd: repo, env: {}, launch });
    expect(statSync(join(repo, ".changehop")).mode & 0o777).toBe(0o700);
  });

  it("the dashboard's cookie is only sent to its own secret path, so another local server never gets it", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const db = dbOf(repo);
    const d = await startDashboard({ db, root: repo, worktree: repo });
    const get = (path: string, cookie = "") =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
        const req = request({ agent: false, host: "127.0.0.1", port: d.port, path, headers: { host: `127.0.0.1:${d.port}`, cookie } }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
      });
    try {
      const url = new URL(d.url);
      const secret = url.pathname.match(/^\/d\/([A-Za-z0-9_-]{32})\/$/)?.[1];
      expect(secret).toBeTruthy();
      const first = await get(url.pathname + url.search);
      const cookie = String(first.headers["set-cookie"]);
      expect(cookie).toMatch(new RegExp(`; HttpOnly; SameSite=Strict; Path=/d/${secret}/$`));
      expect(first.headers.location).toBe(`/d/${secret}/`);
      const session = cookie.split(";")[0]!;
      // With the cookie but without the path: nothing.
      expect((await get("/", session)).status).toBe(403);
      expect((await get("/waiting", session)).body).not.toContain(secret);
      const page = await get(`/d/${secret}/`, session);
      expect(page.status).toBe(200);
      // Every link, form and frame on the page carries the path.
      for (const m of page.body.matchAll(/(?:href|action|src)="(\/[^"]*)"/g)) expect(m[1]).toMatch(new RegExp(`^/(d/${secret}|assets)/`));
    } finally {
      await d.close();
      db.close();
    }
  });
});

describe("a project folder whose name is a shell command", () => {
  it("runs nothing when an agent runs changehop's hooks", async () => {
    const dir = join(tempDir(), 'a "b" $(touch pwned) `touch pwned2` \\ c;touch pwned3');
    mkdirSync(dir);
    git(dir, "init", "-q");
    init({ cwd: dir, env: {}, launch });
    const hooks = JSON.parse(readFileSync(join(dir, ".claude/settings.local.json"), "utf8")).hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    const commands = Object.values(hooks).flat().flatMap((h) => h.hooks.map((x) => x.command));
    expect(commands.length).toBeGreaterThan(2);
    for (const c of commands) {
      const r = spawnSync("sh", ["-c", c], { cwd: dir, input: '{"session_id":"s","tool_input":{"file_path":"$(touch pwned4)"}}', encoding: "utf8" });
      expect(r.stderr).toBe("");
    }
    expect(readdirSync(dir).filter((f) => f.startsWith("pwned"))).toEqual([]);
  });
});

describe("file names with accents", () => {
  it("are seen, not skipped", () => {
    const repo = makeRepo();
    writeFile(join(repo, "api/café.py"), "@app.route('/x')\ndef x(): pass\n");
    expect(Object.keys(otherCodeHashes(repo)).map((f) => f.normalize("NFC"))).toEqual(["api/café.py"]);
  });
});
