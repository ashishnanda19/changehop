// Step 4: less noise. Merge repeated changes, drop reverted ones, never cut a
// breaking change, and deliver only the final shape.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { registerAgent } from "../src/core/agents.js";
import { approveChange, loadChange, publishChange, rejectChange } from "../src/core/changes.js";
import { MIGRATIONS, openDatabase, type Db } from "../src/core/db.js";
import { ackUpdate, getDetails, getUpdates, listUpdates, sameShape } from "../src/core/updates.js";
import { formatDetails, formatUpdates, history } from "../src/mcp/format.js";
import { makeRepo, tempDir } from "./helpers.js";

const USER = "/api/users/:id";
const S0 = "{ id: number; name: string; email: string }";
const S1 = "{ id: number; fullName: string; email: string }";
const S2 = "{ id: number; fullName: string; email: string; avatarUrl: string }";
const S3 = "{ id: number; fullName: string; email: string; avatarUrl: string; createdAt: string }";

function setup() {
  const repo = makeRepo();
  const db = openDatabase(join(repo, ".bridge", "bridge.db"), { create: true });
  registerAgent(db, "claude-code", "Claude Code");
  registerAgent(db, "cursor", "Cursor");
  let n = 0;
  /** Publish (and by default approve) one change to the given endpoints. */
  const change = (
    opts: { path?: string | string[]; shape?: string; breaking?: boolean; reverts?: string[]; agent?: string; approve?: boolean; summary?: string } = {},
  ) => {
    n += 1;
    const paths = Array.isArray(opts.path) ? opts.path : [opts.path ?? USER];
    const { change: c } = publishChange(
      { db, agentId: opts.agent ?? "claude-code", worktree: repo, root: repo },
      {
        summary: opts.summary ?? `Change number ${n}.`,
        reason: `Reason ${n}.`,
        endpoints: paths.map((path) => ({ method: "GET", path, request_shape: "none", response_shape: opts.shape ?? S1, breaking: opts.breaking ?? false })),
        files: ["backend/app.js"],
        ...(opts.reverts ? { reverts: opts.reverts } : {}),
      },
    );
    if (opts.approve !== false) approveChange(db, c.seq);
    return c.id;
  };
  const ids = (agent = "cursor") => listUpdates(db, agent).map((i) => i.id);
  return { db, change, ids };
}

const autoAcks = (db: Db) => db.prepare("SELECT change_seq, auto_reason FROM acks WHERE auto_reason IS NOT NULL ORDER BY change_seq").all();

describe("done when: only the final shape arrives", () => {
  it("three changes to one endpoint arrive as one update with the last shape and the break kept", () => {
    const { db, change } = setup();
    change({ shape: S1, breaking: true, summary: "Renamed name to fullName." });
    change({ shape: S2, summary: "Added avatarUrl." });
    change({ shape: S3, summary: "Added createdAt." });

    const view = getUpdates(db, "cursor");
    expect(view.items).toHaveLength(1);
    const [update] = view.items;
    expect(update!.id).toBe("c1+c2+c3");
    expect(update!.breaking).toBe(true);
    expect(update!.endpoints).toEqual([
      { method: "GET", path: USER, requestShape: "none", responseShape: S3, breaking: true, from: "c3" },
    ]);

    const list = formatUpdates(view, "cursor");
    expect(list).toContain("c1+c2+c3  BREAKING  from claude-code");
    expect(list).toContain("(3 changes merged; final shapes only)");
    expect(list).toContain("- c1 (breaking): Renamed name to fullName.");

    const details = formatDetails(getDetails(db, "cursor", "c1+c2+c3"), "cursor");
    expect(details).toContain(`Response: ${S3}`);
    for (const old of [S1, S2]) expect(details).not.toContain(old);
    expect(details).toContain("Next: update your code to match, then call ack_update with id c1+c2+c3.");
  });
});

describe("merging", () => {
  it("chains changes that share any endpoint, and keeps all their endpoints", () => {
    const { db, change } = setup();
    change({ path: ["/api/a", "/api/b"] });
    change({ path: ["/api/b", "/api/c"] });
    change({ path: "/api/z" });
    const items = listUpdates(db, "cursor");
    expect(items.map((i) => i.id)).toEqual(["c1+c2", "c3"]);
    expect(items[0]!.endpoints.map((e) => e.path)).toEqual(["/api/a", "/api/b", "/api/c"]);
  });

  it("does not merge changes from different agents", () => {
    const { change, ids } = setup();
    change({ agent: "claude-code" });
    change({ agent: "cursor" });
    expect(ids("cursor")).toEqual(["c1"]);
    expect(ids("claude-code")).toEqual(["c2"]);
  });

  it("never includes a change that is still pending", () => {
    const { change, ids } = setup();
    change();
    change({ approve: false });
    expect(ids()).toEqual(["c1"]);
  });

  it("asking for one change of a merged update returns the whole update", () => {
    const { db, change } = setup();
    change({ shape: S1 });
    change({ shape: S2 });
    const details = getDetails(db, "cursor", "c1");
    expect(details.item.id).toBe("c1+c2");
    expect(details.askedFor).toBe("c1");
    expect(formatDetails(details, "cursor")).toContain("You asked for c1; it is part of this update");
  });

  it("acknowledging the merged id handles every change in it", () => {
    const { db, change, ids } = setup();
    change();
    change();
    const result = ackUpdate(db, "cursor", "c1+c2");
    expect(result.newlyAcked).toEqual(["c1", "c2"]);
    expect(ids()).toEqual([]);
  });

  it("never cuts a breaking change when shortening a long history", () => {
    const { db, change } = setup();
    change();
    change({ breaking: true, summary: "Removed email." });
    for (let i = 0; i < 6; i++) change();
    const [update] = listUpdates(db, "cursor");
    const lines = history(update!);
    expect(lines).toContain("c2 (breaking): Removed email.");
    expect(lines.some((l) => l.startsWith("c8:"))).toBe(true);
    expect(lines.at(-1)).toBe("(+6 smaller non-breaking changes; the shapes include them)");
    expect(update!.breaking).toBe(true);
  });
});

describe("dropping reverted changes", () => {
  it("a change and its declared undo cancel out for a reader who never applied the change", () => {
    const { db, change, ids } = setup();
    change({ shape: S1, breaking: true });
    change({ shape: S0, breaking: true, reverts: ["c1"] });
    const view = getUpdates(db, "cursor");
    expect(view.items).toEqual([]);
    expect(view.dropped).toEqual([{ ids: ["c1", "c2"], reason: "reverted", note: "c2 undid c1, which you never applied, so nothing changed for you." }]);
    expect(formatUpdates(view, "cursor")).toContain("Skipped, nothing for you to do:\n- c2 undid c1");
    // Recorded, so it does not come back.
    expect(autoAcks(db)).toEqual([
      { change_seq: 1, auto_reason: "reverted" },
      { change_seq: 2, auto_reason: "reverted" },
    ]);
    expect(ids()).toEqual([]);
  });

  it("a reader who already applied the change gets the undo", () => {
    const { db, change, ids } = setup();
    change({ shape: S1, breaking: true });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S0, breaking: true, reverts: ["c1"] });
    expect(ids()).toEqual(["c2"]);
  });

  it("an undo that also changes something else still arrives, without the undone change", () => {
    const { db, change, ids } = setup();
    change({ path: USER });
    change({ path: [USER, "/api/other"], reverts: ["c1"] });
    expect(ids()).toEqual(["c2"]);
    expect(loadChange(db, 1)!.status).toBe("superseded");
  });

  it("approving an undo withdraws the undone change if it was still pending", () => {
    const { db, change, ids } = setup();
    change({ approve: false });
    change({ reverts: ["c1"] });
    expect(loadChange(db, 1)!.status).toBe("superseded");
    expect(loadChange(db, 1)!.approvedAt).toBeNull();
    expect(ids()).toEqual([]);
    expect(() => getDetails(db, "cursor", "c1")).toThrow(/c1 was withdrawn before it was approved/);
  });

  it("detects an endpoint that ended exactly where it was, without a declared revert", () => {
    const { db, change, ids } = setup();
    change({ shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1, breaking: true });
    change({ shape: "{ id: number;  name: string; email: string; }", breaking: true });
    const view = getUpdates(db, "cursor");
    expect(view.items).toEqual([]);
    expect(view.dropped[0]!.note).toBe("c2+c3 ended exactly where the API was before, so nothing changed for you.");
    expect(ids()).toEqual([]);
  });

  it("does not drop changes that end somewhere new", () => {
    const { db, change, ids } = setup();
    change({ shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1 });
    change({ shape: S2 });
    expect(ids()).toEqual(["c2+c3"]);
  });

  it("compares shapes ignoring spacing and trailing semicolons only", () => {
    expect(sameShape("{ a: string; b: number; }", "{a:string;b:number}")).toBe(true);
    expect(sameShape("{ a: string }", "{ a: number }")).toBe(false);
    expect(sameShape("{ a?: string }", "{ a: string }")).toBe(false);
  });

  it("refuses reverts that are unknown, someone else's or rejected", () => {
    const { db, change } = setup();
    change({ agent: "cursor" });
    change({ approve: false });
    rejectChange(db, 2, null);
    expect(() => change({ reverts: ["c9"] })).toThrow(/reverts\[0\]: there is no change c9/);
    expect(() => change({ reverts: ["c1"] })).toThrow(/reverts\[0\]: c1 is not yours/);
    expect(() => change({ reverts: ["c2"] })).toThrow(/reverts\[0\]: c2 was rejected/);
    expect(() => change({ reverts: ["two"] })).toThrow(/reverts\[0\]: must be a change id/);
  });
});

describe("dropping replaced changes", () => {
  it("acknowledging only the newest change also settles the older ones it covers", () => {
    const { db, change, ids } = setup();
    change({ shape: S1 });
    change({ shape: S2 });
    ackUpdate(db, "cursor", "c2");
    expect(ids()).toEqual([]);
    expect(autoAcks(db)).toEqual([{ change_seq: 1, auto_reason: "replaced" }]);
  });

  it("keeps an older change that the newer one only partly covers", () => {
    const { db, change, ids } = setup();
    change({ path: [USER, "/api/other"] });
    change({ path: USER });
    ackUpdate(db, "cursor", "c2");
    expect(ids()).toEqual(["c1"]);
  });
});

describe("upgrading an existing database", () => {
  it("marks already-approved changes, including superseded ones, as approved", () => {
    const path = join(tempDir(), "v2.db");
    const raw = new DatabaseSync(path);
    raw.exec(MIGRATIONS[0]!);
    raw.exec(MIGRATIONS[1]!);
    raw.exec("PRAGMA user_version = 2");
    raw.exec("INSERT INTO agents VALUES ('claude-code', 'Claude Code', 'then', NULL)");
    const insert = raw.prepare(
      "INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status, decided_at) VALUES ('claude-code', 'then', 's', 'r', 'main', ?, ?)",
    );
    insert.run("approved", "t1");
    insert.run("superseded", "t2"); // was approved, then replaced
    insert.run("superseded", null); // replaced while still pending
    insert.run("rejected", "t4");
    raw.close();

    const db = openDatabase(path);
    expect(db.prepare("SELECT seq, approved_at FROM changes ORDER BY seq").all()).toEqual([
      { seq: 1, approved_at: "t1" },
      { seq: 2, approved_at: "t2" },
      { seq: 3, approved_at: null },
      { seq: 4, approved_at: null },
    ]);
    db.close();
  });
});
