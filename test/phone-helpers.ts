// A stand-in for the phone's passkey: it signs as a browser with a platform key does (WebAuthn).
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import { PROTOCOL } from "../src/app/serve.js";
import { writePhone, type Phone } from "../src/core/phone.js";
import { vapidKeys } from "../src/phone/push.js";
import type { Assertion } from "../src/phone/webauthn.js";
import { tempDir } from "./helpers.js";

const sha256 = (d: string | Buffer) => createHash("sha256").update(d).digest();

export interface Passkey {
  /** SPKI DER, base64url: as `getPublicKey()` gives it. */
  publicKey: string;
  credential: string;
  privateKey: KeyObject;
  sign: (text: string, odd?: Odd) => Assertion;
  signChallenge: (challenge: string, odd?: Odd) => Assertion;
}
interface Odd {
  flags?: number;
  type?: string;
  crossOrigin?: boolean;
}

export function passkey(address: string, same?: Passkey): Passkey {
  const pair = same ? null : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privateKey = same?.privateKey ?? pair!.privateKey;
  const signChallenge: Passkey["signChallenge"] = (challenge, { flags = 0x05, type = "webauthn.get", crossOrigin = false } = {}) => {
    const clientData = Buffer.from(JSON.stringify({ type, challenge, origin: address, crossOrigin }));
    const data = Buffer.concat([sha256(new URL(address).hostname), Buffer.from([flags, 0, 0, 0, 0])]);
    return { clientData: clientData.toString("base64url"), authenticatorData: data.toString("base64url"), signature: sign("sha256", Buffer.concat([data, sha256(clientData)]), privateKey).toString("base64url") };
  };
  return {
    publicKey: same?.publicKey ?? pair!.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    credential: "Y3JlZGVudGlhbA",
    privateKey,
    signChallenge,
    sign: (text, odd) => signChallenge(sha256(text).toString("base64url"), odd),
  };
}

export const ADDRESS = "https://mac.tail1234.ts.net:7443";

/** Stand-ins for the built page's files. */
export function pageFiles(): string {
  const dir = tempDir();
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "phone.html"), "<!doctype html><title>changehop</title>");
  writeFileSync(join(dir, "assets", "phone.js"), "1");
  for (const f of ["phone-worker.js", "phone.webmanifest", "phone-icon-180.png", "phone-icon-512.png"]) writeFileSync(join(dir, f), "x");
  return dir;
}

export const pair = (env: NodeJS.ProcessEnv, key: Passkey, over: Partial<Phone> = {}): Phone => {
  const phone: Phone = { publicKey: Buffer.from(key.publicKey, "base64url").toString("base64"), credential: key.credential, pairedAt: "2026-12-26T00:00:00.000Z", address: ADDRESS, port: 0, tailscale: false, vapid: vapidKeys(), alerts: null, lastAlert: null, ...over };
  writePhone(phone, env);
  return phone;
};

export interface Got {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

/** A browser on the phone: what Tailscale passes on for it. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export class PhonePage {
  cookie: string | null = null;
  readonly seen: string[] = [];
  private n = 0;
  constructor(
    readonly port: number,
    readonly key: Passkey,
  ) {}

  ask(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Got> {
    return new Promise((resolve, reject) => {
      const req = request({ agent: false, host: "127.0.0.1", port: this.port, method, path, headers: { Host: new URL(ADDRESS).host, ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers } }, (res) => {
        let text = "";
        res.on("data", (d) => {
          text += d;
          if (path === "/events") (resolve({ status: res.statusCode!, headers: res.headers, text }), this.seen.push(String(d)));
        });
        res.on("error", () => undefined);
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  async raw(call: string, project: string | null = null, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, more: Record<string, unknown> = {}): Promise<any> {
    const got = await this.ask("POST", "/api", { "Content-Type": "application/json", Origin: ADDRESS, "Sec-Fetch-Site": "same-origin", ...headers }, JSON.stringify({ id: ++this.n, call, project, params, ...more }));
    const set = got.headers["set-cookie"]?.[0]?.split(";")[0];
    if (set) this.cookie = set;
    if (got.status !== 200) throw new Error(`${got.status} ${got.text}`);
    return JSON.parse(got.text);
  }

  async call(call: string, project: string | null = null, params: Record<string, unknown> = {}): Promise<any> {
    const a = await this.raw(call, project, params);
    if (!a.ok) throw new Error(`${a.error.problem} ${a.error.next}`);
    return a.result;
  }

  begin(action: string, project: string | null = null, params: Record<string, unknown> = {}) {
    return this.call("begin", project, { action, params });
  }

  /** What the page does around Face ID. The phone signs the challenge it is given, which is a hash already. */
  async act(action: string, project: string | null = null, params: Record<string, unknown> = {}, key = this.key, secrets: Record<string, string> = {}): Promise<any> {
    const b = await this.begin(action, project, params);
    return this.call("confirm", null, { nonce: b.nonce, say: b.say, signature: key.signChallenge(b.challenge), ...secrets });
  }

  async unlock(): Promise<this> {
    await this.call("hello", null, { protocol: PROTOCOL });
    await this.act("unlock");
    return this;
  }
}
