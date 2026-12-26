/**
 * changehop with the real `grok` program (1.x or 2.x), and a stand-in for the
 * model behind it: no account, no cost. Run `npm run build` first.
 *   node eval/agents/grok.mjs <path to grok> [case ...]
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, runCases } from "./checks.mjs";
import { lab } from "./lab.mjs";
import { startModel } from "./model.mjs";

const GROK = resolve(process.argv[2] ?? "grok");
const TWO = / 2\./.test(` ${execFileSync(GROK, ["--version"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: "/nonexistent" } }).replace(/^\D+/, "")}`);

// The two versions offer their models different tools.
const edit = (file, from, to) => ({ tool: /^(search_replace|StrReplace)$/, args: { [TWO ? "path" : "file_path"]: file, old_string: from, new_string: to } });
const write = (file, text) => ({ tool: /^write$/i, args: TWO ? { path: file, contents: text } : { file_path: file, content: text } });
const shell = (command) => ({ tool: /^(run_terminal_command|Shell)$/, args: { command, description: "x" } });
const tool = (name, args = {}) => ({ tool: /^(use_tool|CallMcpTool)$/, args: TWO ? { server: "changehop", toolName: name, arguments: args } : { tool_name: `changehop__${name}`, tool_input: args } });
const find = () => ({ tool: /^(search_tool|GetMcpTools)$/, args: TWO ? { server: "changehop" } : { query: "changehop updates" } });
const main = (model) => model.seen.filter((x) => x.main);
const answers = (model) => {
  const body = main(model).at(-1)?.body ?? {};
  return [...(body.messages ?? []).filter((x) => x.role === "tool").map((x) => x.content), ...(Array.isArray(body.input) ? body.input : []).filter((x) => /_output$/.test(x.type ?? "")).map((x) => x.output)].map((x) => (typeof x === "string" ? x : JSON.stringify(x)));
};
const rows = (l, sql) => {
  const db = l.db();
  const r = db.prepare(sql).all().map((x) => ({ ...x }));
  db.close();
  return r;
};

function settings(l, model) {
  mkdirSync(join(l.home, ".grok"), { recursive: true });
  writeFileSync(join(l.home, ".grok", "config.toml"), `[models]\ndefault = "standin"\n[model.standin]\nmodel = "stand-in"\nbase_url = "${model.url}"\nname = "Stand-in"\nenv_key = "STANDIN_KEY"\napi_backend = "chat_completions"\ncontext_window = 200000\nmax_retries = 1\n`);
}
const ARGS = ["--output-format", "json", "--always-approve", "--trust", "--no-auto-update"];
const session = (l, prompt, { cwd = l.repo } = {}) => l.run(GROK, ["-p", prompt, "--cwd", cwd, ...ARGS], { cwd, more: { STANDIN_KEY: "x" }, seconds: 50 });

/** For `changehop run`: a program called grok, an API key that is none, and the stand-in where xAI's API would be. */
function startable(l, model) {
  mkdirSync(join(l.root, "bin"));
  copyFileSync(GROK, join(l.root, "bin", "grok"));
  Object.assign(l.env, { PATH: `${join(l.root, "bin")}:${l.env.PATH}`, XAI_API_KEY: "none", GROK_XAI_API_BASE_URL: model.url, GROK_MODELS_BASE_URL: model.url });
}

await runCases(process.argv.slice(3), {
  async "a session"() {
    const l = await lab(["grok-build"], { capture: true });
    await l.approved();
    const m = await startModel([find(), tool("get_updates"), edit(join(l.repo, "notes.md"), "one", "two"), write(join(l.repo, "new.md"), "x\n"), shell("env"), { say: "All done." }, { say: "Really done." }]);
    settings(l, m);
    const r = await session(l, "change the notes");
    check("it ends well", r.status === 0, r.err.slice(-300));
    check("the approved update comes with the first tool call", !/delivered by changehop/.test(main(m)[0].text) && /delivered by changehop/.test(main(m)[1].text) && /Orders send amount/.test(main(m)[1].text));
    const copies = (main(m)[0].text.match(/changehop: keep the other agents in sync/g) ?? []).length;
    check("changehop's rules are in it, once for grok and once in Claude Code's file", copies === 2, `${copies} times`);
    check("changehop's tools answer, as Grok Build", /c1/.test(answers(m)[1]), answers(m)[1]);
    const edited = rows(l, "SELECT path FROM file_edits").map((x) => x.path);
    check("the prompt, the changed and the new file are recorded", rows(l, "SELECT text FROM requests")[0]?.text === "change the notes" && edited.includes("notes.md") && edited.includes("new.md"), edited.join(" "));
    check("the stop hook makes it go on once", main(m).length === 7 && /report_work/.test(main(m).at(-1).text), `${main(m).length} requests`);
    const turns = rows(l, "SELECT ended, last_message FROM sessions");
    check("its last message is kept, and the closing session changes nothing", turns.length === 1 && turns[0].ended === "finished" && turns[0].last_message === "Really done.", JSON.stringify(turns));
    check("Claude Code's hooks, which grok runs too, did nothing", rows(l, "SELECT last_outcome FROM hook_runs WHERE agent_id = 'claude-code'").every((x) => x.last_outcome === "skipped"));
    const { inAgentShell } = await import("../../dist/adapters/index.js");
    const vars = Object.fromEntries((answers(m)[4]?.match(/GROK_[A-Z_]+(?==)/g) ?? []).map((x) => [x, "1"]));
    check("its shell is known as an agent's, so `changehop approve` refuses it", inAgentShell(vars), Object.keys(vars).join(" "));
    m.stop();
    l.close();
  },
  async "another agent on the file"() {
    const l = await lab(["grok-build"]);
    const { guardEdit } = await import("../../dist/core/claims.js");
    const db = l.db();
    guardEdit(db, { agentId: "claude-code", worktree: l.repo, session: "s9", paths: [join(l.repo, "notes.md"), join(l.repo, "new.md")], env: {} });
    db.close();
    const m = await startModel([edit(join(l.repo, "notes.md"), "one", "two"), write(join(l.repo, "new.md"), "x\n"), { say: "Stopped." }]);
    settings(l, m);
    await session(l, "change the notes");
    check("a change to the file is stopped", l.read("notes.md") === "one\n");
    check("and so is writing it anew", !existsSync(join(l.repo, "new.md")));
    check("grok is told who works on the file", /Claude Code/.test(answers(m)[0] ?? ""), answers(m)[0]);
    m.stop();
    l.close();
  },
  async "a turn cut short"() {
    const l = await lab(["grok-build"]);
    const m = await startModel(Array(4).fill({ status: 429, error: { message: "You have used up your limit", type: "rate_limit_exceeded", code: "rate_limit" } }));
    settings(l, m);
    const r = await session(l, "go");
    check("a limit is recorded, and stays so when the session closes", rows(l, "SELECT ended, ended_why FROM sessions").some((x) => x.ended === "cut" && x.ended_why === "rate_limit"), JSON.stringify(rows(l, "SELECT ended, ended_why FROM sessions")));
    const { grokBuild } = await import("../../dist/adapters/grok-build.js");
    const parsed = grokBuild.runner.parse({ stdout: r.out, stderr: r.err, exitCode: r.status, outputFileText: null });
    check("a run that changehop started would wait for it", !parsed.ok && grokBuild.runner.limit(() => ({}), parsed.summary) !== null, r.out);
    m.stop();
    l.close();
  },
  async "a second worktree"() {
    const l = await lab(["grok-build"], { capture: true });
    const wt = join(l.root, "wt");
    l.git("worktree", "add", "-q", "-b", "other", wt);
    await l.run(process.execPath, [join(import.meta.dirname, "..", "..", "bin", "changehop.js"), "init", "--agents", "grok-build"], { cwd: wt });
    const m = await startModel([edit(join(wt, "notes.md"), "one", "two"), { say: "Done." }, { say: "Done." }]);
    settings(l, m);
    await session(l, "change the notes", { cwd: wt });
    const seen = rows(l, "SELECT worktree, runs, event FROM hook_runs WHERE agent_id = 'cursor'");
    check("its hooks count for that worktree", seen.length > 0 && seen.every((x) => x.worktree === realpathSync(wt)), JSON.stringify(seen));
    check("each event counts once", seen.find((x) => x.event === "prompt")?.runs === 1 && rows(l, "SELECT * FROM requests").length === 1);
    m.stop();
    l.close();
  },
  async "started by changehop"() {
    const l = await lab(["grok-build"]);
    await l.approved();
    const m = await startModel([tool("ping"), edit("server.js", "price: 5", "amount: 5"), tool("ack_update", { id: "c1" }), { say: "The orders send the amount." }]);
    startable(l, m);
    const out = await l.yes("run", "grok-build");
    const offered = main(m)[0]?.tools.map((x) => x.name) ?? [];
    check("it gets no way to run a command, start other agents, use the web or make pictures", offered.length > 0 && !offered.some((x) => /shell|terminal|bash|execute|monitor|task$|subagent|schedul|workflow|web|image|video|feedback/i.test(x)), offered.join(" "));
    check("it has changehop's tools, as itself and in its own worktree", /pong/.test(answers(m)[0] ?? "") && /changehop-cursor-c1/.test(answers(m)[0]) && /Acknowledged c1/.test(answers(m)[2] ?? ""), `${answers(m).join("\n")}\n${out.slice(-900)}`);
    check("its work is on its own branch, and nowhere else", /amount: 5/.test(l.git("show", "changehop/cursor-c1:server.js")) && /price: 5/.test(l.read("server.js")) && /The orders send the amount/.test(out), out.slice(-900));
    check("it used no settings folder but the run's own", !existsSync(join(l.home, ".grok", "config.toml")) && !existsSync(join(l.home, ".grok", "auth.json")));
    m.stop();
    l.close();
  },
  async "sent back when a test fails"() {
    const l = await lab(["grok-build"]);
    writeFileSync(join(l.repo, "check.sh"), "grep -q amount server.js\n");
    l.git("add", "check.sh");
    l.git("commit", "-qm", "a test");
    await l.yes("commands", "set", "test", "sh check.sh");
    const m = await startModel([{ say: "Nothing to do." }, edit("server.js", "price: 5", "amount: 5"), { say: "Now it sends the amount." }]);
    startable(l, m);
    const out = await l.yes("job", "Orders send an amount", "--step", "grok-build: Send amount instead of price in server.js");
    for (let i = 0; i < 60 && !/done|paused|failed|stopped/i.test(rows(l, "SELECT status FROM jobs")[0]?.status ?? ""); i++) await new Promise((go) => setTimeout(go, 1000));
    check("a job starts it again with what failed", main(m).length === 3 && /check\.sh/.test(main(m)[1].text), `${main(m).length} requests\n${out.slice(-1500)}`);
    check("the job is done", rows(l, "SELECT status FROM jobs")[0]?.status === "done", JSON.stringify(rows(l, "SELECT * FROM jobs")));
    m.stop();
    l.close();
  },
  async "goes on after Claude Code"() {
    const l = await lab(["grok-build"]);
    writeFileSync(join(l.repo, "check.sh"), "grep -q amount web/page.js\n");
    l.git("add", "check.sh");
    l.git("commit", "-qm", "a test");
    await l.yes("commands", "set", "test", "sh check.sh");
    const m = await startModel([edit("web/page.js", "Bakery", "amount"), { say: "The page shows the amount." }]);
    startable(l, m);
    const set = await l.yes("next", "grok-build", "Show the amount on the page");
    await l.claudeCodeIsDone(() => l.write("server.js", l.read("server.js").replace("price", "amount")));
    const out = await l.yes("next");
    const said = m.seen.find((x) => x.main)?.text ?? "";
    check("it gets the task and what Claude Code did, with its uncommitted work", /Show the amount on the page/.test(said) && /server\.js/.test(said), `${set}\n${out.slice(-1200)}`);
    check("it is done when the test passes, on a branch of its own", /is done/.test(out) && /price|Bakery"/.test(l.read("web/page.js")), out.slice(-1200));
    m.stop();
    l.close();
  },
  async "taken out again"() {
    const l = await lab(["grok-build"], { capture: true });
    appendFileSync(join(l.repo, ".grok", "config.toml"), '\n[mcp_servers.mine]\ncommand = "x"\n');
    await l.yes("remove");
    check("nothing of changehop is left in Grok Build's files", !/changehop/.test(l.read(".grok/config.toml")) && /mine/.test(l.read(".grok/config.toml")) && !existsSync(join(l.repo, ".cursor")) && !existsSync(join(l.repo, ".grok", "hooks")), l.read(".grok/config.toml"));
    l.close();
  },
});
