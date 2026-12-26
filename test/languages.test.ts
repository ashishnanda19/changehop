// Phase 6 A: code in languages changehop cannot read is found with git and said plainly.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { languageOf, looksLikeApiFile } from "../src/core/languages.js";
import { stopHookMessage } from "../src/core/stophook.js";
import { findUnpublished, takeSnapshot } from "../src/core/unpublished.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["/x/changehop.js", "mcp"] };
const FASTAPI = 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/api/users/{id}")\ndef user(id: int):\n    return {"id": id, "name": "Ada"}\n';
/** A framework changehop cannot read. */
const FLASK = 'from flask import Flask\napp = Flask(__name__)\n\n@app.get("/api/users/<id>")\ndef user(id):\n    return {"id": id, "name": "Ada"}\n';

function setup(app = FLASK) {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.py"), app);
  writeFile(join(repo, "backend/models/user.py"), "class User:\n    name: str\n");
  writeFile(join(repo, "backend/test_app.py"), 'def test_user():\n    assert True\n');
  writeFile(join(repo, "scripts/tool.py"), "print('hello')\n");
  writeFile(join(repo, "frontend/app.js"), 'fetch("/api/users/1");\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch, adapters: [] });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  db.prepare("INSERT INTO agents (id, display_name, registered_at) VALUES ('claude-code', 'Claude Code', '2026-12-23T00:00:00Z'), ('cursor', 'Grok Build', '2026-12-23T00:00:00Z')").run();
  return { repo, db };
}

describe("languages changehop cannot read", () => {
  it("knows the language of a file and whether it looks like API code", () => {
    expect(languageOf("backend/app.py")).toBe("Python");
    expect(languageOf("svc/main.go")).toBe("Go");
    expect(languageOf("web/app.ts")).toBe("TypeScript");
    expect(languageOf("README.md")).toBeNull();
    expect(looksLikeApiFile("svc/main.go", 'http.HandleFunc("/api/users", users)')).toBe(true);
    expect(looksLikeApiFile("src/Users.java", "@GetMapping(\"/api/users\")")).toBe(true);
    expect(looksLikeApiFile("app/models/user.rb", "class User; end")).toBe(true);
    expect(looksLikeApiFile("scripts/tool.py", "print('hello')")).toBe(false);
  });

  it("a changed Python route file is reported as unpublished; tests and plain scripts are not", () => {
    const { repo, db } = setup();
    writeFile(join(repo, "backend/app.py"), FLASK.replace('"name"', '"fullName"'));
    writeFile(join(repo, "backend/test_app.py"), "def test_user():\n    assert 1\n");
    writeFile(join(repo, "scripts/tool.py"), "print('bye')\n");
    const found = findUnpublished(db, repo, repo);
    expect(found.items.map((i) => i.message)).toEqual([
      "backend/app.py changed (Python). changehop cannot read Python, so it cannot tell whether the API changed. If it did, publish it; if not, run `changehop accept`.",
    ]);
  });

  it("a new file in a models folder counts; the stop hook asks once; changehop accept clears it", () => {
    const { repo, db } = setup();
    writeFile(join(repo, "backend/models/order.py"), "class Order:\n    total: int\n");
    const first = stopHookMessage(db, repo, repo, "claude-code");
    expect(first).toContain("backend/models/order.py changed (Python)");
    expect(stopHookMessage(db, repo, repo, "claude-code")).toBeNull();
    expect(takeSnapshot(db, repo, "accept")).toBe(true);
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
  });

  it("a publish that lists the file covers it", () => {
    const { repo, db } = setup();
    writeFile(join(repo, "backend/app.py"), FLASK.replace('"name"', '"fullName"'));
    const c = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users have fullName.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.py"] },
    ).change;
    approveChange(db, c.seq);
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
  });

  it("snapshots from before this phase compare nothing, so there is no false alarm", () => {
    const { repo, db } = setup();
    for (const row of db.prepare("SELECT id, api FROM api_snapshots").all() as Array<{ id: number; api: string }>) {
      const api = JSON.parse(row.api);
      delete api.other;
      db.prepare("UPDATE api_snapshots SET api = ? WHERE id = ?").run(JSON.stringify(api), row.id);
    }
    writeFile(join(repo, "backend/app.py"), FLASK.replace('"name"', '"fullName"'));
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
  });

  it("names at most 10 files and counts the rest", () => {
    const { repo, db } = setup();
    for (let i = 0; i < 13; i++) writeFile(join(repo, `backend/models/m${String(i).padStart(2, "0")}.py`), `class M${i}: pass\n`);
    const items = findUnpublished(db, repo, repo).items;
    expect(items).toHaveLength(11);
    expect(items.at(-1)!.message).toBe("3 more files in languages changehop cannot read changed (Python). Run `git status` to see them.");
  });
});

describe("a FastAPI project", () => {
  const rename = (repo: string) => writeFile(join(repo, "backend/app.py"), FASTAPI.replace('"name"', '"fullName"'));

  it("a changed answer is named, and a file that feeds no route is not", () => {
    const { repo, db } = setup(FASTAPI);
    writeFile(join(repo, "backend/models/order.py"), "class Order:\n    total: int\n");
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
    rename(repo);
    expect(findUnpublished(db, repo, repo).items.map((i) => `${i.kind}: ${i.message}`)).toEqual([
      "response: GET /api/users/{id} changed in the code (backend/app.py): its response removes name and adds fullName. No published change says so.",
    ]);
    expect(takeSnapshot(db, repo, "accept")).toBe(true);
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
  });

  it("while an answer cannot be read, other changed files are still named", () => {
    const { repo, db } = setup(FASTAPI.replace('return {"id": id, "name": "Ada"}', "return load(id)"));
    writeFile(join(repo, "backend/models/order.py"), "class Order:\n    total: int\n");
    expect(findUnpublished(db, repo, repo).items.map((i) => i.message)).toEqual([
      "backend/models/order.py changed (Python). It feeds no FastAPI route that changehop could follow, but some answers could not be read, so it cannot tell whether the API changed. If it did, publish it; if not, run `changehop accept`.",
    ]);
  });

  it("a snapshot from before changehop read Python: the routes are not all new, and the changed file is named as before", () => {
    const { repo, db } = setup(FASTAPI);
    for (const row of db.prepare("SELECT id, api FROM api_snapshots").all() as Array<{ id: number; api: string }>) {
      const api = JSON.parse(row.api);
      delete api.python;
      api.endpoints = {};
      api.files = {};
      db.prepare("UPDATE api_snapshots SET api = ? WHERE id = ?").run(JSON.stringify(api), row.id);
    }
    expect(findUnpublished(db, repo, repo).items).toEqual([]);
    rename(repo);
    expect(findUnpublished(db, repo, repo).items.map((i) => i.message)).toEqual([
      "backend/app.py changed (Python). The last full look at this project was before changehop could read FastAPI, so it cannot tell whether the API changed. If it did, publish it; if not, run `changehop accept`.",
    ]);
  });
});
