import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerAgent } from "../src/core/agents.js";
import { ackUpdate, getDetails, listUpdates } from "../src/core/updates.js";
import {
  approveChange,
  AUTO_APPROVE,
  loadChange,
  parseId,
  publishChange,
  rejectChange,
  validatePublishInput,
  type PublishContext,
} from "../src/core/changes.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { git, makeRepo } from "./helpers.js";

function setup() {
  const repo = makeRepo();
  const db = openDatabase(join(repo, ".changehop", "changehop.db"), { create: true });
  registerAgent(db, "claude-code", "Claude Code");
  registerAgent(db, "cursor", "Grok Build");
  const as = (agentId: string) => ({ db, agentId, worktree: repo, root: repo });
  return { repo, db, as };
}

function input(overrides: Record<string, unknown> = {}, endpoint: Record<string, unknown> = {}) {
  return {
    summary: "GET /api/users/:id now returns fullName instead of name.",
    reason: "Product wants full names everywhere.",
    endpoints: [
      {
        method: "GET",
        path: "/api/users/:id",
        request_shape: "none",
        response_shape: "{ id: number; fullName: string; email: string }",
        breaking: true,
        ...endpoint,
      },
    ],
    files: ["backend/app.js"],
    ...overrides,
  };
}

const ids = (db: Db, agent: string) => listUpdates(db, agent).map((c) => c.id);

/** Publish, then approve as the human would with `changehop approve`. */
function publishApproved(ctx: PublishContext, raw: unknown) {
  const { change } = publishChange(ctx, raw);
  const superseded = approveChange(ctx.db, change.seq);
  return { change: loadChange(ctx.db, change.seq)!, superseded };
}

describe("publish_change input", () => {
  const repo = "/repo";
  const errorOf = (raw: unknown) => {
    try {
      validatePublishInput(raw, repo);
    } catch (err) {
      return (err as Error).message;
    }
    throw new Error("expected a validation error");
  };

  it.each(["summary", "reason", "endpoints", "files"])("names the missing top-level field %s", (field) => {
    const raw = input();
    delete (raw as Record<string, unknown>)[field];
    const message = errorOf(raw);
    expect(message).toContain(`Missing field: ${field} (`);
    expect(message).toContain("What to do next: call publish_change again");
    expect(message).toContain("Nothing was stored.");
  });

  it.each(["method", "path", "request_shape", "response_shape", "breaking"])("names the missing endpoint field %s", (field) => {
    const raw = input();
    delete (raw.endpoints[0] as Record<string, unknown>)[field];
    expect(errorOf(raw)).toContain(`Missing field: endpoints[0].${field} (`);
  });

  it("lists every problem at once", () => {
    const message = errorOf({ summary: "x" });
    expect(message).toContain("3 problems");
    expect(message).toMatch(/reason[\s\S]*endpoints[\s\S]*files/);
  });

  it("explains invalid values", () => {
    expect(errorOf(input({}, { method: "FETCH" }))).toContain("Invalid field endpoints[0].method: must be one of GET, POST");
    expect(errorOf(input({}, { path: "api/users" }))).toContain('endpoints[0].path: must start with "/"');
    expect(errorOf(input({}, { breaking: "yes" }))).toContain("Invalid field endpoints[0].breaking");
    expect(errorOf(input({ summary: "   " }))).toContain("Invalid field summary: must not be empty");
    expect(errorOf(input({ endpoints: [] }))).toContain("must list at least one endpoint");
    expect(errorOf(input({ files: ["/etc/passwd"] }))).toContain("files[0]: \"/etc/passwd\" is outside the repository");
    expect(errorOf(input({ files: ["../other/x.js"] }))).toContain("outside the repository");
  });

  it("suggests the right name for a misspelled field", () => {
    const raw = input();
    const e = raw.endpoints[0] as Record<string, unknown>;
    e.response = e.response_shape;
    delete e.response_shape;
    const message = errorOf(raw);
    expect(message).toContain("Unknown field endpoints[0].response: did you mean response_shape?");
    expect(message).toContain("Missing field: endpoints[0].response_shape");
  });

  it("refuses the same endpoint twice", () => {
    const raw = input();
    raw.endpoints.push({ ...raw.endpoints[0]! });
    expect(errorOf(raw)).toContain("GET /api/users/:id is listed twice");
  });

  it("normalizes file paths", () => {
    const parsed = validatePublishInput(input({ files: ["./backend/app.js", "/repo/backend/app.js", "frontend\\app.js"] }), repo);
    expect(parsed.files).toEqual(["backend/app.js", "frontend/app.js"]);
  });

  it("handles a missing or non-object input", () => {
    expect(errorOf(undefined)).toContain("Missing field: summary");
    expect(errorOf("hello")).toContain("must be an object");
  });
});

describe("publish_change", () => {
  it("stores new changes as pending: nothing reaches another agent without approval", () => {
    expect(AUTO_APPROVE).toBe(false);
    const { db, as } = setup();
    expect(publishChange(as("claude-code"), input()).change.status).toBe("pending");
    expect(ids(db, "cursor")).toEqual([]);
  });

  it("stores the full change with branch, commit and normalized files", () => {
    const { repo, db, as } = setup();
    const { change } = publishChange(as("claude-code"), input());
    expect(change.id).toBe("c1");
    expect(change.status).toBe("pending");
    expect(change.fromAgent).toBe("claude-code");
    expect(change.gitBranch).toBe("main");
    expect(change.gitCommit).toBe(git(repo, "rev-parse", "HEAD"));
    expect(change.gitDirty).toBe(false);
    expect(change.endpoints).toEqual([
      { method: "GET", path: "/api/users/:id", requestShape: "none", responseShape: "{ id: number; fullName: string; email: string }", breaking: true },
    ]);
    expect(loadChange(db, 1)!.files).toEqual(["backend/app.js"]);
  });

  it("flags uncommitted edits in the listed files only", () => {
    const { repo, as } = setup();
    writeFileSync(join(repo, "README.md"), "changed\n");
    expect(publishChange(as("claude-code"), input({ files: ["README.md"] })).change.gitDirty).toBe(true);
    expect(publishChange(as("claude-code"), input({ files: ["backend/app.js"] })).change.gitDirty).toBe(false);
  });

  it("refuses secrets and stores nothing", () => {
    const { db, as } = setup();
    expect(() => publishChange(as("claude-code"), input({ reason: "key AKIAIOSFODNN7EXAMPLE" }))).toThrow(
      /reason looks like it contains an AWS access key[\s\S]*Nothing was stored/,
    );
    expect(db.prepare("SELECT count(*) AS n FROM changes").get()).toEqual({ n: 0 });
  });

  it("refuses values from the repo's .env file", () => {
    const { repo, as } = setup();
    writeFileSync(join(repo, ".env"), "ADMIN_PASSWORD=Tr0ub4dor&3\n");
    expect(() => publishChange(as("claude-code"), input({ reason: "seeded admin with Tr0ub4dor&3" }))).toThrow(/a value from a .env file/);
  });
});

describe("get_updates", () => {
  it("never returns the caller's own changes", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    expect(ids(db, "claude-code")).toEqual([]);
    expect(ids(db, "cursor")).toEqual(["c1"]);
  });

  it("never returns acknowledged changes", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    publishApproved(as("claude-code"), input({}, { path: "/api/orders" }));
    ackUpdate(db, "cursor", "c1");
    expect(ids(db, "cursor")).toEqual(["c2"]);
  });

  it("keeps read state per agent", () => {
    const { db, as } = setup();
    registerAgent(db, "third", "Third");
    publishApproved(as("claude-code"), input());
    ackUpdate(db, "cursor", "c1");
    expect(ids(db, "cursor")).toEqual([]);
    expect(ids(db, "third")).toEqual(["c1"]);
  });

  it("lists breaking changes first, then oldest first", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input({}, { path: "/api/a", breaking: false }));
    publishApproved(as("claude-code"), input({}, { path: "/api/b", breaking: true }));
    publishApproved(as("claude-code"), input({}, { path: "/api/c", breaking: false }));
    expect(ids(db, "cursor")).toEqual(["c2", "c1", "c3"]);
  });

  it("shows the publisher its own rejected change, with the note, until it acknowledges it", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    rejectChange(db, 1, "Use camelCase");
    expect(ids(db, "claude-code")).toEqual(["c1"]);
    expect(listUpdates(db, "claude-code")[0]!.latest.rejectReason).toBe("Use camelCase");
    ackUpdate(db, "claude-code", "c1");
    expect(ids(db, "claude-code")).toEqual([]);
  });
});

describe("approval: nothing unapproved reaches another agent", () => {
  it("a pending change is invisible to other agents in get_updates, get_details and ack_update", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    expect(ids(db, "cursor")).toEqual([]);
    expect(() => getDetails(db, "cursor", "c1")).toThrow(/c1 is waiting for human approval[\s\S]*What to do next/);
    expect(() => ackUpdate(db, "cursor", "c1")).toThrow(/waiting for human approval/);
  });

  it("a rejected change is invisible to other agents, forever", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    rejectChange(db, 1, "no");
    expect(ids(db, "cursor")).toEqual([]);
    expect(() => getDetails(db, "cursor", "c1")).toThrow(/c1 was rejected/);
    expect(() => ackUpdate(db, "cursor", "c1")).toThrow(/c1 was rejected/);
    expect(() => approveChange(db, 1)).toThrow(/already rejected/);
    expect(ids(db, "cursor")).toEqual([]);
  });

  it("a change appears for other agents only once approved", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    approveChange(db, 1);
    expect(ids(db, "cursor")).toEqual(["c1"]);
    expect(getDetails(db, "cursor", "c1").item.latest.status).toBe("approved");
  });

  it("approve and reject only work on pending changes, with a next step", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    approveChange(db, 1);
    expect(() => approveChange(db, 1)).toThrow(/c1 is already approved[\s\S]*changehop pending/);
    expect(() => rejectChange(db, 1, null)).toThrow(/already approved[\s\S]*publish a correcting change/);
    expect(() => approveChange(db, 9)).toThrow(/There is no change c9/);
  });

  it("an empty note is stored as no note", () => {
    const { db, as } = setup();
    publishChange(as("claude-code"), input());
    expect(rejectChange(db, 1, "   ").rejectReason).toBeNull();
  });
});

describe("superseding (for the human) and merging (for the reader)", () => {
  it("a newer approved change on the same endpoint supersedes the older one; the reader gets one merged update", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    const second = publishApproved(as("claude-code"), input({ summary: "Now also returns avatarUrl." }, { response_shape: "{ id: number; fullName: string; email: string; avatarUrl: string }" }));
    expect(second.superseded).toEqual(["c1"]);
    expect(loadChange(db, 1)!.status).toBe("superseded");
    expect(loadChange(db, 1)!.supersededBy).toBe(2);
    const [update] = listUpdates(db, "cursor");
    expect(update!.id).toBe("c1+c2");
    expect(update!.endpoints.map((e) => e.responseShape)).toEqual(["{ id: number; fullName: string; email: string; avatarUrl: string }"]);
  });

  it("does not supersede an older change that the newer one only partly covers, but still merges them", () => {
    const { db, as } = setup();
    const both = input();
    both.endpoints.push({ ...both.endpoints[0]!, path: "/api/users" });
    publishApproved(as("claude-code"), both);
    expect(publishApproved(as("claude-code"), input()).superseded).toEqual([]);
    expect(loadChange(db, 1)!.status).toBe("approved");
    expect(ids(db, "cursor")).toEqual(["c1+c2"]);
  });

  it("does not supersede a breaking change with a non-breaking one; the merged update stays breaking", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input({}, { breaking: true }));
    expect(publishApproved(as("claude-code"), input({}, { breaking: false })).superseded).toEqual([]);
    const [update] = listUpdates(db, "cursor");
    expect(update!.id).toBe("c1+c2");
    expect(update!.breaking).toBe(true);
  });

  it("does not supersede another agent's change", () => {
    const { db, as } = setup();
    publishApproved(as("cursor"), input());
    expect(publishApproved(as("claude-code"), input()).superseded).toEqual([]);
    expect(loadChange(db, 1)!.status).toBe("approved");
  });

  it("a pending change never hides an approved one; the newer one joins only once approved", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    publishChange(as("claude-code"), input({ summary: "Second version." }));
    expect(ids(db, "cursor")).toEqual(["c1"]);
    expect(loadChange(db, 1)!.status).toBe("approved");
    expect(approveChange(db, 2)).toEqual(["c1"]);
    expect(ids(db, "cursor")).toEqual(["c1+c2"]);
  });

  it("a rejected newer change leaves the approved one in place", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    publishChange(as("claude-code"), input({ summary: "Second version." }));
    rejectChange(db, 2, "no");
    expect(ids(db, "cursor")).toEqual(["c1"]);
  });
});

describe("get_details and ack_update", () => {
  it("accepts c12, C12 and 12", () => {
    expect(parseId("c12", "t")).toBe(12);
    expect(parseId(" C12 ", "t")).toBe(12);
    expect(parseId(12, "t")).toBe(12);
    expect(() => parseId("twelve", "get_details")).toThrow(/needs a change id like "c12"[\s\S]*get_updates/);
    expect(() => parseId(undefined, "get_details")).toThrow(/got nothing/);
  });

  it("explains an unknown id", () => {
    const { db } = setup();
    expect(() => getDetails(db, "cursor", "c99")).toThrow(/There is no change c99[\s\S]*get_updates/);
  });

  it("lets a publisher read its own change in any state", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    db.exec("UPDATE changes SET status = 'pending'");
    expect(getDetails(db, "claude-code", "c1").item.latest.status).toBe("pending");
  });

  it("acknowledging twice is harmless", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    expect(ackUpdate(db, "cursor", "c1").newlyAcked).toEqual(["c1"]);
    expect(ackUpdate(db, "cursor", "c1").newlyAcked).toEqual([]);
  });

  it("refuses to acknowledge your own approved change", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    expect(() => ackUpdate(db, "claude-code", "c1")).toThrow(/your own change/);
  });

  it("can acknowledge a superseded change", () => {
    const { db, as } = setup();
    publishApproved(as("claude-code"), input());
    publishApproved(as("claude-code"), input());
    expect(ackUpdate(db, "cursor", "c1").ids).toEqual(["c1"]);
    expect(loadChange(db, 1)!.status).toBe("superseded");
  });
});
