// Phase 3: updates beyond APIs (database schema, shared types, dependencies, environment variable names).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { setPassphrase, untrustedApprovals } from "../src/core/approval.js";
import { approveChange, loadChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { listUpdates, getUpdates } from "../src/core/updates.js";
import { formatUpdates } from "../src/mcp/format.js";
import { git, makeRepo, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

function setup() {
  const repo = makeRepo();
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", dependencies: { express: "^5.0.0" } }, null, 2));
  writeFile(join(repo, "backend/pay.js"), "export const pay = () => 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (raw: Record<string, unknown>, agentId = "claude-code") =>
    publishChange({ db, agentId, worktree: repo, root: repo }, { summary: "Payments.", reason: "Checkout needs payments.", files: ["backend/pay.js"], endpoints: [], ...raw });
  return { repo, db, publish };
}

const envItem = { name: "STRIPE_SECRET_KEY", action: "added", why: "The payment provider's key." };

describe("publishing more than API changes", () => {
  it("accepts a change with no endpoints when it lists other items, and refuses one with neither", () => {
    const { publish } = setup();
    const c = publish({ env: [envItem], dependencies: [{ name: "stripe", action: "added", version: "^14.0.0", why: "Payment provider SDK." }] }).change;
    expect(c.items.map((i) => [i.kind, i.name])).toEqual([["dependency", "stripe"], ["env", "STRIPE_SECRET_KEY"]]);
    expect(() => publish({})).toThrow(/endpoints.*must list at least one endpoint, or at least one schema, types, dependencies or env item/s);
  });

  it("takes environment variable names only, never values", () => {
    const { publish } = setup();
    expect(() => publish({ env: [{ name: "STRIPE_SECRET_KEY=sk_live_abc", action: "added" }] })).toThrow(/env\[0\]\.name.*must be a variable name like STRIPE_SECRET_KEY/s);
    expect(() => publish({ env: [{ name: "STRIPE_SECRET_KEY", action: "added", why: "set it to password=hunter2hunter2" }] })).toThrow(/looks like it contains/);
  });

  it("delivers the items to other agents, in plain words", () => {
    const { db, publish } = setup();
    const c = publish({
      env: [envItem],
      dependencies: [{ name: "stripe", action: "added", version: "^14.0.0", why: "Payment provider SDK." }],
      schema: [{ table: "payments", change: "New table: id, order_id, amount_cents, status.", breaking: false }],
      types: [{ name: "Payment", file: "shared/types.ts", shape: "{ id: number; orderId: number; amountCents: number; status: string }", breaking: false }],
    }).change;
    approveChange(db, c.seq);
    const text = formatUpdates(getUpdates(db, "cursor"), "cursor");
    expect(text).toContain("Database: payments: New table: id, order_id, amount_cents, status.");
    expect(text).toContain("Type: Payment (shared/types.ts): { id: number; orderId: number; amountCents: number; status: string }");
    expect(text).toContain("Dependency added: stripe ^14.0.0. Payment provider SDK.");
    expect(text).toContain("Environment variable added: STRIPE_SECRET_KEY. The payment provider's key. changehop never carries values: ask the person for it.");
  });

  it("marks the change breaking when an item is breaking", () => {
    const { db, publish } = setup();
    const c = publish({ schema: [{ table: "orders", change: "Column total renamed to total_cents.", breaking: true }] }).change;
    approveChange(db, c.seq);
    expect(listUpdates(db, "cursor")[0]!.breaking).toBe(true);
  });

  it("never drops, merges or replaces a change that has no endpoints", () => {
    const { db, publish } = setup();
    const a = publish({ env: [envItem] }).change;
    const b = publish({ dependencies: [{ name: "stripe", action: "added" }] }).change;
    expect(loadChange(db, a.seq)!.status).toBe("pending");
    approveChange(db, a.seq);
    approveChange(db, b.seq);
    expect(listUpdates(db, "cursor").map((u) => u.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("the approval passphrase covers the items", () => {
    const { db, publish } = setup();
    const key = setPassphrase(db, "correct horse battery", null).key;
    const c = publish({ env: [envItem] }).change;
    approveChange(db, c.seq, key);
    expect(untrustedApprovals(db)).toEqual([]);
    db.prepare("UPDATE change_items SET name = 'OTHER_KEY' WHERE change_seq = ?").run(c.seq);
    expect(untrustedApprovals(db).map((u) => u.id)).toEqual([c.id]);
  });

  it("shows the items in changehop pending", async () => {
    const { repo, publish } = setup();
    publish({ env: [envItem], schema: [{ table: "payments", change: "New table.", breaking: false }] });
    let out = "";
    await main(["pending"], { cwd: repo, env: {}, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t) });
    expect(out).toContain("Database: payments: New table.");
    expect(out).toContain("Environment variable added: STRIPE_SECRET_KEY");
  });
});

describe("the publish check notices what a change does not list", () => {
  it("warns about a new dependency, a new environment variable and a changed migration", () => {
    const { repo, publish } = setup();
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    pkg.dependencies.stripe = "^14.0.0";
    writeFileSync(join(repo, "package.json"), JSON.stringify(pkg, null, 2));
    writeFileSync(join(repo, "backend/pay.js"), "export const key = process.env.STRIPE_SECRET_KEY;\n");
    writeFile(join(repo, "migrations/001_payments.sql"), "CREATE TABLE payments (id integer);\n");
    const warnings = publish({ files: ["backend/pay.js", "package.json", "migrations/001_payments.sql"], types: [{ name: "X", file: "backend/pay.js", shape: "{ a: string }", breaking: false }] }).change.warnings.filter((w) => w.kind === "unlisted").map((w) => w.message);
    expect(warnings).toEqual([
      "package.json adds the dependency stripe, but the change does not list it in dependencies.",
      "backend/pay.js reads the environment variable STRIPE_SECRET_KEY, which is new, but the change does not list it in env.",
      "migrations/001_payments.sql changed (a database schema or migration file), but the change lists nothing in schema.",
    ]);
  });

  it("says nothing when git can only compare with an empty repository (one commit, nothing edited)", () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", dependencies: { express: "^5.0.0" } }, null, 2));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--amend", "-m", "only");
    init({ cwd: repo, env: {}, launch });
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const c = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, { summary: "s", reason: "r", files: ["package.json"], env: [envItem] }).change;
    expect(c.warnings.filter((w) => w.kind === "unlisted")).toEqual([]);
  });

  it("says nothing when the change lists them", () => {
    const { repo, publish } = setup();
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    pkg.dependencies.stripe = "^14.0.0";
    writeFileSync(join(repo, "package.json"), JSON.stringify(pkg, null, 2));
    writeFileSync(join(repo, "backend/pay.js"), "export const key = process.env.STRIPE_SECRET_KEY;\n");
    const c = publish({ files: ["backend/pay.js", "package.json"], env: [envItem], dependencies: [{ name: "stripe", action: "added" }] }).change;
    expect(c.warnings.filter((w) => w.kind === "unlisted")).toEqual([]);
  });
});
