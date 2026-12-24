// Step 4: less noise. Merge repeated changes, drop reverted ones, never cut a
// breaking change, and deliver only the final shape.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { registerAgent } from "../src/core/agents.js";
import { approveChange, draftsOf, listPending, loadChange, netEndpoints, publishChange, rejectChange } from "../src/core/changes.js";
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
  const db = openDatabase(join(repo, ".changehop", "changehop.db"), { create: true });
  registerAgent(db, "claude-code", "Claude Code");
  registerAgent(db, "cursor", "Grok Build");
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
  return { db, change, ids, repo };
}

const autoAcks = (db: Db) => db.prepare("SELECT change_seq, auto_reason FROM acks WHERE auto_reason IS NOT NULL ORDER BY change_seq").all();

describe("done when: only the final shape arrives", () => {
  it("three edits approved one by one reach Grok Build as one update: what changed since its version, and the final shape", () => {
    const { db, change } = setup();
    change({ shape: S0, summary: "Added email." });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1, breaking: true, summary: "Renamed name to fullName." });
    change({ shape: S2, summary: "Added avatarUrl." });
    change({ shape: S3, summary: "Added createdAt." });

    const view = getUpdates(db, "cursor");
    expect(view.items).toHaveLength(1);
    const [update] = view.items;
    expect(update!.id).toBe("c2+c3+c4");
    expect(update!.breaking).toBe(true);
    expect(update!.endpoints).toEqual([
      {
        method: "GET",
        path: USER,
        requestShape: "none",
        responseShape: S3,
        breaking: true,
        from: "c4",
        before: { id: "c1", requestShape: "none", responseShape: S0 },
      },
    ]);

    const list = formatUpdates(view, "cursor");
    expect(list).toContain("c2+c3+c4  BREAKING  from claude-code");
    expect(list).toContain("GET /api/users/:id  BREAKING");
    expect(list).toContain("Changed since c1: response: removed name; added fullName: string, avatarUrl: string, createdAt: string");
    expect(list).toContain(`New response: ${S3}`);
    expect(list).toContain("Files, only if you need more than the shapes above: backend/app.js");
    // Short: no intermediate shapes, no reasons, no history.
    for (const old of [S0, S1, S2]) expect(list).not.toContain(old);
    expect(list).not.toContain("Reason");
    expect(list).not.toContain("Renamed name to fullName.");
    expect(list).not.toContain("New request");

    const details = formatDetails(getDetails(db, "cursor", "c2+c3+c4"), "cursor");
    expect(details).toContain(`Response: ${S3}`);
    expect(details).toContain("c2 (breaking): Renamed name to fullName. Why: Reason 2.");
    for (const old of [S1, S2]) expect(details).not.toContain(old);
    expect(details).toContain("Next: update your code to match, then call ack_update with id c2+c3+c4.");
  });

  it("three edits published before anyone approved them become one pending change, then one update", () => {
    const { db, change } = setup();
    change({ shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1, breaking: true, approve: false, summary: "Renamed name to fullName." });
    change({ shape: S2, approve: false });
    change({ shape: S3, approve: false });

    expect(listPending(db).map((c) => c.id)).toEqual(["c4"]);
    expect(draftsOf(db, 4).map((c) => c.id)).toEqual(["c2", "c3"]);
    expect(loadChange(db, 2)!).toMatchObject({ status: "superseded", draftOf: 3, approvedAt: null });
    expect(loadChange(db, 3)!).toMatchObject({ status: "superseded", draftOf: 4, approvedAt: null });
    expect(() => approveChange(db, 2)).toThrow(/c2 was merged into the newer change c4/);
    const [net] = netEndpoints(db, loadChange(db, 4)!);
    expect(net).toMatchObject({ breaking: true, base: { id: "c1", responseShape: S0 }, same: false, responseShape: S3 });
    expect(listUpdates(db, "cursor")).toEqual([]);

    approveChange(db, 4);
    expect(loadChange(db, 2)!.approvedAt).toBe(loadChange(db, 4)!.approvedAt);
    const [update] = listUpdates(db, "cursor");
    expect(update!.id).toBe("c2+c3+c4");
    expect(update!.breaking).toBe(true);
    expect(update!.endpoints.map((e) => e.responseShape)).toEqual([S3]);
  });
});

describe("the step 4 cases", () => {
  const D = "{ id: number; displayName: string; email: string }";

  it("a field renamed twice arrives as one rename from what the reader has", () => {
    const { db, change } = setup();
    change({ shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1, breaking: true, approve: false, summary: "Renamed name to fullName." });
    change({ shape: D, breaking: true, approve: false, summary: "Renamed fullName to displayName." });
    expect(listPending(db).map((c) => c.id)).toEqual(["c3"]);
    approveChange(db, 3);

    const text = formatUpdates(getUpdates(db, "cursor"), "cursor");
    expect(text).toContain("Changed since c1: response: removed name; added displayName: string");
    expect(text).toContain(`New response: ${D}`);
    expect(text).not.toContain("fullName");
  });

  it("a rename and its undo, both still pending, are dropped: nothing to approve, nothing sent", () => {
    const { db, change, ids, repo } = setup();
    change({ shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ shape: S1, breaking: true, approve: false });
    const { change: back, dropped, drafts } = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Back to name.", reason: "Undo.", endpoints: [{ method: "GET", path: USER, request_shape: "none", response_shape: S0, breaking: true }], files: ["backend/app.js"] },
    );
    expect(dropped).toEqual({ since: "c1" });
    expect(drafts).toEqual(["c2"]);
    expect(back).toMatchObject({ status: "superseded", droppedReason: "no-net-change" });
    expect(listPending(db)).toEqual([]);
    expect(ids()).toEqual([]);
    expect(() => approveChange(db, back.seq)).toThrow(/dropped automatically/);
    expect(() => approveChange(db, 2)).toThrow(/merged into the newer change c3/);
  });

  it("a change with the same shapes but no shape-changing drafts is never dropped", () => {
    const { db, change } = setup();
    change({ shape: S0 });
    change({ shape: S0, approve: false, summary: "Sorts users by name." });
    change({ shape: S0, approve: false, summary: "Also hides deleted users." });
    expect(listPending(db).map((c) => c.id)).toEqual(["c3"]);
    expect(loadChange(db, 3)!.droppedReason).toBeNull();
  });

  it("a newer change that covers only some endpoints of a pending one leaves it pending", () => {
    const { db, change } = setup();
    change({ path: [USER, "/api/orders"], approve: false });
    change({ path: USER, approve: false });
    expect(listPending(db).map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("rejecting a merged change keeps its drafts from ever reaching anyone", () => {
    const { db, change, ids } = setup();
    change({ shape: S1, approve: false });
    change({ shape: S2, approve: false });
    rejectChange(db, 2, "no");
    expect(loadChange(db, 1)!.approvedAt).toBeNull();
    expect(ids()).toEqual([]);
    expect(ids("claude-code")).toEqual(["c2"]);
  });

  it("many changes at once: one update per endpoint group, every break kept, nothing pending leaks", () => {
    const { db, change } = setup();
    const paths = ["/api/users", "/api/users/:id", "/api/orders", "/api/orders/:id", "/api/health"];
    let breaks = 0;
    for (let round = 0; round < 8; round++) {
      paths.forEach((path, i) => {
        const breaking = round === 3 && i % 2 === 0;
        if (breaking) breaks++;
        change({ path, shape: `{ id: number; v${round}: string }`, breaking, summary: `Round ${round} on ${path}.` });
      });
    }
    // Waiting changes on the same routes, one from another publisher. Approving
    // that one means choosing between the two: see conflicts.test.ts.
    change({ path: "/api/users", agent: "cursor", shape: "{ id: number; fromCursor: string }", approve: false });
    change({ path: "/api/orders", shape: "{ id: number; secret: string }", approve: false });

    const view = getUpdates(db, "cursor");
    expect(breaks).toBe(3);
    expect(view.items).toHaveLength(5);
    expect(view.items.every((i) => i.members.length === 8)).toBe(true);
    expect(view.items.filter((i) => i.breaking).map((i) => i.endpoints[0]!.path)).toEqual(["/api/users", "/api/orders", "/api/health"]);
    expect(view.items.every((i) => i.endpoints[0]!.responseShape === "{ id: number; v7: string }")).toBe(true);
    const text = formatUpdates(view, "cursor");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("fromCursor");
    expect(text.match(/New response:/g)).toHaveLength(5);
    expect(text.match(/BREAKING/g)!.length).toBeGreaterThanOrEqual(6); // 3 items x (header + endpoint)
    // 40 changes become 5 short updates.
    expect(text.split("\n").length).toBeLessThan(60);
  }, 90_000); // About 14 s alone; it shares the machine with the run tests in the full suite.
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
    const { db, change, ids } = setup();
    registerAgent(db, "antigravity", "Antigravity");
    change({ agent: "claude-code", path: [USER, "/api/orders"], shape: S0 });
    change({ agent: "claude-code", path: "/api/health", shape: S0 });
    ackUpdate(db, "cursor", "c1");
    change({ agent: "cursor", path: USER, shape: S1 });
    expect(ids("antigravity")).toEqual(["c1", "c2", "c3"]);
    // One version of an endpoint is in force, the newest approved: nobody gets it twice.
    expect(listUpdates(db, "antigravity").map((i) => i.endpoints.map((e) => e.path))).toEqual([["/api/orders"], ["/api/health"], [USER]]);
    expect(ids("cursor")).toEqual(["c2"]);
    expect(ids("claude-code")).toEqual(["c3"]);
  });

  it("two agents that publish the same shape: the one that has it already gets nothing, the other gets it once", () => {
    const { db, change, ids } = setup();
    registerAgent(db, "antigravity", "Antigravity");
    change({ agent: "claude-code" });
    change({ agent: "cursor" });
    expect(ids("cursor")).toEqual([]);
    expect(ids("antigravity")).toEqual(["c2"]);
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

  it("an undo of a change nobody approved yet drops both, with nothing to approve", () => {
    const { db, change, ids } = setup();
    change({ approve: false });
    change({ shape: S0, reverts: ["c1"], approve: false });
    for (const seq of [1, 2]) {
      expect(loadChange(db, seq)!.status).toBe("superseded");
      expect(loadChange(db, seq)!.approvedAt).toBeNull();
    }
    expect(loadChange(db, 2)!.droppedReason).toBe("no-net-change");
    expect(listPending(db)).toEqual([]);
    expect(ids()).toEqual([]);
    expect(() => getDetails(db, "cursor", "c1")).toThrow(/c1 was merged into c2 before it was approved/);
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

  it("adds the draft and dropped columns to a version 3 database, leaving its changes as they were", () => {
    const path = join(tempDir(), "v3.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 3)) raw.exec(m);
    raw.exec("PRAGMA user_version = 3");
    raw.exec("INSERT INTO agents VALUES ('claude-code', 'Claude Code', 'then', NULL)");
    raw.exec("INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status) VALUES ('claude-code', 'then', 's', 'r', 'main', 'pending')");
    raw.close();

    const db = openDatabase(path);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
    expect(loadChange(db, 1)).toMatchObject({ status: "pending", draftOf: null, droppedReason: null });
    expect(() => db.prepare("UPDATE changes SET dropped_reason = 'other' WHERE seq = 1").run()).toThrow(/CHECK/);
    db.close();
  });
});
