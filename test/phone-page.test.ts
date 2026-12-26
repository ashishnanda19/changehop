// Phase 26: what the phone's page works out itself, and the worker that shows the alerts.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { answer, ask, type Call } from "../app/web/src/ask.js";
import { linkTo, placeOf } from "../app/web/src/phone/address.js";

describe("the phone's page", () => {
  it("keeps where the person is in the address, and goes home from anything else", () => {
    const project = "/Users/me/my shop & more";
    expect(placeOf(linkTo("job", project))).toEqual({ page: "job", project });
    expect(placeOf(linkTo("next", project))).toEqual({ page: "next", project });
    expect(placeOf(linkTo("receipts/12", project))).toEqual({ page: "receipt", seq: 12, project });
    expect(placeOf(linkTo("changes/c3", project))).toEqual({ page: "change", id: "c3", project });
    for (const other of ["", "#/", "#/changes", linkTo("settings", project), "#/job", linkTo("changes/x", project)]) expect(placeOf(other), other).toEqual({ page: "home" });
  });

  it("signs the core's newest question, and never one that says something else than the person read", async () => {
    let say = "Approve c1.";
    let n = 0;
    const sent: Array<Record<string, unknown>> = [];
    const call: Call = async <T,>(name: string, _project: string | null, params: Record<string, unknown>) => (name === "begin" ? { nonce: `n${++n}`, say, passphrase: false, challenge: `c${n}` } : (sent.push(params), { text: "done" })) as T;
    const prove = async (begun: { challenge?: string }) => ({ signature: `signed ${begun.challenge}` });
    const shown = await ask(call, "/p", "approve", { id: "c1" });
    expect(await answer(call, shown, "", prove)).toEqual({ done: { text: "done" } });
    expect(sent).toEqual([{ nonce: "n2", say: "Approve c1.", signature: "signed c2" }]);
    say = "Approve c1 and refuse c2.";
    expect(await answer(call, shown, "", prove)).toMatchObject({ again: { say } });
    expect(sent).toHaveLength(1);
  });
});

describe("the worker that shows the alerts", () => {
  const text = readFileSync(new URL("../app/web/public/phone-worker.js", import.meta.url), "utf8");
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const start = () => {
    const on: Record<string, (event: any) => void> = {};
    const shown: any[] = [];
    const opened: string[] = [];
    const self = { addEventListener: (name: string, run: (event: any) => void) => (on[name] = run), registration: { showNotification: (title: string, o: any) => shown.push({ title, ...o }) }, clients: { matchAll: async () => [], openWindow: (url: string) => opened.push(url), claim: () => undefined }, skipWaiting: () => undefined };
    runInNewContext(text, { self, URL });
    return { on, shown, opened };
  };

  it("has a sentence of its own for each kind, no buttons, and something to show for any other", () => {
    const { on, shown } = start();
    const push = (data: unknown) => on.push!({ data, waitUntil: () => undefined });
    for (const kind of ["waiting", "needs", "ended", "test", "unpaired"]) push({ json: () => ({ kind, title: "Zebra" }) });
    expect(new Set(shown.map((s) => s.title)).size).toBe(5);
    push({ json: () => ({ kind: "toString" }) });
    push(null);
    expect(shown).toHaveLength(7);
    expect(shown.at(-1).title).toBe("changehop has news");
    expect(JSON.stringify(shown)).not.toMatch(/zebra|actions/i);
  });

  it("only opens the page on a tap", async () => {
    const { on, opened } = start();
    let done: Promise<unknown> = Promise.resolve();
    on.notificationclick!({ notification: { close: () => undefined }, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(opened).toEqual(["/"]);
    expect(text).not.toMatch(/fetch|\/api/);
  });
});
