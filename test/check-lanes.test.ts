// Phase 4: `changehop check` tells backend from frontend by the lanes in changehop.config.json.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { git, makeRepo, writeFile } from "./helpers.js";
import { init } from "../src/core/init.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

/** A backend in server/, and a frontend in web/ that carries a mock server for its tests. */
function setup(lanes: Record<string, string[]> | null) {
  const repo = makeRepo();
  writeFile(join(repo, "server/app.js"), `import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([{ id: 1, name: "Ada" }]));\napp.listen(3000);\n`);
  writeFile(join(repo, "web/mock-server.js"), `import express from "express";\nconst app = express();\napp.get("/api/legacy", (req, res) => res.json({ ok: true }));\napp.listen(4000);\n`);
  writeFile(join(repo, "web/app.js"), `export async function load() {\n  const users = await (await fetch("/api/users")).json();\n  const old = await (await fetch("/api/legacy")).json();\n  return [users, old];\n}\n`);
  if (lanes) writeFileSync(join(repo, "changehop.config.json"), JSON.stringify({ lanes }));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  return repo;
}

async function check(repo: string) {
  let out = "";
  const code = await main(["check"], { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t) });
  return { code, out };
}

describe("changehop check with lanes", () => {
  it("without lanes, the mock server in the frontend counts as backend, so the call to /api/legacy passes", async () => {
    const { out } = await check(setup(null));
    expect(out).not.toContain("/api/legacy, but");
    expect(out).not.toContain("from lanes in changehop.config.json");
  });

  it("with lanes, the frontend lane is frontend: the call to a route only the mock has is a problem", async () => {
    const { out, code } = await check(setup({ "claude-code": ["server"], cursor: ["web"] }));
    expect(out).toContain("Backend and frontend from the lanes in changehop.config.json: backend = claude-code (server), frontend = cursor (web).");
    expect(out).toMatch(/web\/app\.js:3 .*\/api\/legacy/);
    expect(out).not.toMatch(/web\/app\.js:2 /);
    expect(code).toBe(1);
  });

  it("lanes that do not split backend from frontend change nothing, and say so", async () => {
    const { out } = await check(setup({ "claude-code": ["server", "web"] }));
    expect(out).not.toContain("/api/legacy, but");
    expect(out).toContain("The lanes in changehop.config.json do not separate backend from frontend, so files were sorted by their code.");
  });
});
