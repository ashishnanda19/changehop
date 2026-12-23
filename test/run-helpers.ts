// Shared by the run tests (Phase 6 B and C): a fake agent CLI on PATH, and a repo
// where Grok Build renamed a field in the backend.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { setCommand } from "../src/core/projectcmds.js";
import { git, makeRepo, writeFile } from "./helpers.js";

export const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
export const launch = { command: process.execPath, args: [BIN, "mcp"] };

export const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: process.env.FAKE_AUTH || "api_key", email: "someone@example.com" }));
  process.exit(0);
}
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), bridgeVars: Object.keys(process.env).filter((k) => k.startsWith("CHANGEHOP_")) }));
const finish = () => {
  if (process.env.FAKE_EDIT !== "no") {
    const f = "frontend/app.js";
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("u.name", "u.fullName"));
  }
  console.log(JSON.stringify({ result: "Changed frontend/app.js to read fullName.", is_error: false, total_cost_usd: 0.12 }));
};
if (process.env.FAKE_SLEEP) setTimeout(finish, Number(process.env.FAKE_SLEEP) * 1000); else finish();
`;

/** A fake `grok`: records what it was started with (never the key itself), edits the frontend, prints grok's JSON result. */
export const FAKE_GROK = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const home = process.env.GROK_HOME || "";
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({
  args,
  cwd: process.cwd(),
  grokHome: home,
  grokHomeEmpty: home !== "" && fs.existsSync(home) && fs.readdirSync(home).length === 0,
  hasKey: Boolean(process.env.XAI_API_KEY),
  changehopVars: Object.keys(process.env).filter((k) => k.startsWith("CHANGEHOP_")),
}));
const f = "frontend/app.js";
fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("u.name", "u.fullName"));
console.log(JSON.stringify({ text: "Changed frontend/app.js to read fullName.", stopReason: "end_turn", total_cost_usd: 0.05 }));
`;

export const RENAME = {
  summary: "GET /api/users/:id returns fullName instead of name.",
  reason: "Full names.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }],
  files: ["backend/app.js"],
};

export function setup(opts: { approve?: boolean; publish?: boolean; from?: string } = {}) {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users/:id", (req, res) => res.json({ id: 1, name: "Ada" }));\napp.listen(3000);\n');
  writeFile(join(repo, "frontend/app.js"), 'const u = await (await fetch("/api/users/1")).json();\ndocument.title = u.name;\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  // Grok Build changes the backend (uncommitted) and publishes; the person approves.
  writeFile(join(repo, "backend/app.js"), readFileSync(join(repo, "backend/app.js"), "utf8").replace("name:", "fullName:"));
  const c = opts.publish === false ? null : publishChange({ db, agentId: opts.from ?? "cursor", worktree: repo, root: repo }, RENAME).change;
  if (c && opts.approve !== false) approveChange(db, c.seq);
  setCommand(db, { kind: "test", folder: "", command: "grep -q u.fullName frontend/app.js && grep -q fullName backend/app.js", timeoutSec: 60 });

  const tools = mkdtempSync(join(tmpdir(), "changehop-fake-"));
  mkdirSync(join(tools, "bin"));
  writeFileSync(join(tools, "bin", "claude"), FAKE);
  chmodSync(join(tools, "bin", "claude"), 0o755);
  writeFileSync(join(tools, "bin", "grok"), FAKE_GROK);
  chmodSync(join(tools, "bin", "grok"), 0o755);
  const home = join(tools, "home");
  mkdirSync(home);
  const log = join(tools, "log.json");
  const env = { PATH: `${join(tools, "bin")}:${process.env.PATH}`, HOME: home, FAKE_LOG: log, CHANGEHOP_NOTIFY_COMMAND: "true" };
  return { repo, db, env, home, log, change: c };
}

export async function changehop(repo: string, args: string[], env: Record<string, string>, answers: string[] = []) {
  let out = "";
  const queue = [...answers];
  const io: Io = { cwd: repo, env, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async (q: string) => { out += q; return queue.shift() ?? "n"; } };
  const code = await main(args, io);
  return { code, out };
}

