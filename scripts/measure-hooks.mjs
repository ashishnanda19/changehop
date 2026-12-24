// How long do changehop's hooks keep an agent waiting? Makes a throwaway
// project, sets changehop up in it, and runs every installed hook command the
// way the agent does (a new process each time, through sh).
//   node scripts/measure-hooks.mjs [number of files, default 6000]
// Exit 1 when a hook's middle time is over the aim. Needs `npm run build` first.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AIM_MS = 500;
const ROUNDS = 5;
const files = Number(process.argv[2] ?? 6000);
if (!Number.isInteger(files) || files < 1) {
  console.error("Give a number of files, for example: node scripts/measure-hooks.mjs 6000");
  process.exit(1);
}
const here = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = (f) => import(new URL(`../dist/${f}`, import.meta.url).href);
const work = realpathSync(mkdtempSync(join(tmpdir(), "changehop-hooks-")));
process.env.CHANGEHOP_STATE_DIR = join(work, "state");
const repo = join(work, "project");
const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo });
const put = (path, text) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};

try {
  for (let i = 0; i < files; i++) {
    const side = i % 2 ? "frontend" : "backend";
    const body = `export function part${i}(x) {\n  return x + ${i};\n}\n`.repeat(8);
    put(`${side}/d${i % 60}/f${i}.js`, side === "backend" && i % 40 === 0 ? `import express from "express";\nexport const r = express.Router();\nr.get("/api/x${i}", (req, res) => res.json({ id: 1, name: "a" }));\n${body}` : body);
  }
  const app = (field) => `import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json({ id: 1, ${field}: "a" }));\napp.listen(1);\n`;
  put("backend/app.js", app("name"));
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "first");

  const { init } = await dist("core/init.js");
  const { ADAPTERS } = await dist("adapters/index.js");
  const { openDatabase } = await dist("core/db.js");
  const { setCapture } = await dist("core/work.js");
  const agent = ADAPTERS.find((a) => a.id === "claude-code"); // the hooks run the same code for every agent
  const setup = { cwd: repo, env: {}, adapters: [agent], launch: { command: process.execPath, args: [join(here, "bin/changehop.js"), "mcp"] } };
  const db = openDatabase(init(setup).dbPath);
  setCapture(db, true);
  db.close();
  init(setup);

  const hooks = JSON.parse(readFileSync(join(repo, ".claude/settings.local.json"), "utf8")).hooks;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CHANGEHOP|AI_AGENT)/.test(k)));
  let slow = 0;
  const measure = (event, input, label = "") => {
    for (const { command } of (hooks[event] ?? []).flatMap((h) => h.hooks)) {
      const times = [];
      for (let i = 0; i < ROUNDS; i++) {
        const at = performance.now();
        const r = spawnSync("sh", ["-c", command], { cwd: repo, env: { ...env, CLAUDE_PROJECT_DIR: repo }, input: JSON.stringify({ session_id: "measure", cwd: repo, hook_event_name: event, ...input }), encoding: "utf8" });
        times.push(performance.now() - at);
        if (r.status !== 0) throw new Error(`${event}: the hook failed: ${r.stderr}`);
      }
      times.sort((a, b) => a - b);
      const middle = Math.round(times[Math.floor(ROUNDS / 2)]);
      if (middle > AIM_MS) slow++;
      console.log(`${middle > AIM_MS ? "SLOW" : "ok  "} ${`${event} (${command.match(/ hook (\w+)/)[1]})${label}`.padEnd(46)} ${String(middle).padStart(4)} ms  (${Math.round(times[0])} to ${Math.round(times.at(-1))})`);
    }
  };
  console.log(`${files} files, ${ROUNDS} runs each, Node ${process.versions.node}. The aim is ${AIM_MS} ms, start of Node included.`);
  const edit = { tool_name: "Edit", tool_input: { file_path: join(repo, "backend/app.js") } };
  measure("SessionStart", { source: "startup" });
  measure("UserPromptSubmit", { prompt: "Add a greeting" });
  measure("PreToolUse", edit);
  measure("PostToolUse", edit);
  measure("Stop", { stop_hook_active: false, last_assistant_message: "Done." }, ", nothing changed");
  put("backend/app.js", app("fullName"));
  measure("Stop", { stop_hook_active: false, last_assistant_message: "Done." }, ", an API changed");
  process.exitCode = slow ? 1 : 0;
} finally {
  rmSync(work, { recursive: true, force: true });
}
