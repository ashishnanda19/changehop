/** A throwaway project with changehop in it, a home folder of its own, and a way to run a real agent there. */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..");
export const BIN = join(ROOT, "bin", "changehop.js");
const core = (file) => import(join(ROOT, "dist", file));

export const FILES = {
  "server.js": 'import express from "express";\nconst app = express();\napp.get("/api/orders", (req, res) => {\n  res.json([{ id: 1, item: "bread", price: 5 }]);\n});\napp.listen(3000);\n',
  "web/page.js": 'export const title = "Bakery";\n',
  "notes.md": "one\n",
};

export async function lab(agents, { capture = false, keep = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "changehop-agents-")));
  const home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(home);
  // Nothing of the person's: no login, no settings, no variables but these.
  const env = { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", LANG: "en_US.UTF-8", GIT_CONFIG_GLOBAL: join(home, ".gitconfig") };
  writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\n\tname = Try\n\temail = try@example.com\n[init]\n\tdefaultBranch = main\n");
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  const changehop = (...args) => {
    try {
      return execFileSync(process.execPath, [BIN, ...args], { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return `${e.stdout}${e.stderr}`;
    }
  };
  const write = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  mkdirSync(repo);
  git("init", "-q");
  for (const [file, text] of Object.entries(FILES)) write(file, text);
  git("add", "-A");
  git("commit", "-qm", "bakery");
  changehop("init", "--agents", ["claude-code", ...agents].join(","));
  const { openDatabase } = await core("core/db.js");
  const db = () => openDatabase(join(repo, ".changehop", "changehop.db"));
  // The questions a person answers in a terminal; here the project is thrown away.
  const yes = async (...args) => {
    let out = "";
    await (await core("cli/main.js")).main(args, { cwd: repo, env, interactive: true, color: false, out: (s) => (out += s), err: (s) => (out += s), ask: async () => "yes" });
    return out;
  };
  if (capture) await yes("capture", "on");
  return {
    root, home, repo, env, git, changehop, yes, write, db,
    read: (file) => readFileSync(join(repo, file), "utf8"),
    /** An update of Claude Code's that the person approved. */
    async approved(summary = "Orders send amount instead of price") {
      const { publishChange, approveChange } = await core("core/changes.js");
      const d = db();
      const { change } = publishChange({ db: d, agentId: "claude-code", worktree: repo, root: repo }, { summary, reason: "Amounts, not prices.", endpoints: [{ method: "GET", path: "/api/orders", request_shape: "none", response_shape: "{ id: number; item: string; amount: number }[]", breaking: true }], files: ["server.js"] });
      approveChange(d, change.seq);
      d.close();
      return change;
    },
    /** Claude Code works here and says that it is done: its hooks, as Claude Code runs them. */
    async claudeCodeIsDone(change) {
      const hook = (event, input) => execFileSync(process.execPath, [BIN, "hook", event, "--agent", "claude-code", "--worktree", repo], { cwd: repo, env, input: JSON.stringify({ session_id: "s1", cwd: repo, ...input }), encoding: "utf8" });
      hook("deliver", { hook_event_name: "SessionStart", source: "startup" });
      change();
      hook("stop", { hook_event_name: "Stop", stop_hook_active: true, last_assistant_message: "The orders send the amount." });
      // The receipt is made by a process of its own, and tells whose turn it is.
      for (let i = 0; i < 40; i++) {
        const d = db();
        const waiting = d.prepare("SELECT count(*) AS n FROM next_steps WHERE status = 'waiting'").get().n;
        d.close();
        if (!waiting) return;
        await new Promise((go) => setTimeout(go, 500));
      }
    },
    /** The agent's own program. Ends it after `seconds`. */
    run: (program, args, { seconds = 60, more = {}, cwd = repo, input } = {}) =>
      new Promise((done) => {
        const child = spawn(program, args, { cwd, env: { ...env, ...more }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        if (input !== undefined) child.stdin.end(input);
        const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
        child.on("close", (status, signal) => (clearTimeout(timer), done({ status, signal, out, err })));
      }),
    close: () => (keep ? console.log(`kept: ${root}`) : rmSync(root, { recursive: true, force: true })),
  };
}
