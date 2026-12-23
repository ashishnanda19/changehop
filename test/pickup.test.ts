// Phase 1, item 6: approved changes an agent has not picked up, and for how long.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { markSeen } from "../src/core/agents.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { ackUpdate, notPickedUp } from "../src/core/updates.js";
import { makeRepo } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const c = publishChange(
    { db, agentId: "claude-code", worktree: repo, root: repo },
    { summary: "fullName.", reason: "Profile.", files: ["README.md"], endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ fullName: string }", breaking: true }] },
  ).change;
  approveChange(db, c.seq);
  db.prepare("UPDATE changes SET approved_at = ? WHERE seq = ?").run(new Date(Date.now() - 3 * 3600_000).toISOString(), c.seq);
  return { repo, db, c };
}

describe("approved changes an agent has not picked up", () => {
  it("lists each receiving agent with what it still has to apply and when it was approved", () => {
    const { db, c } = setup();
    markSeen(db, "cursor");
    const waiting = notPickedUp(db);
    expect(waiting.map((w) => [w.agentId, w.items.map((i) => i.id), w.lastSeenAt === null])).toEqual([
      ["cursor", [c.id], false],
      ["antigravity", [c.id], true],
    ]);
    expect(Date.now() - Date.parse(waiting[0]!.items[0]!.approvedAt)).toBeGreaterThan(3 * 3600_000 - 5000);
    expect(waiting[0]!.items[0]!.breaking).toBe(true);
  });

  it("drops an agent once it has acknowledged the update", () => {
    const { db, c } = setup();
    ackUpdate(db, "cursor", c.id);
    expect(notPickedUp(db).map((w) => w.agentId)).toEqual(["antigravity"]);
  });

  it("shows in changehop pending and changehop log, with how long it has waited", async () => {
    const { repo, db, c } = setup();
    markSeen(db, "cursor");
    for (const cmd of ["pending", "log"]) {
      let out = "";
      const io: Io = { cwd: repo, env: {}, interactive: false, color: false, out: (t) => (out += t), err: (t) => (out += t) };
      await main([cmd], io);
      expect(out).toContain("Approved but not picked up yet:");
      expect(out).toContain(`Grok Build has not picked up ${c.id} (breaking, approved 3 hours ago). It last connected just now.`);
      expect(out).toContain(`Antigravity has not picked up ${c.id} (breaking, approved 3 hours ago). It has never connected to changehop.`);
    }
  });
});
