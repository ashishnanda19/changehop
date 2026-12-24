// Phase 1, item 9: places where changehop stayed quiet, or said all was well, without having checked (DECISIONS #125).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { checkGit, readerHasFiles } from "../src/core/diffcheck.js";
import { init } from "../src/core/init.js";
import { findSkills, isSkill } from "../src/core/skills.js";
import { formatUpdates } from "../src/mcp/format.js";
import { getUpdates } from "../src/core/updates.js";
import { approveChange } from "../src/core/changes.js";
import { startDashboard } from "../src/dashboard/server.js";
import { request } from "node:http";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

// Paths these tests make unreadable. chmod 000 does not stop root, so the
// tests instead make node:fs refuse these paths with the error a normal user
// gets (EACCES), whoever runs them.
const denied = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const refuse = <F extends (...args: never[]) => unknown>(name: string, real: F): F =>
    ((...args: Parameters<F>) => {
      const path = String(args[0]);
      if (denied.has(path)) throw Object.assign(new Error(`EACCES: permission denied, ${name} '${path}'`), { code: "EACCES", errno: -13, syscall: name, path });
      return real(...args);
    }) as F;
  const patched = { ...fs, readFileSync: refuse("open", fs.readFileSync), readdirSync: refuse("scandir", fs.readdirSync) };
  return { ...patched, default: patched };
});

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const change = { summary: "Users get a nickname.", reason: "Test.", files: ["README.md"], endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ nickname: string }", breaking: false }] };

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (raw: unknown = change) => publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, raw);
  return { repo, db, publish };
}

describe("audit: changehop says when it did not check", () => {
  it("the git check says it could not run, instead of returning no warnings", () => {
    const { db } = setup();
    const notGit = tempDir("changehop-not-git-");
    const r = checkGit({ db, agentId: "claude-code", worktree: notGit, files: ["a.js"], endpoints: [] });
    expect(r.warnings.map((w) => w.kind)).toEqual(["not-checked"]);
    expect(r.warnings[0]!.message).toMatch(/^changehop could not compare the listed files with git \(.+\), so it did not check whether files or endpoints are missing from this change\.$/);
  });

  it("a broken changehop.config.json is a publish warning, not silence", () => {
    const { repo, publish } = setup();
    writeFileSync(join(repo, "changehop.config.json"), "{ nope");
    const warnings = publish().change.warnings;
    expect(warnings).toContainEqual({ kind: "not-checked", message: expect.stringMatching(/^changehop\.config\.json is not valid JSON .*Lanes were not checked for this change\.$/) });
  });

  it("an .env file changehop cannot read is a publish warning", () => {
    const { repo, publish } = setup();
    writeFileSync(join(repo, ".env"), "API_KEY=abc123abc123\n");
    denied.add(join(repo, ".env"));
    try {
      expect(publish().change.warnings).toContainEqual({ kind: "not-checked", message: "changehop could not read .env, so this change was not checked against the values in it." });
    } finally {
      denied.clear();
    }
  });

  it("a publish whose API snapshot could not be taken says so", () => {
    const { repo, publish } = setup();
    writeFile(join(repo, "server.js"), 'app.get("/api/users", (req, res) => res.json([]));\n');
    denied.add(join(repo, "server.js"));
    try {
      const warnings = publish().change.warnings;
      expect(warnings).toContainEqual({ kind: "not-checked", message: expect.stringMatching(/^changehop could not read the backend code \(.+\) to record the API at this publish, so `changehop pending` and `changehop check` may still list these endpoints as unpublished\.$/) });
    } finally {
      denied.clear();
    }
  });

  it("does not tell a reader its files match when it cannot tell", () => {
    const { db, publish } = setup();
    const c = publish().change;
    approveChange(db, c.seq);
    expect(readerHasFiles(tempDir("changehop-not-git-"), { ...c, gitSnapshot: null, gitCommit: null })).toBeNull();
    const text = formatUpdates(getUpdates(db, "cursor"), "cursor", () => null);
    expect(text).toContain("changehop could not tell whether your checkout has these files as published, so do not rely on them; the shapes above are complete.");
  });

  it("`changehop log` with no changes at all says so, not \"No changes match\"", async () => {
    const { repo } = setup();
    let out = "";
    await main(["log"], { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t) });
    expect(out).toContain("No changes yet.");
    expect(out).not.toContain("No changes match.");
  });

  it("a skill source folder changehop cannot read is listed as skipped", () => {
    const source = tempDir("changehop-skill-src-");
    mkdirSync(join(source, "locked"));
    writeFileSync(join(source, "locked", "x.md"), "x");
    denied.add(join(source, "locked"));
    try {
      const found = findSkills(source, { seq: 1, location: source, kind: "folder", addedAt: "", fetchedAt: null, commit: null });
      expect(found.filter((s) => !isSkill(s))).toContainEqual(expect.objectContaining({ pathInSource: "locked", reason: expect.stringMatching(/^changehop could not read this folder/) }));
    } finally {
      denied.clear();
    }
  });

  it("the dashboard's Agents page says when it could not read the skill folders", async () => {
    const { repo, db } = setup();
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "skills"), "not a folder");
    const d = await startDashboard({ db, root: repo, worktree: repo });
    try {
      const get = (path: string, cookie = "") =>
        new Promise<{ body: string; cookie: string }>((resolve, reject) => {
          const req = request({ agent: false, host: "127.0.0.1", port: d.port, path: path.startsWith(d.base) ? path : d.base + path, headers: { host: `127.0.0.1:${d.port}`, cookie } }, (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ body, cookie: String(res.headers["set-cookie"] ?? "").split(";")[0]! }));
          });
          req.on("error", reject);
          req.end();
        });
      const url = new URL(d.url);
      const { cookie } = await get(url.pathname + url.search);
      const page = (await get("/agents", cookie)).body;
      expect(page).toContain("changehop could not read the skill folders");
    } finally {
      await d.close();
    }
  });
});

describe("audit: an empty check is not an all-clear", () => {
  it("says nothing was checked when there were no calls, in the CLI and the dashboard", async () => {
    const { repo, db } = setup();
    let out = "";
    const code = await main(["check"], { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t) });
    expect(code).toBe(2);
    expect(out).toContain("Nothing was checked: there were no API calls to compare (below).");
    expect(out).not.toContain("No problems found");
    const { checkBody } = await import("../src/dashboard/render.js");
    const { runCheck } = await import("../src/core/contract/check.js");
    const { toString } = await import("../src/dashboard/html.js");
    const html = toString(checkBody(runCheck(db, repo), null));
    expect(html).toContain("Nothing was checked: there were no API calls to compare (below).");
    expect(html).not.toContain("No problems found");
  });
});
