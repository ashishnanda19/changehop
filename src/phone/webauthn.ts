/**
 * A yes from the phone (Phase 26): the phone's passkey signs a challenge, and
 * only after Face ID, a fingerprint or the passcode (WebAuthn, "user
 * verification"). Only what that needs: P-256 keys, and no word about which
 * maker's phone it is.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { BridgeError } from "../core/errors.js";

const PRESENT = 0x01;
const VERIFIED = 0x04;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();

export interface Assertion {
  /** Each base64url, as the browser gives them. */
  clientData: string;
  authenticatorData: string;
  signature: string;
}

/** What the phone is asked to sign for this text. */
export const challengeFor = (text: string): string => sha256(text).toString("base64url");

/** A public key as the browser gives it: P-256, SPKI DER in base64url. Returned in base64. */
export function readPasskey(value: unknown): { key: KeyObject; text: string } {
  try {
    const key = createPublicKey({ key: Buffer.from(String(value), "base64url"), format: "der", type: "spki" });
    if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") return { key, text: key.export({ format: "der", type: "spki" }).toString("base64") };
  } catch {
    // Not a key: said below.
  }
  throw new BridgeError("The phone sent a key changehop cannot use.", "Use the phone's own passkeys, and update its system if it is an old one.");
}

/** Did the holder of this key, verified as a person by the phone, sign exactly this text on the page at `address`? */
export function signedOnPhone(publicKey: string, address: string, text: string, given: unknown): boolean {
  const a = (typeof given === "object" && given !== null ? given : {}) as Partial<Record<keyof Assertion, unknown>>;
  if (![a.clientData, a.authenticatorData, a.signature].every((x) => typeof x === "string" && x.length < 4000)) return false;
  try {
    const client = Buffer.from(a.clientData as string, "base64url");
    const said = JSON.parse(client.toString("utf8")) as Record<string, unknown>;
    if (said.type !== "webauthn.get" || said.challenge !== challengeFor(text) || said.origin !== address || said.crossOrigin === true) return false;
    const data = Buffer.from(a.authenticatorData as string, "base64url");
    // 32 bytes for which site, one of flags, four of a counter that synced passkeys leave at 0.
    if (data.length < 37 || !data.subarray(0, 32).equals(sha256(new URL(address).hostname))) return false;
    if (!(data[32]! & PRESENT) || !(data[32]! & VERIFIED)) return false;
    return verify("sha256", Buffer.concat([data, sha256(client)]), readPasskey(publicKey).key, Buffer.from(a.signature as string, "base64url"));
  } catch {
    return false;
  }
}
