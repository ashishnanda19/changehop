/**
 * Web Push (Phase 26): an alert to the person's phone through the push
 * service its browser named, without a service of changehop's own. The text
 * is encrypted for the phone (RFC 8291, RFC 8188), so the push service sees
 * only that something was sent, when, and from where. VAPID (RFC 8292) proves
 * that it comes from the same computer the phone subscribed to.
 */
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { BridgeError } from "../core/errors.js";

/** How long the push service keeps an alert for a phone that is off. */
const KEEP_SEC = 6 * 3600;
const RECORD = 4096;
/** The services of the browsers there are: nothing is ever sent anywhere else. */
const SERVICES = [/^([\w-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)*notify\.windows\.com$/];
/** Push services want an address to reach the sender at. This is the project's, not the person's. */
const CONTACT = "https://github.com/ashishnanda19/changehop";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const bytes = (s: string) => Buffer.from(s, "base64url");

export interface PushTarget {
  endpoint: string;
  /** The phone's public key and secret for the text, base64url. */
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  /** The point, base64url: what the browser is given when it subscribes. */
  publicKey: string;
  /** PKCS#8 DER, base64. */
  privateKey: string;
}

export function vapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  return { publicKey: b64(Buffer.concat([Buffer.from([4]), bytes(x!), bytes(y!)])), privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
}

/** Read what a browser says about its subscription. */
export function readTarget(value: unknown): PushTarget {
  const v = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof PushTarget, unknown>>;
  const { endpoint, p256dh, auth } = v;
  if (typeof endpoint === "string" && endpoint.length < 2000 && typeof p256dh === "string" && typeof auth === "string" && bytes(p256dh).length === 65 && bytes(p256dh)[0] === 4 && bytes(auth).length === 16) {
    let url: URL | null = null;
    try {
      url = new URL(endpoint);
    } catch {
      // Said below.
    }
    if (url?.protocol === "https:" && !url.port && !url.username && SERVICES.some((s) => s.test(url.hostname))) return { endpoint: url.href, p256dh, auth };
    throw new BridgeError("changehop does not know the push service of this browser, so it sends nothing there.", "Use the phone's own browser: Safari on an iPhone, Chrome or Firefox on Android.");
  }
  throw new BridgeError("The phone sent a subscription changehop cannot read.", "Reload the page on the phone and turn the alerts on again.");
}

/** Who passes the alerts on, in words. */
export function serviceName(endpoint: string): string {
  const host = new URL(endpoint).hostname;
  return host.endsWith("apple.com") ? "Apple" : host.endsWith("googleapis.com") ? "Google" : host.endsWith("mozilla.com") ? "Mozilla" : "Microsoft";
}

/** RFC 8291 with one record. `fixed` is for the RFC's own example. */
export function encrypt(target: Pick<PushTarget, "p256dh" | "auth">, text: Buffer, fixed?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const mine = createECDH("prime256v1");
  if (fixed) mine.setPrivateKey(fixed.privateKey);
  else mine.generateKeys();
  const salt = fixed?.salt ?? randomBytes(16);
  const theirs = bytes(target.p256dh);
  const own = mine.getPublicKey();
  const ikm = Buffer.from(hkdfSync("sha256", mine.computeSecret(theirs), bytes(target.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, own]), 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  // 2 marks the last record.
  const body = Buffer.concat([cipher.update(Buffer.concat([text, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD);
  return Buffer.concat([salt, size, Buffer.from([own.length]), own, body]);
}

/** The signed word that says who sends: for one push service, for twelve hours. */
export function vapidToken(keys: VapidKeys, endpoint: string, now = Date.now()): string {
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const head = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: CONTACT })}`;
  const key = createPrivateKey({ key: Buffer.from(keys.privateKey, "base64"), format: "der", type: "pkcs8" });
  return `${head}.${b64(sign("sha256", Buffer.from(head), { key, dsaEncoding: "ieee-p1363" }))}`;
}

/** Apple asks for the same word for at least an hour. */
const words = new Map<string, { until: number; text: string }>();
function wordFor(keys: VapidKeys, endpoint: string): string {
  const who = `${new URL(endpoint).origin} ${keys.publicKey}`;
  const old = words.get(who);
  if (old && old.until > Date.now()) return old.text;
  const text = vapidToken(keys, endpoint);
  words.set(who, { until: Date.now() + 6 * 3_600_000, text });
  return text;
}

/** sent; gone: the phone no longer takes alerts; later: try again. */
export type Sent = { how: "sent" | "gone" | "later"; error: string | null };

export async function sendPush(target: PushTarget, keys: VapidKeys, topic: string, message: object, post: typeof fetch = fetch): Promise<Sent> {
  let r: Response;
  try {
    r = await post(target.endpoint, {
      method: "POST",
      headers: { TTL: String(KEEP_SEC), Urgency: "high", Topic: topic, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: `vapid t=${wordFor(keys, target.endpoint)}, k=${keys.publicKey}` },
      body: new Uint8Array(encrypt(target, Buffer.from(JSON.stringify(message)))),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { how: "later", error: `${serviceName(target.endpoint)}'s push service could not be reached (${(e as Error).message})` };
  }
  const said = (await r.text().catch(() => "")).slice(0, 200);
  if (r.ok) return { how: "sent", error: null };
  const error = `${serviceName(target.endpoint)}'s push service answered ${r.status}${said ? `: ${said}` : ""}`;
  return { how: r.status === 404 || r.status === 410 ? "gone" : "later", error };
}
