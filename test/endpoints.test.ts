// One endpoint, however its path parameter is spelled; and loading many
// changes at once gives the same result as loading them one by one.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approveChange, hydrateMany, listChanges, loadChange, netEndpoints, publishChange, type ChangeRow } from "../src/core/changes.js";
import { MIGRATIONS, openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { routeKey } from "../src/core/routes.js";
import { ackUpdate, listUpdates } from "../src/core/updates.js";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), "app.get('/api/users/:id', show);\n");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (path: string, response: string, extra: Record<string, unknown> = {}) =>
    publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, {
      summary: `GET ${path} returns ${response}.`,
      reason: "Testing.",
      endpoints: [{ method: "GET", path, request_shape: "none", response_shape: response, breaking: true }],
      files: ["backend/app.js"],
      ...extra,
    }).change;
  return { db, publish };
}

describe("an endpoint is the same however its parameter is spelled", () => {
  it("has one key for :id, {id}, :userId and a trailing slash", () => {
    const keys = ["/api/users/:id", "/api/users/{id}", "/api/users/:userId", "/api/users/:id/", "/api/users/[id]"].map((p) => routeKey("GET", p));
    expect(new Set(keys).size).toBe(1);
    expect(routeKey("GET", "/api/users")).not.toBe(keys[0]);
    expect(routeKey("POST", "/api/users/:id")).not.toBe(keys[0]);
  });

  it("compares a new spelling with what the other agents already have", () => {
    const { db, publish } = setup();
    const c1 = publish("/api/users/:id", "{ id: number; name: string }");
    approveChange(db, c1.seq);
    const c2 = publish("/api/users/{userId}", "{ id: number; fullName: string }");
    const [net] = netEndpoints(db, c2);
    expect(net!.base?.id).toBe("c1"); // not "new to the other agents"
    db.close();
  });

  it("merges pending drafts and replaces approved changes across spellings", () => {
    const { db, publish } = setup();
    const c1 = publish("/api/users/:id", "{ id: number; name: string }");
    approveChange(db, c1.seq);
    publish("/api/users/{id}", "{ id: number; fullName: string }");
    const c3 = publish("/api/users/:userId/", "{ id: number; fullName: string; email: string }");
    expect(loadChange(db, c3.seq - 1)!.draftOf).toBe(c3.seq); // the {id} draft merged into c3
    approveChange(db, c3.seq);
    expect(loadChange(db, c1.seq)!.status).toBe("superseded");
    expect(loadChange(db, c1.seq)!.supersededBy).toBe(c3.seq);
    db.close();
  });

  it("delivers the spellings as one update, and one acknowledgement covers it", () => {
    const { db, publish } = setup();
    const c1 = publish("/api/users/:id", "{ id: number; name: string }");
    approveChange(db, c1.seq);
    const c2 = publish("/api/users/{id}", "{ id: number; fullName: string }", { summary: "A different change to the same endpoint.", reason: "Later." });
    approveChange(db, c2.seq);
    const updates = listUpdates(db, "cursor");
    // One update with the final shape; before route keys these were two updates for two "different" endpoints.
    expect(updates.map((u) => u.id)).toEqual(["c1+c2"]);
    expect(updates[0]!.endpoints.map((e) => `${e.path} ${e.responseShape}`)).toEqual(["/api/users/{id} { id: number; fullName: string }"]);
    ackUpdate(db, "cursor", "c1+c2");
    expect(listUpdates(db, "cursor")).toEqual([]);
    db.close();
  });

  it("refuses a change that lists the same endpoint twice under two spellings", () => {
    const { db } = setup();
    expect(() =>
      publishChange({ db, agentId: "claude-code", worktree: tempDir(), root: tempDir() }, {
        summary: "Twice.",
        reason: "Testing.",
        endpoints: [
          { method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number }", breaking: false },
          { method: "GET", path: "/api/users/{id}", request_shape: "none", response_shape: "{ id: number }", breaking: false },
        ],
        files: ["backend/app.js"],
      }),
    ).toThrow("Invalid field endpoints[1]: GET /api/users/{id} is the same endpoint as GET /api/users/:id (only the parameter is spelled differently); list it once.");
    db.close();
  });

  it("fills the key for endpoints stored before this version (migration 8)", () => {
    const path = join(tempDir(), "old.db");
    const old = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 7)) old.exec(m);
    old.exec("PRAGMA user_version = 7");
    old.exec("INSERT INTO agents VALUES ('claude-code', 'Claude Code', 'then', NULL)");
    old.exec("INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status) VALUES ('claude-code', 'then', 's', 'r', 'main', 'approved')");
    old.exec("INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking) VALUES (1, 0, 'GET', '/api/users/{id}/', 'none', '{}', 0)");
    old.close();
    const db = openDatabase(path);
    expect(db.prepare("SELECT route_key FROM change_endpoints").get()).toEqual({ route_key: "GET /api/users/:" });
    db.close();
  });
});

describe("loading changes in bulk", () => {
  it("keeps each change's endpoints, files, reverts, warnings and skills with that change", () => {
    const { db, publish } = setup();
    const a = publish("/api/users/:id", "{ id: number }", { skills_used: ["api-design"] });
    approveChange(db, a.seq);
    publish("/api/orders", "{ id: number }[]", { files: ["backend/orders.js", "backend/app.js"] });
    publish("/api/users/:id", "{ id: number; name: string }", { reverts: [a.id] });
    const rows = db.prepare("SELECT * FROM changes ORDER BY seq").all() as unknown as ChangeRow[];
    const [c1, c2, c3] = hydrateMany(db, rows);
    expect(c1!.endpoints.map((e) => e.path)).toEqual(["/api/users/:id"]);
    expect(c1!.skillsUsed).toEqual(["api-design"]);
    expect(c2!.endpoints.map((e) => e.path)).toEqual(["/api/orders"]);
    expect(c2!.files).toEqual(["backend/app.js", "backend/orders.js"]);
    expect(c2!.skillsUsed).toEqual([]);
    expect(c3!.reverts).toEqual([a.seq]);
    expect(c3!.endpoints[0]!.responseShape).toBe("{ id: number; name: string }");
    for (const c of [c1!, c2!, c3!]) expect(c.warnings).toEqual(loadChange(db, c.seq)!.warnings);
    expect(hydrateMany(db, [])).toEqual([]);
    expect(listChanges(db).map((c) => c.id)).toEqual(["c3", "c2", "c1"]);
    db.close();
  });
});
