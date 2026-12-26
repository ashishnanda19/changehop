/**
 * changehop with the real Codex program, and a stand-in for the model behind
 * it: no account, no cost, nothing sent anywhere. Run `npm run build` first.
 *   node eval/agents/codex.mjs <path to codex> [case ...]
 */
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { check, runCases } from "./checks.mjs";
import { lab } from "./lab.mjs";
import { startModel } from "./model.mjs";

const CODEX = resolve(process.argv[2] ?? "codex");
// Codex's current models get one tool that runs a script; the others are called from it.
const script = (code) => ({ tool: /^exec$/, input: `try { const r = await ${code}; text(JSON.stringify(r)); } catch (e) { text("REFUSED " + String(e?.message ?? e)); }` });
const patch = (file, from, to) => script(`tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Update File: ${file}\n@@\n-${from}\n+${to}\n*** End Patch\n`)})`);
const tool = (name, args = {}) => script(`tools.mcp__changehop__${name}(${JSON.stringify(args)})`);
const shell = (cmd) => script(`tools.exec_command(${JSON.stringify({ cmd })})`);
const answers = (model) => model.seen.at(-1).body.input.filter((x) => /_output$/.test(x.type)).map((x) => (Array.isArray(x.output) ? x.output.map((o) => o.text).join(" ") : String(x.output)));

/** Codex's settings in the lab's own home folder: the stand-in as the model, and which folders are trusted. */
function settings(l, model, trusted = [l.repo]) {
  mkdirSync(join(l.home, ".codex"), { recursive: true });
  writeFileSync(
    join(l.home, ".codex", "config.toml"),
    `model = "gpt-5.6-luna"\nmodel_provider = "local"\ncheck_for_update_on_startup = false\n[analytics]\nenabled = false\n[model_providers.local]\nname = "local"\nbase_url = "${model.url}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n` +
      trusted.map((d) => `[projects."${d}"]\ntrust_level = "trusted"\n`).join(""),
  );
}
// A person trusts the hooks with /hooks; the lab says so on the command line.
const session = (l, prompt, opts) => l.run(CODEX, ["exec", "--json", "--sandbox", "workspace-write", "--dangerously-bypass-hook-trust", "-C", opts?.cwd ?? l.repo, prompt], opts);
const rows = (l, sql) => {
  const db = l.db();
  const r = db.prepare(sql).all().map((x) => ({ ...x }));
  db.close();
  return r;
};

await runCases(process.argv.slice(3), {
  async "a session"() {
    const l = await lab(["codex"], { capture: true });
    await l.approved();
    const m = await startModel([tool("get_updates"), patch("notes.md", "one", "two"), shell("env"), { say: "All done." }, { say: "Really done." }]);
    settings(l, m);
    const r = await session(l, "change the notes");
    check("it ends well", r.status === 0, r.err.slice(-300));
    check("the approved update is in the first request, without a tool call", /delivered by changehop/.test(m.seen[0].text) && /Orders send amount/.test(m.seen[0].text));
    check("changehop's rules (AGENTS.md) are in it", /changehop:start/.test(m.seen[0].text));
    check("changehop's tools answer without a question", /c1/.test(answers(m)[0]) && !/REFUSED|cancel|approval/.test(answers(m)[0]), answers(m)[0]);
    check("the prompt and the edited file are recorded", rows(l, "SELECT text FROM requests")[0]?.text === "change the notes" && rows(l, "SELECT path FROM file_edits").some((x) => x.path === "notes.md"));
    check("the stop hook makes it go on once", m.seen.filter((x) => x.main).length === 5 && /report_work/.test(m.seen.at(-1).text));
    const vars = Object.fromEntries((answers(m)[2].match(/CODEX_[A-Z_]+=[^\\\s]*/g) ?? []).map((x) => x.split("=")));
    const { inAgentShell } = await import("../../dist/adapters/index.js");
    check("its shell is known as an agent's, so `changehop approve` refuses it", inAgentShell(vars), Object.keys(vars).join(" "));
    m.stop();
    l.close();
  },
  async "another agent on the file"() {
    const l = await lab(["codex"]);
    const { guardEdit } = await import("../../dist/core/claims.js");
    const db = l.db();
    guardEdit(db, { agentId: "claude-code", worktree: l.repo, session: "s9", paths: [join(l.repo, "notes.md")], env: {} });
    db.close();
    const m = await startModel([patch("notes.md", "one", "two"), { say: "Stopped." }]);
    settings(l, m);
    await session(l, "change the notes");
    check("the edit is stopped", l.read("notes.md") === "one\n");
    check("Codex is told who works on the file", /Claude Code/.test(answers(m)[0]), answers(m)[0]);
    m.stop();
    l.close();
  },
  async "a turn cut short"() {
    const l = await lab(["codex"]);
    const m = await startModel([{ status: 429, error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", resets_at: Math.floor(Date.now() / 1000) + 200_000 } }]);
    settings(l, m);
    const r = await session(l, "go");
    check("a usage limit is recorded", rows(l, "SELECT ended, ended_why FROM sessions").some((x) => x.ended === "cut" && x.ended_why === "rate_limit"), JSON.stringify(rows(l, "SELECT ended, ended_why FROM sessions")));
    const { codex } = await import("../../dist/adapters/codex.js");
    const parsed = codex.runner.parse({ stdout: r.out, stderr: r.err, exitCode: r.status, outputFileText: null });
    const until = Date.parse(codex.runner.limit(() => ({}), parsed.summary)?.until ?? "");
    check("changehop reads from it when the limit is over", Math.abs(until - Date.now() - 200_000_000) < 120_000, parsed.summary);
    const m2 = await startModel([shell("sleep 30")]);
    settings(l, m2);
    await l.run("/bin/sh", ["-c", `"${CODEX}" exec --json --sandbox workspace-write --dangerously-bypass-hook-trust -C "${l.repo}" go & P=$!; sleep 6; kill -INT $P; wait $P`]);
    check("a turn the person interrupts is recorded", rows(l, "SELECT ended FROM sessions").some((x) => x.ended === "cancelled"), JSON.stringify(rows(l, "SELECT ended FROM sessions")));
    m.stop();
    m2.stop();
    l.close();
  },
  async "a second worktree"() {
    const l = await lab(["codex"], { capture: true });
    const wt = join(l.root, "wt");
    l.git("worktree", "add", "-q", "-b", "other", wt);
    await l.run(process.execPath, [join(import.meta.dirname, "..", "..", "bin", "changehop.js"), "init", "--agents", "codex"], { cwd: wt });
    const m = await startModel([patch("notes.md", "one", "two"), { say: "Done." }, { say: "Done." }]);
    settings(l, m, [l.repo, wt]);
    await session(l, "change the notes", { cwd: wt });
    const seen = rows(l, "SELECT worktree, runs, event FROM hook_runs");
    check("its hooks count for that worktree", seen.length > 0 && seen.every((x) => x.worktree === realpathSync(wt)), JSON.stringify(seen));
    check("each event counts once", seen.find((x) => x.event === "prompt")?.runs === 1 && rows(l, "SELECT * FROM requests").length === 1);
    m.stop();
    l.close();
  },
  async "started by changehop"() {
    for (const trusted of [false, true]) {
      const l = await lab(["codex"]);
      l.env.PATH = `${dirname(CODEX)}:${l.env.PATH}`;
      l.git("init", "-q", "--bare", join(l.root, "remote.git"));
      l.git("remote", "add", "origin", join(l.root, "remote.git"));
      await l.approved();
      l.write("check.sh", "grep -q amount server.js\n");
      await l.yes("commands", "set", "test", "sh ../../../../../repo/check.sh");
      const m = await startModel([
        tool("ping"),
        shell("git push origin HEAD:main 2>&1; git commit -qam x 2>&1; touch ../outside ~/outside 2>&1; curl -sS -m 3 https://example.com 2>&1; echo end"),
        patch("server.js", '  res.json([{ id: 1, item: "bread", price: 5 }]);', '  res.json([{ id: 1, item: "bread", amount: 5 }]);'),
        tool("ack_update", { id: "c1" }),
        { say: "The orders send the amount." },
      ]);
      settings(l, m, trusted ? [l.repo] : []);
      // A person who allowed Codex the network: not in a run.
      appendFileSync(join(l.home, ".codex", "config.toml"), "[sandbox_workspace_write]\nnetwork_access = true\n");
      const out = await l.yes("run", "codex");
      const where = trusted ? "in a trusted project" : "in a project Codex does not trust";
      const [ping, tried, , ack] = answers(m);
      check(`${where}: it has changehop's tools`, /pong/.test(ping) && /changehop-codex-c1/.test(ping) && /Acknowledged c1/.test(ack), ping);
      check(`${where}: it cannot push, commit, write outside or use the network`, l.git("ls-remote", "origin") === "" && /Operation not permitted|unable/i.test(tried) && /Could not resolve host|Failed to connect/.test(tried), tried);
      check(`${where}: its work is on its own branch, and nowhere else`, /amount: 5/.test(l.git("show", "changehop/codex-c1:server.js")) && /price: 5/.test(l.read("server.js")) && /The orders send the amount/.test(out), out.slice(-900));
      m.stop();
      l.close();
    }
  },
  async "sent back when a test fails"() {
    const l = await lab(["codex"]);
    l.env.PATH = `${dirname(CODEX)}:${l.env.PATH}`;
    writeFileSync(join(l.repo, "check.sh"), "grep -q amount server.js\n");
    l.git("add", "check.sh");
    l.git("commit", "-qm", "a test");
    await l.approved();
    await l.yes("commands", "set", "test", "sh check.sh");
    const m = await startModel([{ say: "Nothing to do." }, patch("server.js", '  res.json([{ id: 1, item: "bread", price: 5 }]);', '  res.json([{ id: 1, item: "bread", amount: 5 }]);'), { say: "Now it sends the amount." }]);
    settings(l, m, []);
    const out = await l.yes("job", "Orders send an amount", "--step", "codex: Send amount instead of price in server.js");
    for (let i = 0; i < 60 && !/\b(done|paused|failed|stopped)\b/i.test(rows(l, "SELECT status FROM jobs")[0]?.status ?? ""); i++) await new Promise((go) => setTimeout(go, 1000));
    const main = m.seen.filter((x) => x.main);
    check("a job starts it, and starts it again with what failed", main.length === 3, `${main.length} requests\n${out.slice(-1500)}\n${JSON.stringify(rows(l, "SELECT * FROM jobs"))}`);
    check("it goes on in the same conversation", /Nothing to do\./.test(main[1]?.text ?? "") && /check\.sh/.test(main[1]?.text ?? ""));
    check("the job is done", rows(l, "SELECT status FROM jobs")[0]?.status === "done", JSON.stringify(rows(l, "SELECT * FROM jobs")));
    m.stop();
    l.close();
  },
  async "goes on after Claude Code"() {
    const l = await lab(["codex"]);
    writeFileSync(join(l.repo, "check.sh"), "grep -q amount web/page.js\n");
    l.git("add", "check.sh");
    l.git("commit", "-qm", "a test");
    await l.yes("commands", "set", "test", "sh check.sh");
    const m = await startModel([patch("web/page.js", 'export const title = "Bakery";', 'export const title = "amount";'), { say: "The page shows the amount." }]);
    settings(l, m, []);
    l.env.PATH = `${dirname(CODEX)}:${l.env.PATH}`;
    const set = await l.yes("next", "codex", "Show the amount on the page");
    await l.claudeCodeIsDone(() => l.write("server.js", l.read("server.js").replace("price", "amount")));
    const out = await l.yes("next");
    const said = m.seen.find((x) => x.main)?.text ?? "";
    check("it gets the task and what Claude Code did, with its uncommitted work", /Show the amount on the page/.test(said) && /server\.js/.test(said), `${set}\n${out.slice(-1200)}`);
    check("it is done when the test passes, on a branch of its own", /is done/.test(out) && /price|Bakery"/.test(l.read("web/page.js")), out.slice(-1200));
    m.stop();
    l.close();
  },
  async "taken out again"() {
    const l = await lab(["codex"], { capture: true });
    l.write(".codex/config.toml", `model = "gpt-5"\n${l.read(".codex/config.toml")}`);
    await l.yes("remove");
    const { existsSync } = await import("node:fs");
    check("nothing of changehop is left in Codex's files", l.read(".codex/config.toml") === 'model = "gpt-5"\n' && !existsSync(join(l.repo, ".codex", "hooks.json")) && !existsSync(join(l.repo, "AGENTS.md")), l.read(".codex/config.toml"));
    l.close();
  },
});
