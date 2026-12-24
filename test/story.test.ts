// Phase 11: what each agent did in a session, what needs the person, the timeline, and the size of each brief.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listBriefs } from "../src/core/briefs.js";
import { approveChange, loadChange, publishChange, rejectChange } from "../src/core/changes.js";
import { guardEdit } from "../src/core/claims.js";
import { getContext, saveHandoff } from "../src/core/context.js";
import { addDecision } from "../src/core/decisions.js";
import { deliveryText } from "../src/core/delivery.js";
import { recordTurn, saveProgress, startSession } from "../src/core/memory.js";
import { needsYou } from "../src/core/needs.js";
import { lastLooked, markLooked } from "../src/core/seen.js";
import { stories, type Story } from "../src/core/story.js";
import { timeline } from "../src/core/timeline.js";
import { ackUpdate } from "../src/core/updates.js";
import { recordRequest, reportWork, setCapture } from "../src/core/work.js";
import { git, writeFile } from "./helpers.js";
import { changehop, RENAME, setup } from "./run-helpers.js";

const CLAUDE = "claude-code";
const tick = () => new Promise((r) => setTimeout(r, 3));

function base() {
  const s = setup({ publish: false });
  setCapture(s.db, true);
  // The app as it was committed: nothing changed yet.
  git(s.repo, "checkout", "backend/app.js");
  const ask = (text: string, session = "s1", agentId = CLAUDE) => recordRequest(s.db, { agentId, worktree: s.repo, text, source: "hook", conversation: session })!;
  const start = (session = "s1", agentId = CLAUDE) => startSession(s.db, agentId, s.repo, session);
  const end = (session = "s1", agentId = CLAUDE, extra: object = {}) => recordTurn(s.db, agentId, s.repo, { session, ended: "finished", ...extra });
  const file = (path: string, text: string) => writeFile(join(s.repo, path), text);
  const only = (list: Story[] = stories(s.db)) => {
    expect(list).toHaveLength(1);
    return list[0]!;
  };
  return { ...s, ask, start, end, file, only };
}

describe("a session's story", () => {
  it("keeps apart what I asked, what the agent says, what git confirms, what I did not ask for and what is unfinished", () => {
    const { db, repo, ask, start, end, file, only } = base();
    start();
    const q = ask("Let people cancel an order");
    file("backend/cancel.js", "export const cancel = 1;\n");
    file("backend/extra.js", "export const extra = 1;\nexport const more = 2;\n");
    file("frontend/quiet.js", "// nobody mentioned this\n");
    reportWork({ db, agentId: CLAUDE, worktree: repo }, {
      items: [
        { did: "Orders can be cancelled.", files: ["backend/cancel.js", "backend/never.js"], request: q.id },
        { did: "Added a helper for later.", files: ["backend/extra.js"], request: null },
      ],
    });
    saveProgress({ db, agentId: CLAUDE, worktree: repo }, { goal: "Cancel orders", next: ["Add the Cancel button"], questions: ["Can a shipped order be cancelled?"] });
    end();

    const s = only();
    expect(s).toMatchObject({ kind: "session", agentId: CLAUDE, name: "Claude Code", title: "Let people cancel an order", stopped: false });
    expect(s.asked.map((x) => [x.id, x.text])).toEqual([["q1", "Let people cancel an order"]]);
    expect(s.says.map((x) => x.did)).toEqual(["Orders can be cancelled."]);
    expect(s.unasked.map((x) => x.did)).toEqual(["Added a helper for later."]);
    expect(s.files!.map((f) => f.path).sort()).toEqual(["backend/cancel.js", "backend/extra.js", "frontend/quiet.js"]);
    expect(s.files!.find((f) => f.path === "backend/extra.js")).toMatchObject({ added: 2, removed: 0 });
    expect(s.notChanged).toEqual(["backend/never.js"]);
    expect(s.notMentioned).toEqual(["frontend/quiet.js"]);
    expect(s.unfinished.join("\n")).toContain("Add the Cancel button");
    expect(s.unfinished.join("\n")).toContain("Can a shipped order be cancelled?");
  });

  it("says so when requests were not recorded, instead of claiming nothing was unasked", () => {
    const { db, start, end, file, only } = base();
    setCapture(db, false);
    start();
    file("backend/a.js", "1\n");
    end();
    const s = only();
    expect(s.asked).toEqual([]);
    expect(s.askedNote).toMatch(/did not record what you asked/);
    expect(s.title).toBe("Changed 1 file");
    expect(s.saysNote).toMatch(/did not say what it did/);
  });

  it("a cut-off session, a request without a report and a waiting change are unfinished", () => {
    const { db, repo, ask, start, end, file, only } = base();
    start();
    ask("Rename name to fullName");
    file("backend/app.js", 'import express from "express";\nconst app = express();\napp.get("/api/users/:id", (req, res) => res.json({ id: 1, fullName: "Ada" }));\napp.listen(3000);\n');
    publishChange({ db, agentId: CLAUDE, worktree: repo, root: repo }, RENAME);
    end("s1", CLAUDE, { ended: "cut", why: "rate_limit" });
    const s = only();
    expect(s.stopped).toBe(true);
    expect(s.state).toMatch(/cut off.*rate limit/);
    expect(s.published.map((p) => p.id)).toEqual(["c1"]);
    const left = s.unfinished.join("\n");
    expect(left).toMatch(/cut off/);
    expect(left).toMatch(/q1.*has not reported/);
    expect(left).toMatch(/c1.*waits for you/);
  });

  it("keeps the file list after git has deleted its snapshots", async () => {
    const { db, repo, ask, start, end, file, only } = base();
    start();
    ask("Add a file");
    file("backend/a.js", "1\n");
    end();
    git(repo, "reflog", "expire", "--expire=now", "--all");
    git(repo, "prune", "--expire=now");
    expect(only().files!.map((f) => f.path)).toEqual(["backend/a.js"]);
    // An older session, recorded before changehop stored the list.
    db.prepare("UPDATE sessions SET files = NULL").run();
    expect(only().files).toBeNull();
    expect(only().filesNote).toMatch(/git no longer has/);
  });

  it("two agents in one folder: only edits a hook saw count as its own, the rest is unknown", () => {
    const { db, repo, start, end, file } = base();
    start("s1");
    start("a1", "antigravity");
    guardEdit(db, { agentId: CLAUDE, worktree: repo, session: "s1", paths: ["backend/mine.js"], env: {} });
    file("backend/mine.js", "1\n");
    file("frontend/other.js", "1\n");
    end("s1");
    end("a1", "antigravity");
    const mine = stories(db).find((s) => s.agentId === CLAUDE)!;
    expect(mine.files!.map((f) => f.path)).toEqual(["backend/mine.js"]);
    expect(mine.unsure).toEqual(["frontend/other.js"]);
  });

  it("puts requests and reports in the session they belong to", async () => {
    const { db, repo, ask, start, end } = base();
    start("s1");
    const q1 = ask("First job", "s1");
    reportWork({ db, agentId: CLAUDE, worktree: repo }, { items: [{ did: "Did the first job.", files: [], request: q1.id }] });
    end("s1");
    await tick();
    start("s2");
    ask("continue", "s2");
    ask("Second job", "s2");
    reportWork({ db, agentId: CLAUDE, worktree: repo }, { items: [{ did: "Something extra.", files: [], request: null }] });
    end("s2");
    const [second, first] = stories(db);
    expect(first!.asked.map((q) => q.text)).toEqual(["First job"]);
    expect(first!.says.map((x) => x.did)).toEqual(["Did the first job."]);
    expect(second!.title).toBe("Second job");
    expect(second!.unasked.map((x) => x.did)).toEqual(["Something extra."]);
    expect(stories(db, { limit: 1 }).map((s) => s.session)).toEqual(["s2"]);
    expect(stories(db, { agentId: "cursor" })).toEqual([]);
  });

  it("a session that did nothing is left out; a run changehop started is told like a session", () => {
    const { db, start, only } = base();
    start("empty");
    expect(stories(db)).toEqual([]);
    const at = new Date().toISOString();
    db.prepare("INSERT INTO changes (seq, from_agent, created_at, summary, reason, git_branch, git_commit, status) VALUES (1, 'cursor', ?, 'Users get fullName.', 'x', 'main', 'x', 'approved')").run(at);
    db.prepare("INSERT INTO agent_runs (change_seq, agent_id, mode, branch, worktree, base_commit, started_at, finished_at, status, summary, verify_exit) VALUES (1, 'claude-code', 'automatic', 'changehop/x', '/gone', 'x', ?, ?, 'done', 'The page reads fullName.', 1)").run(at, at);
    const r = only();
    expect(r).toMatchObject({ kind: "run", title: "Applied c1: Users get fullName." });
    expect(r.says.map((x) => x.did)).toEqual(["The page reads fullName."]);
    expect(r.unfinished.join()).toMatch(/your commands failed/i);
  });
});

describe("since you last looked", () => {
  it("moves only forward, and never into the future", () => {
    const { db } = base();
    expect(lastLooked(db)).toBeNull();
    markLooked(db, "2026-12-01T10:00:00.000Z");
    markLooked(db, "2026-11-01T10:00:00.000Z");
    expect(lastLooked(db)).toBe("2026-12-01T10:00:00.000Z");
    markLooked(db, "2999-01-01T00:00:00.000Z");
    expect(Date.parse(lastLooked(db)!)).toBeLessThanOrEqual(Date.now());
    expect(() => markLooked(db, "yesterday")).toThrow(/not a time/);
  });
});

describe("what needs you", () => {
  it("is empty when nothing does", () => {
    const { db, repo } = base();
    expect(needsYou(db, repo)).toEqual([]);
  });

  it("lists waiting changes, a contradiction once, a cut-off session, a question and an agent to open", () => {
    const { db, repo, start, end, file } = base();
    const change = (agentId: string, path: string, shape: string) =>
      publishChange({ db, agentId, worktree: repo, root: repo }, { ...RENAME, summary: `${path} changed.`, endpoints: [{ ...RENAME.endpoints[0], path, response_shape: shape }] }).change;
    change(CLAUDE, "/api/a", "{ a: string }");
    change(CLAUDE, "/api/b", "{ b: string }");
    change("cursor", "/api/b", "{ c: string }");
    const applied = change(CLAUDE, "/api/d", "{ d: string }");
    approveChange(db, applied.seq);
    start();
    file("backend/x.js", "1\n");
    saveProgress({ db, agentId: CLAUDE, worktree: repo }, { goal: "Things", questions: ["Blue or green?"] });
    end("s1", CLAUDE, { ended: "cut", why: "rate_limit" });

    const needs = needsYou(db, repo);
    const texts = needs.map((n) => n.text);
    expect(needs.filter((n) => n.kind === "change").map((n) => n.ids)).toEqual([["c1"]]);
    expect(needs.filter((n) => n.kind === "contradiction").map((n) => n.ids)).toEqual([["c2", "c3"]]);
    expect(texts.join("\n")).toMatch(/Claude Code was cut off.*rate limit/);
    expect(texts.join("\n")).toMatch(/Claude Code asks: Blue or green\?/);
    expect(needs.find((n) => n.kind === "not-applied" && n.text.includes("Antigravity"))!.text).toMatch(/Antigravity has not applied c4/);
    // Changes first, and it reads as sentences.
    expect(needs[0]!.kind).toMatch(/change|contradiction/);
    for (const t of texts) expect(t).toMatch(/[.?]$/);
  });
});

describe("the timeline", () => {
  it("holds changes, decisions and handoffs, newest first, and finds them by any words", async () => {
    const { db, repo } = base();
    publishChange({ db, agentId: CLAUDE, worktree: repo, root: repo }, RENAME);
    await tick();
    approveChange(db, 1);
    await tick();
    ackUpdate(db, "cursor", "c1");
    await tick();
    addDecision(db, { decision: "Prices are in cents", why: "No rounding errors", files: ["backend/price.js"] });
    await tick();
    saveProgress({ db, agentId: CLAUDE, worktree: repo }, { decisions: [{ decision: "Orders keep their total", why: "Refunds are separate" }] });
    await tick();
    saveHandoff(db, { to: "cursor", from: CLAUDE, task: "Finish the cancel button", brief: "A brief." });
    await tick();
    const c2 = publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, { ...RENAME, summary: "Orders get a status.", endpoints: [{ ...RENAME.endpoints[0], path: "/api/orders" }] }).change;
    await tick();
    rejectChange(db, c2.seq, "Not now");

    const all = timeline(db);
    expect(all.total).toBe(8);
    expect(all.events.map((e) => e.at)).toEqual([...all.events.map((e) => e.at)].sort().reverse());
    const texts = all.events.map((e) => e.text).join("\n");
    expect(texts).toMatch(/You refused c2.*Not now/);
    expect(texts).toMatch(/Grok Build applied c1/);
    expect(texts).toMatch(/You approved c1/);
    expect(texts).toMatch(/You decided: Prices are in cents/);
    expect(texts).toMatch(/Claude Code noted a decision: Orders keep their total/);
    expect(texts).toMatch(/You handed work from Claude Code to Grok Build: Finish the cancel button/);

    const find = (q: string, more: object = {}) => timeline(db, { query: q, ...more }).events.map((e) => e.text);
    expect(find("ROUNDING cents")).toHaveLength(1);
    expect(find("/api/users")).toHaveLength(3);
    expect(find("backend/price.js")).toHaveLength(1);
    expect(find("nothing like this")).toEqual([]);
    expect(find("", { kind: "handoff" })).toHaveLength(1);
    expect(timeline(db, { kind: "decision" }).total).toBe(2);
    expect(find("", { agentId: "cursor", kind: "change" }).join()).toMatch(/applied c1/);
    expect(timeline(db, { limit: 3, offset: 6 }).events).toHaveLength(2);
    expect(timeline(db, { since: all.events[1]!.at }).total).toBe(1);
  });
});

describe("the size of each brief", () => {
  it("is recorded when changehop hands one over, never its text", async () => {
    const { db, repo, start, end, file } = base();
    start("s1");
    file("backend/a.js", "1\n");
    end("s1");
    await tick();
    const text = deliveryText(db, CLAUDE, repo, "s2", { db, root: repo, worktree: repo, agentId: CLAUDE })!;
    expect(listBriefs(db)).toMatchObject([{ agentId: CLAUDE, session: "s2", kind: "session", chars: text.length }]);
    saveHandoff(db, { to: "cursor", brief: "Do this next." });
    getContext({ db, root: repo, worktree: repo, agentId: "cursor" }, {});
    const project = getContext({ db, root: repo, worktree: repo, agentId: "cursor" }, {});
    expect(listBriefs(db).map((b) => b.kind)).toEqual(["project", "handoff", "session"]);
    expect(listBriefs(db)[0]!.chars).toBe(project.length);
    expect(JSON.stringify(db.prepare("SELECT * FROM briefs").all())).not.toContain("Do this next");

    file("backend/b.js", "1\n");
    end("s2");
    expect(stories(db)[0]!.given).toMatchObject([{ kind: "session", chars: text.length }]);
  });

  it("changehop memory brief gives the size, tokens as an estimate only", async () => {
    const { repo, env, start, end, file } = base();
    start();
    file("backend/a.js", "1\n");
    end();
    const { out } = await changehop(repo, ["memory", "brief", "--agent", CLAUDE], env);
    expect(out).toMatch(/\([\d,]+ characters, roughly [\d,]+ to [\d,]+ tokens\)/);
    expect(out).not.toMatch(/sav(ed|es|ing) .*tokens/i);
  });
});

it("a removed worktree does not break any of it", () => {
  const { db, repo, start, end, file } = base();
  start();
  file("backend/a.js", "1\n");
  end();
  db.prepare("UPDATE sessions SET worktree = '/gone', files = NULL").run();
  expect(stories(db)).toHaveLength(1);
  expect(needsYou(db, repo)).toEqual([]);
  expect(loadChange(db, 99)).toBeNull();
});
