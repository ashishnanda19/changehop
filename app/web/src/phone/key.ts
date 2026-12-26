/** The phone's passkey: made once, and asked for Face ID, a fingerprint or the passcode at every yes. */
import { call, CoreError } from "../core";
import type { Begun, Done } from "../types";

const text = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const NO_KEYS = { problem: "This browser cannot use passkeys here.", next: "Open the link in the phone's own browser: Safari on an iPhone, Chrome on Android." };
const refused = (problem: string) => new CoreError({ problem, next: "Nothing was done. Try again when you are ready." });

async function sign(challenge: string, credential: string, rpId: string): Promise<Record<string, string>> {
  if (!window.PublicKeyCredential) throw new CoreError(NO_KEYS);
  let made: PublicKeyCredential | null = null;
  try {
    made = (await navigator.credentials.get({ publicKey: { challenge: bytes(challenge), rpId, allowCredentials: [{ type: "public-key", id: bytes(credential) }], userVerification: "required", timeout: 110_000 } })) as PublicKeyCredential | null;
  } catch {
    // Cancelled, or too late: the browser does not say which.
  }
  if (!made) throw refused("Your phone did not confirm that it is you.");
  const r = made.response as AuthenticatorAssertionResponse;
  return { clientData: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature) };
}

/** For the core's question: the phone signs exactly that. */
export async function prove(begun: Begun): Promise<Record<string, unknown>> {
  if (!begun.challenge || !begun.credential || !begun.rpId) throw new CoreError({ problem: "No phone is paired with this computer any more.", next: "Run `changehop phone on` in a project's folder on the computer." });
  return { signature: await sign(begun.challenge, begun.credential, begun.rpId) };
}

export async function unlock(): Promise<void> {
  const begun = await call<Begun>("begin", null, { action: "unlock", params: {} });
  await call<Done>("confirm", null, { nonce: begun.nonce, say: begun.say, ...(await prove(begun)) });
}

export interface MadeKey {
  publicKey: string;
  credential: string;
  rpId: string;
}

export async function makeKey(key: string): Promise<MadeKey> {
  if (!window.PublicKeyCredential) throw new CoreError(NO_KEYS);
  const { challenge, rp, user } = await call<{ challenge: string; rp: { id: string; name: string }; user: { id: string; name: string; displayName: string } }>("pair.begin", null, { key });
  let made: PublicKeyCredential | null = null;
  try {
    made = (await navigator.credentials.create({
      publicKey: { challenge: bytes(challenge), rp, user: { ...user, id: bytes(user.id) }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" }, attestation: "none", timeout: 110_000 },
    })) as PublicKeyCredential | null;
  } catch {
    // As above.
  }
  const point = made && (made.response as AuthenticatorAttestationResponse).getPublicKey();
  if (!made || !point) throw refused("Your phone made no key.");
  return { publicKey: text(point), credential: made.id, rpId: rp.id };
}

/** Use the new key once, and get the digits to compare with the computer's. */
export async function offerKey(key: string, made: MadeKey): Promise<string> {
  const { challenge } = await call<{ challenge: string }>("pair.offer", null, { key, publicKey: made.publicKey, credential: made.credential });
  const signature = await sign(challenge, made.credential, made.rpId);
  return (await call<{ code: string }>("pair.sign", null, { key, signature })).code;
}

// ---------- alerts ----------

export interface Alerts {
  on: boolean;
  endpoint: string | null;
  by: string | null;
  key: string;
  last: { at: string; ok: boolean; error: string | null } | null;
}

/** Only a page on the Home Screen gets alerts on an iPhone; elsewhere there is no PushManager. */
export const canAlert = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const isOnHomeScreen = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

const WORKER = "/phone-worker.js";
interface Policies {
  createPolicy: (name: string, rules: { createScriptURL: (url: string) => string }) => { createScriptURL: (url: string) => unknown };
}
let policy: { createScriptURL: (url: string) => unknown } | null = null;

async function worker(): Promise<ServiceWorkerRegistration> {
  const policies = (window as unknown as { trustedTypes?: Policies }).trustedTypes;
  policy ??= policies ? policies.createPolicy("changehop-worker", { createScriptURL: (url) => (url === WORKER ? url : "") }) : { createScriptURL: (url) => url };
  await navigator.serviceWorker.register(policy.createScriptURL(WORKER) as string);
  return navigator.serviceWorker.ready;
}

export async function alertsOn(key: string): Promise<Alerts> {
  if ((await Notification.requestPermission()) !== "granted") throw new CoreError({ problem: "The phone does not let changehop show alerts.", next: "Allow notifications for changehop in the phone's settings, then try again." });
  const at = await worker();
  try {
    // One made for an earlier pairing belongs to another key.
    await (await at.pushManager.getSubscription())?.unsubscribe();
    const made = (await at.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })).toJSON();
    return await call<Alerts>("alerts.on", null, { subscription: { endpoint: made.endpoint, p256dh: made.keys?.p256dh, auth: made.keys?.auth } });
  } catch (e) {
    if (e instanceof CoreError) throw e;
    throw new CoreError({ problem: "The phone's push service did not take changehop's alerts.", next: "Check the phone's internet connection and try again." });
  }
}

export async function alertsOff(): Promise<Alerts> {
  await (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.unsubscribe();
  return call<Alerts>("alerts.off");
}
