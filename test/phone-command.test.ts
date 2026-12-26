// Phase 26: `changehop phone`, with a stand-in for Tailscale's command line.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { phone } from "../src/cli/phone.js";
import { joinPhone, phoneFile, phoneState, readPhone, updatePhone } from "../src/core/phone.js";
import { serve, tailnetName } from "../src/phone/tailscale.js";
import { project } from "./app-helpers.js";
import { tempDir } from "./helpers.js";
import { ADDRESS, pageFiles, pair, passkey, PhonePage } from "./phone-helpers.js";

/** Keeps what is served in a file, as Tailscale's own does. FAKE_TS: "off", "https" (https not turned on), "funnel". */
const TAILSCALE = `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv.slice(2), file = process.env.FAKE_TS_STATE, mode = process.env.FAKE_TS || "";
fs.appendFileSync(file + ".log", args.join(" ") + "\\n");
const at = "mac.tail1234.ts.net:7443", now = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
if (args[0] === "status") console.log(JSON.stringify(mode === "off" ? { BackendState: "Stopped" } : { BackendState: "Running", Self: { DNSName: "Mac.tail1234.ts.net." } }));
else if (args[1] === "status") console.log(JSON.stringify({ ...now, ...(mode === "funnel" ? { AllowFunnel: { [at]: true } } : {}) }));
else if (args.at(-1) === "off") fs.rmSync(file, { force: true });
else if (mode === "https") { console.log("Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n  https://login.tailscale.com/f/serve?node=abc\\n"); process.exit(1); }
else fs.writeFileSync(file, JSON.stringify({ TCP: { 7443: { HTTPS: true } }, Web: { [at]: { Handlers: { "/": { Proxy: args.at(-1) } } } } }));
`;

function setup(mode = "") {
  const made = project();
  const bin = tempDir();
  writeFileSync(join(bin, "tailscale"), TAILSCALE);
  chmodSync(join(bin, "tailscale"), 0o755);
  Object.assign(made.env, { PATH: `${bin}:${made.env.PATH}`, FAKE_TS_STATE: join(bin, "state"), FAKE_TS: mode, CHANGEHOP_NO_APPS: "1", CHANGEHOP_NOTIFY_COMMAND: join(bin, "notify") });
  writeFileSync(join(bin, "notify"), `#!/bin/sh\nprintf '%s | ' "$@" >> ${join(bin, "notices.txt")}\n`);
  chmodSync(join(bin, "notify"), 0o755);
  const served = () => (existsSync(join(bin, "state")) ? (JSON.parse(readFileSync(join(bin, "state"), "utf8")) as { Web: Record<string, { Handlers: Record<string, { Proxy: string }> }> }).Web["mac.tail1234.ts.net:7443"]!.Handlers["/"]!.Proxy : null);
  return { ...made, bin, served, notices: () => (existsSync(join(bin, "notices.txt")) ? readFileSync(join(bin, "notices.txt"), "utf8") : "") };
}
type Made = ReturnType<typeof setup>;

/** The command, and what the phone does once the terminal shows the link. */
async function run(s: Made, args: string[], answers: Array<string | ((question: string) => string)> = [], onLink?: (link: URL) => Promise<unknown>, more: { env?: Record<string, string>; values?: { address?: string; port?: string }; post?: typeof fetch } = {}) {
  let out = "";
  let phoneSide: Promise<unknown> | null = null;
  const io = {
    cwd: s.repo, env: { ...s.env, ...more.env }, interactive: true, terminalInput: true, color: false, askSecret: async () => "",
    out: (t: string) => {
      out += t;
      const link = t.match(/https:\/\/\S+\/pair#\S+/)?.[0];
      if (link && onLink) phoneSide = onLink(new URL(link)).catch((e: Error) => { throw (console.log("PHONE", e), e); });
    },
    ask: async (q: string) => ((out += q), ((a) => (typeof a === "function" ? a(q) : (a ?? "")))(answers.shift())),
  };
  const code = await phone(io, args, more.values ?? {}, { files: pageFiles(), ...(more.post ? { post: more.post } : {}) }).catch((e: Error & { problem?: string; next?: string }) => ((out += `${e.problem ?? e.message} ${e.next ?? ""}`), 1));
  await phoneSide;
  return { code, out };
}

/** The phone opens the link, makes a passkey and shows the digits. */
const pairing = (s: Made, key = passkey(ADDRESS)) => {
  let code = "";
  const phoneSide = async (link: URL) => {
    const page = new PhonePage(Number(new URL(s.served()!).port), key);
    const k = { key: link.hash.slice(1) };
    expect((await page.ask("GET", "/pair")).status).toBe(200);
    await page.call("pair.begin", null, k);
    const { challenge } = await page.call("pair.offer", null, { ...k, publicKey: key.publicKey, credential: key.credential });
    code = (await page.call("pair.sign", null, { ...k, signature: key.signChallenge(challenge) })).code;
  };
  return { key, phoneSide, code: () => code };
};

describe("changehop phone on", () => {
  it("says what leaves the computer before the yes, pairs, and is on for this project only", async () => {
    const s = setup();
    const other = project({ env: s.env });
    const p = pairing(s);
    const r = await run(s, ["on"], ["y", "y"], p.phoneSide);
    expect(r.code, r.out).toBe(0);
    const [before] = r.out.split("Go on?");
    expect(before).toMatch(/only to your phone, encrypted, over your own Tailscale network/);
    expect(before).toMatch(/Apple, Google, Mozilla or Microsoft/);
    expect(before).toMatch(/mac\.tail1234\.ts\.net, in a public list of https certificates/);
    expect(before).toMatch(/only for non-commercial use/);
    expect(r.out).toContain(`Are they ${p.code()}?`);
    expect(readPhone(s.env)).toMatchObject({ address: ADDRESS, tailscale: true, alerts: null, credential: p.key.credential });
    expect([phoneState(s.db, s.env), phoneState(other.db, s.env)]).toEqual(["here", "elsewhere"]);
    expect(s.served()).toBe(`http://127.0.0.1:${readPhone(s.env)!.port}`);
    expect(s.notices()).toMatch(/a phone was paired/);
    // The link in the terminal is spent, and the second project needs only a yes in the terminal.
    const two = await run({ ...s, repo: other.repo }, ["on"], ["y"]);
    expect(two.out).toMatch(/Turn it on for/);
    expect(phoneState(other.db, s.env)).toBe("here");
    expect((await run(s, [])).out).toMatch(/paired since[\s\S]*Alerts   off[\s\S]*On for/);
  });

  it("keeps nothing when the digits differ, when the person says no, and in an agent's shell", async () => {
    const s = setup();
    const p = pairing(s);
    expect((await run(s, ["on"], ["y", "n"], p.phoneSide)).out).toMatch(/Nothing was paired/);
    expect((await run(s, ["on"], ["n"])).out).toMatch(/Nothing changed/);
    expect((await run(s, ["on"], ["y", "y"], p.phoneSide, { env: { CLAUDECODE: "1" } })).out).toMatch(/Only a person can/);
    expect([readPhone(s.env), phoneState(s.db, s.env), s.served()]).toEqual([null, "none", null]);
  });

  it("says what to do when Tailscale is missing, off, without https, public, or serves something else there", async () => {
    const missing = setup();
    const node = tempDir();
    for (const t of ["node", "git"]) writeFileSync(join(node, t), `#!/bin/sh\nexec ${t === "node" ? process.execPath : "/usr/bin/git"} "$@"\n`), chmodSync(join(node, t), 0o755);
    expect(() => tailnetName({ PATH: node, CHANGEHOP_NO_APPS: "1" })).toThrow(/not on this computer/);
    expect(existsSync(phoneFile(missing.env))).toBe(false);
    expect((await run(setup("off"), ["on"], ["y"])).out).toMatch(/not connected \(Stopped\)/);
    expect((await run(setup("https"), ["on"], ["y"])).out).toMatch(/open https:\/\/login\.tailscale\.com\/f\/serve\?node=abc/);
    const open = setup("funnel");
    expect((await run(open, ["on"], ["y"])).out).toMatch(/open to the whole internet \(Funnel\)/);
    expect(readPhone(open.env)).toBeNull();
    const busy = setup();
    writeFileSync(join(busy.bin, "state"), JSON.stringify({ Web: { "mac.tail1234.ts.net:7443": { Handlers: { "/": { Proxy: "http://192.168.1.4:80" } } } } }));
    expect(() => serve(busy.env, "mac.tail1234.ts.net", 1)).toThrow(/already serves something else/);
    expect((await run(busy, ["on"], ["y"])).out).toMatch(/already serves something else/);
    expect(busy.served()).toBe("http://192.168.1.4:80");
  });

  it("takes an address of the person's own network instead, only https and a name", async () => {
    const s = setup("off");
    for (const address of ["http://mac.home", "https://192.168.1.2", "https://mac.home/x", "nonsense"]) expect((await run(s, ["on"], ["y"], undefined, { values: { address, port: "17443" } })).out, address).toMatch(/cannot be the page's address/);
    expect((await run(s, ["on"], ["y"], undefined, { values: { address: "https://mac.home" } })).out).toMatch(/needs `--port`/);
    expect((await run(s, ["on"], ["n"], undefined, { values: { address: "https://mac.home", port: "80" } })).out).toMatch(/not a port/);
    const no = await run(s, ["on"], ["n"], undefined, { values: { address: "https://mac.home", port: "17999" } });
    expect(no.out).toMatch(/through https:\/\/mac\.home, which you set up/);
    expect(existsSync(join(s.bin, "state.log"))).toBe(false);
  });
});

describe("taking it back", () => {
  const TARGET = { endpoint: "https://web.push.apple.com/abc", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  const ready = (tailscale = true) => {
    const s = setup();
    const p = pair(s.env, passkey(ADDRESS), { tailscale, alerts: TARGET, port: 17443 });
    joinPhone(s.db, p);
    if (tailscale) serve(s.env, "mac.tail1234.ts.net", 17443);
    const sent: string[] = [];
    let status = 201;
    const post = (async (url: string) => (sent.push(url), new Response(null, { status }))) as unknown as typeof fetch;
    return { s, p, sent, post, answer: (n: number) => (status = n) };
  };

  it("off: this project only; unpair: everywhere, and the old phone hears of it", async () => {
    const { s, sent, post } = ready();
    const other = project({ env: s.env });
    joinPhone(other.db, readPhone(s.env)!);
    expect((await run(s, ["off"])).out).toMatch(/Off for this project/);
    expect([phoneState(s.db, s.env), phoneState(other.db, s.env)]).toEqual(["elsewhere", "here"]);
    expect((await run(s, ["unpair"], ["n"])).out).toMatch(/Nothing changed/);
    const r = await run(s, ["unpair"], ["y"], undefined, { post });
    expect(r.out).toMatch(/Unpaired\.[\s\S]*Tailscale does not pass the page on/);
    expect([readPhone(s.env), phoneState(other.db, s.env), s.served(), sent.length]).toEqual([null, "none", null, 1]);
  });

  it("another phone, or a key somebody wrote into the file, is refused until then", async () => {
    const { s } = ready();
    pair(s.env, passkey(ADDRESS));
    expect((await run(s, ["on"], ["y", "y"])).out).toMatch(/key of another phone/);
    writeFileSync(phoneFile(s.env), "{");
    expect((await run(s, ["on"], ["y"])).out).toMatch(/could not read the paired phone/);
    expect((await run(s, ["unpair"], ["y"])).out).toMatch(/Unpaired/);
    expect(phoneState(s.db, s.env)).toBe("none");
  });

  it("test: says what the push service answered, and nothing it cannot know", async () => {
    const { s, post, answer, p } = ready();
    expect((await run(s, ["test"], [], undefined, { post })).out).toMatch(/Apple's push service took it. changehop cannot see whether/);
    answer(410);
    expect((await run(s, ["test"], [], undefined, { post })).out).toMatch(/was not sent/);
    expect(readPhone(s.env)).toMatchObject({ alerts: null, lastAlert: { ok: false } });
    updatePhone(p.publicKey, {}, s.env);
    expect((await run(s, ["test"], [], undefined, { post })).out).toMatch(/alerts are off/);
  });

  it("doctor names the phone, and uninstall unpairs it", async () => {
    const { s } = ready();
    updatePhone(readPhone(s.env)!.publicKey, { alerts: null }, s.env);
    const cli = async (args: string[], answers: string[] = []) => {
      let out = "";
      mkdirSync(join(s.bin, "home"), { recursive: true });
      await main(args, { cwd: s.repo, env: { ...s.env, HOME: join(s.bin, "home") }, interactive: true, terminalInput: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async (q) => ((out += q), answers.shift() ?? "") } as Io);
      return out;
    };
    expect(await cli(["doctor"])).toMatch(/phone: paired since 2026-12-26, at https:\/\/mac\.tail1234\.ts\.net:7443/);
    const gone = await cli(["uninstall"], ["y"]);
    expect(gone).toMatch(/Unpair your phone[\s\S]*Unpaired your phone/);
    expect([readPhone(s.env), phoneState(s.db, s.env), s.served()]).toEqual([null, "none", null]);
  });
});
