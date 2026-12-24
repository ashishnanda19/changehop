// Phase 1, item 8: with an approval passphrase, editing the database does not count as approval.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approvalKey, keyFile, setPassphrase, untrustedApprovals } from "../src/core/approval.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { approvedShapes } from "../src/core/contract/check.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listUpdates } from "../src/core/updates.js";
import { makeRepo } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const PASS = "correct horse battery";

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  let n = 0;
  const publish = () =>
    publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: `Change ${++n}.`, reason: "Test.", files: ["README.md"], endpoints: [{ method: "GET", path: `/api/x${n}`, request_shape: "none", response_shape: "{ a: string }", breaking: false }] },
    ).change;
  return { repo, db, publish };
}

/** What an agent with shell access could do: mark a change approved in SQLite directly. */
function forgeApproval(db: Db, seq: number) {
  const at = new Date().toISOString();
  db.prepare("UPDATE changes SET status = 'approved', decided_at = ?, approved_at = ? WHERE seq = ?").run(at, at, seq);
}

async function run(repo: string, args: string[], extra: Partial<Io> = {}) {
  let out = "";
  const code = await main(args, { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra });
  return { code, out };
}

const answers = (...list: string[]) => {
  const queue = [...list];
  return async () => queue.shift() ?? "";
};

/** Where the database is, the way every supported Node can say it. */
const fileOf = (db: Db) => (db.prepare("PRAGMA database_list").get() as { file: string }).file;

describe("approval passphrase", () => {
  it("without one, a forged approval reaches other agents (the README says so)", () => {
    const { db, publish } = setup();
    forgeApproval(db, publish().seq);
    expect(listUpdates(db, "cursor")).toHaveLength(1);
  });

  it("with one, a forged approval reaches no agent and is reported", async () => {
    const { repo, db, publish } = setup();
    setPassphrase(db, PASS, null);
    const c = publish();
    forgeApproval(db, c.seq);
    expect(listUpdates(db, "cursor")).toEqual([]);
    expect(approvedShapes(db)).toEqual([]);
    expect(untrustedApprovals(db).map((u) => u.id)).toEqual([c.id]);
    expect((await run(repo, ["log"], { terminalInput: true })).out).toContain("[approval does not hold] Change 1.");
    for (const args of [["pending"], ["log"], ["show", c.id]]) {
      const shown = await run(repo, args, { terminalInput: true });
      expect(shown.out).toContain(`${c.id} is marked approved, but the approval is not signed with your passphrase, so no agent gets it.`);
    }
  });

  it("signs approvals made with the passphrase, and refuses a wrong one", async () => {
    const { repo, db, publish } = setup();
    setPassphrase(db, PASS, null);
    const c = publish();
    const wrong = await run(repo, ["approve", c.id], { ask: answers("y"), askSecret: answers("wrong guess") });
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("That passphrase is not the approval passphrase. Nothing was approved.");
    expect(listUpdates(db, "cursor")).toEqual([]);
    const right = await run(repo, ["approve", c.id], { ask: answers("y"), askSecret: answers(PASS) });
    expect(right.out).toContain(`Approved ${c.id}`);
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual([c.id]);
    expect(untrustedApprovals(db)).toEqual([]);
  });

  it("stops delivering a change edited after it was approved", () => {
    const { db, publish } = setup();
    const key = setPassphrase(db, PASS, null).key;
    const c = publish();
    approveChange(db, c.seq, key);
    expect(listUpdates(db, "cursor")).toHaveLength(1);
    db.prepare("UPDATE change_endpoints SET response_shape = '{ b: string }' WHERE change_seq = ?").run(c.seq);
    expect(listUpdates(db, "cursor")).toEqual([]);
    expect(untrustedApprovals(db).map((u) => u.reason)).toEqual(["its content changed after it was approved"]);
  });

  it("signs the changes already approved when it is first set, so they keep reaching agents", () => {
    const { db, publish } = setup();
    approveChange(db, publish().seq);
    const result = setPassphrase(db, PASS, null);
    expect(result.signed).toBe(1);
    expect(listUpdates(db, "cursor")).toHaveLength(1);
  });

  it("is set, changed and turned off only by a person who knows it", async () => {
    const { repo, db } = setup();
    expect((await run(repo, ["passphrase", "set"], { interactive: false })).out).toMatch(/needs an interactive terminal/);
    expect((await run(repo, ["passphrase", "set"], { env: { CLAUDECODE: "1" } })).out).toMatch(/coding agent's shell/);
    expect((await run(repo, ["passphrase", "set"], { askSecret: answers("short", "short") })).out).toContain("at least 12 characters");
    expect((await run(repo, ["passphrase", "set"], { askSecret: answers(PASS, "something else") })).out).toContain("The two passphrases are different");
    const set = await run(repo, ["passphrase", "set"], { askSecret: answers(PASS, PASS), ask: answers("y") });
    expect(set.out).toContain("Approval passphrase set.");
    expect(approvalKey(db)).not.toBeNull();
    expect((await run(repo, ["passphrase"], { interactive: false })).out).toContain("An approval passphrase is set");
    expect((await run(repo, ["passphrase", "off"], { askSecret: answers("nope") })).out).toContain("That passphrase is not the approval passphrase.");
    const off = await run(repo, ["passphrase", "off"], { askSecret: answers(PASS), ask: answers("y") });
    expect(off.out).toContain("Approval passphrase turned off.");
    expect(approvalKey(db)).toBeNull();
  });

  it("stays on when its row is deleted from the database, because a copy is kept outside the project", () => {
    const { db, publish } = setup();
    setPassphrase(db, PASS, null);
    expect(readFileSync(keyFile(), "utf8")).toContain(fileOf(db));
    db.prepare("DELETE FROM approval_key").run();
    const c = publish();
    forgeApproval(db, c.seq);
    expect(approvalKey(db)).not.toBeNull();
    expect(listUpdates(db, "cursor")).toEqual([]);
  });

  it("says so, instead of turning off, when the copy outside the project is damaged", () => {
    const { db } = setup();
    setPassphrase(db, PASS, null);
    const saved = readFileSync(keyFile(), "utf8");
    try {
      writeFileSync(keyFile(), "{ not json");
      expect(() => listUpdates(db, "cursor")).toThrow(/could not read its approval keys/);
    } finally {
      writeFileSync(keyFile(), saved);
    }
  });

  it("lets the person confirm a change marked approved without the passphrase", async () => {
    const { repo, db, publish } = setup();
    setPassphrase(db, PASS, null);
    const c = publish();
    forgeApproval(db, c.seq);
    const no = await run(repo, ["approve", c.id], { ask: answers("n"), askSecret: answers(PASS) });
    expect(no.out).toContain(`Not approved. No agent gets ${c.id}.`);
    expect(listUpdates(db, "cursor")).toEqual([]);
    const yes = await run(repo, ["approve", c.id], { ask: answers("y"), askSecret: answers(PASS) });
    expect(yes.out).toContain(`Approved ${c.id}.`);
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual([c.id]);
  });

  it("sends approvals that did not hold back to pending when it is turned off", async () => {
    const { repo, db, publish } = setup();
    setPassphrase(db, PASS, null);
    const c = publish();
    forgeApproval(db, c.seq);
    const off = await run(repo, ["passphrase", "off"], { askSecret: answers(PASS), ask: answers("y") });
    expect(off.out).toContain(`${c.id} is pending again`);
    expect(listUpdates(db, "cursor")).toEqual([]);
    expect(readFileSync(keyFile(), "utf8")).not.toContain(fileOf(db));
  });

  it("never stores the passphrase itself", () => {
    const { db } = setup();
    setPassphrase(db, PASS, null);
    const dump = JSON.stringify(db.prepare("SELECT * FROM approval_key").all()) + readFileSync(keyFile(), "utf8");
    expect(dump).not.toContain(PASS);
  });
});
