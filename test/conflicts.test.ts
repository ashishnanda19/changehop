// Phase 10, item 4: two changes that contradict each other become a question, never an overwrite.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideAutomatically, listDecisions } from "../src/core/auto.js";
import { registerAgent } from "../src/core/agents.js";
import { approveChange, loadChange, publishChange } from "../src/core/changes.js";
import { contradictions } from "../src/core/contradictions.js";
import { approvedShapes } from "../src/core/contract/check.js";
import { ackUpdate, listUpdates } from "../src/core/updates.js";
import { formatPublished } from "../src/mcp/format.js";
import { writeFile } from "./helpers.js";
import { changehop, setup } from "./run-helpers.js";

const users = (response: string, extra: Record<string, unknown> = {}) => ({
  summary: `GET /api/users/:id returns ${response}.`,
  reason: "Names.",
  endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: response, breaking: true }],
  files: ["backend/app.js"],
  ...extra,
});
const FULL = "{ id: number; fullName: string }";
const SPLIT = "{ id: number; firstName: string; lastName: string }";

function two() {
  const s = setup({ publish: false });
  let n = 0;
  const publish = (agentId: string, input: unknown) => {
    writeFile(join(s.repo, "backend/app.js"), `${readFileSync(join(s.repo, "backend/app.js"), "utf8")}// ${n++}\n`);
    return publishChange({ db: s.db, agentId, worktree: s.repo, root: s.repo }, input);
  };
  return { ...s, publish };
}

describe("finding contradictions", () => {
  it("two agents, one endpoint, two shapes: both waiting changes name each other", () => {
    const { db, publish } = two();
    const a = publish("cursor", users(FULL)).change;
    const b = publish("claude-code", users(SPLIT)).change;
    expect(contradictions(db, a).map((x) => [x.what, x.other.id])).toEqual([["GET /api/users/:id", "c2"]]);
    expect(contradictions(db, b).map((x) => [x.what, x.other.id, x.mine, x.theirs])).toEqual([["GET /api/users/:id", "c1", `response ${SPLIT}`, `response ${FULL}`]]);
  });

  it("the same shape, other fields order or another endpoint is not a contradiction; nor are one agent's own versions", () => {
    const { db, publish } = two();
    publish("cursor", users(FULL));
    expect(contradictions(db, publish("claude-code", users("{ fullName: string; id: number }")).change)).toEqual([]);
    expect(contradictions(db, publish("claude-code", { ...users(SPLIT), endpoints: [{ ...users(SPLIT).endpoints[0], path: "/api/orders/:id" }] }).change)).toEqual([]);
    expect(contradictions(db, publish("cursor", users("{ id: number }")).change).map((x) => x.other.fromAgent)).toEqual(["claude-code"]);
  });

  it("an approved version the agent never applied contradicts; one it applied and then changed does not", () => {
    const { db, publish } = two();
    approveChange(db, publish("cursor", users(FULL)).change.seq);
    const blind = publish("claude-code", users(SPLIT)).change;
    expect(contradictions(db, blind).map((x) => x.other.id)).toEqual(["c1"]);

    const next = two();
    approveChange(next.db, next.publish("cursor", users(FULL)).change.seq);
    ackUpdate(next.db, "claude-code", "c1");
    const aware = next.publish("claude-code", users(SPLIT)).change;
    expect(contradictions(next.db, aware)).toEqual([]);
    // A follow-up replaces the older version for everyone: nobody gets two shapes for one endpoint.
    approveChange(next.db, aware.seq);
    const got = listUpdates(next.db, "antigravity");
    expect(got.map((u) => u.id)).toEqual(["c2"]);
    expect(got[0]!.endpoints[0]).toMatchObject({ responseShape: SPLIT, breaking: true });
    expect(approvedShapes(next.db).map((x) => x.id)).toEqual(["c2"]);
  });

  it("types, packages, variables and tables contradict too", () => {
    const { db, publish } = two();
    const base = { summary: "x", reason: "y", endpoints: [], files: ["backend/app.js"] };
    publish("cursor", {
      ...base,
      types: [{ name: "User", file: "shared/user.ts", shape: FULL, breaking: true }],
      dependencies: [{ name: "zod", action: "added", version: "^3.0.0" }],
      env: [{ name: "MAIL_URL", action: "renamed", renamed_from: "SMTP_URL" }],
      schema: [{ table: "users", change: "add full_name", breaking: false }],
    });
    const b = publish("claude-code", {
      ...base,
      types: [{ name: "User", file: "shared/user.ts", shape: SPLIT, breaking: true }],
      dependencies: [{ name: "zod", action: "added", version: "^4.0.0" }],
      env: [{ name: "EMAIL_URL", action: "renamed", renamed_from: "SMTP_URL" }],
      schema: [{ table: "users", change: "split name into two columns", breaking: true }],
    }).change;
    expect(contradictions(db, b).map((x) => x.what).sort()).toEqual(["the environment variable SMTP_URL", "the package zod", "the type User", "the users table"]);
  });
});

describe("the question", () => {
  it("nothing approves either change until the person chooses", async () => {
    const { db, repo, env, publish } = two();
    publish("cursor", users(FULL));
    publish("claude-code", users(SPLIT));
    expect(() => approveChange(db, 1)).toThrow(/c1 contradicts c2/);
    expect(() => approveChange(db, 2)).toThrow(/c2 contradicts c1/);

    const seen = (await changehop(repo, ["pending"], env)).out;
    expect(seen).toContain("Which one is right?");
    expect(seen).toContain("Why it waits: it contradicts c1 from Grok Build about GET /api/users/:id, so you have to choose.");
    expect(seen).toContain("fullName");
    expect(seen).toContain("firstName");

    const no = await changehop(repo, ["approve", "c2"], env, ["n"]);
    expect(no.out).toContain("Use c2 and refuse c1?");
    expect(loadChange(db, 1)!.status).toBe("pending");
    expect(loadChange(db, 2)!.status).toBe("pending");
  });

  it("choosing one waiting change refuses the other, and its agent learns why", async () => {
    const { db, repo, env, publish } = two();
    publish("cursor", users(FULL));
    publish("claude-code", users(SPLIT));
    const r = await changehop(repo, ["approve", "c2", "--over", "c1"], env, ["y"]);
    expect(r.code, r.out).toBe(0);
    expect(loadChange(db, 2)!.status).toBe("approved");
    expect(loadChange(db, 1)).toMatchObject({ status: "rejected", rejectReason: expect.stringContaining("chose c2 from Claude Code") });
    expect(listUpdates(db, "cursor").map((u) => [u.id, u.kind])).toEqual([["c2", "update"], ["c1", "rejected"]]);
    expect(listUpdates(db, "antigravity").map((u) => u.id)).toEqual(["c2"]);
  });

  it("choosing over an approved change stops sending its version, and keeps the rest of it", async () => {
    const { db, repo, env, publish } = two();
    const orders = { method: "GET", path: "/api/orders", request_shape: "none", response_shape: "{ id: number }[]", breaking: false };
    approveChange(db, publish("cursor", { ...users(FULL), endpoints: [...users(FULL).endpoints, orders] }).change.seq);
    publish("claude-code", users(SPLIT));
    expect((await changehop(repo, ["approve", "c2"], env, ["y"])).code).toBe(0);
    const forAntigravity = listUpdates(db, "antigravity");
    expect(forAntigravity.flatMap((u) => u.endpoints.map((e) => `${e.from} ${e.path} ${e.responseShape}`)).sort()).toEqual([`c1 /api/orders { id: number }[]`, `c2 /api/users/:id ${SPLIT}`]);
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual(["c2"]);
    expect(approvedShapes(db).map((s) => `${s.id} ${s.path}`).sort()).toEqual(["c1 /api/orders", "c2 /api/users/:id"]);
  });

  it("rejecting one leaves the other to approve as usual", async () => {
    const { db, repo, env, publish } = two();
    publish("cursor", users(FULL));
    publish("claude-code", users(SPLIT));
    await changehop(repo, ["reject", "c2", "keep fullName"], env);
    const r = await changehop(repo, ["approve", "c1"], env, ["y"]);
    expect(r.out).toContain("Approved c1");
    expect(loadChange(db, 1)!.status).toBe("approved");
  });

  it("the publishing agent is told it contradicts another change, never what an unapproved change says", () => {
    const { publish } = two();
    publish("cursor", users(FULL));
    const text = formatPublished(publish("claude-code", users(SPLIT)));
    expect(text).toContain("contradicts another agent's change about GET /api/users/:id");
    expect(text).not.toContain("fullName");
    expect(text).not.toMatch(/\bc1\b/); // as a word: a commit hash may contain it
  });

  it("automatic mode never picks a side", async () => {
    const { db, repo, env, publish } = two();
    const on = await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    expect(on.out).toContain("Automatic mode is on.");
    publish("cursor", users(FULL));
    writeFile(join(repo, "backend/app.js"), `${readFileSync(join(repo, "backend/app.js"), "utf8")}// more\n`);
    const started: number[] = [];
    const r = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo, decide: (c) => decideAutomatically(db, c, { root: repo, worktree: repo, env, startAutoRun: (s) => started.push(s) }) }, users(SPLIT));
    expect(r.auto?.action).toBe("asked");
    expect(started).toEqual([]);
    expect(loadChange(db, 2)!.status).toBe("pending");
    expect(listDecisions(db)[0]!.reason).toMatch(/^It contradicts c1 from Grok Build about GET \/api\/users\/:id/);
    expect(listDecisions(db)[0]!.detail).toMatchObject({ rules: expect.arrayContaining(["contradiction"]) });
  });

  it("a follow-up approved automatically replaces the other agent's version; undoing it brings that version back", async () => {
    const { db, repo, env, publish } = two();
    publish("cursor", users(FULL));
    approveChange(db, 1);
    ackUpdate(db, "claude-code", "c1");
    await changehop(repo, ["mode", "automatic"], env, ["yes"]);
    writeFile(join(repo, "backend/app.js"), `${readFileSync(join(repo, "backend/app.js"), "utf8")}// more\n`);
    registerAgent(db, "antigravity", "Antigravity");
    const change = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, users(SPLIT)).change;
    const seq = change.seq;
    // As decideAutomatically records it, whatever this machine can start.
    approveChange(db, seq);
    db.prepare("UPDATE changes SET auto_approved = 1 WHERE seq = ?").run(seq);
    expect(listUpdates(db, "antigravity").map((u) => u.id)).toEqual(["c2"]);
    const undone = await changehop(repo, ["undo", "c2"], env, ["y"]);
    expect(undone.out).toContain("Undid c2");
    expect(listUpdates(db, "antigravity").map((u) => u.id)).toEqual(["c1"]);
    expect(approvedShapes(db).map((s) => s.id)).toEqual(["c1"]);
  });
});
