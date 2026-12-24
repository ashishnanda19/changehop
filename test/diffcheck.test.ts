// publish_change compares what the agent claims with what git says changed.
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerAgent } from "../src/core/agents.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

const APP = `import express from "express";
const app = express();

app.get("/api/users", (req, res) => {
  res.json(users.map(({ id, name }) => ({ id, name })));
});

app.post("/api/users", (req, res) => {
  const { name, email } = req.body;
  res.status(201).json(addUser({ name, email }));
});

app.get("/api/orders", (req, res) => {
  res.json(orders);
});
`;

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend", "app.js"), APP);
  writeFile(join(repo, "backend", "store.js"), "export const users = [];\n");
  writeFile(join(repo, "frontend", "app.js"), 'const users = await axios.get("/api/users");\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  const db = openDatabase(join(repo, ".changehop", "changehop.db"), { create: true });
  registerAgent(db, "claude-code", "Claude Code");
  registerAgent(db, "cursor", "Grok Build");
  const edit = (file: string, from: string, to: string) => {
    const path = join(repo, file);
    writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
  };
  const publish = (endpoints: Array<{ method: string; path: string }>, files: string[], agentId = "claude-code") =>
    publishChange(
      { db, agentId, worktree: repo, root: repo },
      {
        summary: "Users have fullName.",
        reason: "Asked for it.",
        endpoints: endpoints.map((e) => ({ ...e, request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true })),
        files,
      },
    ).change;
  return { repo, db, edit, publish };
}

describe("checking a change against git", () => {
  it("is quiet when the claim matches the diff", () => {
    const { edit, publish } = setup();
    edit("backend/app.js", "({ id, name }) => ({ id, name })", "({ id, name }) => ({ id, fullName: name })");
    expect(publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]).warnings).toEqual([]);
  });

  it("warns about a changed route that was not published", () => {
    const { edit, publish } = setup();
    edit("backend/app.js", "({ id, name }) => ({ id, name })", "({ id, name }) => ({ id, fullName: name })");
    edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]).warnings;
    expect(warnings).toEqual([
      { kind: "unpublished-route", message: "POST /api/users changed in backend/app.js (line 8) but is not in endpoints." },
    ]);
  });

  it("warns about a new route, and says when its file is not listed", () => {
    const { edit, publish } = setup();
    edit("backend/app.js", 'app.get("/api/orders"', 'app.get("/api/products", (req, res) => res.json([]));\n\napp.get("/api/orders"');
    edit("backend/store.js", "[]", "[1]");
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/store.js"]).warnings;
    expect(warnings.map((w) => w.message)).toEqual([
      "GET /api/products changed in backend/app.js (line 13) but is not in endpoints, and backend/app.js is not in files.",
    ]);
  });

  it("warns about a removed route", () => {
    const { edit, publish } = setup();
    edit("backend/app.js", 'app.get("/api/orders", (req, res) => {\n  res.json(orders);\n});\n', "");
    edit("backend/store.js", "[]", "[1]");
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/app.js", "backend/store.js"]).warnings;
    expect(warnings.map((w) => w.message)).toEqual(["GET /api/orders changed in backend/app.js (line 13) but is not in endpoints."]);
  });

  it("warns about a listed file that did not change", () => {
    const { edit, publish } = setup();
    edit("backend/store.js", "[]", "[1]");
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/store.js", "backend/app.js"]).warnings;
    expect(warnings.map((w) => w.kind)).toEqual(["file-unchanged"]);
    expect(warnings[0]!.message).toContain('files[1] "backend/app.js" has no changes in git since commit');
  });

  it("warns once when git shows no changes since the previous publish", () => {
    const { publish } = setup();
    publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]);
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]).warnings;
    expect(warnings.map((w) => w.kind)).toEqual(["no-diff"]);
    expect(warnings[0]!.message).toBe(
      "git shows no changes since your previous publish (c1). If the change is on another branch or not saved yet, readers may not find it in the code.",
    );
  });

  it("one set of edits published as two changes: the second is checked against where the first started", () => {
    const { db, repo, edit } = setup();
    edit("backend/app.js", "({ id, name }) => ({ id, name })", "({ id, name }) => ({ id, fullName: name })");
    edit("backend/app.js", "res.json(orders);", "res.json(orders.slice().reverse());");
    edit("backend/store.js", "[]", "[1]");
    const first = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users have fullName.", reason: "r", endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.js"] },
    ).change;
    expect(first.warnings.map((w) => w.message).join(" ")).toContain("GET /api/orders");
    const second = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Orders newest first.", reason: "r", endpoints: [{ method: "GET", path: "/api/orders", request_shape: "none", response_shape: "Order[]", breaking: false }], files: ["backend/app.js", "backend/store.js"] },
    ).change;
    // No "store.js has no changes", and GET /api/users is not flagged: c1 published it.
    expect(second.warnings).toEqual([]);
  });

  it("checks the last commit when the change is already committed", () => {
    const { repo, edit, publish } = setup();
    edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    git(repo, "commit", "-qam", "rename");
    const warnings = publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]).warnings;
    expect(warnings.map((w) => w.message)).toEqual(["POST /api/users changed in backend/app.js (line 8) but is not in endpoints."]);
  });

  it("only looks at what changed since the agent's previous publish", () => {
    const { repo, edit, publish } = setup();
    edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    publish([{ method: "POST", path: "/api/users" }], ["backend/app.js"]);
    git(repo, "commit", "-qam", "first");
    edit("backend/app.js", "res.json(orders);", "res.json(orders.slice());");
    const warnings = publish([{ method: "GET", path: "/api/orders" }], ["backend/app.js"]).warnings;
    // POST /api/users changed since the previous publish's commit too, but it was already published then.
    expect(warnings).toEqual([]);
  });

  it("ignores frontend code that calls the API", () => {
    const { edit, publish } = setup();
    edit("backend/store.js", "[]", "[1]");
    edit("frontend/app.js", '"/api/users"', '"/api/users?page=1"');
    expect(publish([{ method: "GET", path: "/api/users" }], ["backend/store.js"]).warnings).toEqual([]);
  });

  it("an undo of an uncommitted, then committed, change is seen as a change (not as 'no changes')", () => {
    const { repo, edit, publish } = setup();
    edit("backend/app.js", "({ id, name }) => ({ id, name })", "({ id, name }) => ({ id, fullName: name })");
    publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]); // published before committing
    git(repo, "commit", "-qam", "rename");
    edit("backend/app.js", "({ id, name }) => ({ id, fullName: name })", "({ id, name }) => ({ id, name })"); // back to the original
    expect(publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]).warnings).toEqual([]);
  });

  it("stores the warnings with the change and tells the agent", () => {
    const { db, edit, publish } = setup();
    edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    const change = publish([{ method: "GET", path: "/api/users" }], ["backend/app.js"]);
    expect(db.prepare("SELECT kind FROM change_warnings WHERE change_seq = ?").all(change.seq)).toEqual([{ kind: "unpublished-route" }]);
  });

  it("does not blame an agent for a route another agent changed and published, unless it changed it again", () => {
    const { edit, publish } = setup();
    edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    publish([{ method: "POST", path: "/api/users" }], ["backend/app.js"]);
    edit("backend/app.js", "res.json(orders);", "res.json(orders.map((o) => ({ ...o, price: 1 })));");
    expect(publish([{ method: "GET", path: "/api/orders" }], ["backend/app.js"], "cursor").warnings).toEqual([]);

    const again = setup();
    again.edit("backend/app.js", "const { name, email } = req.body;", "const { fullName: name, email } = req.body;");
    again.publish([{ method: "POST", path: "/api/users" }], ["backend/app.js"]);
    again.edit("backend/app.js", "const { fullName: name, email } = req.body;", "const { fullName: name, mail: email } = req.body;");
    again.edit("backend/app.js", "res.json(orders);", "res.json([]);");
    expect(again.publish([{ method: "GET", path: "/api/orders" }], ["backend/app.js"], "cursor").warnings.map((w) => w.kind)).toEqual(["unpublished-route"]);
  });
});

describe("a publish stays quick when many changes came before it (Phase 16)", () => {
  /** Every git call `fn` makes, as its arguments. */
  function gitCalls(fn: () => void): string[] {
    const shim = tempDir("changehop-git-");
    const log = join(shim, "calls");
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(log, "");
    writeFileSync(join(shim, "git"), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${real}" "$@"\n`);
    chmodSync(join(shim, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${shim}${delimiter}${path}`;
    try {
      fn();
    } finally {
      process.env.PATH = path;
    }
    return readFileSync(log, "utf8").split("\n").filter(Boolean);
  }

  it("asks git as often for the 15th change as for the 3rd, and never twice for the same thing", () => {
    const { repo, db, edit } = setup();
    edit("backend/app.js", "{ id, name }))", "{ id, name, email }))");
    const publish = (i: number) =>
      publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { summary: `Change ${i}.`, reason: "r", endpoints: [{ method: "GET", path: `/api/x/${i}`, request_shape: "none", response_shape: "{ id: number }", breaking: false }], files: ["backend/app.js"] });
    publish(1);
    publish(2);
    const third = gitCalls(() => publish(3));
    for (let i = 4; i < 15; i++) publish(i);
    const last = gitCalls(() => publish(15));
    expect(last.length).toBe(third.length);
    expect(last.filter((c, i) => last.indexOf(c) !== i)).toEqual([]);
  });

  it("still starts from the previous publish when git has thrown away older snapshots", () => {
    const { repo, db, edit } = setup();
    const publish = (path: string) =>
      publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { summary: "s", reason: "r", endpoints: [{ method: "GET", path, request_shape: "none", response_shape: "{ id: number }", breaking: false }], files: ["backend/app.js"] });
    edit("backend/app.js", "{ id, name }))", "{ id, name, email }))");
    publish("/api/users");
    git(repo, "commit", "-aqm", "users");
    git(repo, "gc", "-q", "--prune=now");
    edit("backend/app.js", "res.json(orders)", "res.json({ orders })");
    const { change } = publish("/api/health");
    // The snapshot is gone, so the commit it was made on stands in: both routes show, the published one is not repeated.
    expect(change.warnings.map((w) => w.message).join("\n")).toContain("GET /api/orders changed in backend/app.js");
    expect(change.warnings.map((w) => w.message).join("\n")).not.toContain("GET /api/users changed");
  });
});
