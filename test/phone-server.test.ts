// Phase 26: the phone's page. What it shows before and after the unlock, what a yes needs, and who cannot make one.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ACTIONS } from "../src/app/actions.js";
import { PHONE_ACTIONS, PHONE_CALLS } from "../src/app/phone.js";
import { READS } from "../src/app/reads.js";
import { getMode } from "../src/core/auto.js";
import { loadChange } from "../src/core/changes.js";
import { rememberProject } from "../src/core/install.js";
import { loadJob } from "../src/core/jobs.js";
import { forgetPhone, joinPhone, openAlerts, phoneState, readPhone, writePhone, type Phone } from "../src/core/phone.js";
import { takeYes } from "../src/core/steps.js";
import { reportWork, setCapture } from "../src/core/work.js";
import { Pairing, type Offer } from "../src/phone/pairing.js";
import { LOCK_MS, startPhoneServer, type PhoneServer, type PhoneServerOptions } from "../src/phone/server.js";
import { runPhone } from "../src/phone/service.js";
import { project, type Made } from "./app-helpers.js";
import { git, tempDir, until, writeFile } from "./helpers.js";
import { changehop, plan, PRICE, run, shop, type Shop } from "./jobshop.js";
import { ADDRESS, pageFiles, pair, passkey, PhonePage } from "./phone-helpers.js";

const open: PhoneServer[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});
const serve = async (env: NodeJS.ProcessEnv, more: Partial<PhoneServerOptions> = {}) => {
  const s = await startPhoneServer({ env, address: ADDRESS, port: 0, files: pageFiles(), ...more });
  open.push(s);
  return s;
};

async function paired(made: Made = project(), more: Partial<PhoneServerOptions> = {}) {
  const key = passkey(ADDRESS);
  joinPhone(made.db, pair(made.env, key));
  const server = await serve(made.env, more);
  return { ...made, key, server, page: new PhonePage(server.port, key) };
}

describe("before the unlock", () => {
  it("the page and every call show nothing of the person's projects", async () => {
    const s = await paired();
    s.publish();
    const html = await s.page.ask("GET", "/");
    expect(html.status).toBe(200);
    expect(html.headers["set-cookie"]).toBeUndefined();
    expect(html.headers["content-security-policy"]).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    expect(await s.page.call("hello", null, { protocol: 1 })).toEqual({ unlocked: false });
    for (const call of [...PHONE_CALLS, "alerts", "alerts.on", "summary", "project.plan"]) {
      const a = await s.page.raw(call, s.repo, { id: "c1", folder: s.repo });
      expect(a.ok, call).toBe(false);
      expect(JSON.stringify(a)).not.toMatch(/zebra|giraffe|okapi|claude/i);
    }
    for (const action of PHONE_ACTIONS) if (action !== "unlock") await expect(s.page.begin(action, s.repo, { id: "c1" }), action).rejects.toThrow(/locked/);
    expect((await s.page.ask("GET", "/events", { "Sec-Fetch-Site": "same-origin" })).status).toBe(403);
    // Stop needs the unlock here: anybody on the network can reach this page.
    await expect(s.page.call("stop", s.repo)).rejects.toThrow(/locked/);
  });

  it("answers only its own page at its own address", async () => {
    const s = await paired();
    expect((await s.page.ask("GET", "/", { Host: "127.0.0.1" })).status).toBe(421);
    expect((await s.page.ask("GET", "/", { Host: "evil.example" })).status).toBe(421);
    await expect(s.page.raw("hello", null, {}, { Origin: "https://evil.example" })).rejects.toThrow(/403/);
    await expect(s.page.raw("hello", null, {}, { "Sec-Fetch-Site": "cross-site" })).rejects.toThrow(/403/);
    await expect(s.page.raw("hello", null, {}, { "Content-Type": "text/plain" })).rejects.toThrow(/415/);
    expect((await s.page.ask("GET", "/../package.json")).status).toBe(404);
    expect((await s.page.ask("GET", "/assets/phone.js")).status).toBe(200);
    expect((await s.page.ask("PUT", "/")).status).toBe(405);
  });
});

describe("with the paired phone", () => {
  it("shows what waits after the unlock, and approves only with a signature for exactly that", async () => {
    const s = await paired();
    const c = s.publish();
    const first = await s.page.raw("hello", null, { protocol: 1 });
    expect(first.ok).toBe(true);
    const before = s.page.cookie;
    await s.page.act("unlock");
    expect(s.page.cookie).not.toBe(before);
    const { projects } = await s.page.call("projects");
    expect(projects).toMatchObject([{ path: s.repo, waiting: 1 }]);
    const shown = await s.page.call("change", s.repo, { id: "c1" });
    expect(shown.summary).toContain("Zebra");
    const b = await s.page.begin("approve", s.repo, { id: "c1", seen: shown.seen });
    expect(b).toMatchObject({ rpId: "mac.tail1234.ts.net", credential: s.key.credential });
    // The page has to show the sentence the yes is for.
    await expect(s.page.call("confirm", null, { nonce: b.nonce, say: "Reject c1.", signature: s.key.signChallenge(b.challenge) })).rejects.toThrow(/not what changehop asked/);
    expect(loadChange(s.db, c.seq)!.status).toBe("pending");
    const done = await s.page.act("approve", s.repo, { id: "c1", seen: shown.seen });
    expect(done.text).toMatch(/c1/);
    expect(loadChange(s.db, c.seq)!.status).toBe("approved");
  });

  it("rejects with a note, and refuses a yes to what changed since", async () => {
    const s = await paired();
    s.publish();
    s.publish();
    await s.page.unlock();
    await s.page.act("reject", s.repo, { id: "c1", seen: (await s.page.call("change", s.repo, { id: "c1" })).seen, note: "Use cents" });
    expect(loadChange(s.db, 1)).toMatchObject({ status: "rejected" });
    await expect(s.page.act("approve", s.repo, { id: "c2", seen: "other" })).rejects.toThrow();
    expect(loadChange(s.db, 2)!.status).toBe("pending");
  });

  it("a program on the Mac cannot make the same approval", async () => {
    const s = await paired();
    s.publish();
    await s.page.unlock();
    const seen = (await s.page.call("change", s.repo, { id: "c1" })).seen;
    const pending = () => expect(loadChange(s.db, 1)!.status).toBe("pending");
    // Without the unlocked phone's cookie it is at a locked page, whatever it sends.
    const program = new PhonePage(s.server.port, passkey(ADDRESS));
    await program.call("hello", null, { protocol: 1 });
    await expect(program.begin("approve", s.repo, { id: "c1", seen })).rejects.toThrow(/locked/);
    await expect(program.act("unlock")).rejects.toThrow(/did not come from the phone/);
    // Even with the cookie, a yes needs the phone's key: another key, no key, or an old signature do not do.
    program.cookie = s.page.cookie;
    await expect(program.act("approve", s.repo, { id: "c1", seen })).rejects.toThrow(/did not come from the phone/);
    pending();
    const b = await s.page.begin("approve", s.repo, { id: "c1", seen });
    const old = s.key.signChallenge(b.challenge);
    await expect(s.page.call("confirm", null, { nonce: b.nonce, say: b.say })).rejects.toThrow(/did not come/);
    const c = await s.page.begin("approve", s.repo, { id: "c1", seen });
    await expect(s.page.call("confirm", null, { nonce: c.nonce, say: c.say, signature: old })).rejects.toThrow(/did not come/);
    // A touch without a face, a finger or the passcode is no person.
    const d = await s.page.begin("approve", s.repo, { id: "c1", seen });
    await expect(s.page.call("confirm", null, { nonce: d.nonce, say: d.say, signature: s.key.signChallenge(d.challenge, { flags: 0x01 }) })).rejects.toThrow(/did not come/);
    // Each is spent by its first use.
    const e = await s.page.begin("approve", s.repo, { id: "c1", seen });
    await expect(s.page.call("confirm", null, { nonce: e.nonce, say: e.say })).rejects.toThrow();
    await expect(s.page.call("confirm", null, { nonce: e.nonce, say: e.say, signature: s.key.signChallenge(e.challenge) })).rejects.toThrow(/already used/);
    pending();
    // A key a program writes into the file only does not count, and locks the page.
    writePhone({ ...readPhone(s.env)!, publicKey: Buffer.from(program.key.publicKey, "base64url").toString("base64") }, s.env);
    expect(phoneState(s.db, s.env)).toBe("mismatch");
    await expect(s.page.call("projects")).rejects.toThrow(/locked/);
    await program.act("unlock");
    expect((await program.call("projects")).projects).toEqual([]);
    await expect(program.call("change", s.repo, { id: "c1" })).rejects.toThrow(/not on for this project/);
    await expect(program.begin("approve", s.repo, { id: "c1", seen })).rejects.toThrow(/not on for this project/);
    pending();
  });

  it("does only what the phone is for", async () => {
    const s = await paired();
    await s.page.unlock();
    for (const action of Object.keys(ACTIONS)) if (!PHONE_ACTIONS.has(action)) await expect(s.page.begin(action, s.repo, {}), action).rejects.toThrow(/not for the phone/);
    for (const call of [...Object.keys(READS), "project.add", "project.forget", "repair", "test", "notifications", "capture", "brief"]) if (!PHONE_CALLS.has(call)) await expect(s.page.call(call, s.repo, {}), call).rejects.toThrow(/not for the phone/);
    expect(getMode(s.db)).toBe("manual");
  });

  it("sees only the projects it is on for", async () => {
    const s = await paired();
    const other = project({ env: s.env });
    other.publish();
    await s.page.unlock();
    expect((await s.page.call("projects")).projects.map((p: { path: string }) => p.path)).toEqual([s.repo]);
    await expect(s.page.call("changes", other.repo)).rejects.toThrow(/not on for this project/);
    await expect(s.page.call("stop", other.repo)).rejects.toThrow(/not on for this project/);
  });

  it("locks after a while without use, on its own button, and when the phone is unpaired", async () => {
    let at = Date.now();
    const s = await paired(project(), { now: () => at });
    await s.page.unlock();
    // The page asking again by itself is not use.
    for (let i = 0; i < 4; i++) {
      at += LOCK_MS / 4 - 1;
      expect((await s.page.raw("projects", null, {}, {}, { quiet: true })).ok).toBe(true);
    }
    at += 1000;
    await expect(s.page.call("projects")).rejects.toThrow(/hello|locked/);
    await s.page.unlock();
    await s.page.call("lock");
    await expect(s.page.call("projects")).rejects.toThrow(/hello|locked/);
    await s.page.unlock();
    forgetPhone(s.env);
    await expect(s.page.call("projects")).rejects.toThrow(/locked/);
  });

  it("tells an open page that something changed, and nothing about it", async () => {
    const s = await paired();
    await s.page.unlock();
    await s.page.call("projects");
    void s.page.ask("GET", "/events", { "Sec-Fetch-Site": "same-origin" }).catch(() => undefined);
    await until(() => s.page.seen.length > 0, "an open stream");
    s.publish();
    s.server.tick();
    await until(() => s.page.seen.join("").includes("data:"), "news");
    expect(s.page.seen.join("")).not.toMatch(/zebra|giraffe|bridge/i);
  });
});

/** The job shop, in a project list of its own and with the phone on. */
async function shopWithPhone() {
  const s = shop();
  Object.assign(s.env, { CHANGEHOP_KEYS_DIR: tempDir(), CHANGEHOP_STATE_DIR: tempDir() });
  rememberProject(s.env, s.repo, s.repo);
  const key = passkey(ADDRESS);
  joinPhone(s.db, pair(s.env, key));
  const server = await serve(s.env);
  const page = await new PhonePage(server.port, key).unlock();
  return { s, page, key };
}

describe("the next step and the job", () => {
  async function ready(s: Shop) {
    setCapture(s.db, true);
    expect((await changehop(s, ["next", "antigravity"])).code).toBe(0);
    const hook = (event: string, input: object) => changehop(s, ["hook", event, "--agent", "claude-code", "--worktree", s.repo], [], { input: { session_id: "one", ...input } });
    await hook("prompt", { hook_event_name: "UserPromptSubmit", prompt: "Write the prices" });
    writeFile(join(s.repo, "price.js"), PRICE);
    reportWork({ db: s.db, agentId: "claude-code", worktree: s.repo }, { items: [{ request: "q1", did: "Wrote the prices.", files: ["price.js"] }] });
    await hook("stop", { hook_event_name: "Stop", stop_hook_active: true });
    await changehop(s, ["receipt-run", "1"]);
  }

  it("a yes on the phone starts the next agent, once, from the code the person saw", async () => {
    const { s, page } = await shopWithPhone();
    await expect(page.call("phone.next", s.repo)).rejects.toThrow(/No next step/);
    await ready(s);
    const home = await page.call("phone.home", s.repo);
    expect(home.next).toMatchObject({ to: { id: "antigravity" } });
    expect(home.receipts[0].asked).toEqual(["Write the prices"]);
    const next = await page.call("phone.next", s.repo);
    expect(next.how.map((x: { text: string }) => x.text).join("\n")).toMatch(/branch/);
    // The code moved on after the person looked.
    writeFile(join(s.repo, "price.js"), PRICE + "\n");
    await expect(page.act("next.start", s.repo, { seq: next.seq, seen: next.seen })).rejects.toThrow(/changed after you looked/);
    expect(takeYes(s.db, next.seq)).toBeNull();
    const again = await page.call("phone.next", s.repo);
    expect((await page.act("next.start", s.repo, { seq: again.seq, seen: again.seen })).text).toMatch(/is starting/);
    // Tests start nothing in the background: this is the process the yes would start.
    const r = await changehop(s, ["next-run", String(again.seq)], [], { env: { FAKE_JOB: "{}" } });
    expect(r.out).not.toMatch(/said yes/);
    expect((await changehop(s, ["next-run", String(again.seq)])).code).toBe(1);
  });

  it("shows a job, allows a step that waits, and stops it", async () => {
    const { s, page } = await shopWithPhone();
    await expect(page.call("phone.job", s.repo)).rejects.toThrow(/no job/);
    await plan(s, ["antigravity: Write price.js", "antigravity: Write day.js"]);
    await run(s, { 1: [{ "package.json": '{"type":"module","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1.0.0"}}\n', "price.js": PRICE }] });
    const job = await page.call("phone.job", s.repo);
    expect(job.list.map((x: { status: string }) => x.status)).toEqual(["question", "skipped"]);
    expect(job.asks).toBe(1);
    expect(job.list[0].allow).toMatch(/\w/);
    expect(job.list[1].allow).toBeNull();
    await expect(page.act("job.allow", s.repo, { job: 1, step: 1, seen: "x" })).rejects.toThrow(/changed after you looked/);
    await expect(page.act("job.allow", s.repo, { job: 1, step: 2, seen: job.list[1].allow })).rejects.toThrow();
    expect((await page.act("job.allow", s.repo, { job: 1, step: 1, seen: job.list[0].allow })).text).toMatch(/goes on/);
    expect(s.steps()[0]!.allowedAt).not.toBeNull();
    expect(loadJob(s.db)!.status).toBe("running");
    await page.call("stop", s.repo);
    expect(loadJob(s.db)!.status).toBe("stopped");
    expect(git(s.repo, "branch", "--list", "main")).toMatch(/main/);
  });
});

describe("pairing", () => {
  const start = async (yes: (offer: Offer) => boolean | Promise<boolean>, clock?: () => number) => {
    const made = project();
    const offers: Offer[] = [];
    const pairing = new Pairing(ADDRESS, "Mac", async (o) => (offers.push(o), yes(o)), clock);
    const server = await serve(made.env, { pairing });
    const key = passkey(ADDRESS);
    return { ...made, offers, pairing, key, page: new PhonePage(server.port, key) };
  };

  it("takes one phone that signs with its new key, after the person compared the numbers", async () => {
    let answer!: (yes: boolean) => void;
    const p = await start(() => new Promise<boolean>((r) => (answer = r)));
    const k = { key: p.pairing.key };
    const begun = await p.page.call("pair.begin", null, k);
    expect(begun.rp).toEqual({ id: "mac.tail1234.ts.net", name: "changehop" });
    const { challenge } = await p.page.call("pair.offer", null, { ...k, publicKey: p.key.publicKey, credential: p.key.credential });
    const { code } = await p.page.call("pair.sign", null, { ...k, signature: p.key.signChallenge(challenge) });
    expect(code).toMatch(/^\d{4}$/);
    expect(p.offers).toMatchObject([{ code, credential: p.key.credential }]);
    expect((await p.page.call("pair.state", null, k)).state).toBe("comparing");
    // Nothing is kept by the server itself, and a second phone comes too late.
    expect(readPhone(p.env)).toBeNull();
    await expect(p.page.call("pair.begin", null, k)).rejects.toThrow(/does not work any more/);
    answer(true);
    await new Promise((r) => setTimeout(r, 0));
    expect((await p.page.call("pair.state", null, k)).state).toBe("paired");
  });

  it("refuses another link, an old one, and a signature by another key", async () => {
    let at = 0;
    const p = await start(() => true, () => at);
    const k = { key: p.pairing.key };
    await expect(p.page.call("pair.begin", null, { key: "x" })).rejects.toThrow(/does not work any more/);
    await expect(p.page.call("pair.offer", null, { ...k, publicKey: "zz", credential: "a" })).rejects.toThrow(/cannot use/);
    const { challenge } = await p.page.call("pair.offer", null, { ...k, publicKey: p.key.publicKey, credential: p.key.credential });
    await expect(p.page.call("pair.sign", null, { ...k, signature: passkey(ADDRESS).signChallenge(challenge) })).rejects.toThrow(/does not fit/);
    expect(p.offers).toEqual([]);
    at = 11 * 60_000;
    await expect(p.page.call("pair.begin", null, k)).rejects.toThrow(/does not work any more/);
  });

  it("is only there while the terminal waits for it", async () => {
    const s = await paired();
    await expect(s.page.call("pair.begin", null, { key: "x" })).rejects.toThrow(/does not wait for a phone/);
  });
});

describe("the process that serves it", () => {
  const TARGET = { endpoint: "https://web.push.apple.com/abc", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };

  it("sends one alert of each kind for all projects, with nothing about them, and says when the phone is gone", async () => {
    const s = project();
    const key = passkey(ADDRESS);
    joinPhone(s.db, pair(s.env, key, { alerts: TARGET }));
    s.publish();
    s.publish();
    expect(openAlerts(s.db)).toHaveLength(2);
    const sent: Array<{ url: string; body: string }> = [];
    let status = 503;
    const post = (async (url: string, init: RequestInit) => (sent.push({ url, body: Buffer.from(init.body as Uint8Array).toString("latin1") + JSON.stringify(init.headers) }), new Response(null, { status }))) as unknown as typeof fetch;
    const once = (n: number) => runPhone({ env: s.env, files: pageFiles(), post, tick: 5, until: () => sent.length >= n && readPhone(s.env)!.lastAlert !== null });
    await once(1);
    // The service was not there: it is kept for later.
    expect(openAlerts(s.db)).toHaveLength(2);
    expect(readPhone(s.env)!.lastAlert).toMatchObject({ ok: false });
    status = 201;
    await once(2);
    expect(openAlerts(s.db)).toHaveLength(0);
    expect(readPhone(s.env)!.lastAlert).toMatchObject({ ok: true, error: null });
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toMatch(/zebra|giraffe|claude/i);
    status = 410;
    s.publish();
    await once(3);
    expect(readPhone(s.env)!.alerts).toBeNull();
    expect(existsSync(join(s.env.CHANGEHOP_STATE_DIR!, "phone.json"))).toBe(false);
  });

  it("keeps nothing for a phone whose alerts are off", async () => {
    const s = project();
    joinPhone(s.db, pair(s.env, passkey(ADDRESS)));
    s.publish();
    expect(openAlerts(s.db)).toHaveLength(1);
    let n = 0;
    await runPhone({ env: s.env, files: pageFiles(), tick: 5, post: (async () => { throw new Error("sent"); }) as unknown as typeof fetch, until: () => ++n > 3 });
    expect(openAlerts(s.db)).toHaveLength(0);
  });

  it("ends when the phone is on for no project", async () => {
    const s = project();
    pair(s.env, passkey(ADDRESS));
    await runPhone({ env: s.env, files: pageFiles(), tick: 5 });
    forgetPhone(s.env);
    await runPhone({ env: s.env, files: pageFiles(), tick: 5 });
  });

  it("the page turns alerts on and off, only for a push service it knows", async () => {
    const s = await paired();
    await s.page.unlock();
    expect(await s.page.call("alerts")).toMatchObject({ on: false, key: (readPhone(s.env) as Phone).vapid.publicKey });
    await expect(s.page.call("alerts.on", null, { subscription: { ...TARGET, endpoint: "https://evil.example/a" } })).rejects.toThrow(/does not know the push service/);
    expect(await s.page.call("alerts.on", null, { subscription: TARGET })).toMatchObject({ on: true, by: "Apple" });
    expect(readPhone(s.env)!.alerts).toEqual(TARGET);
    expect(await s.page.call("alerts.off")).toMatchObject({ on: false });
  });
});
