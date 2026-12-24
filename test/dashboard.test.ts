// changehop dashboard: a local review page. Who may use it, what it shows,
// and that its actions do what `changehop approve` and `changehop reject` do.
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { setPassphrase } from "../src/core/approval.js";
import { loadChange, publishChange, rejectChange } from "../src/core/changes.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { addRequirement, linkChange, listRequirements } from "../src/core/requirements.js";
import { recordBrief } from "../src/core/briefs.js";
import { addDecision } from "../src/core/decisions.js";
import { recordTurn, saveProgress, startSession } from "../src/core/memory.js";
import { lastLooked } from "../src/core/seen.js";
import { recordRequest, reportWork, setCapture } from "../src/core/work.js";
import { ackUpdate, getUpdates, listUpdates } from "../src/core/updates.js";
import { startDashboard, type Dashboard } from "../src/dashboard/server.js";
import { makeRepo, writeFile } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };

const rename = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names on the profile page.",
  endpoints: [
    { method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string; email: string }", breaking: true },
  ],
  files: ["backend/app.js"],
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const open: Array<{ d: Dashboard; db: Db }> = [];
afterEach(async () => {
  while (open.length) {
    const { d, db } = open.pop()!;
    await d.close();
    db.close();
  }
});

async function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const d = await startDashboard({ db, root: repo, worktree: repo });
  open.push({ d, db });
  const publish = (raw: unknown = rename) => publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, raw).change;
  const host = `127.0.0.1:${d.port}`;

  const send = (method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const req = httpRequest({ agent: false, host: "127.0.0.1", port: d.port, method, path: path.startsWith("/assets/") || path.startsWith(d.base) ? path : d.base + path, headers: { host, ...opts.headers } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          // The pages live under a secret path (test/security.test.ts); here, plain paths are easier to read.
          const headers = { ...res.headers, ...(res.headers.location ? { location: res.headers.location.replace(d.base, "") } : {}) };
          resolve({ status: res.statusCode ?? 0, headers, body: body.replaceAll(d.base, "") });
        });
      });
      req.on("error", reject);
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    });

  /** Open the one-time link like a browser and keep its cookie. */
  const signIn = async () => {
    const r = await send("GET", new URL(d.url).pathname + new URL(d.url).search);
    const cookie = String(r.headers["set-cookie"] ?? "").split(";")[0]!;
    return { reply: r, cookie };
  };

  const browser = async () => {
    const { cookie } = await signIn();
    const get = (path: string) => send("GET", path, { headers: { cookie } });
    const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)?.[1] ?? "";
    const post = async (path: string, fields: Record<string, string>, extra: { origin?: string | null; csrf?: string | null } = {}) => {
      const csrf = extra.csrf === undefined ? csrfOf((await get("/requirements")).body) : extra.csrf;
      const form = new URLSearchParams({ ...(csrf === null ? {} : { csrf }), ...fields }).toString();
      const headers: Record<string, string> = { cookie, "content-type": "application/x-www-form-urlencoded" };
      const origin = extra.origin === undefined ? `http://${host}` : extra.origin;
      if (origin !== null) headers.origin = origin;
      return send("POST", path, { headers, body: form });
    };
    return { cookie, get, post };
  };

  return { repo, db, d, publish, send, signIn, browser, host };
}

/** Visible text, without tags (what a person reads). */
function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

/** The page with every closed <details> section removed: what shows before you open anything. */
function shownByDefault(html: string): string {
  return html.replace(/<details(?![^>]*\bopen\b)[^>]*>[\s\S]*?<\/details>/g, "");
}

describe("changehop dashboard: who can use it", () => {
  it("listens on 127.0.0.1 only", async () => {
    const { d } = await setup();
    expect(d.server.address()).toMatchObject({ address: "127.0.0.1" });
    expect(d.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/d\/[A-Za-z0-9_-]{32}\/\?key=[A-Za-z0-9_-]{32}$/);
  });

  it("refuses every page without the session, and says how to get in", async () => {
    const { send } = await setup();
    for (const path of ["/", "/waiting", "/sessions", "/timeline", "/asked", "/c/c1", "/history", "/agents", "/requirements"]) {
      const r = await send("GET", path);
      expect(r.status).toBe(403);
      expect(text(r.body)).toMatch(/only opens from the link printed in your terminal.*run `changehop dashboard` again/);
    }
    expect((await send("GET", "/assets/style.css")).status).toBe(200);
    const logo = await send("GET", "/assets/logo.svg");
    expect([logo.status, logo.headers["content-type"]]).toEqual([200, "image/svg+xml"]);
  });

  it("exchanges the one-time key for an HttpOnly, SameSite=Strict cookie, and the key then stops working", async () => {
    const { signIn, d, send } = await setup();
    const { reply, cookie } = await signIn();
    expect(reply.status).toBe(303);
    expect(reply.headers.location).toBe("/");
    expect(String(reply.headers["set-cookie"])).toMatch(/^changehop_session=[^;]+; HttpOnly; SameSite=Strict; Path=\/d\/[A-Za-z0-9_-]{32}\/$/);
    expect((await send("GET", "/", { headers: { cookie } })).status).toBe(200);

    // Someone else (an agent with curl, another browser) using the same link afterwards gets nothing.
    const again = await send("GET", new URL(d.url).pathname + new URL(d.url).search);
    expect(again.status).toBe(403);
    expect(again.headers["set-cookie"]).toBeUndefined();
    expect((await send("GET", "/?key=guess")).status).toBe(403);
    expect((await send("GET", "/", { headers: { cookie: "changehop_session=guess" } })).status).toBe(403);
  });

  it("refuses requests addressed to another host name (DNS rebinding)", async () => {
    const { browser, d, send } = await setup();
    const { cookie } = await browser();
    const r = await send("GET", "/", { headers: { cookie, host: `evil.example:${d.port}` } });
    expect(r.status).toBe(421);
    expect(text(r.body)).toContain(`http://127.0.0.1:${d.port}/`);
    expect((await send("GET", "/", { headers: { cookie, host: `localhost:${d.port}` } })).status).toBe(200);
  });

  it("sends headers that stop framing, scripts and caching", async () => {
    const { browser } = await setup();
    const r = await (await browser()).get("/waiting");
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain("script-src");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body).not.toMatch(/<script/i);
  });

  it("refuses actions from another site, without the form token, or not sent as a form", async () => {
    const { browser, publish, db, send, host } = await setup();
    const c = publish();
    const b = await browser();
    const decide = { decision: "approve", confirm: "yes" };
    expect((await b.post(`/c/${c.id}/decide`, decide, { origin: null })).status).toBe(403);
    expect((await b.post(`/c/${c.id}/decide`, decide, { origin: "https://evil.example" })).status).toBe(403);
    const noToken = await b.post(`/c/${c.id}/decide`, decide, { csrf: null });
    expect(noToken.status).toBe(403);
    expect(text(noToken.body)).toMatch(/out of date.*Reload the page/);
    expect((await b.post(`/c/${c.id}/decide`, decide, { csrf: "wrong" })).status).toBe(403);
    const json = await send("POST", `/c/${c.id}/decide`, {
      headers: { cookie: b.cookie, origin: `http://${host}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(415);
    expect(loadChange(db, c.seq)!.status).toBe("pending");
  });

  it("does nothing until you tick \"I have read this change\"", async () => {
    const { browser, publish, db } = await setup();
    const c = publish();
    const b = await browser();
    const r = await b.post(`/c/${c.id}/decide`, { decision: "approve" });
    expect(r.status).toBe(303);
    expect(loadChange(db, c.seq)!.status).toBe("pending");
    expect(listUpdates(db, "cursor")).toEqual([]);
    const page = await b.get(String(r.headers.location));
    expect(text(page.body)).toContain(`Tick "I have read this change" first. ${c.id} is still waiting; nothing was sent.`);
    // The flash shows once.
    expect(text((await b.get("/waiting")).body)).not.toContain("Tick");
  });

  it("only redirects back to pages on the dashboard", async () => {
    const { browser, publish } = await setup();
    const c = publish();
    const b = await browser();
    const r = await b.post(`/c/${c.id}/decide`, { decision: "approve", back: "//evil.example/" });
    expect(r.headers.location).toBe(`/c/${c.id}`);
  });
});

describe("changehop dashboard: reviewing a change", () => {
  it("says when the project is in automatic mode, and how to stop it", async () => {
    const { db, browser } = await setup();
    const b = await browser();
    expect((await b.get("/waiting")).body).not.toContain("Automatic mode is on");
    db.prepare("INSERT INTO settings (key, value) VALUES ('mode', 'automatic')").run();
    const page = (await b.get("/waiting")).body;
    expect(page).toContain("Automatic mode is on: changehop approves ordinary changes itself and starts the agents that receive them.");
    expect(page).toContain("<code>changehop stop</code>");
  });

  it("approves: Grok Build gets the update, and the page shows the stamp", async () => {
    const { browser, publish, db } = await setup();
    const c = publish();
    const b = await browser();
    const r = await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes", back: "/" });
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`/c/${c.id}`);
    expect(loadChange(db, c.seq)!.status).toBe("approved");
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual([c.id]);
    const page = text((await b.get(`/c/${c.id}`)).body);
    expect(page).toContain(`Cleared ${c.id}. Grok Build and Antigravity get it the next time they call get_updates.`);
    expect(page).toMatch(/Cleared \d{4}-\d\d-\d\d \d\d:\d\d/);
    expect(page).not.toContain("I have read this change");
  });

  it("with an approval passphrase, approves only with it, and warns about approvals that do not hold", async () => {
    const { browser, publish, db } = await setup();
    setPassphrase(db, "correct horse battery", null);
    const c = publish();
    const b = await browser();
    const form = (await b.get("/waiting")).body;
    expect(form).toMatch(/<input type="password"[^>]*name="passphrase"/);
    await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes", passphrase: "" });
    expect(text((await b.get(`/c/${c.id}`)).body)).toContain("Type your approval passphrase to approve.");
    await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes", passphrase: "wrong one entirely" });
    expect(text((await b.get(`/c/${c.id}`)).body)).toContain("That passphrase is not the approval passphrase. Nothing was approved.");
    expect(loadChange(db, c.seq)!.status).toBe("pending");
    await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes", passphrase: "correct horse battery" });
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual([c.id]);
    const forged = publish({ ...rename, summary: "Another change." });
    const at = new Date().toISOString();
    db.prepare("UPDATE changes SET status = 'approved', decided_at = ?, approved_at = ? WHERE seq = ?").run(at, at, forged.seq);
    const home = (await b.get("/waiting")).body;
    expect(text(home)).toContain(`${forged.id} is marked approved, but the approval is not signed with your passphrase, so no agent gets it.`);
    // It is never shown as cleared: not in the rail, History or on its own page.
    expect(home.match(/class="stamp cleared/g)).toHaveLength(1);
    expect(text((await b.get("/history")).body)).toContain("Marked approved, but the approval does not hold");
    const own = text((await b.get(`/c/${forged.id}`)).body);
    expect(own).toContain("Marked approved, but the approval does not hold");
    expect(own).toContain("No stamp: you did not approve this with your passphrase");
    expect(text(home).match(/Recently stamped.*$/s)?.[0]).not.toContain(forged.id);
  });

  it("records a request the person types on the Asked page", async () => {
    const { browser } = await setup();
    const b = await browser();
    const r = await b.post("/asked", { agent: "cursor", text: "Show the nickname on the profile." });
    expect(r.headers.location).toBe("/asked");
    const page = text((await b.get("/asked")).body);
    expect(page).toContain("Recorded q1 for Grok Build.");
    expect(page).toContain("q1 “Show the nickname on the profile.”");
    await b.post("/asked", { agent: "nobody", text: "x" });
    expect(text((await b.get("/asked")).body)).toContain("Choose an agent. Nothing was recorded.");
  });

  it("rejects with a note: only the publisher sees it", async () => {
    const { browser, publish, db } = await setup();
    const c = publish();
    const b = await browser();
    await b.post(`/c/${c.id}/decide`, { decision: "reject", confirm: "yes", note: "Keep name until Grok Build moves." });
    expect(loadChange(db, c.seq)).toMatchObject({ status: "rejected", rejectReason: "Keep name until Grok Build moves." });
    expect(listUpdates(db, "cursor")).toEqual([]);
    expect(listUpdates(db, "claude-code").map((u) => u.kind)).toEqual(["rejected"]);
    const page = text((await b.get(`/c/${c.id}`)).body);
    expect(page).toContain("Your note to Claude Code: Keep name until Grok Build moves.");
  });

  it("refuses to decide a change that was merged into a newer one, and points to it", async () => {
    const { browser, publish, db } = await setup();
    const c1 = publish({ ...rename, summary: "displayName instead of name.", endpoints: [{ ...rename.endpoints[0], response_shape: "{ id: number; displayName: string }" }] });
    const c2 = publish();
    const b = await browser();
    const r = await b.post(`/c/${c1.id}/decide`, { decision: "approve", confirm: "yes" });
    expect(text((await b.get(String(r.headers.location))).body)).toContain(`merged into the newer change ${c2.id}`);
    expect(loadChange(db, c2.seq)!.status).toBe("pending");
  });

  it("shows the change in plain English, with code hidden until you open it", async () => {
    const { browser, publish } = await setup();
    const c = publish();
    const b = await browser();
    for (const path of ["/waiting", `/c/${c.id}`]) {
      const html = (await b.get(path)).body;
      const shown = text(shownByDefault(html));
      expect(shown).toContain("What changed Users now have fullName instead of name.");
      expect(shown).toContain("Why Product wants full names on the profile page.");
      expect(shown).toContain("Net change for Grok Build and Antigravity GET /api/users/:id: new to the other agents");
      expect(shown).toContain("Breaks: GET /api/users/:id. Grok Build and Antigravity's code that calls it the old way stops working");
      expect(shown).toContain("Breaking Grok Build and Antigravity's code will stop working until it is updated.");
      // No shapes, types or file names until "Show code" is opened.
      expect(shown).not.toContain("fullName: string");
      expect(shown).not.toContain("backend/app.js");
      expect(html).toMatch(/<details class="show-code"[^>]*>\s*<summary>Show code/);
      expect(html).not.toMatch(/<details class="show-code"[^>]*\bopen/);
      expect(text(html)).toContain("{ id: number; fullName: string; email: string }");
    }
  });

  it("escapes everything an agent wrote", async () => {
    const { browser, publish } = await setup();
    publish({ ...rename, summary: 'Adds <script>alert("x")</script> & <b>bold</b>.' });
    const html = (await (await browser()).get("/waiting")).body;
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;.");
  });

  it("explains an empty queue", async () => {
    const { browser } = await setup();
    const html = (await (await browser()).get("/waiting")).body;
    expect(text(html)).toContain("Nothing is waiting for you");
    expect(html).toContain('<meta http-equiv="refresh" content="5">');
  });
});

describe("changehop dashboard: requirements, history and agents", () => {
  it("records a requirement and links a change to it, by picking one or typing a new one", async () => {
    const { browser, publish, db } = await setup();
    const c = publish();
    const b = await browser();
    await b.post("/requirements", { title: "Profile page shows full names", details: "Grok Build builds it." });
    expect(listRequirements(db).map((r) => r.title)).toEqual(["Profile page shows full names"]);
    await b.post(`/c/${c.id}/link`, { requirement: "r1" });
    expect(text((await b.get(`/c/${c.id}`)).body)).toContain("For requirement r1 Profile page shows full names");

    await b.post(`/c/${c.id}/link`, { title: "Names match the sign-up form" });
    expect(listRequirements(db).find((r) => r.id === "r2")!.changes).toEqual([c.seq]);

    await b.post(`/c/${c.id}/unlink`, { requirement: "r1" });
    expect(listRequirements(db).find((r) => r.id === "r1")!.changes).toEqual([]);

    await b.post("/requirements/r2/done", { done: "yes" });
    const page = text((await b.get("/requirements")).body);
    expect(page).toMatch(/Met r2 Names match the sign-up form/);
  });

  it("tells you when a requirement cannot be saved", async () => {
    const { browser, db } = await setup();
    const b = await browser();
    const r = await b.post("/requirements", { title: "Use ghp_" + "a".repeat(36) });
    expect(text((await b.get(String(r.headers.location))).body)).toMatch(/not saved.*Describe it without the real value/);
    expect(listRequirements(db)).toEqual([]);
  });

  it("history lists each change with its decision and requirement; agents shows what each did", async () => {
    const { browser, publish, db } = await setup();
    const c1 = publish();
    const r = addRequirement(db, { title: "Profile page shows full names" });
    linkChange(db, c1.seq, r.seq);
    const b = await browser();
    await b.post(`/c/${c1.id}/decide`, { decision: "approve", confirm: "yes" });
    getUpdates(db, "cursor");
    ackUpdate(db, "cursor", c1.id);

    const history = text((await b.get("/history")).body);
    expect(history).toMatch(new RegExp(`${c1.id} Cleared Breaking\\. Users now have fullName instead of name\\. r1 Profile page shows full names Claude Code`));
    expect(text((await b.get("/history?show=refused")).body)).toContain("No changes match");

    const agents = text((await b.get("/agents")).body);
    expect(agents).toMatch(/Claude Code .*c1 published: Users now have fullName instead of name\..*for r1 Profile page shows full names/);
    expect(agents).toMatch(/Grok Build .*c1 applied the update/);
  });
});

describe("changehop dashboard: the contract check", () => {
  const listUsers = (response: string, breaking = false) => ({
    summary: "Users list.",
    reason: "Profile page.",
    endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: response, breaking }],
    files: ["backend/app.js"],
  });

  it("shows approved changes an agent has not picked up, on the Waiting and Agents pages", async () => {
    const { browser, publish } = await setup();
    const b = await browser();
    const c = publish();
    await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes" });
    for (const path of ["/waiting", "/agents"]) {
      const t = text((await b.get(path)).body);
      expect(t).toContain("Approved but not picked up yet");
      expect(t).toContain(`Grok Build has not picked up ${c.id} (breaking, approved just now). It has never connected to changehop.`);
    }
  });

  it("shows backend changes nobody published on the Waiting and Check pages", async () => {
    const { repo, browser } = await setup();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([{ id: 1 }]));\n');
    const b = await browser();
    for (const path of ["/waiting", "/check"]) {
      const t = text((await b.get(path)).body);
      expect(t).toContain("Changed in the backend code but not published");
      expect(t).toContain("GET /api/users is new in the code (backend/app.js line 3). No published change says so.");
      expect(t).toContain("changehop accept");
    }
  });

  it("shows changehop check's problems on the Check page, with the code hidden", async () => {
    const { repo, browser, publish, db } = await setup();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([]));\n');
    writeFile(join(repo, "frontend/app.js"), 'const users = await (await fetch("/api/users")).json();\nfor (const u of users) li.textContent = u.name;\n');
    const b = await browser();
    expect(text((await b.get("/check")).body)).toContain("GET /api/users: could not verify the field it uses. The shape read from the backend code (Array");
    const c = publish(listUsers("{ id: number; fullName: string }[]", true));
    await b.post(`/c/${c.id}/decide`, { decision: "approve", confirm: "yes" });
    const html = (await b.get("/check")).body;
    expect(text(shownByDefault(html))).toContain(`frontend/app.js, line 2 reads "name" of each item from GET /api/users, but the backend does not send it. It sends: id, fullName (as of ${c.id}).`);
    expect(text(shownByDefault(html))).not.toContain("u.name");
    expect(text(html)).toContain("for (const u of users) li.textContent = u.name;");
    void db;
  });

  it("warns on a pending change which frontend lines it would break if approved", async () => {
    const { repo, browser, publish } = await setup();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([]));\n');
    writeFile(join(repo, "frontend/app.js"), 'const users = await (await fetch("/api/users")).json();\nfor (const u of users) li.textContent = u.name;\n');
    const b = await browser();
    const c1 = publish(listUsers("{ id: number; name: string }[]"));
    await b.post(`/c/${c1.id}/decide`, { decision: "approve", confirm: "yes" });
    const c2 = publish(listUsers("{ id: number; fullName: string }[]", true));
    for (const path of ["/waiting", `/c/${c2.id}`]) {
      expect(text((await b.get(path)).body)).toContain('Breaks in the frontend as it is now: frontend/app.js line 2 uses "name" from GET /api/users.');
    }
    // A change that removes nothing the frontend uses gets no warning.
    await b.post(`/c/${c2.id}/decide`, { decision: "reject", confirm: "yes" });
    publish(listUsers("{ id: number; name: string; avatarUrl: string }[]"));
    expect(text((await b.get("/waiting")).body)).not.toContain("Breaks in the frontend");
  });

  it("lists them too when the backend code already has the change, which is how agents publish", async () => {
    const { repo, browser, publish } = await setup();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([{ id: 1, fullName: "A" }]));\napp.get("/api/orders", (req, res) => res.json([{ id: 1 }]));\n');
    writeFile(join(repo, "frontend/app.js"), 'const users = await (await fetch("/api/users")).json();\nfor (const u of users) li.textContent = u.name;\nconst orders = await (await fetch("/api/orders")).json();\nfor (const o of orders) li.textContent = o.total;\n');
    const b = await browser();
    publish(listUsers("{ id: number; fullName: string }[]", true));
    const page = text((await b.get("/waiting")).body);
    expect(page).toContain('Breaks in the frontend as it is now: frontend/app.js line 2 uses "name" from GET /api/users.');
    // Broken as well, but not by this change.
    expect(page).not.toContain("frontend/app.js line 4");
  });
});

describe("changehop dashboard: the command", () => {
  function run(args: string[], opts: { env?: NodeJS.ProcessEnv; interactive?: boolean; cwd: string; onOut?: (t: string) => void }) {
    let out = "";
    let err = "";
    let stop!: () => void;
    const stopped = new Promise<void>((r) => (stop = r));
    const io: Io = {
      cwd: opts.cwd,
      env: opts.env ?? {},
      interactive: opts.interactive ?? true,
      color: false,
      out: (t) => {
        out += t;
        opts.onOut?.(t);
      },
      err: (t) => (err += t),
      untilStopped: () => stopped,
    };
    const code = main(["dashboard", ...args], io);
    return { code, stop, out: () => out, err: () => err };
  }

  it("refuses to start from an agent's shell or without a terminal", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const agent = run([], { cwd: repo, env: { CLAUDECODE: "1" } });
    expect(await agent.code).toBe(1);
    expect(agent.err()).toMatch(/coding agent's shell\. Only a person can open the dashboard, because it can approve changes/);
    const piped = run([], { cwd: repo, interactive: false });
    expect(await piped.code).toBe(1);
    expect(piped.err()).toMatch(/needs an interactive terminal/);
    const port = run(["--port", "http"], { cwd: repo });
    expect(await port.code).toBe(1);
    expect(port.err()).toMatch(/--port must be a number/);
  });

  it("prints a one-time link, serves until stopped, then stops", async () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    let resolveLink!: (u: string) => void;
    const link = new Promise<string>((r) => (resolveLink = r));
    const r = run([], { cwd: repo, onOut: (t) => t.match(/http:\/\/127\.0\.0\.1:\d+\/d\/\S+\/\?key=\S+/) && resolveLink(t.match(/http:\/\/127\.0\.0\.1:\d+\/d\/\S+\/\?key=\S+/)![0]) });
    const url = new URL(await link);
    expect(r.out()).toMatch(/works once, in one browser/);
    expect(r.out()).toMatch(/Do not paste the link into an agent/);
    const status = await new Promise<number>((resolve, reject) => {
      httpRequest({ agent: false, host: "127.0.0.1", port: url.port, path: url.pathname + url.search, headers: { host: url.host } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
        .on("error", reject)
        .end();
    });
    expect(status).toBe(303);
    r.stop();
    expect(await r.code).toBe(0);
    expect(r.out()).toContain("Dashboard stopped.");
  });
});

describe("changehop dashboard: done when you can understand and approve a change without reading code", () => {
  it("a breaking change, its drafts and its requirement read in plain English, and one tick and click sends it", async () => {
    const { browser, publish, db } = await setup();
    // An earlier version Grok Build already has.
    const c1 = publish({ ...rename, summary: "Users include an avatar.", endpoints: [{ ...rename.endpoints[0], response_shape: "{ id: number; name: string; email: string }", breaking: false }] });
    const b = await browser();
    await b.post(`/c/${c1.id}/decide`, { decision: "approve", confirm: "yes" });
    getUpdates(db, "cursor");
    ackUpdate(db, "cursor", c1.id);
    // Two attempts at the rename; the second absorbs the first.
    const c2 = publish({ ...rename, summary: "displayName instead of name.", endpoints: [{ ...rename.endpoints[0], response_shape: "{ id: number; displayName: string; email: string }" }] });
    const c3 = publish();
    await b.post("/requirements", { title: "Profile page shows full names" });
    await b.post(`/c/${c3.id}/link`, { requirement: "r1" });

    const shown = text(shownByDefault((await b.get("/waiting")).body));
    expect(shown).toContain("1 change waiting for your stamp, 1 breaking");
    expect(shown).toContain(`Includes 1 earlier pending change to the same endpoints ( ${c2.id} ), merged into this one`);
    expect(shown).toContain("For requirement r1 Profile page shows full names");
    expect(shown).toContain(`GET /api/users/:id: response removes name; adds fullName (compared with ${c1.id}, the last version they got)`);
    expect(shown).toContain("Approving also replaces");
    expect(shown).toMatch(/Published.*Drafts merged c2.*Stamped waiting for you.*Applied by Grok Build not yet/);
    expect(shown).not.toMatch(/: (string|number)/);

    await b.post(`/c/${c3.id}/decide`, { decision: "approve", confirm: "yes" });
    const update = listUpdates(db, "cursor");
    expect(update.map((u) => u.id)).toEqual([`${c2.id}+${c3.id}`]); // the draft goes out with it, as one update
    expect(text(shownByDefault((await b.get(`/c/${c3.id}`)).body))).toMatch(/Stamped cleared.*Applied by Grok Build not yet/);
  });

  it("shows database, type, dependency and environment items, and a breaking item as a risk (Phase 3)", async () => {
    const { publish, browser } = await setup();
    const c = publish({
      summary: "Order totals are stored in cents.",
      reason: "No float rounding.",
      files: ["backend/app.js"],
      schema: [{ table: "orders", change: "Column total renamed to total_cents.", breaking: true }],
      env: [{ name: "STRIPE_SECRET_KEY", action: "added" }],
    });
    const page = text((await (await browser()).get(`/c/${c.id}`)).body);
    expect(page).toContain("Beyond the API:");
    expect(page).toContain("BREAKING. Database: orders: Column total renamed to total_cents.");
    expect(page).toContain("Breaks: the orders table.");
    expect(page).toContain("New environment variable names: Grok Build and Antigravity will need the values from you; changehop never carries them.");
  });
});

describe("changehop dashboard: refreshes by itself (Phase 4)", () => {
  it("reloads a page with nothing to type in, and never one with a form", async () => {
    const { browser, publish } = await setup();
    const b = await browser();
    for (const path of ["/waiting", "/history", "/agents"]) {
      const html = (await b.get(path)).body;
      expect(html, path).toContain('<meta http-equiv="refresh" content="5">');
      expect(html, path).not.toContain('<iframe class="live"');
    }
    publish();
    const waiting = await b.get("/waiting");
    expect(waiting.body).not.toContain('http-equiv="refresh"');
    expect(waiting.body).toMatch(/<iframe class="live" src="\/live\?since=[\w.-]+&amp;page=%2Fwaiting" title="Live updates"><\/iframe>/);
    const csp = String(waiting.headers["content-security-policy"]);
    expect(csp).toContain("frame-src 'self'");
    expect(csp).not.toContain("script-src");
  });

  it("the live strip says when something changed, with a link that reloads the whole page", async () => {
    const { browser, publish } = await setup();
    const b = await browser();
    publish();
    const since = (await b.get("/waiting")).body.match(/\/live\?since=([\w.-]+)/)![1]!;
    const quiet = await b.get(`/live?since=${since}&page=%2F`);
    expect(quiet.status).toBe(200);
    expect(text(quiet.body)).toMatch(/Up to date \(checked \d\d:\d\d:\d\d\)/);
    expect(quiet.body).toContain('<meta http-equiv="refresh" content="5">');
    expect(String(quiet.headers["content-security-policy"])).toContain("frame-ancestors 'self'");
    expect(quiet.headers["x-frame-options"]).toBe("SAMEORIGIN");
    publish({ ...rename, summary: "Another one.", endpoints: [{ ...rename.endpoints[0]!, path: "/api/orders/:id" }] });
    const news = await b.get(`/live?since=${since}&page=%2Fc%2Fc1`);
    expect(text(news.body)).toContain("New since this page loaded: 1 more change waiting.");
    expect(news.body).toContain('<a href="/c/c1" target="_top">Reload</a>');
    // Only a dashboard path is followed.
    expect((await b.get(`/live?since=x&page=${encodeURIComponent("//evil.example")}`)).body).toContain('<a href="/" target="_top">');
  });

  it("other pages still refuse to be framed", async () => {
    const { browser } = await setup();
    const r = await (await browser()).get("/history");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(String(r.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
  });
});


describe("the Check page uses lanes (Phase 4)", () => {
  it("sorts backend from frontend by changehop.config.json and says so", async () => {
    const { repo, browser } = await setup();
    writeFile(join(repo, "backend/app.js"), 'import express from "express";\nconst app = express();\napp.get("/api/users", (req, res) => res.json([]));\napp.listen(3000);\n');
    writeFile(join(repo, "frontend/mock.js"), 'import express from "express";\nconst app = express();\napp.get("/api/legacy", (req, res) => res.json({}));\napp.listen(4000);\n');
    writeFile(join(repo, "frontend/app.js"), 'const old = await (await fetch("/api/legacy")).json();\n');
    writeFile(join(repo, "changehop.config.json"), JSON.stringify({ lanes: { "claude-code": ["backend"], cursor: ["frontend"] } }));
    const t = text((await (await browser()).get("/check")).body);
    expect(t).toContain("Backend and frontend from the lanes in changehop.config.json: backend = claude-code (backend), frontend = cursor (frontend).");
    expect(t).toContain("/api/legacy");
  });
});

describe("Phase 10 on the dashboard", () => {
  const split = { ...rename, summary: "Users have firstName and lastName.", endpoints: [{ ...rename.endpoints[0], response_shape: "{ id: number; firstName: string; lastName: string; email: string }" }] };

  it("two contradicting changes ask which one is right, in plain words, and only the choice made decides", async () => {
    const { db, repo, publish, browser } = await setup();
    publish();
    publishChange({ db, agentId: "cursor", worktree: repo, root: repo }, split);
    const { get, post } = await browser();
    const html = (await get("/waiting")).body;
    const seen = text(shownByDefault(html));
    expect(seen).toContain("Which one is right?");
    expect(seen).toContain("Why it waits: it contradicts c1 from Claude Code about GET /api/users/:id, so you have to choose.");
    expect(seen).toContain("Response: only c2 has firstName, lastName; only c1 has fullName.");
    expect(seen).not.toContain("{ id: number");
    expect(seen).toContain("Use c2 and refuse c1");

    // A page loaded before c1 arrived does not know about it: nothing is decided.
    const stale = await post("/c/c2/decide", { decision: "approve", confirm: "yes", back: "/" });
    expect(stale.headers.location).toBe("/");
    expect(text((await get("/waiting")).body)).toMatch(/c2 contradicts c1/);
    expect(loadChange(db, 2)!.status).toBe("pending");

    await post("/c/c2/decide", { decision: "approve", confirm: "yes", over: "c1", back: "/" });
    expect(loadChange(db, 2)!.status).toBe("approved");
    expect(loadChange(db, 1)).toMatchObject({ status: "rejected", rejectReason: expect.stringContaining("chose c2") });
  });

  it("shows who a change goes to, who not and why; one box sends it to everyone", async () => {
    const { db, repo, publish, browser } = await setup();
    writeFile(join(repo, "frontend/app.js"), 'fetch("/api/users/1");\n');
    writeFile(join(repo, "docs/guide.md"), "# Install\n");
    writeFile(join(repo, "changehop.config.json"), JSON.stringify({ lanes: { "claude-code": ["backend"], cursor: ["frontend"], antigravity: ["docs"] } }));
    publish();
    const { get, post } = await browser();
    const seen = text(shownByDefault((await get("/waiting")).body));
    expect(seen).toMatch(/Goes to Grok Build: frontend\/app\.js mentions GET \/api\/users\/:id/);
    expect(seen).toMatch(/Not sent to Antigravity: nothing in docs\//);
    expect(seen).toContain("Approve and send to Grok Build");
    expect(seen).toContain("Send it to Antigravity too");
    await post("/c/c1/decide", { decision: "approve", confirm: "yes" });
    expect(listUpdates(db, "cursor").map((u) => u.id)).toEqual(["c1"]);
    expect(listUpdates(db, "antigravity")).toEqual([]);
    expect(text((await get("/c/c1")).body)).toMatch(/Not sent to Antigravity/);

    publish({ ...rename, endpoints: [{ ...rename.endpoints[0], path: "/api/users/:id/card" }], files: ["backend/card.js"] });
    await post("/c/c2/decide", { decision: "approve", confirm: "yes", everyone: "yes" });
    expect(listUpdates(db, "antigravity").map((u) => u.id)).toEqual(["c2"]);
  });

  it("the Agents page starts with what each agent is doing now, what is unfinished and what is blocked", async () => {
    const { publish, browser } = await setup();
    publish();
    const { get } = await browser();
    const seen = text((await get("/agents")).body);
    expect(seen).toMatch(/What each agent is doing.*Claude Code Now .*Unfinished .*Blocked c1 \(breaking\) waits for you: the project is in manual mode/);
    expect(seen).toMatch(/Grok Build Now changehop has seen nothing from it yet/);
  });
});

describe("changehop dashboard: in plain language (Phase 11)", () => {
  /** A finished session with one request, one asked and one unasked item, and one file git shows. */
  async function withSession() {
    const s = await setup();
    setCapture(s.db, true);
    startSession(s.db, "claude-code", s.repo, "s1");
    recordBrief(s.db, { agentId: "claude-code", worktree: s.repo, session: "s1", kind: "session", chars: 1430 });
    const q = recordRequest(s.db, { agentId: "claude-code", worktree: s.repo, text: "Let people cancel an <order>", source: "hook", conversation: "s1" })!;
    writeFile(join(s.repo, "backend/cancel.js"), "export const cancel = 1;\n");
    reportWork({ db: s.db, agentId: "claude-code", worktree: s.repo }, {
      items: [
        { did: "Orders can be cancelled.", files: ["backend/cancel.js", "backend/never.js"], request: q.id },
        { did: "Added dark mode.", files: [], request: null },
      ],
    });
    saveProgress({ db: s.db, agentId: "claude-code", worktree: s.repo }, { next: ["Add the Cancel button"] });
    recordTurn(s.db, "claude-code", s.repo, { session: "s1", ended: "finished" });
    return { ...s, ...(await s.browser()) };
  }

  it("opens on what needs me and what happened since I last looked, and only my button moves the mark", async () => {
    const { get, post, publish, db } = await withSession();
    publish();
    const home = await get("/");
    const seen = text(shownByDefault(home.body));
    expect(seen).toMatch(/What needs you.*c1 from Claude Code \(breaking\) waits for your yes: Users now have fullName instead of name\./);
    expect(home.body).toContain('href="/waiting#c1"');
    expect(seen).toMatch(/You have not marked anything as seen yet, so this is the last 7 days/);
    expect(seen).toMatch(/Claude Code.*Let people cancel an &lt;order&gt;/);
    expect(home.body).not.toContain("<order>");
    // It never reloads under the reader; the live strip tells.
    expect(home.body).not.toContain('http-equiv="refresh"');
    expect(home.body).toContain('class="live"');

    await get("/");
    expect(lastLooked(db)).toBeNull();
    const at = home.body.match(/name="at" value="([^"]+)"/)![1]!;
    expect((await post("/seen", { at }, { csrf: "wrong" })).status).toBe(403);
    expect(lastLooked(db)).toBeNull();
    const r = await post("/seen", { at });
    expect(r.headers.location).toBe("/");
    expect(lastLooked(db)).toBe(at);
    const after = text((await get("/")).body);
    expect(after).toMatch(/What needs you.*c1 from Claude Code/);
    expect(after).toContain("Nothing new since you last looked");
    expect(after).not.toContain("Let people cancel");
    // A bad time is refused with a reason, and changes nothing.
    await post("/seen", { at: "tomorrow" });
    expect(text((await get("/")).body)).toContain("is not a time changehop wrote");
    expect(lastLooked(db)).toBe(at);
  });

  it("shows each session in the same rows, with file names behind Show files", async () => {
    const { get } = await withSession();
    const page = await get("/sessions");
    const seen = text(shownByDefault(page.body));
    expect(seen).toMatch(/You asked “Let people cancel an &lt;order&gt;”.*It says it did Orders can be cancelled\..*Git confirms 1 file changed \(1 line added\).*You did not ask for Added dark mode\..*Unfinished Next: Add the Cancel button\./);
    expect(seen).toContain("It says it changed 1 file where git shows no change.");
    expect(seen).not.toContain("backend/cancel.js");
    expect(text(page.body)).toContain("backend/cancel.js");
    expect(text(page.body)).toContain("backend/never.js");
    expect(text((await get("/sessions?agent=cursor")).body)).toContain("No sessions");
    expect((await get("/asked")).body).toMatch(/href="\/sessions" aria-current="page"/);
  });

  it("shows how big a brief was, and claims no savings", async () => {
    const { get } = await withSession();
    for (const path of ["/", "/sessions"]) {
      const seen = text((await get(path)).body);
      expect(seen, path).toMatch(/Brief it got \d[\d,]* characters, roughly [\d,]+ to [\d,]+ tokens/);
      expect(seen, path).not.toMatch(/saved (you )?[\d~]|saves [\d~]|% (less|fewer|faster)/i);
    }
    expect(text((await get("/sessions")).body)).toContain("has not been measured");
  });

  it("searches one timeline of changes, decisions and handoffs", async () => {
    const { get, publish, db, repo } = await withSession();
    publish();
    rejectChange(db, 1, "Not <now>");
    addDecision(db, { decision: "Use SQLite", why: "One file" }, repo);
    const all = await get("/timeline");
    expect(all.body).not.toContain("<now>");
    const seen = text(all.body);
    expect(seen).toMatch(/You decided: Use SQLite\. Why: One file.*You refused c1.*Claude Code published c1/);
    expect(all.body).toContain('<a class="code" href="/c/c1">c1</a>');
    const found = text((await get("/timeline?q=sqlite")).body);
    expect(found).toContain("You decided: Use SQLite");
    expect(found).not.toContain("published c1");
    expect(text((await get("/timeline?kind=change")).body)).not.toContain("SQLite");
    const none = await get(`/timeline?q=${encodeURIComponent('"><script>')}`);
    expect(none.body).not.toContain("<script>");
    expect(text(none.body)).toContain("Nothing matches");
    expect((await get("/history")).body).toMatch(/href="\/timeline" aria-current="page"/);
  });

  it("a finished turn shows up in the live strip", async () => {
    const { get, db, repo } = await withSession();
    const since = (await get("/")).body.match(/\/live\?since=([\w.-]+)/)![1]!;
    recordTurn(db, "claude-code", repo, { session: "s1", ended: "finished" });
    expect(text((await get(`/live?since=${since}&page=%2F`)).body)).toContain("An agent finished a turn.");
  });
});
