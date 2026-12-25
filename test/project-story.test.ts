// Phase 18: one story per project, and its short form at the start of every session.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { briefScope } from "../src/core/briefscope.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { getContext } from "../src/core/context.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { addDecision } from "../src/core/decisions.js";
import { init } from "../src/core/init.js";
import { readPast } from "../src/core/learn.js";
import { BRIEF_MAX, saveProgress, sessionBrief, setSolo } from "../src/core/memory.js";
import { approvePast, storePast } from "../src/core/past.js";
import { addToStory, deleteFromStory, editStory, keepInStory, pinStory, projectStory, searchStory, unpinStory } from "../src/core/projectstory.js";
import { ackUpdate } from "../src/core/updates.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

/** A shop whose documents and history say what it is, with changehop in it. */
async function shop(): Promise<{ repo: string; db: Db }> {
  const repo = makeRepo();
  writeFile(join(repo, "README.md"), "# Shop\n\nA small online shop for bakeries.\n\n## Features\n\n- Customers order bread online\n\n## Decisions\n\n- Orders are kept in Postgres because we need transactions\n");
  writeFile(join(repo, "backend/pay.js"), "pay();\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "docs: describe the shop");
  writeFile(join(repo, "src/print.js"), "print();\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "feat: print paper receipts");
  const db = openDatabase(init({ cwd: repo, env: {} }).dbPath);
  storePast(db, await readPast({ root: repo, worktree: repo, env: { HOME: tempDir() }, conversations: false }));
  approvePast(db);
  return { repo, db };
}

const as = (db: Db, repo: string, agentId: string) => ({ db, root: repo, worktree: repo, agentId });
const brief = (db: Db, repo: string, agentId: string, task: string | null = null) => sessionBrief({ ...briefScope(db, repo, repo, agentId), task, currentSession: "new" }) ?? "";
const story = (db: Db, repo: string, agents?: string[]) => projectStory({ db, worktree: repo, agents });
const find = (db: Db, repo: string, words: string) => {
  const l = story(db, repo).find((x) => x.text.includes(words));
  if (!l) throw new Error(`No line with "${words}" in the story`);
  return l;
};
const publish = (db: Db, repo: string, agentId: string, more: object = {}) =>
  publishChange({ db, agentId, worktree: repo, root: repo }, {
    summary: "Orders can be paid by card",
    reason: "The shop took cash only.",
    files: ["backend/pay.js"],
    endpoints: [{ method: "POST", path: "/api/pay", request_shape: "{ orderId: number }", response_shape: "{ ok: boolean }", breaking: false }],
    ...more,
  }).change;

describe("the story", () => {
  it("has every part, each line with its number and where it comes from", async () => {
    const { repo, db } = await shop();
    const c = publish(db, repo, "claude-code", { decisions: [{ decision: "Card data never touches our server", why: "less to protect" }] });
    approveChange(db, c.seq);
    addDecision(db, { decision: "Money is whole cents", why: "no rounding" }, repo);
    saveProgress(as(db, repo, "claude-code"), { goal: "Refunds", done: ["Added the refund button"], finished: true });
    saveProgress(as(db, repo, "claude-code"), { goal: "Gift cards", next: ["Print the code"], questions: ["Do they expire?"], failed: [{ tried: "Sending codes by SMS", why: "too expensive" }] });

    const lines = story(db, repo);
    const at = (words: string) => lines.find((l) => l.text.includes(words));
    expect(at("online shop for bakeries")).toMatchObject({ part: "about", id: expect.stringMatching(/^p\d+$/), source: "README.md:3" });
    expect(at("order bread online")).toMatchObject({ part: "built", source: expect.stringMatching(/^README\.md:\d+$/) });
    expect(at("print paper receipts") ?? at("Print paper receipts")).toMatchObject({ part: "built", source: expect.stringMatching(/^commit /) });
    expect(at("paid by card")).toMatchObject({ part: "built", id: "c1", source: expect.stringMatching(/^change c1 by Claude Code, approved on \d{4}-/) });
    expect(at("Refunds")).toMatchObject({ part: "built", source: expect.stringMatching(/^Claude Code said that it finished this, on /) });
    expect(at("refund button")).toMatchObject({ part: "built", source: expect.stringMatching(/^Claude Code's note, on /) });
    expect(at("whole cents")).toMatchObject({ part: "decision", why: "no rounding", source: expect.stringMatching(/^you, on /) });
    expect(at("Card data")).toMatchObject({ part: "decision", id: expect.stringMatching(/^d\d+$/), source: "change c1 by Claude Code" });
    expect(at("Postgres")).toMatchObject({ part: "decision", source: expect.stringMatching(/^README\.md:/) });
    expect(at("SMS")).toMatchObject({ part: "failed", why: "too expensive" });
    for (const words of ["Gift cards", "Print the code", "Do they expire?"]) expect(at(words)).toMatchObject({ part: "left" });
    db.close();
  });

  it("leaves out what waits, what was replaced, and what another agent noted without solo mode", async () => {
    const { repo, db } = await shop();
    publish(db, repo, "claude-code");
    saveProgress(as(db, repo, "claude-code"), { decisions: [{ decision: "Use zebra stripes" }] });
    const ask = () => getContext(as(db, repo, "antigravity"), { section: "story" });
    expect(ask()).toContain("online shop for bakeries");
    expect(ask()).not.toMatch(/paid by card|zebra/);
    expect(getContext(as(db, repo, "claude-code"), { section: "story" })).toContain("zebra");
    approveChange(db, 1);
    setSolo(db, true);
    expect(ask()).toMatch(/paid by card[\s\S]*zebra/);
    const newer = publish(db, repo, "claude-code", { summary: "Orders can be paid by card or bank transfer", endpoints: [{ method: "POST", path: "/api/pay", request_shape: "{ orderId: number; by: string }", response_shape: "{ ok: boolean }", breaking: true }] });
    approveChange(db, newer.seq);
    expect(story(db, repo).filter((l) => l.text.includes("paid by card")).map((l) => l.id)).toEqual([newer.id]);
    db.close();
  });

  it("shows the same thing once, from the person first", async () => {
    const { repo, db } = await shop();
    saveProgress(as(db, repo, "claude-code"), { decisions: [{ decision: "Money is whole cents." }] });
    addDecision(db, { decision: "money is whole cents" }, repo);
    const cents = story(db, repo).filter((l) => /whole cents/i.test(l.text));
    expect(cents.map((l) => l.id)).toEqual(["d1"]);
    db.close();
  });

  it("marks a line when its code is different now, whatever kind it is", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Payments go through one file", files: ["backend/pay.js"] }, repo);
    approveChange(db, publish(db, repo, "claude-code").seq);
    saveProgress(as(db, repo, "claude-code"), { done: ["Wrote the payment call"], decisions: [{ decision: "Retry a payment twice" }], files: ["backend/pay.js"] });
    const marks = () => Object.fromEntries(["one file", "paid by card", "payment call", "Retry"].map((w) => [w, find(db, repo, w).mark]));
    expect(Object.values(marks())).toEqual([null, null, null, null]);
    writeFile(join(repo, "backend/pay.js"), "payDifferently();\n");
    expect(marks()).toEqual({
      "one file": "may be outdated: backend/pay.js is different now",
      "paid by card": "backend/pay.js is different now",
      "payment call": "backend/pay.js is different now",
      Retry: expect.stringMatching(/^may be outdated: backend\/pay\.js/),
    });
    rmSync(join(repo, "backend/pay.js"));
    expect(find(db, repo, "paid by card").mark).toBe("backend/pay.js is gone");
    // The person says that it still holds.
    keepInStory(db, find(db, repo, "one file").id, repo);
    expect(find(db, repo, "one file").mark).toBeNull();
    // A feature from a commit whose files are all gone, although learn saw them.
    expect(find(db, repo, "rint paper receipts").mark).toBeNull();
    rmSync(join(repo, "src/print.js"));
    expect(find(db, repo, "rint paper receipts").mark).toBe("its files are gone");
    db.close();
  });

  it("says nothing about the files of a decision from before changehop kept their fingerprints", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Payments go through one file", files: ["backend/pay.js"] }, repo);
    db.exec("UPDATE decisions SET hashes = NULL");
    writeFile(join(repo, "backend/pay.js"), "x");
    expect(find(db, repo, "one file").mark).toBeNull();
    db.close();
  });
});

describe("the short form, at the start of a session", () => {
  it("has the main decisions although no word matches the task: the done-when", async () => {
    const { repo, db } = await shop();
    saveProgress(as(db, repo, "claude-code"), { decisions: [{ decision: "Use Stripe for money", why: "it handles the tax" }] });
    addDecision(db, { decision: "Two bakers share one account", why: "they asked for it" }, repo);
    setSolo(db, true);
    const text = brief(db, repo, "antigravity", "Make the header blue");
    expect(text).toContain("This project: A small online shop for bakeries.");
    expect(text).toMatch(/Use Stripe for money\. Why: it handles the tax/);
    expect(text).toMatch(/Two bakers share one account\. Why: they asked for it/);
    expect(text).toMatch(/kept in Postgres/);
    expect(text).toContain("order bread online");
    // Nothing is left out here, so nothing is said to be.
    expect(text).not.toContain('section "story"');
    db.close();
  });

  it("keeps the first decisions of a project, however many came later", async () => {
    const { repo, db } = await shop();
    const ctx = as(db, repo, "claude-code");
    saveProgress(ctx, { decisions: [{ decision: "Use Stripe for money", why: "it handles the tax" }] });
    for (let i = 0; i < 60; i++) saveProgress(ctx, { decisions: [{ decision: `Small rule ${i}`, why: "a reason" }] });
    const text = brief(db, repo, "claude-code", "Make the header blue");
    expect(text).toContain("Use Stripe for money");
    expect(text).toContain("Small rule 59");
    db.close();
  });

  it("puts what matches the task first", async () => {
    const { repo, db } = await shop();
    saveProgress(as(db, repo, "claude-code"), { decisions: [{ decision: "Refunds are paid back to the same card" }] });
    addDecision(db, { decision: "Money is whole cents" }, repo);
    const text = brief(db, repo, "claude-code", "Fix the refunds page");
    expect(text.indexOf("Refunds are paid")).toBeGreaterThan(0);
    expect(text.indexOf("Refunds are paid")).toBeLessThan(text.indexOf("Money is whole cents"));
    db.close();
  });

  it("stays under 3,000 characters and still has decisions and the project, however long the notes are", async () => {
    const { repo, db } = await shop();
    const ctx = as(db, repo, "claude-code");
    const long = "with a description that goes on for quite a while so that the brief has to cut something off, and then some more of it to be sure";
    saveProgress(ctx, { goal: `Rework the orders ${long}` });
    for (let i = 0; i < 12; i++) saveProgress(ctx, { done: [`Step ${i} ${long}`], next: Array.from({ length: 10 }, (_, j) => `Next ${j} ${long}`), questions: [`Question ${i} ${long}`], failed: [{ tried: `Attempt ${i} ${long}`, why: long }] });
    for (let i = 0; i < 20; i++) saveProgress(ctx, { decisions: [{ decision: `Order rule ${i} ${long}`, why: long }] });
    addDecision(db, { decision: "Money is whole cents", why: "no rounding" }, repo);
    const text = brief(db, repo, "claude-code", "orders");
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text).toContain("A small online shop for bakeries");
    expect(text.match(/^- Order rule/gm)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(text).toContain("Left to do:");
    expect(text).toContain("Tried and failed");
    db.close();
  });

  it("does not repeat a change the agent still has to apply", async () => {
    const { repo, db } = await shop();
    approveChange(db, publish(db, repo, "claude-code").seq);
    expect(brief(db, repo, "antigravity")).not.toContain("paid by card");
    ackUpdate(db, "antigravity", "c1");
    expect(brief(db, repo, "antigravity")).toContain("paid by card");
    expect(brief(db, repo, "claude-code")).toContain("paid by card");
    db.close();
  });

  it("does not say decisions twice in get_context", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Money is whole cents" }, repo);
    expect(getContext(as(db, repo, "claude-code"), {}).match(/whole cents/g)).toHaveLength(1);
    expect(getContext(as(db, repo, "claude-code"), {}).match(/kept in Postgres/g)).toHaveLength(1);
    db.close();
  });
});

describe("the person's story", () => {
  it("pins a line into every brief, at most eight", async () => {
    const { repo, db } = await shop();
    for (let i = 0; i < 30; i++) addDecision(db, { decision: `Choice number ${i}`, why: "a reason" }, repo);
    expect(brief(db, repo, "claude-code")).not.toMatch(/Choice number 15\./);
    expect(brief(db, repo, "claude-code")).toMatch(/section "story" \(\d+ more lines\)/);
    pinStory(db, find(db, repo, "Choice number 15").id, repo);
    expect(brief(db, repo, "claude-code")).toMatch(/Decisions to keep:\n- Choice number 15\./);
    for (let i = 1; i < 8; i++) pinStory(db, `d${i}`, repo);
    expect(() => pinStory(db, "d20", repo)).toThrow("8 lines are pinned already");
    unpinStory(db, "d16", repo);
    expect(brief(db, repo, "claude-code")).not.toMatch(/Choice number 15\./);
    db.close();
  });

  it("corrects, keeps and deletes any line by its number, but never what an approved change says", async () => {
    const { repo, db } = await shop();
    saveProgress(as(db, repo, "claude-code"), { decisions: [{ decision: "Use Strip" }] });
    addDecision(db, { decision: "Money is cents" }, repo);
    approveChange(db, publish(db, repo, "claude-code").seq);
    editStory(db, find(db, repo, "Use Strip").id, "Use Stripe", "taxes", repo);
    editStory(db, "d1", "Money is whole cents", undefined, repo);
    editStory(db, find(db, repo, "bakeries").id, "A shop for all bakers", undefined, repo);
    expect(find(db, repo, "Use Stripe").why).toBe("taxes");
    expect(find(db, repo, "for all bakers").unsure).toBeNull();
    expect(find(db, repo, "whole cents").id).toBe("d1");
    expect(() => editStory(db, "c1", "x", undefined, repo)).toThrow("c1 is a change you approved");
    deleteFromStory(db, "c1", repo);
    expect(story(db, repo).some((l) => l.id === "c1")).toBe(false);
    expect(getContext(as(db, repo, "antigravity"), { section: "story" })).not.toContain("paid by card");
    keepInStory(db, "c1", repo);
    expect(find(db, repo, "paid by card").id).toBe("c1");
    for (const words of ["Use Stripe", "whole cents", "all bakers"]) {
      deleteFromStory(db, find(db, repo, words).id, repo);
      expect(story(db, repo).some((l) => l.text.includes(words))).toBe(false);
    }
    expect(() => deleteFromStory(db, "m99", repo)).toThrow("There is no line m99 in the story");
    expect(() => deleteFromStory(db, "x1", repo)).toThrow("not the number of a line");
    db.close();
  });

  it("takes the person's own line, and refuses a secret in it", async () => {
    const { repo, db } = await shop();
    const l = addToStory(db, "about", "A shop where bakers sell bread", undefined, repo);
    expect(l).toMatchObject({ part: "about", unsure: null, source: expect.stringMatching(/^you, on /) });
    expect(brief(db, repo, "antigravity")).toContain("This project: A shop where bakers sell bread.");
    addToStory(db, "built", "A price list as PDF", undefined, repo);
    addToStory(db, "decision", "No cookies", "privacy", repo);
    expect(find(db, repo, "price list").part).toBe("built");
    expect(find(db, repo, "No cookies")).toMatchObject({ part: "decision", id: "d1", why: "privacy" });
    // A deleted line the person writes again is there again.
    deleteFromStory(db, l.id, repo);
    expect(addToStory(db, "about", "A shop where bakers sell bread", undefined, repo).text).toContain("bakers sell bread");
    expect(() => addToStory(db, "about", "password=hunter2hunter2", undefined, repo)).toThrow("looks like it contains");
    expect(() => addToStory(db, "failed", "x", undefined, repo)).toThrow("about, built or decision");
    db.close();
  });

  it("is searched by words in any part, best first", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Bread prices are whole cents" }, repo);
    const lines = story(db, repo);
    expect(searchStory(lines, "bread price").map((l) => l.text)).toEqual(["Bread prices are whole cents", expect.stringContaining("order bread online")]);
    expect(searchStory(lines, "d1").map((l) => l.id)).toEqual(["d1"]);
    expect(searchStory(lines, "zebra")).toEqual([]);
    expect(getContext(as(db, repo, "antigravity"), { section: "story", task: "bread prices" })).not.toContain("Postgres");
    db.close();
  });
});

describe("changehop story", () => {
  const run = async (repo: string, args: string[], more: Partial<Io> = {}) => {
    let out = "";
    const code = await main(["story", ...args], { cwd: repo, env: {}, interactive: true, ask: async () => "y", out: (t: string) => (out += t), err: (t: string) => (out += t), ...more } as Io);
    return { code, out };
  };

  it("shows, searches, corrects, pins, adds and deletes", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Money is cents", why: "no rounding" }, repo);
    const all = (await run(repo, [])).out;
    expect(all).toMatch(/What it is\n[\s\S]*What is built\n[\s\S]*Decisions\n/);
    expect(all).toMatch(/d1 +Money is cents\n +why: no rounding\n +from you, on /);
    expect((await run(repo, ["search", "money"])).out).toContain("d1");
    expect((await run(repo, ["search", "zebra"])).out).toContain('Nothing in the story matches "zebra"');
    expect((await run(repo, ["edit", "d1", "Money", "is", "whole", "cents"])).out).toContain("Money is whole cents");
    expect((await run(repo, ["pin", "d1"])).out).toContain("every new session starts with it");
    expect((await run(repo, [])).out).toMatch(/Money is whole cents[\s\S]*pinned/);
    expect((await run(repo, ["unpin", "d1"])).code).toBe(0);
    expect((await run(repo, ["keep", "d1"])).code).toBe(0);
    expect((await run(repo, ["add", "about", "A shop for bakers"])).out).toContain("A shop for bakers");
    expect((await run(repo, ["delete", "d1"], { ask: async () => "n" })).out).toContain("Nothing was deleted");
    expect((await run(repo, ["delete", "d1"])).out).toContain("Deleted d1");
    expect((await run(repo, ["nonsense"])).code).toBe(1);
    db.close();
  });

  it("tells an agent's shell only how many lines there are, and changes nothing for it", async () => {
    const { repo, db } = await shop();
    addDecision(db, { decision: "Money is whole cents" }, repo);
    const shell = { env: { CLAUDECODE: "1" } };
    const { out } = await run(repo, [], shell);
    expect(out).toMatch(/The story has \d+ lines/);
    expect(out).not.toContain("cents");
    for (const args of [["edit", "d1", "x"], ["keep", "d1"], ["pin", "d1"], ["unpin", "d1"], ["delete", "d1"], ["add", "about", "x"]]) expect((await run(repo, args, shell)).code).toBe(1);
    expect((await run(repo, ["search", "money"], shell)).out).not.toContain("cents");
    expect(find(db, repo, "whole cents").pinned).toBe(false);
    db.close();
  });
});
