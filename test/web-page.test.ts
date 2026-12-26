// What the phone's page works out itself. Everything else they show is the core's answer.
import { describe, expect, it } from "vitest";
import { addressOf, routeOf } from "../app/web/src/address.js";
import { ago, headline, loose, newest, rowLine, short, statusLine } from "../app/web/src/words.js";
import { answer, ask, type Call } from "../app/web/src/ask.js";
import type { Summary } from "../app/web/src/types.js";

const agent = (id: string, name = id) => ({ id, name });
const summary = (over: Partial<Summary> = {}): Summary => ({ mode: "manual", waiting: 0, running: 0, failed: 0, needs: [], changes: [], agents: [], runs: [], latest: [], ...over });
const status = (agentId: string, unfinished: string[] = [], blocked: string[] = []) => ({ agentId, name: agentId, now: "is idle", unfinished, blocked, gets: "" });
const card = (id: string, over = {}) => ({ id, from: agent("a", "Claude Code"), summary: "s", breaking: false, status: "pending", statusText: "Waiting", createdAt: "2026-01-01T00:00:00.000Z", about: "GET /x", contradicts: [], ...over });

describe("the words", () => {
  it("say what waits first, then what else needs a look, then that all is clear", () => {
    expect(headline(summary({ waiting: 2 }))).toBe("2 changes are waiting");
    expect(headline(summary({ waiting: 1 }))).toBe("1 change is waiting");
    expect(headline(summary({ agents: [status("b", ["has not applied c1"])] }))).toBe("Nothing to approve");
    expect(headline(summary())).toBe("All clear");
  });

  it("list what is unfinished or blocked once, without the changes that wait", () => {
    const s = summary({
      waiting: 1,
      changes: [card("c3")],
      needs: [{ kind: "change", text: "c3 waits", more: null, ids: ["c3"] }, { kind: "run", text: "A run failed.", more: "Nothing was merged.", ids: ["c1"] }],
      agents: [status("Codex", ["has not applied c1"], ["c3 waits for you", "r2 failed", "c4 contradicts c5"])],
    });
    expect(loose(s).map((x) => x.text)).toEqual(["A run failed.", "Codex: c4 contradicts c5", "Codex: has not applied c1"]);
  });

  it("join a row's facts with commas and start with what matters", () => {
    const now = Date.parse("2026-01-01T02:00:00.000Z");
    expect(rowLine(card("c1", { breaking: true, contradicts: ["c2"] }), now)).toBe("Contradicts c2, breaking, from Claude Code, GET /x, 2 hours ago");
    expect(rowLine(card("c1", { about: null }), now)).toBe("From Claude Code, 2 hours ago");
    expect(ago("2026-01-01T01:59:40.000Z", now)).toBe("just now");
    expect(ago("2025-12-31T02:00:00.000Z", now)).toBe("1 day ago");
    expect(ago("2026-01-01T03:00:00.000Z", now)).toBe("just now");
  });

  it("name changes that were sent as one by the newest, which has a page", () => {
    expect([newest("c1+c3"), newest("c2")]).toEqual(["c3", "c2"]);
  });

  it("are cut at a word where there is little room", () => {
    expect(short("asked just now", 56)).toBe("asked just now");
    expect(short("On q2 \"Write down how payments work\", asked just now", 40)).toBe("On q2 \"Write down how payments work\"…");
    expect(short("x".repeat(60), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("never call a change that is marked approved without the passphrase sent", () => {
    expect(statusLine({ status: "approved", approvalProblem: "It is marked approved, but nobody signed it." })).toBe("waiting");
    expect(statusLine({ status: "approved", approvalProblem: null })).toBe("sent");
    expect(statusLine({ status: "pending", approvalProblem: null })).toBe("waiting");
    expect(statusLine({ status: "rejected", approvalProblem: null })).toBe("closed");
    expect(statusLine({ status: "superseded", approvalProblem: null })).toBe("closed");
  });
});

describe("the address", () => {
  it.each([
    [{ page: "home", project: null }, "#/"],
    [{ page: "changes", show: "waiting", project: "/a b/c&d" }, "#/changes?project=%2Fa+b%2Fc%26d"],
    [{ page: "changes", show: "history", project: null }, "#/changes?show=history"],
    [{ page: "change", id: "c3", project: "/p" }, "#/changes/c3?project=%2Fp"],
  ] as const)("goes there and back: %o", (route, hash) => {
    expect(addressOf(route)).toBe(hash);
    expect(routeOf(hash)).toEqual(route);
  });

  it("shows Home for anything it does not know", () => {
    for (const bad of ["", "#", "#/nope", "#/changes/../x", "#/changes/c", "javascript:alert(1)"]) expect(routeOf(bad).page).toBe("home");
  });
});

describe("the question", () => {
  const core = (says: string[]) => {
    const calls: [string, unknown][] = [];
    let n = 0;
    const call: Call = async (name, _project, params) => {
      calls.push([name, params]);
      return (name === "begin" ? { nonce: `n${n}`, say: says[Math.min(n++, says.length - 1)], passphrase: false } : { text: "Approved c1." }) as never;
    };
    return { calls, call };
  };

  it("asks the core again at the yes, and confirms that answer", async () => {
    const { calls, call } = core(["Approve c1."]);
    const q = await ask(call, "/p", "approve", { id: "c1", seen: "h" });
    const r = await answer(call, q, "");
    expect(r).toEqual({ done: { text: "Approved c1." } });
    expect(calls.map((c) => c[0])).toEqual(["begin", "begin", "confirm"]);
    expect(calls[1]![1]).toEqual({ action: "approve", params: { id: "c1", seen: "h" } });
    expect(calls[2]![1]).toEqual({ nonce: "n1", say: "Approve c1." });
  });

  it("does nothing when the core's sentence is different by then, and shows the new one", async () => {
    const { calls, call } = core(["Approve c1 and send it to Codex.", "Approve c1 and send it to Codex and Antigravity."]);
    const q = await ask(call, "/p", "approve", { id: "c1", seen: "h" });
    const r = await answer(call, q, "");
    expect(calls.map((c) => c[0])).toEqual(["begin", "begin"]);
    expect("again" in r && r.again.say).toBe("Approve c1 and send it to Codex and Antigravity.");
  });

  it("sends a passphrase only when it was typed", async () => {
    const { calls, call } = core(["Approve c1."]);
    await answer(call, await ask(call, "/p", "approve", {}), "secret words");
    expect(calls[2]![1]).toEqual({ nonce: "n1", say: "Approve c1.", passphrase: "secret words" });
  });
});
