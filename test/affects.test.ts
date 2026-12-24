// Phase 10, items 1 and 2: a change goes only to the agents it affects, and the person sees who and how.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { affected } from "../src/core/affects.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { getDetails, getUpdates, listUpdates, notPickedUp } from "../src/core/updates.js";
import { stopHookMessage } from "../src/core/stophook.js";
import { startSession } from "../src/core/memory.js";
import { setSolo } from "../src/core/memory.js";
import { formatUpdates } from "../src/mcp/format.js";
import { git, writeFile } from "./helpers.js";
import { changehop, RENAME, setup } from "./run-helpers.js";

const LANES = { cursor: ["backend"], "claude-code": ["frontend"], antigravity: ["docs"] };

function lanes(extra: Record<string, string> = {}, config: unknown = LANES) {
  const s = setup({ publish: false });
  writeFile(join(s.repo, "docs/guide.md"), "# How to install\n");
  if (config) writeFile(join(s.repo, "changehop.config.json"), JSON.stringify({ lanes: config }));
  for (const [f, t] of Object.entries(extra)) writeFile(join(s.repo, f), t);
  git(s.repo, "add", "-A");
  git(s.repo, "commit", "-q", "-m", "more");
  let n = 0;
  const publish = (agentId: string, input: Record<string, unknown>) => {
    const file = (input.files as string[])[0]!;
    writeFile(join(s.repo, file), `${file.endsWith(".js") ? readFileSync(join(s.repo, file), "utf8") : ""}// ${n++}\n`);
    return publishChange({ db: s.db, agentId, worktree: s.repo, root: s.repo }, input).change;
  };
  const who = (seq: ReturnType<typeof publish>) => Object.fromEntries(affected(s.db, s.repo, seq).map((t) => [t.agentId, t.sent]));
  return { ...s, publish, who };
}

const item = (kind: string, value: unknown, files = ["backend/app.js"]) => ({ summary: "x", reason: "y", endpoints: [], files, [kind]: [value] });

describe("who a change affects", () => {
  it("a rename goes to the agent whose code calls it, not to the one whose folder never mentions it", () => {
    const { db, repo, publish } = lanes();
    const c = publish("cursor", RENAME);
    const list = affected(db, repo, c);
    expect(list.find((t) => t.agentId === "claude-code")).toMatchObject({ sent: true, why: expect.stringContaining("frontend/app.js") });
    expect(list.find((t) => t.agentId === "antigravity")).toMatchObject({ sent: false, why: expect.stringContaining("docs/") });
    expect(list.some((t) => t.agentId === "cursor")).toBe(false);
  });

  it("sends to everyone when it cannot tell: no lanes, an agent with no lane, or a file too large to read", () => {
    const none = lanes({}, null);
    expect(none.who(none.publish("cursor", RENAME))).toEqual({ "claude-code": true, antigravity: true });
    const some = lanes({}, { cursor: ["backend"], "claude-code": ["frontend"] });
    expect(some.who(some.publish("cursor", RENAME))).toEqual({ "claude-code": true, antigravity: true });
    const big = lanes({ "docs/all.md": "word ".repeat(150_000) });
    expect(big.who(big.publish("cursor", RENAME))).toEqual({ "claude-code": true, antigravity: true });
  });

  it("a mention in a shared file counts for everyone; names are matched however they are written", () => {
    const shared = lanes({ "shared/client.js": "export const loadUser = (id) => get(`/api/users/${id}`);\n" });
    expect(shared.who(shared.publish("cursor", RENAME))).toEqual({ "claude-code": true, antigravity: true });
    const camel = lanes({ "docs/sample.py": "client.get_order_items(3)\n" });
    const c = camel.publish("cursor", { ...RENAME, endpoints: [{ ...RENAME.endpoints[0], path: "/api/order-items/:id" }] });
    expect(camel.who(c)).toEqual({ "claude-code": false, antigravity: true });
  });

  it("travels both ways: a type, package, variable or table published by the frontend reaches the backend that uses it", () => {
    const { publish, who } = lanes({
      "backend/pay.js": 'import Stripe from "stripe";\nconst key = process.env.PAY_KEY;\nimport { Payment } from "../shared/x";\ndb.query("select * from payments");\n',
      "frontend/pay.js": "1\n",
    });
    const files = ["frontend/pay.js"];
    expect(who(publish("claude-code", item("types", { name: "Payment", file: "shared/x.ts", shape: "{ id: number }", breaking: true }, files)))).toEqual({ cursor: true, antigravity: false });
    expect(who(publish("claude-code", item("dependencies", { name: "stripe", action: "removed" }, files)))).toEqual({ cursor: true, antigravity: false });
    expect(who(publish("claude-code", item("env", { name: "PAYMENT_KEY", action: "renamed", renamed_from: "PAY_KEY" }, files)))).toEqual({ cursor: true, antigravity: false });
    expect(who(publish("claude-code", item("schema", { table: "payments", change: "drop paid_at", breaking: true }, files)))).toEqual({ cursor: true, antigravity: false });
  });

  it("something new goes to agents with code that could use it, not to a folder with no code", () => {
    const { publish, who } = lanes();
    const c = publish("cursor", { ...RENAME, endpoints: [{ method: "GET", path: "/api/invoices", request_shape: "none", response_shape: "{ id: number }[]", breaking: false }] });
    expect(who(c)).toEqual({ "claude-code": true, antigravity: false });
  });

  it("never opens .env or key files to decide", () => {
    const { publish, who, repo } = lanes();
    writeFile(join(repo, "docs/.env"), "USERS=/api/users\n");
    expect(who(publish("cursor", RENAME))).toEqual({ "claude-code": true, antigravity: false });
  });
});

describe("sending it", () => {
  it("the person sees who gets it and why, and a withheld agent gets one line, not the update", async () => {
    const { db, repo, env, publish } = lanes();
    publish("cursor", RENAME);
    const seen = (await changehop(repo, ["pending"], env)).out;
    expect(seen).toMatch(/Goes to: Claude Code \(frontend\/app\.js/);
    expect(seen).toMatch(/Not sent to: Antigravity \(/);
    const r = await changehop(repo, ["approve", "c1"], env, ["y"]);
    expect(r.out, r.out).toMatch(/Approve c1 and send it to Claude Code\?/);
    expect(r.out).toMatch(/Claude Code: .*changehop run claude-code c1/);
    expect(listUpdates(db, "claude-code").map((u) => u.id)).toEqual(["c1"]);
    const view = getUpdates(db, "antigravity");
    expect(view.items).toEqual([]);
    expect(formatUpdates(view, "antigravity")).toContain("Not sent to you, because changehop found nothing in your folders that uses it: c1 (GET /api/users/:id)");
    expect(getDetails(db, "antigravity", "c1").item.id).toBe("c1");
    expect(notPickedUp(db).map((x) => x.agentId)).toEqual(["claude-code"]);
    expect((await changehop(repo, ["show", "c1"], env)).out).toMatch(/Not sent to: Antigravity/);
  });

  it("--to overrides it, and changehop send gives it to an agent later", async () => {
    const all = lanes();
    all.publish("cursor", RENAME);
    await changehop(all.repo, ["approve", "c1", "--to", "all"], all.env, ["y"]);
    expect(listUpdates(all.db, "antigravity").map((u) => u.id)).toEqual(["c1"]);

    const later = lanes();
    later.publish("cursor", RENAME);
    await changehop(later.repo, ["approve", "c1"], later.env, ["y"]);
    expect(listUpdates(later.db, "antigravity")).toEqual([]);
    const sent = await changehop(later.repo, ["send", "c1", "antigravity"], later.env, ["y"]);
    expect(sent.code, sent.out).toBe(0);
    expect(listUpdates(later.db, "antigravity").map((u) => u.id)).toEqual(["c1"]);
    expect((await changehop(later.repo, ["send", "c1", "cursor"], later.env, ["y"])).out).toContain("own change");
    // An agent's shell may not send.
    expect((await changehop(later.repo, ["send", "c1", "antigravity"], { ...later.env, CLAUDECODE: "1" })).code).toBe(1);
  });

  it("a withheld break comes along when a later change to the same endpoint is sent", () => {
    const { db, repo, publish } = lanes();
    const c1 = publish("cursor", RENAME);
    approveChange(db, c1.seq, undefined, { targets: affected(db, repo, c1) });
    expect(listUpdates(db, "antigravity")).toEqual([]);
    writeFile(join(repo, "docs/sample.js"), 'fetch("/api/users/1");\n');
    const c2 = publish("cursor", { ...RENAME, endpoints: [{ ...RENAME.endpoints[0], response_shape: "{ id: number; fullName: string; age: number }", breaking: false }] });
    approveChange(db, c2.seq, undefined, { targets: affected(db, repo, c2) });
    const [u] = listUpdates(db, "antigravity");
    expect(u).toMatchObject({ id: "c1+c2", breaking: true });
  });
});

describe("the stop hook asks about more than APIs", () => {
  it("asks once about a new package, variable or schema file the session did not publish, by name only", () => {
    const { db, repo } = lanes({ "package.json": '{"dependencies":{}}\n' });
    startSession(db, "claude-code", repo, "s1");
    writeFile(join(repo, "package.json"), '{"dependencies":{"zod":"^4"}}\n');
    writeFile(join(repo, "frontend/app.js"), `${readFileSync(join(repo, "frontend/app.js"), "utf8")}\nconst k = process.env.MAP_KEY || "s3cr3t-value";\n`);
    const text = stopHookMessage(db, repo, repo, "claude-code", "s1")!;
    expect(text).toContain("package.json adds the dependency zod");
    expect(text).toContain("frontend/app.js reads the environment variable MAP_KEY");
    expect(text).not.toContain("s3cr3t-value");
    expect(stopHookMessage(db, repo, repo, "claude-code", "s1") ?? "").not.toContain("zod");
  });

  it("stays quiet about what was published, and in solo mode", () => {
    const { db, repo } = lanes({ "package.json": '{"dependencies":{}}\n' });
    startSession(db, "claude-code", repo, "s1");
    writeFile(join(repo, "package.json"), '{"dependencies":{"zod":"^4"}}\n');
    publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, item("dependencies", { name: "zod", action: "added" }, ["package.json"]));
    expect(stopHookMessage(db, repo, repo, "claude-code", "s1") ?? "").not.toContain("zod");

    const solo = lanes({ "package.json": '{"dependencies":{}}\n' });
    setSolo(solo.db, true);
    startSession(solo.db, "claude-code", solo.repo, "s1");
    writeFile(join(solo.repo, "package.json"), '{"dependencies":{"zod":"^4"}}\n');
    expect(stopHookMessage(solo.db, solo.repo, solo.repo, "claude-code", "s1") ?? "").not.toContain("zod");
  });
});
