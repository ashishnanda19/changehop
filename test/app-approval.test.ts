// Phase 13, step 13a: the Mac app's way to approve must not be a new door.
// Nothing here signs with a real Secure Enclave key: a P-256 key made in Node stands in for it.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTIONS } from "../src/app/actions.js";
import { READS } from "../src/app/reads.js";
import { PROTOCOL } from "../src/app/serve.js";
import { main } from "../src/cli/main.js";
import { appKeyFile } from "../src/core/appkey.js";
import { setPassphrase, untrustedApprovals } from "../src/core/approval.js";
import { loadChange } from "../src/core/changes.js";
import { listUpdates } from "../src/core/updates.js";
import { App, makeKey, project, ready, sign } from "./app-helpers.js";
import { BIN } from "./run-helpers.js";

const PASS = "correct horse battery";
const HIDDEN = /Zebra|Giraffe|okapi/;

const status = (m: ReturnType<typeof project>, seq = 1) => loadChange(m.db, seq)!.status;

describe("an agent with a shell, using the app's interface", () => {
  it.each([{ CLAUDECODE: "1" }, { CHANGEHOP_AGENT: "codex" }])("cannot start it in a shell changehop knows (%o)", async (mark) => {
    const m = project();
    let out = "";
    const code = await main(["app", "serve"], { cwd: m.repo, env: { ...m.env, ...mark }, out: (t) => (out += t), err: (t) => (out += t) });
    expect(code).toBe(1);
    expect(out).toContain("run from a coding agent's shell");
  });

  it("gets counts and nothing a waiting change says, from every call, over the real process", async () => {
    const m = project();
    m.publish();
    const child = spawn(process.execPath, [BIN, "app", "serve"], { cwd: m.repo, env: m.env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const say = (call: string, params = {}, id: number | string = call) => child.stdin.write(JSON.stringify({ id, call, project: m.repo, params }) + "\n");
    say("hello", { protocol: PROTOCOL });
    say("projects");
    for (const call of [...Object.keys(READS), "brief", "request.add", "decision.add", "memory.keep", "story.keep", "capture", "notifications"]) say(call, { id: "c1", to: "cursor", from: "claude-code", on: true, agent: "cursor", text: "x" });
    for (const action of Object.keys(ACTIONS).filter((a) => a !== "pair")) say("begin", { action, params: { id: "c1", ref: "d1", seen: "x", to: "all" } }, `begin ${action}`);
    say("begin", { action: "unlock" }, "begin unlock");
    child.stdin.end();
    expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
    expect(err).toBe("");
    const answers = new Map(out.trim().split("\n").map((l) => JSON.parse(l)).map((a) => [a.id, a]));
    expect(out).not.toMatch(HIDDEN);
    expect(answers.get("summary")).toEqual({ id: "summary", ok: true, result: { mode: "manual", waiting: 1, running: 0, failed: 0, locked: true } });
    for (const [name, read] of Object.entries(READS)) expect([name, answers.get(name)?.ok]).toEqual([name, read.locked]);
    for (const name of ["brief", "request.add", "decision.add", "memory.keep", "story.keep", "capture", "notifications", "begin unlock", "begin approve", "begin mode.automatic", "begin project.remove"]) expect([name, answers.get(name)?.ok]).toEqual([name, false]);
    expect(status(m)).toBe("pending");
  });

  it("cannot use a paired app's process: another process is locked, and only the key can unlock it", async () => {
    const m = project();
    m.publish();
    await ready(m);
    const other = new App(m.env);
    await other.hello();
    await expect(other.call("change", m.repo, { id: "c1" })).rejects.toThrow("changehop is locked");
    await expect(other.begin("approve", m.repo, { id: "c1", seen: "x" })).rejects.toThrow("changehop is locked");
    await expect(other.act("unlock", null)).rejects.toThrow("The signature does not match");
    await expect(other.call("change", m.repo, { id: "c1" })).rejects.toThrow("changehop is locked");
    expect(other.sent.join("\n")).not.toMatch(HIDDEN);
  });

  it("cannot pair a key of its own once the person's is paired, not even after deleting the file or the row", async () => {
    const m = project();
    const app = await ready(m);
    const other = new App(m.env);
    await other.hello();
    await expect(other.pair(m.repo)).rejects.toThrow("already paired with another app key");
    // It can write in the project: swapping the key there makes the two copies differ.
    m.db.prepare("UPDATE app_key SET public_key = ?").run(other.key.publicKey);
    await expect(other.act("unlock", null)).rejects.toThrow("The signature does not match");
    await expect(app.call("change", m.repo, { id: "c1" })).rejects.toThrow("not the one paired on this Mac");
    m.db.prepare("DELETE FROM app_key").run();
    await expect(other.pair(m.repo)).rejects.toThrow("already paired with another app key");
    // Without the file, the project's copy still refuses it.
    m.db.prepare("INSERT INTO app_key (id, public_key, paired_at) VALUES (1, ?, 'then')").run(app.key.publicKey);
    rmSync(appKeyFile(m.env));
    await expect(other.pair(m.repo)).rejects.toThrow("already paired with another app key");
  });

  it("cannot name a folder the person did not set up, or say hello for another version", async () => {
    const m = project();
    const app = new App(m.env);
    await expect(app.call("projects")).rejects.toThrow("say hello first");
    await expect(app.call("hello", null, { protocol: 99 })).rejects.toMatchObject({ problem: expect.stringContaining("do not fit together"), next: expect.stringContaining("Update changehop:") });
    await expect(app.call("hello", null, { protocol: 0 })).rejects.toMatchObject({ next: "Update the changehop app." });
    await app.hello();
    await expect(app.call("summary", "/")).rejects.toThrow("does not know this project");
    await expect(app.call("begin", m.repo, { action: "constructor" })).rejects.toThrow("does not know the action");
    await expect(app.call("toString", m.repo)).rejects.toThrow("does not know the call");
  });
});

describe("a signature", () => {
  it("approves exactly one change, once", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const b = await app.begin("approve", m.repo, { id: "c1", seen, to: "all" });
    expect(JSON.parse(b.challenge)).toMatchObject({ action: "approve", project: m.repo, params: { id: "c1", over: [] }, seen });
    const signature = sign(app.key, b.challenge);
    const r = await app.call("confirm", null, { nonce: b.nonce, signature });
    expect(r.text).toContain("Approved c1.");
    expect(status(m)).toBe("approved");
    await expect(app.call("confirm", null, { nonce: b.nonce, signature })).rejects.toThrow("already used");
  });

  it("does not count when it is another key's, for another action, altered, or missing, and a wrong try spends the challenge", async () => {
    const m = project();
    m.publish();
    m.publish();
    const app = await ready(m);
    const one = await app.call("change", m.repo, { id: "c1" });
    const two = await app.call("change", m.repo, { id: "c2" });
    const refuse = async (make: (b: { challenge: string }) => unknown) => {
      const b = await app.begin("approve", m.repo, { id: "c2", seen: two.seen });
      await expect(app.call("confirm", null, { nonce: b.nonce, signature: make(b) })).rejects.toThrow("signature does not match");
      await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("already used");
    };
    const forOne = await app.begin("reject", m.repo, { id: "c1", seen: one.seen });
    await refuse(() => sign(app.key, forOne.challenge));
    await refuse((b) => sign(makeKey(), b.challenge));
    await refuse((b) => sign(app.key, b.challenge.replace('"c2"', '"c1"')));
    await refuse(() => undefined);
    await refuse(() => "");
    expect([status(m, 1), status(m, 2)]).toEqual(["pending", "pending"]);
  });

  it("is too late after two minutes", async () => {
    const m = project();
    m.publish();
    let now = Date.now();
    const app = await ready(m, { now: () => now });
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const b = await app.begin("approve", m.repo, { id: "c1", seen });
    now += 121_000;
    await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("too old");
    expect(status(m)).toBe("pending");
  });

  it("stops counting when the person unpairs, in this process too", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const b = await app.begin("approve", m.repo, { id: "c1", seen });
    const io = { cwd: m.repo, env: m.env, interactive: true, out: () => {}, err: () => {} };
    expect(await main(["app", "unpair"], { ...io, env: { ...m.env, CLAUDECODE: "1" }, ask: async () => "y" })).toBe(1);
    expect(await main(["app", "unpair"], { ...io, ask: async () => "y" })).toBe(0);
    await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("not paired with this project");
    await expect(app.call("changes", m.repo)).rejects.toThrow("not paired with this project");
    expect(status(m)).toBe("pending");
    // A new key can be paired now.
    const next = new App(m.env);
    await next.hello();
    await next.pair(m.repo);
    expect((await next.call("changes", m.repo)).waiting).toHaveLength(1);
  });
});

describe("a change that is not what the person looked at", () => {
  const cases: Array<[string, (m: ReturnType<typeof project>) => void]> = [
    ["was edited", (m) => m.db.prepare("UPDATE changes SET summary = 'Something else.' WHERE seq = 1").run()],
    ["had an endpoint edited", (m) => m.db.prepare("UPDATE change_endpoints SET response_shape = '{ b: string }' WHERE change_seq = 1").run()],
    ["is contradicted now", (m) => m.publish({ endpoints: [{ method: "GET", path: "/api/okapi1", request_shape: "none", response_shape: "{ a: number }", breaking: true }] }, "cursor")],
    ["goes to other agents now", (m) => m.db.prepare("INSERT INTO agents (id, display_name, registered_at) SELECT 'nova', 'Nova', registered_at FROM agents LIMIT 1").run()],
  ];
  it.each(cases)("is refused before signing and after signing: it %s", async (_, alter) => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const b = await app.begin("approve", m.repo, { id: "c1", seen });
    alter(m);
    await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("c1 changed after you looked at it");
    await expect(app.begin("reject", m.repo, { id: "c1", seen })).rejects.toThrow("c1 changed after you looked at it");
    expect(status(m)).toBe("pending");
  });

  it("is refused when it was merged into a newer one", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    const b = await app.begin("approve", m.repo, { id: "c1", seen });
    m.publish({ endpoints: [{ method: "GET", path: "/api/okapi1", request_shape: "none", response_shape: "{ a: string; c: string }", breaking: false }] });
    await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("c1 changed after you looked at it");
    expect(loadChange(m.db, 1)!.approvedAt).toBeNull();
  });
});

describe("the approval passphrase", () => {
  it("is needed for the approval too, and is kept nowhere", async () => {
    const m = project();
    m.publish();
    const app = await ready(m);
    await app.act("passphrase.set", m.repo, {}, { newPassphrase: PASS });
    const { seen } = await app.call("change", m.repo, { id: "c1" });
    expect((await app.begin("approve", m.repo, { id: "c1", seen })).passphrase).toBe(true);
    await expect(app.act("approve", m.repo, { id: "c1", seen, to: "all" })).rejects.toThrow("An approval passphrase is set");
    await expect(app.act("approve", m.repo, { id: "c1", seen, to: "all" }, { passphrase: "not the one I set" })).rejects.toThrow("not the approval passphrase");
    expect(status(m)).toBe("pending");
    await app.act("approve", m.repo, { id: "c1", seen, to: "all" }, { passphrase: PASS });
    expect(untrustedApprovals(m.db)).toEqual([]);
    expect(listUpdates(m.db, "cursor").map((u) => u.id)).toEqual(["c1"]);
    expect(app.sent.join("\n")).not.toContain(PASS);
    for (const dir of [join(m.repo, ".changehop"), m.env.CHANGEHOP_KEYS_DIR!, m.env.CHANGEHOP_STATE_DIR!]) {
      for (const f of readdirSync(dir)) if (statSync(join(dir, f)).isFile()) expect(readFileSync(join(dir, f)).includes(PASS)).toBe(false);
    }
    await expect(app.act("passphrase.off", m.repo, {}, { passphrase: "not the one I set" })).rejects.toThrow("not the approval passphrase");
    await app.act("passphrase.off", m.repo, {}, { passphrase: PASS });
    expect((await app.call("settings", m.repo)).passphrase).toBe(false);
  });

  it("stops a key somebody else paired from approving anything", async () => {
    const m = project();
    m.publish();
    setPassphrase(m.db, PASS, null);
    const thief = new App(m.env);
    await thief.hello();
    await expect(thief.pair(m.repo)).rejects.toThrow("An approval passphrase is set");
    await expect(thief.pair(m.repo, { passphrase: "a guess at the words" })).rejects.toThrow("not the approval passphrase");
    expect(existsSync(appKeyFile(m.env))).toBe(false);
    await expect(thief.call("changes", m.repo)).rejects.toThrow("not paired");
  });
});

describe("pairing", () => {
  it("keeps only the public key, in both places, readable by the person only, and tells them", async () => {
    const m = project();
    const log = join(m.env.CHANGEHOP_STATE_DIR!, "shown.txt");
    const script = join(m.env.CHANGEHOP_STATE_DIR!, "notify.sh");
    writeFileSync(script, `#!/bin/sh\necho "$1 $2" >> "${log}"\n`, { mode: 0o755 });
    m.env.CHANGEHOP_NOTIFY_COMMAND = script;
    const app = await ready(m);
    const file = JSON.parse(readFileSync(appKeyFile(m.env), "utf8"));
    expect(file).toEqual({ publicKey: app.key.publicKey, pairedAt: expect.any(String) });
    expect(statSync(appKeyFile(m.env)).mode & 0o077).toBe(0);
    expect(m.db.prepare("SELECT public_key FROM app_key").get()).toEqual({ public_key: app.key.publicKey });
    expect(readFileSync(log, "utf8")).toContain("an app was paired");
    const doctor = await app.call("doctor", m.repo);
    expect(JSON.stringify(doctor)).toContain("Mac app: paired since");
  });

  it("is per project: a second one shows counts until it is paired too", async () => {
    const one = project();
    const two = project({ env: one.env });
    two.publish();
    const app = await ready(one);
    expect(await app.call("summary", two.repo)).toMatchObject({ locked: true, waiting: 1 });
    await expect(app.call("changes", two.repo)).rejects.toThrow("not paired with this project");
    await app.pair(two.repo);
    expect((await app.call("changes", two.repo)).waiting).toHaveLength(1);
  });

  it("takes only a P-256 key, and only one that signs for itself", async () => {
    const m = project();
    const app = new App(m.env);
    await app.hello();
    await expect(app.begin("pair", m.repo, { publicKey: "AAAA" })).rejects.toThrow("cannot use");
    const b = await app.begin("pair", m.repo, { publicKey: makeKey().publicKey });
    await expect(app.call("confirm", null, { nonce: b.nonce, signature: sign(app.key, b.challenge) })).rejects.toThrow("signature does not match");
    expect(existsSync(appKeyFile(m.env))).toBe(false);
  });
});
