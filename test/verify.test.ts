// Phase 6 A: the person's own test, build and type-check commands, and `changehop verify`.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { detectCommands, listCommands, setCommand } from "../src/core/projectcmds.js";
import { git, makeRepo, writeFile } from "./helpers.js";

// A made-up key, built from two pieces so that secret scanners do not flag this file.
const FAKE_KEY = "sk_live_" + "51HbQwErTyUiOpAsDfGhJkLzXcVbNm";

const launch = { command: process.execPath, args: ["/x/changehop.js", "mcp"] };

function setup() {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.py"), 'from flask import Flask\napp = Flask(__name__)\n\n@app.get("/api/users/<id>")\ndef user(id):\n    return {"id": id}\n');
  writeFile(join(repo, "frontend/app.js"), 'fetch("/api/users/1");\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch, adapters: [] });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  db.prepare("INSERT INTO agents (id, display_name, registered_at) VALUES ('claude-code', 'Claude Code', '2026-12-23T00:00:00Z')").run();
  return { repo, db };
}

async function changehop(repo: string, args: string[], opts: { env?: Record<string, string>; answers?: string[] } = {}) {
  let out = "";
  const answers = [...(opts.answers ?? [])];
  const io: Io = { cwd: repo, env: opts.env ?? {}, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => answers.shift() ?? "n" };
  const code = await main(args, io);
  return { code, out };
}

describe("the person's commands", () => {
  it("only a person sets them, after a yes", async () => {
    const { repo, db } = setup();
    const agent = await changehop(repo, ["commands", "set", "test", "python -m pytest", "--in", "backend"], { env: { CLAUDECODE: "1" }, answers: ["y"] });
    expect(agent.code).not.toBe(0);
    expect(agent.out).toContain("Only a person can");
    expect(listCommands(db)).toEqual([]);

    const no = await changehop(repo, ["commands", "set", "test", "python -m pytest", "--in", "backend"], { answers: ["n"] });
    expect(no.out).toContain("Nothing was saved.");
    expect(listCommands(db)).toEqual([]);

    const yes = await changehop(repo, ["commands", "set", "test", "python -m pytest", "--in", "backend", "--timeout", "120"], { answers: ["y"] });
    expect(yes.code, yes.out).toBe(0);
    expect(listCommands(db)).toMatchObject([{ kind: "test", folder: "backend", command: "python -m pytest", timeoutSec: 120 }]);
    expect((await changehop(repo, ["commands"])).out).toContain("test in backend/: python -m pytest (stops after 120 s)");

    await changehop(repo, ["commands", "remove", "test", "--in", "backend"], { answers: ["y"] });
    expect(listCommands(db)).toEqual([]);
  });

  it("detect suggests commands from the project's files and saves only those you confirm", async () => {
    const { repo, db } = setup();
    writeFile(join(repo, "frontend/package.json"), JSON.stringify({ scripts: { test: "vitest run", build: "vite build", typecheck: "tsc --noEmit" } }));
    writeFile(join(repo, "frontend/pnpm-lock.yaml"), "lockfileVersion: 9\n");
    writeFile(join(repo, "backend/pyproject.toml"), "[tool.pytest.ini_options]\n");
    writeFile(join(repo, "svc/go.mod"), "module svc\n");
    const found = detectCommands(repo).map((s) => `${s.kind}|${s.folder}|${s.command}`);
    expect(found).toEqual([
      "test|backend|python3 -m pytest",
      "test|frontend|pnpm test",
      "build|frontend|pnpm run build",
      "typecheck|frontend|pnpm run typecheck",
      "test|svc|go test ./...",
      "build|svc|go build ./...",
      "typecheck|svc|go vet ./...",
    ]);
    const r = await changehop(repo, ["commands", "detect"], { answers: ["y", "y", "n", "n", "n", "n", "n"] });
    expect(r.code, r.out).toBe(0);
    expect(listCommands(db).map((c) => `${c.kind}|${c.folder}|${c.command}`)).toEqual(["test|backend|python3 -m pytest", "test|frontend|pnpm test"]);
  });
});

describe("changehop commands detect where nobody can answer", () => {
  it("prints the suggestions with the line to set each, and saves nothing", async () => {
    const { repo, db } = setup();
    writeFile(join(repo, "svc/go.mod"), "module svc\n");
    const r = await changehop(repo, ["commands", "detect"], { env: { CLAUDECODE: "1" }, answers: ["y", "y", "y"] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('changehop commands set test "go test ./..." --in svc');
    expect(r.out).toContain("Nothing was saved: only a person can choose which commands changehop runs.");
    expect(listCommands(db)).toEqual([]);
  });
});

describe("changehop verify", () => {
  it("runs the confirmed commands, shows failures with their output, and says what it could not verify", async () => {
    const { repo, db } = setup();
    setCommand(db, { kind: "test", folder: "backend", command: "echo backend ok", timeoutSec: 60 });
    setCommand(db, { kind: "build", folder: "backend", command: "echo boom >&2; exit 3", timeoutSec: 60 });
    writeFile(join(repo, "backend/app.py"), "# changed\n");
    writeFile(join(repo, "frontend/app.js"), "// changed\n");
    const r = await changehop(repo, ["verify"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("test in backend/: passed");
    expect(r.out).toContain("build in backend/: failed (exit code 3)");
    expect(r.out).toContain("boom");
    expect(r.out).toContain("frontend/app.js: no command runs in frontend/, so changehop could not verify it.");
    expect(r.out).not.toContain("backend/app.py: no command");
  });

  it("exits 2 when everything passed but something is not covered, 0 when all is covered", async () => {
    const { repo, db } = setup();
    setCommand(db, { kind: "test", folder: "backend", command: "true", timeoutSec: 60 });
    writeFile(join(repo, "frontend/app.js"), "// changed\n");
    expect((await changehop(repo, ["verify"])).code).toBe(2);
    setCommand(db, { kind: "test", folder: "", command: "true", timeoutSec: 60 });
    const all = await changehop(repo, ["verify"]);
    expect(all.code, all.out).toBe(0);
    expect(all.out).toContain("Every changed file is under a folder one of your commands runs in.");
  });

  it("with no commands it says so and exits 2", async () => {
    const { repo } = setup();
    const r = await changehop(repo, ["verify"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("You have not set any commands, so changehop could not verify anything. Run `changehop commands detect`");
  });

  it("stops a command at its time limit", async () => {
    const { repo, db } = setup();
    setCommand(db, { kind: "test", folder: "", command: "sleep 5", timeoutSec: 1 });
    const r = await changehop(repo, ["verify"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("test: failed (stopped after 1 s)");
  });

  it("stores each run with secrets removed from the output", async () => {
    const { repo, db } = setup();
    expect(() => setCommand(db, { kind: "test", folder: "", command: `deploy --key ${FAKE_KEY}`, timeoutSec: 60 })).toThrow(/looks like a secret/);
    setCommand(db, { kind: "test", folder: "", command: "printf 'token=sk_live_%s' 51HbQwErTyUiOpAsDfGhJkLzXcVbNm; exit 1", timeoutSec: 60 });
    await changehop(repo, ["verify"]);
    const row = db.prepare("SELECT ok, results FROM verify_runs").get() as { ok: number; results: string };
    expect(row.ok).toBe(0);
    expect(row.results).not.toContain(FAKE_KEY);
  });

  it("changehop pending says whether the commands ran on a change's code, for languages changehop cannot read", async () => {
    const { repo, db } = setup();
    writeFile(join(repo, "backend/app.py"), "# changed\n");
    publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users have fullName.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.py"] },
    );
    expect((await changehop(repo, ["pending"])).out).toContain("changehop cannot read Python, apart from the routes of FastAPI (backend/app.py). No command covers backend/, so changehop could not verify it.");
    setCommand(db, { kind: "test", folder: "backend", command: "true", timeoutSec: 60 });
    expect((await changehop(repo, ["pending"])).out).toContain("Your commands have not run on this code yet: run `changehop verify`.");
    await changehop(repo, ["verify"]);
    expect((await changehop(repo, ["pending"])).out).toMatch(/Your commands on this code: test in backend\/ passed \((just now|\d+ s ago)\)\./);
  });

  it("changehop check says which files it could not read and what covers them", async () => {
    const { repo, db } = setup();
    expect((await changehop(repo, ["check"])).out).toContain("changehop reads JavaScript, TypeScript and the routes of FastAPI. Not read: 1 Python file (backend/). No command covers backend/, so changehop could not verify it.");
    setCommand(db, { kind: "test", folder: "backend", command: "true", timeoutSec: 60 });
    expect((await changehop(repo, ["check"])).out).toContain("Not read: 1 Python file (backend/). Your commands cover it: test in backend/. Run `changehop verify` to run them.");
  });
});
