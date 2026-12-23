// Phase 1, item 1: backend changes nobody published are found from the code, without a publish.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange, rejectChange } from "../src/core/changes.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { findUnpublished, takeSnapshot } from "../src/core/unpublished.js";
import { git, tempDir, writeFile } from "./helpers.js";

const DEMO = fileURLToPath(new URL("../demo/", import.meta.url));
const launch = { command: process.execPath, args: ["changehop", "mcp"] };

function demo() {
  const repo = tempDir("changehop-unpub-");
  cpSync(DEMO, repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "demo");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  return { repo, db };
}

function edit(repo: string, file: string, change: (text: string) => string) {
  const path = join(repo, file);
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

const renameName = (t: string) => t.replace(/\bname: "/g, 'fullName: "').replace("{ id: nextUserId++, name, email }", "{ id: nextUserId++, fullName: name, email }");
const usersEndpoints = (shape: string) => ["/api/users", "/api/users/:id"].map((path) => ({ method: "GET", path, request_shape: "none", response_shape: shape, breaking: true }));

function messages(db: Db, repo: string): string[] {
  return findUnpublished(db, repo, repo).items.map((i) => i.message);
}

describe("unpublished backend changes, found from the code", () => {
  it("finds nothing in the demo as set up", () => {
    const { repo, db } = demo();
    const r = findUnpublished(db, repo, repo);
    expect(r.items).toEqual([]);
    expect(r.note).toBeNull();
    expect(r.base).toMatch(/when changehop was set up/);
  });

  it("finds a field renamed in store.js, a file with no routes, before anything is published", () => {
    const { repo, db } = demo();
    edit(repo, "backend/store.js", renameName);
    expect(messages(db, repo)).toEqual([
      "GET /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.",
      "POST /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.",
      "GET /api/users/:id changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.",
    ]);
    expect(findUnpublished(db, repo, repo).items.map((i) => i.kind)).toEqual(["response", "response", "response"]);
  });

  it("finds a renamed route, as one removed and one added", () => {
    const { repo, db } = demo();
    edit(repo, "backend/app.js", (t) => t.replace('app.get("/api/users/:id"', 'app.get("/api/people/:id"'));
    expect(messages(db, repo)).toEqual([
      "GET /api/people/:id is new in the code (backend/app.js line 44). No published change says so.",
      "GET /api/users/:id is gone from the code (it was in backend/app.js line 44): removed or renamed. No published change says so.",
    ]);
  });

  it("also finds changes that were committed", () => {
    const { repo, db } = demo();
    edit(repo, "backend/store.js", renameName);
    git(repo, "commit", "-q", "-am", "rename");
    expect(messages(db, repo)).toHaveLength(3);
  });

  it("is satisfied once the endpoints are published, pending or approved, but not when the change is rejected", () => {
    const { repo, db } = demo();
    edit(repo, "backend/store.js", renameName);
    const ctx = { db, agentId: "claude-code", worktree: repo, root: repo };
    const c = publishChange(ctx, { summary: "fullName.", reason: "Profile.", files: ["backend/store.js"], endpoints: usersEndpoints("{ id: number; fullName: string; email: string }[]") }).change;
    expect(messages(db, repo)).toEqual(["POST /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so."]);
    rejectChange(db, c.seq, "no");
    expect(messages(db, repo)).toHaveLength(3);
    const c2 = publishChange(ctx, { summary: "fullName.", reason: "Profile.", files: ["backend/store.js"], endpoints: usersEndpoints("{ id: number; fullName: string; email: string }[]") }).change;
    approveChange(db, c2.seq);
    expect(messages(db, repo)).toHaveLength(1);
    // A later edit to a published endpoint shows again.
    edit(repo, "backend/store.js", (t) => t.replace(/email: "/g, 'mail: "').replace("fullName: name, email }", "fullName: name, mail: email }"));
    expect(messages(db, repo)).toContain(`GET /api/users changed in the code after ${c2.id} was published (backend/store.js): its response removes email and adds mail. No published change says so.`);
  });

  it("says when it cannot tell, and never says all is well about a route it cannot read", () => {
    const repo = tempDir("changehop-unpub-");
    git(repo, "init", "-q", "-b", "main");
    writeFile(join(repo, "server/app.js"), 'import express from "express";\nimport { db } from "./db.js";\nconst app = express();\napp.get("/api/users", async (req, res) => res.json(await db.users()));\n');
    writeFile(join(repo, "server/db.js"), 'import pg from "pg";\nexport const db = { users: () => new pg.Pool().query("select name from users") };\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    init({ cwd: repo, env: {}, launch });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
    expect(findUnpublished(db, repo, repo).unreadable).toEqual(["GET /api/users"]);
    writeFile(join(repo, "server/db.js"), 'import pg from "pg";\nexport const db = { users: () => new pg.Pool().query("select full_name from users") };\n');
    const items = findUnpublished(db, repo, repo).items;
    expect(items.map((i) => [i.kind, i.message])).toEqual([
      ["unknown", "GET /api/users: server/db.js changed, and changehop cannot read this route's response (it comes from new pg.Pool().query(), which changehop cannot follow), so it cannot tell whether the API changed."],
    ]);
  });

  it("forgets the differences when the person accepts them", () => {
    const { repo, db } = demo();
    edit(repo, "backend/store.js", renameName);
    takeSnapshot(db, repo, "accept");
    expect(messages(db, repo)).toEqual([]);
    expect(findUnpublished(db, repo, repo).base).toMatch(/when you last ran `changehop accept`/);
  });

  it("starts watching a branch it has no snapshot for, and says so", () => {
    const { repo, db } = demo();
    db.exec("DELETE FROM api_snapshots");
    const first = findUnpublished(db, repo, repo);
    expect(first.items).toEqual([]);
    expect(first.note).toMatch(/started watching branch main now; changes made before were not seen/);
    expect(findUnpublished(db, repo, repo).note).toBeNull();
  });
});

describe("in the CLI (Phase 1 done when: unpublished renames make changehop check fail clearly)", () => {
  async function run(repo: string, args: string[], extra: Partial<Io> = {}) {
    let out = "";
    const io: Io = { cwd: repo, env: {}, interactive: false, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra };
    const code = await main(args, io);
    return { code, out };
  }

  it("changehop check fails on a field renamed without publishing, naming both the change and the frontend lines it breaks", async () => {
    const { repo } = demo();
    expect((await run(repo, ["check"])).code).toBe(0);
    edit(repo, "backend/store.js", renameName);
    const r = await run(repo, ["check"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Changed in the backend code but not published (");
    expect(r.out).toContain("GET /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.");
    expect(r.out).toContain('frontend/app.js:33  reads "name" of each item from GET /api/users, but the backend code does not send it.');
    expect(r.out).toContain("Exit code: 1");
  });

  it("changehop check fails on a route renamed without publishing", async () => {
    const { repo } = demo();
    edit(repo, "backend/app.js", (t) => t.replace('app.get("/api/orders"', 'app.get("/api/purchases"'));
    const r = await run(repo, ["check"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("GET /api/orders is gone from the code (it was in backend/app.js line 57): removed or renamed. No published change says so.");
    expect(r.out).toContain("GET /api/purchases is new in the code (backend/app.js line 57). No published change says so.");
    expect(r.out).toContain("frontend/app.js:34  calls GET /api/orders, but the backend only has POST for that path (backend/app.js line 69).");
  });

  it("changehop pending and changehop log show unpublished changes for every worktree, before anything is published", async () => {
    const { repo } = demo();
    edit(repo, "backend/store.js", renameName);
    for (const cmd of [["pending"], ["log"]]) {
      const r = await run(repo, cmd);
      expect(r.out).toContain(`Changed in the backend code but not published (${repo}, branch main):`);
      expect(r.out).toContain("POST /api/users changed in the code (backend/store.js)");
      expect(r.out).toContain("Ask the agent that made it to publish it, or run `changehop accept` if it does not need publishing.");
    }
  });

  it("changehop accept is for a person at a terminal, and then the differences are gone", async () => {
    const { repo } = demo();
    edit(repo, "backend/store.js", renameName);
    expect((await run(repo, ["accept"])).out).toMatch(/needs an interactive terminal/);
    expect((await run(repo, ["accept"], { interactive: true, env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    const no = await run(repo, ["accept"], { interactive: true, ask: async () => "n" });
    expect(no.out).toContain("Nothing accepted.");
    const yes = await run(repo, ["accept"], { interactive: true, ask: async () => "y" });
    expect(yes.out).toContain("Accepted 3 differences");
    expect((await run(repo, ["check"])).out).not.toContain("not published");
  });
});
