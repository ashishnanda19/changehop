// Phase 12: several processes at once, crashes, upgrades, and errors that say what to do next.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeText } from "../src/adapters/write.js";
import { MIGRATIONS, openDatabase, SCHEMA_VERSION } from "../src/core/db.js";
import { BridgeError, describeError } from "../src/core/errors.js";
import { init } from "../src/core/init.js";
import { findWorktree } from "../src/core/location.js";
import { listRuns } from "../src/core/runs.js";
import { makeRepo, tempDir } from "./helpers.js";
import { launch } from "./run-helpers.js";

const DIST = new URL("../dist/", import.meta.url).href;
const dbPath = (repo: string) => join(repo, ".changehop", "changehop.db");

/** Run a module in its own process. `until`: kill it hard once it has printed this. */
function child(code: string, until?: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d: Buffer) => {
      out += d;
      if (until && out.includes(until)) p.kill("SIGKILL");
    });
    p.stderr.on("data", (d: Buffer) => (out += d));
    p.on("close", (c) => resolve({ code: c, out }));
  });
}

const sound = (db: DatabaseSync) => {
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
};

const publishing = (repo: string, agent: string, count: string) => `
  import { openDatabase } from "${DIST}core/db.js"; import { publishChange } from "${DIST}core/changes.js"; import { saveProgress } from "${DIST}core/memory.js"; import { recordEdit, recordRequest } from "${DIST}core/work.js";
  const repo = ${JSON.stringify(repo)}, agentId = "${agent}"; const db = openDatabase(${JSON.stringify(dbPath(repo))});
  for (let i = 0; i < ${count}; i++) {
    publishChange({ db, agentId, worktree: repo, root: repo }, { summary: agentId + " " + process.pid + " change " + i, reason: "r", files: ["README.md"], endpoints: [{ method: "GET", path: "/p" + process.pid + "/" + i, request_shape: "none", response_shape: "{ id: number }", breaking: false }] });
    saveProgress({ db, agentId, worktree: repo }, { next: ["step " + process.pid + " " + i] });
    recordRequest(db, { agentId, worktree: repo, text: "request " + process.pid + " " + i, source: "hook", conversation: "s", onlyIfNew: false });
    console.log("wrote", i);
  }
  db.close();`;

describe("several agents writing at once", () => {
  it("four processes publish, note and record together, and nothing is lost", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const all = await Promise.all(["claude-code", "cursor", "claude-code", "cursor"].map((a) => child(publishing(repo, a, "6"))));
    for (const r of all) expect(r).toMatchObject({ code: 0 });
    const db = openDatabase(dbPath(repo));
    const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(n("SELECT count(*) AS n FROM changes")).toBe(24);
    expect(n("SELECT count(*) AS n FROM change_endpoints")).toBe(24);
    expect(n("SELECT count(*) AS n FROM requests")).toBe(24);
    expect(n("SELECT count(*) AS n FROM memories WHERE text LIKE 'step %'")).toBe(24);
    sound(db);
    db.close();
  }, 60_000);

  it("two processes that upgrade the same database at the same time both work", async () => {
    const path = join(tempDir(), "changehop.db");
    olderDatabase(path, SCHEMA_VERSION - 1);
    const open = `import { openDatabase } from "${DIST}core/db.js"; const db = openDatabase(${JSON.stringify(path)}); console.log(JSON.stringify(db.prepare("PRAGMA user_version").get())); db.close();`;
    const all = await Promise.all([child(open), child(open), child(open)]);
    for (const r of all) expect(r).toEqual({ code: 0, out: `{"user_version":${SCHEMA_VERSION}}\n` });
  }, 30_000);
});

describe("a crash", () => {
  it("in the middle of writing leaves a whole database, and work goes on", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    for (let i = 0; i < 3; i++) await child(publishing(repo, "claude-code", "100000"), `wrote ${i}`);
    // One that dies holding the write lock, halfway through a transaction.
    await child(`import { openDatabase } from "${DIST}core/db.js"; const db = openDatabase(${JSON.stringify(dbPath(repo))}); db.exec("BEGIN IMMEDIATE; INSERT INTO agents (id, display_name, registered_at) VALUES ('half', 'Half', 'x')"); process.kill(process.pid, "SIGKILL");`);
    const db = openDatabase(dbPath(repo));
    sound(db);
    expect(db.prepare("SELECT 1 FROM agents WHERE id = 'half'").get()).toBeUndefined();
    expect(db.prepare("SELECT count(*) AS n FROM changes c WHERE NOT EXISTS (SELECT 1 FROM change_endpoints e WHERE e.change_seq = c.seq)").get()).toEqual({ n: 0 });
    db.close();
    expect(await child(publishing(repo, "cursor", "1"))).toMatchObject({ code: 0 });
  }, 60_000);

  it("while writing an agent's config leaves the old file or the new one, never half", async () => {
    const file = join(tempDir(), ".mcp.json");
    writeFileSync(file, JSON.stringify({ v: "old" }));
    for (let i = 0; i < 4; i++) {
      await child(`import { writeText } from "${DIST}adapters/write.js"; for (let i = 0; ; i++) { writeText(${JSON.stringify(file)}, JSON.stringify({ v: "x".repeat(3_000_000) + i })); console.log("w" + i + "."); }`, `w${i}.`);
      expect(() => JSON.parse(readFileSync(file, "utf8"))).not.toThrow();
    }
  }, 30_000);

  it("keeps a config file's permissions and leaves no temporary file", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.json"), "{}", { mode: 0o600 });
    writeText(join(dir, "a.json"), "{ }");
    expect(statSync(join(dir, "a.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });

  it("of changehop during a run does not leave the run going for ever", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const gone = Number((await child("console.log(process.pid)")).out);
    const db = openDatabase(dbPath(repo));
    db.exec("INSERT INTO changes (from_agent, created_at, summary, reason, git_branch) VALUES ('cursor', 'x', 's', 'r', 'main')");
    const add = db.prepare("INSERT INTO agent_runs (change_seq, agent_id, mode, branch, worktree, base_commit, started_at, status, pid, owner_pid) VALUES (1, 'claude-code', 'manual', 'b', '/w', 'c', ?, 'running', ?, ?)");
    add.run(new Date().toISOString(), gone, gone);
    add.run(new Date().toISOString(), gone, process.pid);
    const [alive, dead] = listRuns(db);
    expect(alive).toMatchObject({ status: "running" });
    expect(dead).toMatchObject({ status: "failed" });
    expect(dead!.summary).toMatch(/changehop stopped before this run ended.*branch b/);
    db.close();
  });
});

/** A database as an older changehop left it, with something in it. */
function olderDatabase(path: string, version: number): void {
  const db = new DatabaseSync(path);
  db.function("bridge_route_key", { deterministic: true }, (m, p) => `${String(m)} ${String(p)}`);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  const fill: Array<[number, string]> = [
    [1, "INSERT INTO agents (id, display_name, registered_at) VALUES ('claude-code', 'Claude Code', '2026-01-01T00:00:00Z'), ('cursor', 'Cursor', '2026-01-01T00:00:00Z')"],
    [2, "INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status, decided_at) VALUES ('claude-code', '2026-01-02T00:00:00Z', 'Renamed name', 'because', 'main', 'approved', '2026-01-02T01:00:00Z'), ('cursor', '2026-01-03T00:00:00Z', 'Second', 'because', 'main', 'pending', NULL)"],
    [2, "INSERT INTO change_endpoints (change_seq, position, method, path, response_shape, breaking) VALUES (1, 0, 'GET', '/api/users/:id', '{ id: number }', 1)"],
    [2, "INSERT INTO change_files VALUES (1, 'backend/app.js')"],
    [2, "INSERT INTO acks (agent_id, change_seq, acked_at) VALUES ('cursor', 1, '2026-01-02T02:00:00Z')"],
  ];
  for (let v = 1; v <= version; v++) {
    db.exec(MIGRATIONS[v - 1]!);
    for (const [at, sql] of fill) if (at === v) db.exec(sql);
  }
  // From the version that has them: a row in newer tables too.
  const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t) !== undefined;
  if (has("requests")) db.exec("INSERT INTO requests (agent_id, worktree, text, source, created_at) VALUES ('cursor', '/w', 'please', 'hook', '2026-01-04T00:00:00Z')");
  if (has("memories")) db.exec("INSERT INTO memories (kind, text, agent_id, session, worktree, created_at, updated_at) VALUES ('goal', 'ship it', 'cursor', 's', '/w', '2026-01-04T00:00:00Z', '2026-01-04T00:00:00Z')");
  if (has("hook_runs")) db.exec("INSERT INTO hook_runs (agent_id, event, worktree, last_at, last_outcome) VALUES ('cursor', 'stop', '/w', '2026-01-04T00:00:00Z', 'ok')");
  db.exec(`PRAGMA user_version = ${version}`);
  db.close();
}

describe("upgrading", () => {
  it("works from every earlier schema, with its data, and keeps one backup from before", () => {
    for (let v = 1; v < SCHEMA_VERSION; v++) {
      const dir = tempDir();
      const path = join(dir, "changehop.db");
      olderDatabase(path, v);
      const before = new DatabaseSync(path);
      const tables = (before.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name);
      const count = (db: DatabaseSync, t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
      const counts = tables.map((t) => count(before, t));
      before.close();
      const db = openDatabase(path);
      sound(db);
      expect(tables.map((t) => count(db, t)), `from schema ${v}`).toEqual(counts);
      if (v >= 2) expect(db.prepare("SELECT summary, status FROM changes ORDER BY seq").all()).toEqual([{ summary: "Renamed name", status: "approved" }, { summary: "Second", status: "pending" }]);
      db.close();
      expect(readdirSync(dir).filter((f) => f.startsWith("backup"))).toEqual([`backup-schema-${v}.db`]);
      const backup = new DatabaseSync(join(dir, `backup-schema-${v}.db`));
      expect(backup.prepare("PRAGMA user_version").get()).toEqual({ user_version: v });
      expect(tables.map((t) => count(backup, t))).toEqual(counts);
      backup.close();
    }
  });

  it("keeps only the newest backup, and makes none for a new or current database", () => {
    const dir = tempDir();
    const path = join(dir, "changehop.db");
    openDatabase(path, { create: true }).close();
    openDatabase(path).close();
    expect(readdirSync(dir).filter((f) => f.startsWith("backup"))).toEqual([]);
    rmSync(path);
    olderDatabase(path, 20);
    writeFileSync(join(dir, "backup-schema-12.db"), "older");
    openDatabase(path).close();
    expect(readdirSync(dir).filter((f) => f.startsWith("backup"))).toEqual(["backup-schema-20.db"]);
  });
});

describe("errors say what to do next", () => {
  const next = (e: unknown) => describeError(e).split("What to do next: ")[1] ?? "";
  const failure = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error("it did not fail");
  };

  it("a damaged database: left alone, with where the backup is", () => {
    const dir = tempDir();
    const path = join(dir, "changehop.db");
    writeFileSync(path, "garbage ".repeat(500));
    const plain = failure(() => openDatabase(path));
    expect(plain).toBeInstanceOf(BridgeError);
    expect(describeError(plain)).toMatch(/damaged[\s\S]*move .*changehop\.db.*changehop init/i);
    writeFileSync(join(dir, "backup-schema-20.db"), "x");
    expect(describeError(failure(() => openDatabase(path)))).toContain("backup-schema-20.db");
    expect(readFileSync(path, "utf8")).toMatch(/^garbage/);
  });

  it("a database that stays locked", () => {
    expect(next(Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }))).toMatch(/another changehop.*again/i);
  });

  it("the disk and permissions", () => {
    const sys = (code: string) => Object.assign(new Error(`${code}: something, open '/a/b.json'`), { code, path: "/a/b.json" });
    expect(describeError(sys("EACCES"))).toMatch(/not allowed.*\/a\/b\.json[\s\S]*ls -l/);
    expect(describeError(sys("ENOSPC"))).toMatch(/disk is full[\s\S]*free/i);
    expect(describeError(sys("EROFS"))).toMatch(/read-only/);
    expect(describeError(sys("EMFILE"))).toMatch(/too many open files/i);
    for (const c of ["EACCES", "ENOSPC", "EROFS", "EMFILE"]) expect(describeError(sys(c))).not.toContain("Unexpected error");
  });

  it("a folder changehop may not write in", () => {
    const repo = makeRepo();
    chmodSync(repo, 0o555);
    try {
      expect(describeError(failure(() => init({ cwd: repo, env: {}, launch })))).toMatch(/not allowed/);
    } finally {
      chmodSync(repo, 0o755);
    }
    expect(existsSync(join(repo, ".mcp.json"))).toBe(false);
  });

  it("git missing, and a repository git refuses because someone else owns it", () => {
    const repo = makeRepo();
    const path = process.env.PATH;
    try {
      process.env.PATH = tempDir();
      expect(describeError(failure(() => findWorktree(repo)))).toMatch(/git is not installed[\s\S]*Install git/);
      const fake = tempDir();
      writeFileSync(join(fake, "git"), `#!/bin/sh\n[ "$1" = --version ] && exit 0\necho "fatal: detected dubious ownership in repository at '${repo}'" >&2\nexit 128\n`, { mode: 0o755 });
      process.env.PATH = `${fake}:/bin`;
      expect(describeError(failure(() => findWorktree(repo)))).toMatch(/another user owns[\s\S]*safe\.directory/);
    } finally {
      process.env.PATH = path;
    }
  });

  it("no code throws an error without a next step", () => {
    const src = fileURLToPath(new URL("../src/", import.meta.url));
    const bare: string[] = [];
    for (const f of readdirSync(src, { recursive: true }) as string[]) {
      if (!f.endsWith(".ts")) continue;
      readFileSync(join(src, f), "utf8").split("\n").forEach((line, i) => {
        if (/throw (new (Type|Range)?Error\(|Object\.assign\(new Error|["'`])/.test(line)) bare.push(`${f}:${i + 1}`);
      });
    }
    // Two are not for people: a mistake in an adapter file (found by the tests), and the dry run's own "file not there".
    expect(bare.map((b) => b.replace(/:\d+$/, "")).sort()).toEqual(["adapters/index.ts", "adapters/write.ts"]);
  });
});
