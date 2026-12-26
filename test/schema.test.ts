// The SQLite schema from SPEC.md: changes, endpoints, files and per-agent read state.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { registerAgent } from "../src/core/agents.js";
import { MIGRATIONS, openDatabase, type Db } from "../src/core/db.js";
import { tempDir } from "./helpers.js";

function setup(): Db {
  const db = openDatabase(join(tempDir(), "changehop.db"), { create: true });
  registerAgent(db, "claude-code", "Claude Code");
  registerAgent(db, "cursor", "Grok Build");
  return db;
}

function insertChange(db: Db, overrides: Record<string, unknown> = {}): number {
  const row = {
    from_agent: "claude-code",
    created_at: "2026-12-22T10:00:00.000Z",
    summary: "Renamed name to fullName on GET /api/users/:id.",
    reason: "Product asked for full names.",
    git_branch: "main",
    git_commit: "abc123",
    status: "pending",
    ...overrides,
  };
  const result = db
    .prepare(
      `INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, git_commit, status)
       VALUES (:from_agent, :created_at, :summary, :reason, :git_branch, :git_commit, :status)`,
    )
    .run(row as Record<string, string>);
  return Number(result.lastInsertRowid);
}

describe("schema", () => {
  it("has every table from the spec", () => {
    const db = setup();
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
      .map((t) => t.name)
      .filter((n) => !n.startsWith("sqlite_"));
    expect(tables).toEqual(["acks", "agent_runs", "agents", "api_snapshots", "app_key", "app_notices", "approval_key", "auto_decisions", "briefs", "change_endpoints", "change_files", "change_items", "change_overrules", "change_requirements", "change_reverts", "change_skills", "change_targets", "change_warnings", "changes", "decisions", "deliveries", "edit_warnings", "file_claims", "file_edits", "fix_waits", "fixes", "handoffs", "hook_prompts", "hook_runs", "job_folders", "job_steps", "job_turns", "jobs", "memories", "next_steps", "past_lines", "phone_alerts", "phone_key", "project_commands", "receipts", "requests", "requirements", "run_tries", "sessions", "settings", "skill_installs", "skill_sources", "story_marks", "verify_runs", "work_items", "work_reports"]);
    db.close();
  });

  it("stores a full change with endpoints, files and read state", () => {
    const db = setup();
    const seq = insertChange(db);
    db.prepare(
      `INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking)
       VALUES (?, 0, 'GET', '/api/users/:id', NULL, '{ id: number; fullName: string; email: string }', 1)`,
    ).run(seq);
    db.prepare("INSERT INTO change_files (change_seq, path) VALUES (?, 'backend/app.js')").run(seq);
    db.prepare("INSERT INTO acks (agent_id, change_seq, acked_at) VALUES ('cursor', ?, '2026-12-22T11:00:00Z')").run(seq);

    const row = db
      .prepare(
        `SELECT c.status, e.method, e.path, e.breaking, f.path AS file, a.agent_id AS acked_by
         FROM changes c
         JOIN change_endpoints e ON e.change_seq = c.seq
         JOIN change_files f ON f.change_seq = c.seq
         JOIN acks a ON a.change_seq = c.seq`,
      )
      .get();
    expect(row).toEqual({
      status: "pending",
      method: "GET",
      path: "/api/users/:id",
      breaking: 1,
      file: "backend/app.js",
      acked_by: "cursor",
    });
    db.close();
  });

  it("only allows the four statuses from the spec", () => {
    const db = setup();
    for (const status of ["pending", "approved", "rejected", "superseded"]) insertChange(db, { status });
    expect(() => insertChange(db, { status: "deleted" })).toThrow(/CHECK constraint/);
    db.close();
  });

  it("rejects bad data at the database level", () => {
    const db = setup();
    expect(() => insertChange(db, { from_agent: "copilot" })).toThrow(/FOREIGN KEY/);
    expect(() => insertChange(db, { summary: "" })).toThrow(/CHECK constraint/);
    const seq = insertChange(db);
    const endpoint = db.prepare(
      "INSERT INTO change_endpoints (change_seq, position, method, path, breaking) VALUES (?, ?, ?, ?, ?)",
    );
    expect(() => endpoint.run(seq, 0, "FETCH", "/api/x", 0)).toThrow(/CHECK constraint/);
    expect(() => endpoint.run(seq, 0, "GET", "api/x", 0)).toThrow(/CHECK constraint/);
    expect(() => endpoint.run(seq, 0, "GET", "/api/x", 2)).toThrow(/CHECK constraint/);
    db.close();
  });

  it("removes endpoints, files and acks with their change", () => {
    const db = setup();
    const seq = insertChange(db);
    db.prepare("INSERT INTO change_files (change_seq, path) VALUES (?, 'a.js')").run(seq);
    db.prepare("INSERT INTO acks (agent_id, change_seq, acked_at) VALUES ('cursor', ?, 'now')").run(seq);
    db.prepare("DELETE FROM changes WHERE seq = ?").run(seq);
    expect(db.prepare("SELECT count(*) AS n FROM change_files").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM acks").get()).toEqual({ n: 0 });
    db.close();
  });

  it("upgrades a database created before the changes tables existed", () => {
    const path = join(tempDir(), "old.db");
    const old = new DatabaseSync(path);
    old.exec(MIGRATIONS[0]!);
    old.exec("PRAGMA user_version = 1");
    old.exec("INSERT INTO agents VALUES ('cursor', 'Grok Build', 'then', NULL)");
    old.close();

    const db = openDatabase(path);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
    expect(db.prepare("SELECT id FROM agents").all()).toEqual([{ id: "cursor" }]);
    expect(db.prepare("SELECT count(*) AS n FROM changes").get()).toEqual({ n: 0 });
    db.close();
  });
});
