// Lane lock: folders assigned to each agent in changehop.config.json. A change
// that touches another agent's folder raises a warning in the CLI, the
// dashboard and the agent's own reply. Lanes only warn; nothing is blocked.
import { DatabaseSync } from "node:sqlite";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { loadChange, publishChange } from "../src/core/changes.js";
import { MIGRATIONS, openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { laneOf, loadLanes } from "../src/core/lanes.js";
import { formatPublished } from "../src/mcp/format.js";
import { startDashboard, type Dashboard } from "../src/dashboard/server.js";
import { addWorktree, git, makeRepo, tempDir, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const LANES = { lanes: { "claude-code": ["backend"], cursor: ["frontend"] } };
const AGENTS = ["claude-code", "cursor"];

function change(files: string[], summary = "The users list now has a total.") {
  return {
    summary,
    reason: "The page shows how many users there are.",
    endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ users: User[]; total: number }", breaking: false }],
    files,
  };
}

const dbs: Db[] = [];
const dashboards: Dashboard[] = [];
afterEach(async () => {
  while (dashboards.length) await dashboards.pop()!.close();
  while (dbs.length) dbs.pop()!.close();
});

function setup(config: unknown = LANES) {
  const repo = makeRepo();
  writeFile(join(repo, "backend/app.js"), "app.get('/api/users', list);\n");
  writeFile(join(repo, "frontend/app.js"), "fetch('/api/users');\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  init({ cwd: repo, env: {}, launch });
  if (config !== null) writeFile(join(repo, "changehop.config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  dbs.push(db);
  const publish = (agentId: string, raw: unknown, worktree = repo) => publishChange({ db, agentId, worktree, root: repo }, raw);
  const edit = (file: string, worktree = repo) => writeFile(join(worktree, file), `// edited ${Math.random()}\n`);
  const changehop = async (args: string[]) => {
    let out = "";
    let err = "";
    const io: Io = { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (err += t), ask: async () => "" };
    const code = await main(args, io);
    return { code, out, err };
  };
  return { repo, db, publish, edit, changehop };
}

/** Sign in to a dashboard with its one-time link and return a page getter. */
async function dashboardFor(db: Db, repo: string) {
  const d = await startDashboard({ db, root: repo, worktree: repo });
  dashboards.push(d);
  const host = `127.0.0.1:${d.port}`;
  const send = (path: string, cookie = ""): Promise<{ headers: Record<string, unknown>; body: string }> =>
    new Promise((resolve, reject) => {
      const req = httpRequest({ agent: false, host: "127.0.0.1", port: d.port, path: path.startsWith(d.base) ? path : d.base + path, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ headers: res.headers, body }));
      });
      req.on("error", reject);
      req.end();
    });
  const url = new URL(d.url);
  const cookie = String((await send(url.pathname + url.search)).headers["set-cookie"] ?? "").split(";")[0]!;
  return (path: string) => send(path, cookie).then((r) => r.body);
}

describe("done when: an edit published by Grok Build in a backend folder raises a warning", () => {
  it("warns in the CLI, the dashboard and Grok Build's own reply, and still publishes", async () => {
    const { repo, db, publish, edit, changehop } = setup();
    edit("backend/app.js");
    const result = publish("cursor", change(["backend/app.js"]));

    expect(result.change.status).toBe("pending"); // warn only, never block
    expect(loadChange(db, result.change.seq)!.warnings).toContainEqual({
      kind: "lane-listed",
      message: "backend/app.js is in Claude Code's lane (backend/), and this change lists it.",
    });
    expect(formatPublished(result)).toContain("Outside your lane");

    const pending = await changehop(["pending"]);
    expect(pending.out).toContain("Outside its lane:");
    expect(pending.out).toContain("! backend/app.js is in Claude Code's lane (backend/), and this change lists it.");
    expect((await changehop(["show", "c1"])).out).toContain("Outside its lane (when it was published):");
    expect((await changehop(["log"])).out).toMatch(/c1 .*\[outside its lane\] The users list now has a total\./);

    const get = await dashboardFor(db, repo);
    const waiting = await get("/waiting");
    expect(waiting).toContain("<strong>Outside its lane:</strong>");
    expect(waiting).toContain("It changes 1 file in backend/, which belongs to Claude Code.");
    expect(waiting).toContain("backend/app.js is in Claude Code&#39;s lane"); // exact note under Show code
    expect(await get("/history")).toContain("Outside its lane.");
  });

  it("does not warn when an agent stays in its own lane or edits shared files", () => {
    const { db, publish, edit } = setup();
    edit("frontend/app.js");
    edit("README.md");
    const c = publish("cursor", change(["frontend/app.js", "README.md"])).change;
    expect(loadChange(db, c.seq)!.warnings.filter((w) => w.kind.startsWith("lane"))).toEqual([]);
  });

  it("does not warn when no lanes are set", () => {
    const { db, publish, edit } = setup(null);
    edit("backend/app.js");
    const c = publish("cursor", change(["backend/app.js"])).change;
    expect(loadChange(db, c.seq)!.warnings.filter((w) => w.kind.startsWith("lane"))).toEqual([]);
  });
});

describe("found in git, not in what the agent published", () => {
  it("says changehop cannot tell who edited a file in another agent's lane", async () => {
    const { db, publish, edit, changehop } = setup();
    edit("frontend/app.js");
    edit("backend/app.js");
    const c = publish("cursor", change(["frontend/app.js"])).change;
    const lane = loadChange(db, c.seq)!.warnings.filter((w) => w.kind === "lane-git");
    expect(lane).toHaveLength(1);
    expect(lane[0]!.message).toMatch(/^git shows backend\/app\.js changed since .*, and it is in Claude Code's lane \(backend\/\)\. This change does not list it, and changehop cannot tell who edited it\.$/);
    expect((await changehop(["pending"])).out).toContain("changehop cannot tell who edited it");
  });

  it("does not blame anyone for an edit the lane's owner already published", () => {
    const { db, publish, edit } = setup();
    edit("backend/app.js");
    publish("claude-code", change(["backend/app.js"], "Users list has a total."));
    edit("frontend/app.js");
    const c = publish("cursor", change(["frontend/app.js"], "The users page shows the total.")).change;
    expect(loadChange(db, c.seq)!.warnings.filter((w) => w.kind.startsWith("lane"))).toEqual([]);
  });

  it("shows the plain-words summary on the dashboard", async () => {
    const { repo, db, publish, edit } = setup();
    edit("frontend/app.js");
    edit("backend/app.js");
    edit("backend/db.js");
    publish("cursor", change(["frontend/app.js"]));
    const get = await dashboardFor(db, repo);
    expect(await get("/waiting")).toContain("git shows 2 other files in backend/ (Claude Code&#39;s folder) edited, not listed in this change. changehop cannot tell who edited them.");
  });
});

describe("changehop.config.json", () => {
  const load = (text: string) => {
    const dir = tempDir();
    writeFile(join(dir, "changehop.config.json"), text);
    return loadLanes(dir, AGENTS);
  };

  it("gives a file to the most specific folder; files in no lane are shared", () => {
    const { config } = load(JSON.stringify({ lanes: { "claude-code": ["./backend/"], cursor: ["frontend", "backend/client"] } }));
    expect(laneOf(config!, "backend/app.js")?.agent).toBe("claude-code");
    expect(laneOf(config!, "backend/client/api.js")?.agent).toBe("cursor");
    expect(laneOf(config!, "backend")?.agent).toBe("claude-code");
    expect(laneOf(config!, "backendish/x.js")).toBeNull();
    expect(laneOf(config!, "README.md")).toBeNull();
  });

  it("is optional", () => {
    expect(loadLanes(tempDir(), AGENTS)).toEqual({ config: null, error: null });
  });

  it.each([
    ["{ lanes: ", /is not valid JSON/],
    [JSON.stringify({ lane: {} }), /needs a "lanes" object/],
    [JSON.stringify({ lanes: { codex: ["x"] } }), /does not know: "codex"\. Use one of: claude-code, cursor\./],
    [JSON.stringify({ lanes: { cursor: "frontend" } }), /must give "cursor" a list of folder names/],
    [JSON.stringify({ lanes: { cursor: ["../elsewhere"] } }), /Use a folder inside the repository/],
    [JSON.stringify({ lanes: { cursor: ["/abs"] } }), /Use a folder inside the repository/],
    [JSON.stringify({ lanes: { cursor: ["."] } }), /Use a folder inside the repository/],
    [JSON.stringify({ lanes: { cursor: ["shared"], "claude-code": ["shared/"] } }), /gives "shared" to both "cursor" and "claude-code"/],
  ])("explains what is wrong with %s", (text, message) => {
    const { config, error } = load(text);
    expect(config).toBeNull();
    expect(error).toMatch(message);
    expect(error).toContain("Lanes are not checked until it is fixed. Example:");
  });

  it("never blocks publishing when it is broken, and changehop pending says so", async () => {
    const { db, publish, edit, changehop } = setup("{ not json");
    edit("backend/app.js");
    const c = publish("cursor", change(["backend/app.js"])).change;
    expect(c.status).toBe("pending");
    expect(loadChange(db, c.seq)!.warnings.filter((w) => w.kind.startsWith("lane"))).toEqual([]);
    expect((await changehop(["pending"])).out).toMatch(/^Lanes are not checked: changehop\.config\.json is not valid JSON/);
  });
});

describe("changehop lanes", () => {
  it("shows how to set lanes when there is no config", async () => {
    const { changehop } = setup(null);
    const r = await changehop(["lanes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("No lanes are set. To give each agent its own folders, create changehop.config.json");
    expect(r.out).toContain('"claude-code": ["backend"]');
    expect(r.out).toContain("Agent ids: claude-code, cursor, antigravity.");
  });

  it("lists lanes and uncommitted edits per worktree, and warns about edits where the owner never published", async () => {
    const { repo, publish, edit, changehop } = setup();
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "changehop set up");
    const wt = addWorktree(repo, "cursor-work");
    edit("frontend/app.js", wt);
    publish("cursor", change(["frontend/app.js"]), wt);
    edit("backend/app.js", wt);

    const r = await changehop(["lanes"]);
    expect(r.out).toContain("  Claude Code: backend/\n  Grok Build: frontend/\n");
    expect(r.out).toContain(`Uncommitted edits in ${wt} (branch cursor-work):`);
    expect(r.out).toContain("backend/ (Claude Code's lane): backend/app.js");
    expect(r.out).toContain("! 1 uncommitted file in backend/ (Claude Code's lane), on branch cursor-work, where only Grok Build has published.");
    expect(r.out).toContain("Only Grok Build has published from this branch, but a person or another tool could have made these edits; changehop cannot tell.");
    expect(r.out).toContain(`Uncommitted edits in ${repo} (branch main):`);
    expect(r.out).toContain("No uncommitted edits.");

    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    dbs.push(db);
    const get = await dashboardFor(db, repo);
    const agents = await get("/agents");
    expect(agents).toContain("<strong>Claude Code:</strong> backend/");
    expect(agents).toContain("1 file in backend/ (Claude Code)");
    expect(agents).toContain("where only Grok Build has published.");
  });

  it("explains a broken config", async () => {
    const { changehop } = setup(JSON.stringify({ lanes: { codex: ["x"] } }));
    expect((await changehop(["lanes"])).out).toContain('Lanes are not checked: changehop.config.json names an agent changehop does not know: "codex".');
  });
});

describe("the database", () => {
  it("upgrades from version 5 and keeps existing warnings", () => {
    const path = join(tempDir(), "old.db");
    const old = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 5)) old.exec(m);
    old.exec("PRAGMA user_version = 5");
    old.exec("INSERT INTO agents VALUES ('cursor', 'Grok Build', 'then', NULL)");
    old.exec(
      `INSERT INTO changes (from_agent, summary, reason, status, created_at, git_branch) VALUES ('cursor', 's', 'r', 'pending', 'then', 'main')`,
    );
    old.exec("INSERT INTO change_warnings VALUES (1, 0, 'no-diff', 'git shows no changes')");
    old.close();

    const db = openDatabase(path);
    dbs.push(db);
    expect(db.prepare("SELECT kind, message FROM change_warnings").all()).toEqual([{ kind: "no-diff", message: "git shows no changes" }]);
    db.prepare("INSERT INTO change_warnings VALUES (1, 1, 'lane-listed', 'x')").run();
    expect(() => db.prepare("INSERT INTO change_warnings VALUES (1, 2, 'bogus', 'x')").run()).toThrow();
  });
});
