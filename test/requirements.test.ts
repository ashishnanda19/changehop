// Requirements: recorded and linked by the developer, never by agents.
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publishChange } from "../src/core/changes.js";
import { MIGRATIONS, openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import {
  addRequirement,
  linkChange,
  listRequirements,
  parseRequirementId,
  requirementsFor,
  setRequirementDone,
  unlinkChange,
} from "../src/core/requirements.js";
import { TOOLS } from "../src/mcp/server.js";
import { makeRepo, tempDir } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const change = (summary: string, response: string) => ({
  summary,
  reason: "Profile page.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: response, breaking: true }],
  files: ["backend/app.js"],
});

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (raw: unknown) => publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, raw).change;
  return { repo, db, publish };
}

describe("requirements", () => {
  it("records, lists open ones first, and marks them met or open again", () => {
    const { db } = setup();
    const a = addRequirement(db, { title: "  Profile page   shows avatars ", details: "Round, 48px." });
    const b = addRequirement(db, { title: "Orders can be cancelled" });
    expect(a).toMatchObject({ id: "r1", title: "Profile page shows avatars", details: "Round, 48px.", doneAt: null, changes: [] });
    setRequirementDone(db, a.seq, true);
    expect(listRequirements(db).map((r) => r.id)).toEqual([b.id, a.id]);
    expect(setRequirementDone(db, a.seq, false).doneAt).toBeNull();
    db.close();
  });

  it("refuses empty or overlong text and says what to do", () => {
    const { db } = setup();
    expect(() => addRequirement(db, { title: "   " })).toThrow(/needs a title/);
    expect(() => addRequirement(db, { title: "x".repeat(201) })).toThrow(/limit is 200/);
    expect(() => addRequirement(db, { title: "ok", details: "x".repeat(2001) })).toThrow(/limit is 2000/);
    expect(() => parseRequirementId("c3")).toThrow(/not a requirement id/);
    expect(parseRequirementId("R12")).toBe(12);
    db.close();
  });

  it("never stores a secret or a value from .env", () => {
    const { db, repo } = setup();
    expect(() => addRequirement(db, { title: "Use token ghp_" + "a".repeat(36) })).toThrow(/GitHub token.*never stores secrets/s);
    writeFileSync(join(repo, ".env"), "STRIPE=sk_test_value_123456\n");
    expect(() => addRequirement(db, { title: "Billing", details: "key is sk_test_value_123456" }, [repo])).toThrow(/never stores/);
    expect(listRequirements(db)).toEqual([]);
    db.close();
  });

  it("links changes, and a change's requirements include those of the drafts merged into it", () => {
    const { db, publish } = setup();
    const r = addRequirement(db, { title: "Profile shows full names" });
    const c1 = publish(change("displayName instead of name.", "{ id: number; displayName: string }"));
    linkChange(db, c1.seq, r.seq);
    linkChange(db, c1.seq, r.seq); // twice is fine
    const c2 = publish(change("fullName instead of name.", "{ id: number; fullName: string }"));
    expect(requirementsFor(db, [c2.seq])).toEqual([]);
    expect(requirementsFor(db, [c1.seq, c2.seq]).map((x) => x.id)).toEqual(["r1"]);
    expect(listRequirements(db)[0]!.changes).toEqual([c1.seq]);
    unlinkChange(db, c1.seq, r.seq);
    expect(listRequirements(db)[0]!.changes).toEqual([]);
    expect(() => linkChange(db, 99, r.seq)).toThrow(/no change c99/);
    expect(() => linkChange(db, c1.seq, 99)).toThrow(/no requirement r99/);
    db.close();
  });

  it("is not reachable through any MCP tool", () => {
    expect(TOOLS.some((t) => /requirement/i.test(`${t.tool.name} ${t.tool.description}`))).toBe(false);
  });

  it("adds the requirement tables to a version 4 database, keeping its changes", () => {
    const path = join(tempDir(), "v4.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 4)) raw.exec(m);
    raw.exec("PRAGMA user_version = 4");
    raw.exec("INSERT INTO agents VALUES ('claude-code', 'Claude Code', 'then', NULL)");
    raw.exec("INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status) VALUES ('claude-code', 'then', 's', 'r', 'main', 'pending')");
    raw.close();
    const db = openDatabase(path);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
    const r = addRequirement(db, { title: "Still works" });
    linkChange(db, 1, r.seq);
    expect(requirementsFor(db, [1]).map((x) => x.title)).toEqual(["Still works"]);
    db.close();
  });
});
