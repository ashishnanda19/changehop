/**
 * Pairing a phone (Phase 26), while `changehop phone on` waits in the
 * person's terminal. The link in the QR code has a key that works for one
 * phone and ten minutes. The phone makes a passkey, signs with it, and both
 * sides show the same four digits; the person says in the terminal whether
 * they are. Nothing is kept before that.
 */
import { createHash, randomBytes } from "node:crypto";
import { BridgeError } from "../core/errors.js";
import { same, token } from "../web/guard.js";
import { challengeFor, readPasskey, signedOnPhone } from "./webauthn.js";

export const PAIR_MS = 10 * 60_000;
const MOST_WRONG = 20;

export interface Offer {
  /** SPKI DER, base64. */
  publicKey: string;
  credential: string;
  code: string;
}

const text = (p: Readonly<Record<string, unknown>>, key: string) => (typeof p[key] === "string" ? (p[key] as string) : "");

export class Pairing {
  readonly key = token();
  private readonly until: number;
  private wrong = 0;
  private asked: { publicKey: string; credential: string; text: string } | null = null;
  private state: "open" | "comparing" | "paired" | "refused" = "open";

  constructor(
    private readonly address: string,
    /** What the computer is called on the phone. */
    private readonly name: string,
    /** Asks the person in the terminal, and keeps the key when they say yes. */
    private readonly compare: (offer: Offer) => Promise<boolean>,
    private readonly clock: () => number = Date.now,
  ) {
    this.until = clock() + PAIR_MS;
  }

  answer(call: string, p: Readonly<Record<string, unknown>>): Record<string, unknown> {
    if (this.wrong >= MOST_WRONG || !same(text(p, "key"), this.key)) {
      this.wrong++;
      throw OLD;
    }
    if (call === "pair.state") return { state: this.state };
    if (this.state !== "open" || this.clock() > this.until) throw OLD;
    if (call === "pair.begin") {
      return { challenge: token(), rp: { id: new URL(this.address).hostname, name: "changehop" }, user: { id: randomBytes(16).toString("base64url"), name: "changehop", displayName: `changehop on ${this.name}` } };
    }
    if (call === "pair.offer") {
      const { text: publicKey } = readPasskey(p.publicKey);
      const credential = text(p, "credential");
      if (!/^[\w-]{1,1400}$/.test(credential)) throw new BridgeError("The phone sent a passkey changehop cannot use.", "Try again.");
      this.asked = { publicKey, credential, text: JSON.stringify({ changehop: "pair", publicKey, address: this.address, nonce: token() }) };
      return { challenge: challengeFor(this.asked.text) };
    }
    if (call === "pair.sign") {
      const asked = this.asked;
      this.asked = null;
      if (!asked || !signedOnPhone(asked.publicKey, this.address, asked.text, p.signature)) throw new BridgeError("The phone's signature does not fit its new key, so nothing was paired.", "Reload the page and try again.");
      this.state = "comparing";
      const code = String(createHash("sha256").update(asked.text).digest().readUInt32BE(0) % 10_000).padStart(4, "0");
      void this.compare({ publicKey: asked.publicKey, credential: asked.credential, code }).then(
        (yes) => (this.state = yes ? "paired" : "refused"),
        () => (this.state = "refused"),
      );
      return { code };
    }
    throw OLD;
  }
}

const OLD = new BridgeError("This link does not work any more. It is for one phone, and for ten minutes.", "Run `changehop phone on` on the computer again and scan the new code.");
