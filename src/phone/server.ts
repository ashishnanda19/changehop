/**
 * The phone's way in (SPEC.md, Phase 26). Bound to 127.0.0.1; the person's
 * own network (Tailscale) passes its requests on. It serves one page without
 * any contents, and passes that page's calls to the session the Mac app uses
 * (src/app/serve.ts), through the phone's door.
 *
 * Anybody on that network, and any program on this computer, can reach this
 * port. So it shows nothing and does nothing before the paired phone has
 * signed: once to unlock a browser for a while, and again for every yes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AppSession, MAX_LINE, type ServeOptions } from "../app/serve.js";
import { BridgeError, describeError } from "../core/errors.js";
import { readPhone, updatePhone, type Phone } from "../core/phone.js";
import { cookies, same, token } from "../web/guard.js";
import type { Pairing } from "./pairing.js";
import { readTarget, serviceName } from "./push.js";
import { challengeFor, signedOnPhone } from "./webauthn.js";

/** The prefix makes browsers refuse it without https, for another path or from another name. */
export const PHONE_COOKIE = "__Host-changehop_phone";
export const LOCK_MS = 15 * 60_000;
const FILES = fileURLToPath(new URL("../../assets/web/", import.meta.url));
/** Browsers at the locked page, and unlocked ones. The oldest of the same kind goes first. */
const MOST = { locked: 16, unlocked: 4 };
const MAX_STREAMS = 8;

const HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types changehop-worker",
  "Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=(self)",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};
/** Files beside the page. */
const BESIDE = ["phone-worker.js", "phone.webmanifest", "phone-icon-180.png", "phone-icon-512.png"];

export interface PhoneServerOptions extends Pick<ServeOptions, "env" | "launch" | "self"> {
  address: string;
  port: number;
  pairing?: Pairing;
  now?: () => number;
  files?: string;
}

export interface PhoneServer {
  port: number;
  /** Every second: tell open pages what changed. */
  tick: () => void;
  close: () => Promise<void>;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Browser {
  id: string;
  session: AppSession;
  /** The last time its person did something. */
  at: number;
  streams: Set<ServerResponse>;
}

const MISSING = new BridgeError("The phone's page is missing from this copy of changehop.", "Install changehop again: `npm install -g changehop`. In a copy of the source code, run `npm run build:web` first.");

/** The built files, read once: only names that are there can be asked for. */
function load(dir: string): { page: Buffer; files: Map<string, Buffer> } {
  try {
    const files = new Map(readdirSync(join(dir, "assets"), { withFileTypes: true }).filter((f) => f.isFile() && Object.hasOwn(TYPES, extname(f.name))).map((f) => [`/assets/${f.name}`, readFileSync(join(dir, "assets", f.name))]));
    for (const name of BESIDE) files.set(`/${name}`, readFileSync(join(dir, name)));
    return { page: readFileSync(join(dir, "phone.html")), files };
  } catch {
    throw MISSING;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= MAX_LINE) chunks.push(c);
      else {
        chunks.length = 0;
        reject(new Refusal(413, "That was too large. Shorten the text and try again."));
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function startPhoneServer(opts: PhoneServerOptions): Promise<PhoneServer> {
  const { page, files } = load(opts.files ?? FILES);
  const { address, pairing, env } = opts;
  const host = new URL(address).host;
  const clock = opts.now ?? Date.now;
  const browsers = new Map<string, Browser>();
  /** Only while it is the phone of this address. */
  const phone = (): Phone | null => {
    const p = readPhone(env);
    return p?.address === address ? p : null;
  };

  const drop = (b: Browser) => {
    browsers.delete(b.id);
    for (const s of b.streams) s.end();
    b.session.close();
  };
  const lockOld = () => {
    for (const b of [...browsers.values()]) if (clock() - b.at > LOCK_MS || (b.streams.size && !b.session.unlocked)) drop(b);
  };

  function enter(): Browser {
    const b: Browser = { id: token(), session: null!, at: clock(), streams: new Set() };
    b.session = new AppSession({
      env,
      ...(opts.launch ? { launch: opts.launch } : {}),
      ...(opts.self ? { self: opts.self } : {}),
      now: clock,
      phone: { key: () => phone()?.publicKey ?? null, signed: (key, text, given) => signedOnPhone(key, address, text, given) },
      send: (m) => {
        for (const s of b.streams) s.write(`data: ${JSON.stringify({ event: m.event })}\n\n`);
      },
    });
    for (const kind of ["locked", "unlocked"] as const) {
      const all = [...browsers.values()].filter((x) => x.session.unlocked === (kind === "unlocked"));
      while (all.length >= MOST[kind]) drop(all.shift()!);
    }
    browsers.set(b.id, b);
    return b;
  }

  function browserOf(req: IncomingMessage): Browser | null {
    lockOld();
    const given = cookies(req).get(PHONE_COOKIE);
    return given === undefined ? null : ([...browsers.values()].find((b) => same(b.id, given)) ?? null);
  }

  function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/plain; charset=utf-8", extra: Record<string, string> = {}) {
    res.writeHead(status, { ...HEADERS, "Content-Type": type, ...extra });
    res.end(body);
  }

  function ownPage(req: IncomingMessage): void {
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") throw new Refusal(403, "This did not come from changehop's own page, so it was refused.");
  }

  /** Alerts are about the phone, not about a project. */
  function alerts(b: Browser, call: string, p: Record<string, unknown>): Record<string, unknown> {
    const now = phone();
    if (!b.session.unlocked || !now) throw new BridgeError("changehop is locked.", "Unlock it first.");
    if (call === "alerts.on") updatePhone(now.publicKey, { alerts: readTarget(p.subscription), lastAlert: null }, env);
    else if (call === "alerts.off") updatePhone(now.publicKey, { alerts: null }, env);
    else if (call !== "alerts") throw new BridgeError("changehop does not know this call.", "Reload the page.");
    const after = phone()!;
    return { on: after.alerts !== null, endpoint: after.alerts?.endpoint ?? null, by: after.alerts ? serviceName(after.alerts.endpoint) : null, key: after.vapid.publicKey, last: after.lastAlert };
  }

  async function api(req: IncomingMessage, res: ServerResponse) {
    ownPage(req);
    if (req.headers.origin !== address) throw new Refusal(403, "This did not come from changehop's own page, so it was refused.");
    if ((req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() !== "application/json") throw new Refusal(415, "Only changehop's own page may call this.");
    const line = await readBody(req);
    let message: Record<string, unknown> = {};
    try {
      const m = JSON.parse(line) as unknown;
      if (typeof m === "object" && m !== null && !Array.isArray(m)) message = m as Record<string, unknown>;
    } catch {
      // The session says what is wrong with it.
    }
    const call = typeof message.call === "string" ? message.call : "";
    const p = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>;
    const answer = (body: object, extra: Record<string, string> = {}) => send(res, 200, JSON.stringify({ ...body, locked: !b?.session.unlocked }), "application/json; charset=utf-8", extra);
    const say = (run: () => Record<string, unknown>, extra: Record<string, string> = {}) => {
      try {
        answer({ id: message.id ?? null, ok: true, result: run() }, extra);
      } catch (e) {
        const [problem, next] = e instanceof BridgeError ? [e.problem, e.next] : [describeError(e), ""];
        answer({ id: message.id ?? null, ok: false, error: { problem, next } }, extra);
      }
    };
    let b: Browser | null = null;
    if (call.startsWith("pair.")) {
      return say(() => {
        if (!pairing) throw new BridgeError("The computer does not wait for a phone now.", "Run `changehop phone on` on the computer and scan the code it shows.");
        return pairing.answer(call, p);
      });
    }
    b = browserOf(req);
    const isNew = b === null;
    const mine = (b ??= enter());
    const cookie = { "Set-Cookie": `${PHONE_COOKIE}=${b.id}; HttpOnly; Secure; SameSite=Strict; Path=/` };
    // The page asks again by itself when something changes; that is not somebody using it.
    if (message.quiet !== true) b.at = clock();
    if (call === "lock") return say(() => (drop(mine), {}));
    if (call === "alerts" || call.startsWith("alerts.")) return say(() => alerts(mine, call, p), isNew ? cookie : {});
    const was = b.session.unlocked;
    const reply = await b.session.answer(line);
    const result = reply.result as Record<string, unknown> | undefined;
    // The phone signs a hash of the whole text; the text itself says what a yes is about.
    if (call === "begin" && reply.ok && result) reply.result = { ...result, challenge: challengeFor(String(result.challenge)), credential: phone()?.credential ?? null, rpId: new URL(address).hostname };
    if (!was && b.session.unlocked) {
      // Another cookie from here on: nobody else can have seen this one.
      browsers.delete(b.id);
      b.id = token();
      browsers.set(b.id, b);
      return answer(reply, { "Set-Cookie": `${PHONE_COOKIE}=${b.id}; HttpOnly; Secure; SameSite=Strict; Path=/` });
    }
    answer(reply, isNew ? cookie : {});
  }

  function events(req: IncomingMessage, res: ServerResponse) {
    ownPage(req);
    const b = browserOf(req);
    if (!b?.session.unlocked) throw new Refusal(403, "changehop is locked.");
    if ([...browsers.values()].reduce((n, x) => n + x.streams.size, 0) >= MAX_STREAMS) throw new Refusal(429, "changehop is open in too many tabs. Close one.");
    res.writeHead(200, { ...HEADERS, "Content-Type": "text/event-stream" });
    res.write(": open\n\n");
    b.streams.add(res);
    res.on("close", () => b.streams.delete(res));
    res.on("error", () => b.streams.delete(res));
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== host) throw new Refusal(421, "This address is not changehop's.");
    const path = new URL(req.url ?? "/", address).pathname;
    if (path === "/api") {
      if (req.method !== "POST") throw new Refusal(405, "Only changehop's own page may call this.");
      return api(req, res);
    }
    if (req.method !== "GET") throw new Refusal(405, "That kind of request is not supported.");
    if (path === "/events") return events(req, res);
    if (path === "/" || path === "/pair") return send(res, 200, page, "text/html; charset=utf-8");
    const body = files.get(path);
    if (!body) throw new Refusal(404, "There is nothing here.");
    send(res, 200, body, TYPES[extname(path)]!);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof Refusal) return send(res, e.status, e.message);
      send(res, 500, "Something went wrong in changehop. Reload the page.");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", resolve);
  });
  const at = server.address();
  return {
    port: typeof at === "object" && at ? at.port : opts.port,
    tick: () => {
      lockOld();
      for (const b of browsers.values()) if (b.streams.size) b.session.tick();
    },
    close: () =>
      new Promise<void>((done) => {
        for (const b of [...browsers.values()]) drop(b);
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
