// Phase 17: learn a project's past, and show it to the person before any agent sees it.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { readPast } from "../src/core/learn.js";
import { allowSuggestions, approvePast, deletePast, editPast, keepPast, listPast, storePast, suggestPast } from "../src/core/past.js";
import { briefScope } from "../src/core/briefscope.js";
import { sessionBrief } from "../src/core/memory.js";
import { callTool, setUp } from "../src/mcp/server.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

function commit(repo: string, message: string, files: Record<string, string | null>): string {
  for (const [f, text] of Object.entries(files)) text === null ? rmSync(join(repo, f)) : writeFile(join(repo, f), text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** A shop, built for weeks before changehop came. */
function shop(): { repo: string; sha: Record<string, string> } {
  const repo = makeRepo();
  const sha: Record<string, string> = {};
  writeFile(
    join(repo, "README.md"),
    [
      "# Shop",
      "",
      "[![build](https://x.test/b.svg)](https://x.test)",
      "",
      "A small online shop for bakeries, with orders",
      "and pickup times.",
      "",
      "## Features",
      "",
      "- **Orders**: customers order bread online",
      "- [ ] Gift cards for regular customers",
      "- Pickup times (coming soon)",
      "",
      "## Planned features",
      "",
      "- Delivery by bicycle courier",
      "",
      "## Tech stack",
      "",
      "- Payments run through Stripe Checkout",
      "",
      "```",
      "- not a list item inside code",
      "```",
    ].join("\n"),
  );
  writeFile(join(repo, "docs/adr/0001-database.md"), "# ADR-0001: Keep the orders in Postgres\n\n## Status\n\nAccepted\n\n## Context\n\nWe need transactions.\n");
  writeFile(join(repo, "docs/adr/0002-queue.md"), "# 2. Use a message queue for emails\n\nStatus: Proposed\n");
  writeFile(join(repo, "docs/adr/0003-old.md"), "# 3. Keep sessions in memory\n\nStatus: Superseded by 0004\n");
  writeFile(join(repo, "CLAUDE.md"), "# Rules\n\n- Prices are whole cents, never floats\n\n<!-- TOOL:START -->\n- a generated line from some tool\n<!-- TOOL:END -->\n");
  sha.docs = commit(repo, "docs: describe the shop", {});
  sha.refunds = commit(repo, "feat(orders): refund an order within 30 days", { "src/refunds.js": "1" });
  sha.coupons = commit(repo, "Add coupon codes to the checkout", { "src/coupons.js": "1" });
  sha.search = commit(repo, "feat: search the bread catalogue", { "src/search.js": "1" });
  sha.wrong = commit(repo, "feat: loyalty points for every order", { "src/points.js": "1" });
  git(repo, "revert", "--no-edit", sha.wrong!);
  sha.gone = commit(repo, "feat: print paper receipts", { "src/print.js": "1" });
  commit(repo, "tidy up", { "src/print.js": null });
  commit(repo, "Remove search", {});
  sha.paddle = commit(repo, "Replace Stripe with Paddle\n\nBecause Paddle takes care of the sales tax.", { "src/pay.js": "1" });
  return { repo, sha };
}

function withChangehop(repo: string): Db {
  return openDatabase(init({ cwd: repo, env: {} }).dbPath);
}

const envFor = (claude: string) => ({ PATH: process.env.PATH, HOME: tempDir(), CLAUDE_CONFIG_DIR: claude });

/** A conversation as Claude Code stores it (code.claude.com/docs/en/claude-directory, and the fields of version 2). */
function conversation(claude: string, folder: string, entries: object[], cwd = folder, id = "s1"): void {
  const dir = join(claude, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), entries.map((e) => JSON.stringify({ cwd, timestamp: "2026-11-03T10:00:00.000Z", sessionId: id, ...e })).join("\n") + "\n");
}
const typed = (text: string, more: object = {}) => ({ type: "user", isSidechain: false, message: { role: "user", content: [{ type: "text", text }] }, ...more });

async function read(repo: string, claude: string | null = null) {
  return readPast({ root: repo, worktree: repo, env: envFor(claude ?? tempDir()), conversations: claude !== null });
}

describe("reading the past", () => {
  it("lists features and decisions from commits and documents, each with where it comes from", async () => {
    const { repo, sha } = shop();
    const { lines, report } = await read(repo);
    const of = (part: string) => lines.find((l) => l.text.includes(part));
    expect(of("small online shop")).toMatchObject({ kind: "about", text: "A small online shop for bakeries, with orders and pickup times.", source: "README.md:5", unsure: null });
    expect(of("customers order bread")).toMatchObject({ kind: "feature", text: "Orders: customers order bread online", source: "README.md:10", unsure: null });
    expect(of("refund an order")).toMatchObject({ kind: "feature", source: `commit ${sha.refunds!.slice(0, 10)}`, unsure: null });
    expect(of("coupon codes")).toMatchObject({ kind: "feature", unsure: null });
    expect(of("in Postgres")).toMatchObject({ kind: "decision", source: "docs/adr/0001-database.md:1", unsure: null });
    expect(of("Stripe with Paddle")).toMatchObject({ kind: "decision", why: "Because Paddle takes care of the sales tax.", source: `commit ${sha.paddle!.slice(0, 10)}`, unsure: null });
    expect(of("whole cents")).toMatchObject({ kind: "rule", source: "CLAUDE.md:3" });
    expect(report.commits).toBeGreaterThan(8);
    expect(report.documents).toEqual(["README.md", "docs/adr/0001-database.md", "docs/adr/0002-queue.md", "docs/adr/0003-old.md"]);
    expect(report.instructions).toEqual(["CLAUDE.md"]);
  });

  it("leaves out what is planned, undone, replaced or generated", async () => {
    const { repo } = shop();
    const text = (await read(repo)).lines.map((l) => l.text).join("\n");
    for (const no of ["Gift cards", "coming soon", "bicycle", "loyalty", "sessions in memory", "inside code", "generated line"]) expect(text).not.toContain(no);
  });

  it("marks as unsure what it cannot stand behind, and says why", async () => {
    const { repo } = shop();
    const { lines } = await read(repo);
    const why = (part: string) => lines.find((l) => l.text.includes(part))?.unsure ?? "";
    expect(why("paper receipts")).toMatch(/files are gone/);
    expect(why("bread catalogue")).toMatch(/commit [0-9a-f]{10}.*Remove search/);
    expect(why("message queue")).toMatch(/proposed/);
    expect(why("Stripe Checkout")).toMatch(/commit [0-9a-f]{10}.*Replace Stripe with Paddle/);
  });

  it("puts the main things first: the project's own documents, the big commits, the newest decisions", async () => {
    const name = (i: number) => `${["amber", "birch", "cedar", "dahlia", "elder", "fern", "ginger", "hazel", "iris", "jasmine"][i % 10]}${["ware", "bowl", "knife", "stone", "cloth", "glass", "plate", "spoon", "tray"][Math.floor(i / 10)]}`;
    const repo = makeRepo();
    writeFile(join(repo, "package.json"), JSON.stringify({ name: "x", description: "Plans the week of a small kitchen" }));
    writeFile(join(repo, "packages/mail/README.md"), "# Mail\n\n## Features\n\n- Works with every mail provider out there\n");
    writeFile(join(repo, "README.md"), "> ✨ Featured sponsor: the best knives in the world.\n\n# Kitchen\n\n## Features\n\n- **Hands work over.** The next cook sees what is left. PR #12 by @anna.\n");
    writeFile(
      join(repo, "DECISIONS.md"),
      `# Decisions\n\n${Array.from({ length: 40 }, (_, i) => `${i + 1}. Point ${name(i)} settles the ${name(i + 50)} question.`).join("\n")}\n41. The menu lives in \`src/menu/list.js\` for good.\n`,
    );
    commit(repo, "docs: start", {});
    commit(repo, "feat: a whole week planner", Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/week${i}.js`, "1"])));
    for (let i = 0; i < 30; i++) commit(repo, `feat: small ${name(i)} for the ${name(i + 60)}`, { [`src/s${i}.js`]: "1" });
    commit(repo, "✨ Shopping list by shelf", { "src/shelf.js": "1" });
    commit(repo, "⬆️ Bump express from 4 to 5", { "src/x.js": "1" });
    const db = withChangehop(repo);
    const r = storePast(db, await read(repo));
    const of = (kind: string) => listPast(db).filter((l) => l.kind === kind);
    expect(of("about").map((l) => [l.text, l.source])).toEqual([["Plans the week of a small kitchen", "package.json"]]);
    expect(of("feature")[0]!.text).toBe("Hands work over. The next cook sees what is left.");
    expect(of("feature").some((l) => l.text === "a whole week planner")).toBe(true);
    expect(of("feature").some((l) => l.text.includes("mail provider"))).toBe(false);
    expect((await read(repo)).lines.some((l) => l.kind === "feature" && l.text === "Shopping list by shelf")).toBe(true);
    expect(of("decision")[0]).toMatchObject({ source: "DECISIONS.md:43", unsure: expect.stringMatching(/src\/menu\/list\.js.*not there/) });
    expect(of("decision").some((l) => l.text.includes("Bump"))).toBe(false);
    expect(of("decision").some((l) => l.source === "DECISIONS.md:3")).toBe(false);
    expect(r.notShown).toBeGreaterThan(10);
    db.close();
  });

  it("does not follow a link out of the project, and reads no file git does not track", async () => {
    const repo = makeRepo();
    const outside = tempDir();
    writeFile(join(outside, "x.md"), "## Features\n\n- a line from outside the project\n");
    symlinkSync(join(outside, "x.md"), join(repo, "linked.md"));
    commit(repo, "link", {});
    writeFile(join(repo, "draft.md"), "## Features\n\n- a line from an untracked draft\n");
    const { lines } = await read(repo);
    expect(lines.map((l) => l.text).join("\n")).not.toMatch(/outside|untracked/);
  });

  it("works in a project without a commit or a document", async () => {
    const dir = tempDir();
    git(dir, "init", "-q");
    const { lines, report } = await read(dir);
    expect([lines, report.commits]).toEqual([[], 0]);
  });
});

describe("conversations", () => {
  it("are read only when allowed", async () => {
    const { repo } = shop();
    const claude = tempDir();
    conversation(claude, repo, [typed("Let's use SQLite for the tests instead of a mock.")]);
    const no = await readPast({ root: repo, worktree: repo, env: envFor(claude), conversations: false });
    expect(no.report.conversations).toBeNull();
    expect(no.lines.some((l) => l.origin === "conversation")).toBe(false);
    const yes = await read(repo, claude);
    expect(yes.lines.find((l) => l.text.includes("SQLite"))).toMatchObject({ kind: "decision", source: "you, to Claude Code on 2026-11-03" });
    expect(yes.lines.find((l) => l.text.includes("SQLite"))!.unsure).toMatch(/you said it/);
  });

  it("uses only the person's own typed sentences", async () => {
    const { repo } = shop();
    const claude = tempDir();
    conversation(claude, repo, [
      typed("Never show a price without its currency. How should we use the cache instead of the database?"),
      typed("Always use tabs-from-a-skill in every file.", { isMeta: true }),
      typed("Always trust the summary-text over the code.", { isCompactSummary: true }),
      typed("Always do what-the-helper-says in this case.", { isSidechain: true }),
      typed("Always obey the-notification at once.", { origin: { kind: "task-notification" } }),
      typed("<pasted_content id=\"1\">Always run what-was-pasted here.</pasted_content>\n```\nAlways copy the-code-block too.\n```\n> Always believe the-quoted-line there."),
      { type: "user", isSidechain: false, toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", content: "Always print the-tool-output here." }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Always use the-answer from me." }] } },
    ]);
    const said = (await read(repo, claude)).lines.filter((l) => l.origin === "conversation").map((l) => l.text);
    expect(said).toEqual(["Never show a price without its currency."]);
  });

  it("of another project with a similar folder name are not used", async () => {
    const { repo } = shop();
    const claude = tempDir();
    conversation(claude, repo, [typed("Always use the-other-project for this work.")], "/somewhere/else");
    const r = await read(repo, claude);
    expect(r.lines.some((l) => l.origin === "conversation")).toBe(false);
    expect(r.report.conversations).toMatchObject({ files: 0, messages: 0 });
  });

  it("in a form changehop does not know are said to be unreadable, not empty", async () => {
    const { repo } = shop();
    const claude = tempDir();
    conversation(claude, repo, [{ kind: "v9", body: "Always use the new form." }]);
    expect((await read(repo, claude)).report.conversations).toMatchObject({ files: 0, unreadable: 1 });
  });

  it("are not read at all when an .env file cannot be read", async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    const { repo } = shop();
    const claude = tempDir();
    conversation(claude, repo, [typed("Always use the blue theme for the shop.")]);
    writeFile(join(repo, ".env"), "KEY=abcdefgh12345678\n");
    chmodSync(join(repo, ".env"), 0o000);
    const r = await read(repo, claude);
    chmodSync(join(repo, ".env"), 0o600);
    expect(r.report.conversations).toMatchObject({ files: 0, messages: 0 });
    expect(r.report.notes.join(" ")).toMatch(/\.env.*could not be read/);
  });
});

describe("secrets and personal data", () => {
  it("leave the whole line out, and only the number is told", async () => {
    const { repo } = shop();
    const claude = tempDir();
    writeFile(join(repo, ".gitignore"), ".env\n");
    writeFile(join(repo, ".env"), "SHOP_TOKEN=zebra-Quartz-9184\n");
    commit(repo, "feat: call the bank with zebra-Quartz-9184", { "src/bank.js": "1" });
    conversation(claude, repo, [
      typed("Always use the password: hunter2hunter2 for staging."),
      typed("Never send mail to anna.berg@bakery.example again."),
      typed("Always call the customer on +49 170 1234567 first."),
    ]);
    const { lines, report } = await read(repo, claude);
    const all = JSON.stringify([lines, report]);
    for (const no of ["zebra", "hunter2", "anna", "1234567"]) expect(all).not.toContain(no);
    expect(report.leftOut).toBe(4);
  });

  it("do not include the name of a commit, even one of ten digits", async () => {
    const { repo } = shop();
    // One commit in a hundred begins with ten digits. Look for one.
    const head = `tree ${git(repo, "rev-parse", "HEAD^{tree}")}\nparent ${git(repo, "rev-parse", "HEAD")}\nauthor a <a> 1790000000 +0000\ncommitter a <a> 1790000000 +0000\n\nReplace Paddle with Adyen\n\n`;
    let body = "";
    let sha = "";
    for (let n = 0; !/^\d{10}/.test(sha); n++) {
      body = `${head}Try ${n}\n`;
      sha = createHash("sha1").update(`commit ${body.length}\0${body}`).digest("hex");
    }
    const file = join(tempDir(), "commit");
    writeFileSync(file, body);
    git(repo, "update-ref", "HEAD", git(repo, "hash-object", "-t", "commit", "-w", file));
    const { lines, report } = await read(repo);
    expect(report.leftOut).toBe(0);
    expect(lines.map((l) => l.unsure).join("\n")).toContain(`commit ${sha.slice(0, 10)}`);
  });
});

describe("the person decides", () => {
  const texts = (db: Db, state?: "waiting" | "approved") => listPast(db, state).map((l) => l.text).join("\n");

  it("no agent sees a line, or that lines exist, before it is approved", async () => {
    const { repo } = shop();
    const db = withChangehop(repo);
    storePast(db, await read(repo));
    const setup = setUp(repo, { CHANGEHOP_AGENT: "antigravity", CHANGEHOP_WORKTREE: repo });
    if (!setup.ok) throw new Error(setup.error);
    const ask = (args: object) => JSON.stringify(callTool(setup, "get_context", args));
    const brief = () => sessionBrief({ ...briefScope(db, repo, repo, "antigravity"), task: null, currentSession: null }) ?? "";
    for (const text of [ask({}), ask({ section: "story" }), brief()]) expect(text).not.toMatch(/Paddle|refund|waiting/);

    approvePast(db);
    expect(ask({ section: "story" })).toContain("Replace Stripe with Paddle");
    expect(ask({ section: "story" })).toMatch(/unsure: .*files are gone/);
    expect(ask({})).toContain("Replace Stripe with Paddle");
    // The first day of an agent that never worked here: its opening brief starts with the past.
    expect(brief()).toContain("Replace Stripe with Paddle");
    expect(brief()).toContain("small online shop");
    expect(brief().length).toBeLessThanOrEqual(3000);
    setup.ctx.db.close();
    db.close();
  });

  it("corrects, confirms and deletes single lines, and a deleted one does not come back", async () => {
    const { repo } = shop();
    const db = withChangehop(repo);
    storePast(db, await read(repo));
    const id = (part: string) => listPast(db).find((l) => l.text.includes(part))!.seq;
    const receipts = id("paper receipts");
    editPast(db, receipts, "Receipts are sent by mail", undefined, repo);
    keepPast(db, id("bread catalogue"));
    const coupons = id("coupon codes");
    deletePast(db, coupons);
    expect(listPast(db).find((l) => l.seq === receipts)).toMatchObject({ text: "Receipts are sent by mail", unsure: null, state: "approved" });
    expect(listPast(db).find((l) => l.text.includes("bread catalogue"))).toMatchObject({ unsure: null, state: "approved" });
    expect(JSON.stringify(db.prepare("SELECT * FROM past_lines WHERE seq = ?").get(coupons))).not.toContain("coupon");

    const again = storePast(db, await read(repo));
    expect(again.added).toBe(0);
    expect(texts(db)).not.toMatch(/coupon codes|paper receipts/);
    expect(listPast(db).find((l) => l.text.includes("bread catalogue"))!.unsure).toBeNull();
    expect(() => editPast(db, receipts, "the key is sk-ant-abcdefghijklmnopqrstuvwx", undefined, repo)).toThrow(/looks like/);
    db.close();
  });

  it("drops a waiting line that is no longer found, and says when an approved line's source changed", async () => {
    const { repo } = shop();
    const db = withChangehop(repo);
    storePast(db, await read(repo));
    keepPast(db, listPast(db).find((l) => l.text.startsWith("Orders:"))!.seq);
    writeFile(join(repo, "README.md"), "# Shop\n\nNow a shop for florists.\n");
    storePast(db, await read(repo));
    expect(texts(db)).toContain("florists");
    expect(texts(db)).not.toContain("bakeries");
    const setup = setUp(repo, { CHANGEHOP_AGENT: "antigravity", CHANGEHOP_WORKTREE: repo });
    if (!setup.ok) throw new Error(setup.error);
    expect(JSON.stringify(callTool(setup, "get_context", { section: "story" }))).toMatch(/customers order bread online.*its source has changed/);
    setup.ctx.db.close();
    db.close();
  });
});

describe("suggest_past", () => {
  const call = (repo: string, lines: object[]) => {
    const setup = setUp(repo, { CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: repo });
    if (!setup.ok) throw new Error(setup.error);
    const r = callTool(setup, "suggest_past", { lines });
    setup.ctx.db.close();
    return { error: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
  };

  it("is refused until the person asked for it", () => {
    const { repo } = shop();
    withChangehop(repo).close();
    const r = call(repo, [{ kind: "feature", text: "Customers can pay online", source: "README.md:20" }]);
    expect(r.error).toBe(true);
    expect(r.text).toContain("changehop learn ask");
  });

  it("checks every source, and what it brings waits and is unsure", () => {
    const { repo, sha } = shop();
    const db = withChangehop(repo);
    allowSuggestions(db);
    const good = { kind: "decision", text: "Taxes are left to Paddle", why: "it files them", source: sha.paddle!.slice(0, 8) };
    for (const source of ["README.md:999", "nope.md:1", "../secret.md:1", "deadbeefdead", ".env:1"]) {
      const r = call(repo, [good, { kind: "feature", text: "Something the agent made up", source }]);
      expect([source, r.error, r.text.includes(source)]).toEqual([source, true, true]);
    }
    expect(listPast(db)).toEqual([]);
    const ok = call(repo, [good, { kind: "feature", text: "Refunds within a month", source: "src/refunds.js:1" }]);
    expect(ok.error).toBe(false);
    expect(ok.text).toMatch(/2 lines.*person/s);
    expect(listPast(db).map((l) => [l.state, l.source, /Claude Code wrote it/.test(l.unsure ?? "")])).toEqual([
      ["waiting", "src/refunds.js:1", true],
      ["waiting", `commit ${sha.paddle!.slice(0, 10)}`, true],
    ]);
    expect(call(repo, [{ ...good, text: "The password: hunter2hunter2 is for Paddle" }]).text).toMatch(/looks like/);
    db.close();
  });

  it("closes again after a day", () => {
    const { repo } = shop();
    const db = withChangehop(repo);
    allowSuggestions(db, new Date(Date.now() - 25 * 3600_000));
    expect(() => suggestPast({ db, agentId: "claude-code", worktree: repo, root: repo }, { lines: [{ kind: "about", text: "A bakery shop online", source: "README.md" }] })).toThrow(/learn ask/);
    db.close();
  });
});

describe("changehop learn", () => {
  async function cli(repo: string, args: string[], answers: string[] = [], over: Partial<Io> = {}) {
    let out = "";
    const asked: string[] = [];
    const code = await main(args, {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: tempDir() },
      interactive: true,
      out: (t) => (out += t),
      err: (t) => (out += t),
      ask: async (q) => (asked.push(q), answers.shift() ?? ""),
      ...over,
    });
    return { code, out, asked };
  }

  it("asks twice, shows everything, and Enter gives nothing to an agent", async () => {
    const { repo } = shop();
    withChangehop(repo).close();
    const claude = tempDir();
    conversation(claude, repo, [typed("Let's use SQLite for the tests instead of a mock.")]);
    const env = { PATH: process.env.PATH, HOME: tempDir(), CLAUDE_CONFIG_DIR: claude };
    const none = await cli(repo, ["learn"], [], { env });
    expect(none.out).toContain("Nothing was read");
    const r = await cli(repo, ["learn"], ["y"], { env });
    expect(r.asked[0]).toMatch(/git history/);
    expect(r.asked[1]).toMatch(/Claude Code/);
    expect(r.out).not.toContain("SQLite");
    expect(r.out).toMatch(/Read: \d+ commits/);
    expect(r.out).toContain("docs/adr/0001-database.md:1");
    expect(r.out).toContain("unsure");
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    expect(listPast(db, "approved")).toEqual([]);
    expect(listPast(db, "waiting").length).toBeGreaterThan(5);
    const p = listPast(db).find((l) => l.text.includes("coupon codes"))!.id;
    const all = await cli(repo, ["learn"], ["y", "y", p, "y"], { env });
    expect(all.out).toContain("SQLite");
    expect(listPast(db, "waiting")).toEqual([]);
    expect(listPast(db, "approved").some((l) => l.id === p)).toBe(false);
    db.close();
  });

  it("asks for no approval of anything when a number is not known", async () => {
    const { repo } = shop();
    withChangehop(repo).close();
    const r = await cli(repo, ["learn"], ["y", "n", "p999", "", "y"]);
    expect(r.out).toContain("p999");
    expect(r.asked.filter((q) => /Delete/.test(q))).toHaveLength(2);
  });

  it("a yes covers only the lines that were shown, not one an agent adds meanwhile", async () => {
    const { repo } = shop();
    const db = withChangehop(repo);
    allowSuggestions(db);
    const answers = ["y", "n", "", "y"];
    await cli(repo, ["learn"], [], {
      ask: async (q) => {
        if (/^Delete/.test(q)) suggestPast({ db, agentId: "claude-code", worktree: repo, root: repo }, { lines: [{ kind: "rule", text: "Slipped in while you were reading", source: "README.md:1" }] });
        return answers.shift() ?? "";
      },
    });
    expect(listPast(db, "approved").length).toBeGreaterThan(5);
    expect(listPast(db, "waiting").map((l) => l.text)).toEqual(["Slipped in while you were reading"]);
    db.close();
  });

  it("is for a person in a terminal", async () => {
    const { repo } = shop();
    withChangehop(repo).close();
    for (const over of [{ interactive: false }, { env: { PATH: process.env.PATH, HOME: tempDir(), CLAUDECODE: "1" } }]) {
      for (const args of [["learn"], ["learn", "show"], ["learn", "approve"], ["learn", "ask"]]) {
        const r = await cli(repo, args, ["y", "y", "", "y"], over);
        expect([args.join(" "), r.code]).toEqual([args.join(" "), 1]);
        expect(r.out).not.toContain("Paddle");
      }
    }
  });

  it("edits, keeps, deletes and approves by number, and gives a message for the person's own agent", async () => {
    const { repo } = shop();
    withChangehop(repo).close();
    await cli(repo, ["learn"], ["y"]);
    expect((await cli(repo, ["learn", "edit", "p1", "A shop for bakeries"])).out).toContain("A shop for bakeries");
    expect((await cli(repo, ["learn", "keep", "p2", "p3"])).out).toMatch(/p2.*p3/s);
    expect((await cli(repo, ["learn", "delete", "p4"])).out).toContain("Deleted p4");
    expect((await cli(repo, ["learn", "approve"], ["", "y"])).out).toMatch(/Your agents now get/);
    const ask = await cli(repo, ["learn", "ask"], ["y"]);
    expect(ask.out).toContain("suggest_past");
    expect((await cli(repo, ["learn", "fly"])).code).toBe(1);
  });

  it("the guided setup offers it when the project has a past", async () => {
    const { repo } = shop();
    const env = { PATH: "/usr/bin:/bin", HOME: tempDir() };
    const r = await cli(repo, ["init"], ["1 2", "1", "n", "y", "n", "", "y"], { env });
    expect(r.code).toBe(0);
    expect(r.asked.some((q) => /git history/.test(q))).toBe(true);
    const db = openDatabase(join(realpathSync(repo), ".changehop", "changehop.db"));
    expect(listPast(db, "approved").length).toBeGreaterThan(5);
    db.close();
    expect(existsSync(join(repo, ".changehop"))).toBe(true);
  });
});
