// Phase 26: the parts with rules of their own: the encrypted alert, the passkey's yes, the QR code.
import { createHash, generateKeyPairSync, sign, verify, createPublicKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encrypt, readTarget, sendPush, vapidKeys, vapidToken } from "../src/phone/push.js";
import { qr } from "../src/phone/qr.js";
import { challengeFor, readPasskey, signedOnPhone } from "../src/phone/webauthn.js";
import { passkey } from "./phone-helpers.js";

const RFC = {
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const apple = { endpoint: "https://web.push.apple.com/abc", ...RFC };

describe("the alert", () => {
  it("is encrypted as in the example of RFC 8291", () => {
    const fixed = { privateKey: Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"), salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url") };
    expect(encrypt(RFC, Buffer.from("When I grow up, I want to be a watermelon"), fixed).toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("says who sends it with a signature the push service can check, and nothing about the person", () => {
    const keys = vapidKeys();
    const [head, body, sig] = vapidToken(keys, apple.endpoint, 0).split(".");
    const point = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toEqual({ aud: "https://web.push.apple.com", exp: 43200, sub: "https://github.com/ashishnanda19/changehop" });
  });

  it("goes only to the push services of the browsers there are", () => {
    expect(readTarget(apple).endpoint).toBe(apple.endpoint);
    for (const endpoint of ["http://web.push.apple.com/a", "https://evil.example/a", "https://push.apple.com.evil.example/a", "https://evilpush.apple.com.example/", "https://web.push.apple.com:8443/a", "https://a@web.push.apple.com/a", "https://127.0.0.1/a", "nonsense"]) expect(() => readTarget({ ...apple, endpoint }), endpoint).toThrow();
    expect(() => readTarget({ ...apple, auth: "short" })).toThrow(/cannot read/);
  });

  it("knows a phone that is gone from a service that is not there now, and hides the text from both", async () => {
    const keys = vapidKeys();
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const answer = (status: number) => (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response(status === 201 ? null : "why", { status }))) as unknown as typeof fetch;
    expect(await sendPush(apple, keys, "waiting", { kind: "waiting" }, answer(201))).toEqual({ how: "sent", error: null });
    expect((await sendPush(apple, keys, "waiting", {}, answer(410))).how).toBe("gone");
    expect(await sendPush(apple, keys, "waiting", {}, answer(503))).toEqual({ how: "later", error: "Apple's push service answered 503: why" });
    expect((await sendPush(apple, keys, "waiting", {}, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).how).toBe("later");
    expect(sent[0]!.url).toBe(apple.endpoint);
    expect(Buffer.from(sent[0]!.init.body as Uint8Array).toString("latin1")).not.toContain("waiting");
    expect(sent[0]!.init.headers).toMatchObject({ TTL: "21600", Urgency: "high", Topic: "waiting", "Content-Encoding": "aes128gcm" });
    // Apple wants the same signed word for at least an hour.
    expect((sent[1]!.init.headers as Record<string, string>).Authorization).toBe((sent[0]!.init.headers as Record<string, string>).Authorization);
  });
});

describe("a yes from the phone", () => {
  const address = "https://mac.tail1.ts.net:7443";
  const text = '{"action":"approve"}';

  it("counts when the paired key signed this very text on this very page, after Face ID", () => {
    const phone = passkey(address);
    expect(signedOnPhone(phone.publicKey, address, text, phone.sign(text))).toBe(true);
  });

  it("does not count otherwise", () => {
    const phone = passkey(address);
    const other = passkey(address);
    const no = (given: unknown, at = address, key = phone.publicKey) => expect(signedOnPhone(key, at, text, given)).toBe(false);
    no(other.sign(text));
    no(phone.sign('{"action":"reject"}'));
    no(phone.sign(text, { flags: 0x01 }));
    no(phone.sign(text, { flags: 0x04 }));
    no(phone.sign(text, { type: "webauthn.create" }));
    no(phone.sign(text, { crossOrigin: true }));
    no(passkey("https://evil.example", phone).sign(text));
    no(phone.sign(text), "https://mac.tail1.ts.net");
    const good = phone.sign(text);
    no({ ...good, signature: good.signature.slice(0, -4) + "AAAA" });
    no({ ...good, authenticatorData: good.authenticatorData.slice(0, 20) });
    for (const x of [null, "yes", {}, { ...good, clientData: "e30" }, { ...good, signature: 1 }]) no(x);
    // The same bytes signed without the browser's frame around them.
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    no({ clientData: Buffer.from(text).toString("base64url"), authenticatorData: "", signature: sign("sha256", Buffer.from(text), privateKey).toString("base64url") }, address, publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  });

  it("takes only the kind of key phones make", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    expect(() => readPasskey(rsa)).toThrow(/cannot use/);
    expect(() => readPasskey("x")).toThrow(/cannot use/);
    expect(challengeFor("a")).toBe(createHash("sha256").update("a").digest("base64url"));
  });
});

describe("the QR code", () => {
  it("has the size the text needs, and always the same one for the same text", () => {
    expect([10, 30, 50, 78, 100, 130, 150, 190, 230].map((n) => qr("a".repeat(n)).length)).toEqual([21, 25, 29, 33, 37, 41, 45, 49, 53]);
    expect(() => qr("a".repeat(231))).toThrow();
    // Read back by macOS on 2026-12-26 (scratch script); this keeps it so.
    expect(createHash("sha256").update(JSON.stringify(qr("https://mac.tail1234.ts.net:7443/pair#abcdefghijklmnopqrstuvwxyz012345"))).digest("hex").slice(0, 16)).toBe("63553c233bb081b3");
  });
});
