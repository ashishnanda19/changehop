// changehop check: frontend API calls against backend routes and approved shapes.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { checkContract, segmentsOf, sourceFiles, type CheckInput, type Route, type ShapeVersion } from "../src/core/contract/check.js";
import { scanSource, type ApiCall } from "../src/core/contract/frontend.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { shapeNode } from "../src/core/shapes.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const DEMO = fileURLToPath(new URL("../demo/", import.meta.url));
const launch = { command: process.execPath, args: ["changehop", "mcp"] };

function reads(call: ApiCall | undefined): string[] {
  return (call?.reads ?? []).map((r) => `${r.path.join(".")}@${r.line}`);
}

function one(code: string, file = "web/app.js") {
  const scan = scanSource(file, code);
  return { ...scan, call: scan.calls[0] };
}

describe("finding API calls and what the frontend reads", () => {
  it("follows fetch, await and .json() to the fields used, with their lines", () => {
    const { call } = one(`async function load(id) {
  const res = await fetch(\`/api/users/\${id}?full=1\`);
  const user = await res.json();
  title.textContent = user.name;
  return user.address.city;
}`);
    expect(call).toMatchObject({ method: "GET", segments: ["api", "users", ":"], prefixUnknown: false, external: false, line: 2 });
    expect(reads(call)).toEqual(["name@4", "address@5", "address.city@5"]);
  });

  it("treats a wrapper like api(path, options) as one call per use, and ignores what the wrapper itself reads", () => {
    const { calls } = one(`async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}
const users = await api("/api/users");
for (const u of users) show(u.email);
await api("/api/orders", { method: "POST", body: JSON.stringify({ userId: 1, items }) });`);
    expect(calls.map((c) => [c.line, c.method, c.segments?.join("/")])).toEqual([
      [7, "GET", "api/users"],
      [9, "POST", "api/orders"],
    ]);
    expect(reads(calls[0])).toEqual(["[]@8", "[].email@8"]); // "[]": it is used as a list
    expect(calls[1]!.body).toEqual({ keys: ["userId", "items"], complete: true, line: 9 });
  });

  it("does not take what is read from a failed answer for a part of the good one", () => {
    // As the real Antigravity wrote it in the first hand-over (Phase 22).
    const { calls } = one(`async function readError(res, fallback) {
  try { return (await res.json())?.error || fallback; } catch { return fallback; }
}
async function load() {
  const res = await fetch("/api/orders");
  if (!res.ok) { show(await readError(res, "failed")); return; }
  const orders = await res.json();
  list(orders.total);
}
async function pay() {
  const res = await fetch("/api/pay", { method: "POST" });
  const body = await res.json();
  if (res.status >= 400) show(body.reason);
  else show(body.paid);
}
async function other() {
  const res = await fetch("/api/other");
  if (res.ok) return res.json();
  const { reason } = await res.json();
  throw new Error(reason);
}
async function last() {
  const res = await fetch("/api/last");
  const body = await res.json();
  if (!res.ok || !body.items) show(body.count);
  return res.ok ? body.id : body.reason;
}`);
    expect(calls.map(reads)).toEqual([["total@8"], ["paid@14"], [], ["items@25", "count@25", "id@26"]]);
  });

  it("follows .then chains, array callbacks, destructuring, and values passed to functions in the same file", () => {
    const { call } = one(`let selected = null;
function showOrders(user) { selected = user; title.textContent = user.fullName; }
fetch("/api/users")
  .then((r) => r.json())
  .then((users) => {
    users.filter((u) => u.active).map(({ id, email }) => id + email);
    const first = users.find((u) => u.id === 1);
    showOrders(first);
    users[0].team.name;
  });
document.onclick = () => selected.id;`);
    expect(reads(call).sort()).toEqual(
      ["[]@6", "[].active@6", "[].id@6", "[].email@6", "[]@7", "[].id@7", "[].fullName@2", "[]@9", "[].team@9", "[].team.name@9", "[].id@11"].sort(),
    );
  });

  it("reads axios calls, their .data and request bodies", () => {
    const { calls } = one(`import axios from "axios";
const { data } = await axios.get("/api/orders", { params: { userId } });
data.forEach((o) => o.total);
const res = await axios.post("/api/orders", { userId, items, ...extra });
res.data.id;`);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(reads(calls[0])).toEqual(["[]@3", "[].total@3"]);
    expect(calls[1]!.body).toEqual({ keys: ["userId", "items"], complete: false, line: 4 });
    expect(reads(calls[1])).toEqual(["id@5"]);
  });

  it("knows a base URL is unknown, skips other servers, and says when a URL is built at run time", () => {
    const { calls, problems } = one(`const API = import.meta.env.VITE_API;
fetch(\`\${API}/users/\${id}\`);
fetch("https://api.github.com/repos");
fetch("http://localhost:3000/api/health");
fetch(urlFromSomewhere());
const BASE = "/api";
fetch(BASE + "/orders/" + id, { method: verb });`);
    expect(calls.map((c) => [c.segments?.join("/") ?? null, c.prefixUnknown, c.external, c.method])).toEqual([
      ["users/:", true, false, "GET"],
      [null, false, true, "GET"],
      ["api/health", false, false, "GET"],
      ["api/orders/:", false, false, null],
    ]);
    expect(problems).toEqual([{ file: "web/app.js", line: 5, reason: expect.stringContaining("built at run time") }]);
  });

  it("reads TypeScript and JSX, and reports a file it cannot parse", () => {
    const { call } = one(
      `type User = { name: string };
export function Profile({ id }: { id: number }) {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => { fetch(\`/api/users/\${id}\`).then((r) => r.json() as Promise<User>).then((u) => setUser(u)); }, [id]);
  return <h1>{user?.name}</h1>;
}`,
      "web/Profile.tsx",
    );
    expect(call).toMatchObject({ method: "GET", segments: ["api", "users", ":"] });
    expect(scanSource("web/bad.js", "fetch('/api/x').then(r => {").problems[0]?.reason).toMatch(/could not parse/);
  });
});

describe("reading shape strings", () => {
  it("tells objects, lists and named types apart, ignoring null", () => {
    expect(shapeNode("{ id: number; name?: string }")).toMatchObject({ kind: "object" });
    expect(shapeNode("{ id: number }[]")).toEqual({ kind: "array", element: "{ id: number }" });
    expect(shapeNode("Array<{ id: number }> | null")).toEqual({ kind: "array", element: "{ id: number }" });
    expect(shapeNode("User[]")).toEqual({ kind: "array", element: "User" });
    expect(shapeNode("User")).toEqual({ kind: "other" });
    expect(shapeNode("{ a: 1 } | { b: 2 }")).toEqual({ kind: "other" });
  });
});

function route(method: string, path: string, line = 1, code: { response?: string | null; request?: string | null; why?: string | null } = {}): Route {
  return { method, path, segments: segmentsOf(path), file: "server/app.js", line, response: code.response ?? null, request: code.request ?? null, why: code.why ?? "it is a test route with no code" };
}
function shape(id: number, method: string, path: string, response: string, request = "none"): ShapeVersion {
  return { id: `c${id}`, seq: id, method, path, segments: segmentsOf(path), request, response };
}
function input(code: string, routes: Route[], shapes: ShapeVersion[], extra: Partial<CheckInput> = {}): CheckInput {
  const file = "web/app.js";
  return { scans: [{ file, scan: scanSource(file, code), lines: code.split("\n") }], routes, unread: [], shapes, frontendFiles: [file], backendFiles: ["server/app.js"], skipped: [], ...extra };
}

describe("comparing calls with the backend", () => {
  const routes = [route("GET", "/api/users", 10), route("GET", "/api/users/:id", 12), route("POST", "/api/users", 14), route("GET", "/api/orders", 20)];

  it("reports a wrong path with the closest route, and a wrong method with the ones that exist", () => {
    const r = checkContract(input(`fetch("/api/user/" + id);\nfetch("/api/users/" + id, { method: "DELETE" });`, routes, []));
    expect(r.problems.map((p) => [p.kind, p.line, p.message])).toEqual([
      ["wrong-path", 1, "calls GET /api/user/…, but the backend has no route for that path. Closest: GET /api/users/:id (server/app.js line 12)."],
      ["wrong-method", 2, "calls DELETE /api/users/:id, but the backend only has GET for that path (server/app.js line 12)."],
    ]);
  });

  it("reports a renamed field the frontend still uses, and says which approved change removed it", () => {
    const shapes = [
      shape(4, "GET", "/api/users", "{ id: number; fullName: string; email: string }[]"),
      shape(1, "GET", "/api/users", "{ id: number; name: string; email: string }[]"),
    ];
    const r = checkContract(input(`const users = await (await fetch("/api/users")).json();\nfor (const u of users) {\n  li.textContent = u.name + u.email;\n}`, routes, shapes));
    expect(r.problems).toEqual([
      {
        kind: "unknown-field",
        file: "web/app.js",
        line: 3,
        endpoint: "GET /api/users",
        field: "name",
        message: 'reads "name" of each item from GET /api/users, but the backend does not send it (c4 removed it and added "fullName"). It sends: id, fullName, email (as of c4).',
        code: "li.textContent = u.name + u.email;",
      },
    ]);
    expect(r.callsWithShapes).toBe(1);
  });

  it("checks nested fields and lists, and request bodies", () => {
    const shapes = [
      shape(2, "GET", "/api/orders", "{ id: number; items: { product: string; qty: number }[] }[]"),
      shape(3, "POST", "/api/users", "{ id: number }", "{ name: string; email: string; team?: string }"),
      shape(3, "GET", "/api/users/:id", "{ id: number; name: string }"),
    ];
    const r = checkContract(
      input(
        `const orders = await (await fetch("/api/orders")).json();
orders.map((o) => o.items.map((i) => i.quantity));
await fetch("/api/users", { method: "POST", body: JSON.stringify({ name, mail }) });
const one = await (await fetch("/api/users/" + id)).json();
one.forEach((x) => x);`,
        routes,
        shapes,
      ),
    );
    expect(r.problems.map((p) => [p.kind, p.line, p.field])).toEqual([
      ["unknown-field", 2, "items[].quantity"],
      ["unknown-request-field", 3, "mail"],
      ["missing-request-field", 3, "email"],
      ["not-a-list", 5, "(the response)"],
    ]);
    expect(r.problems[0]!.message).toContain('reads "quantity" inside "items[]" from GET /api/orders');
  });

  it("says what it could not check instead of guessing", () => {
    const shapes = [shape(1, "GET", "/api/orders", "Order[]")];
    const r = checkContract(
      input(
        `const users = await (await fetch("/api/users")).json(); users.map((u) => u.name);
const orders = await (await fetch("/api/orders")).json(); orders.map((o) => o.total);
fetch("/data/config.json");
fetch(\`/api/users/\${id}\`, opts);`,
        routes,
        shapes,
      ),
    );
    expect(r.problems).toEqual([]);
    const reasons = r.notChecked.map((n) => n.reason).join("\n");
    expect(reasons).toContain("GET /api/users: could not verify the field it uses. Changehop could not read its response from the backend code (it is a test route with no code), and no approved change describes it.");
    expect(reasons).toContain("GET /api/orders: could not verify 1 field read. Its approved shape (Order[]) does not list fields, and changehop could not read its response from the backend code (it is a test route with no code).");
    expect(reasons).toContain("1 call does not say the method in a way changehop can read");
    expect(reasons).toContain("to paths no backend route starts with, probably static files or another server: /data/config.json");
  });

  it("says so when it finds no backend routes, or routes it could not read", () => {
    const none = checkContract(input(`fetch("/api/users")`, [], [], { backendFiles: [] }));
    expect(none.notChecked[0]!.reason).toMatch(/found no backend files.*--backend <folder>/);
    const unread = [{ file: "server/app.js", line: 30, reason: "a router is mounted under a computed prefix (base), so changehop cannot tell the paths of its routes.", affects: "paths" as const }];
    const partly = checkContract(input(`fetch("/api/teams/1")`, routes, [], { unread }));
    expect(partly.problems).toEqual([]);
    expect(partly.notChecked.map((n) => n.reason)).toEqual([
      "server/app.js line 30: a router is mounted under a computed prefix (base), so changehop cannot tell the paths of its routes.",
      "web/app.js line 1: could not verify GET /api/teams/1: no route changehop read has that path, but some routes could not be read (above).",
    ]);
  });

  it("compares field names with the shapes read from the backend code", () => {
    const code = [
      route("GET", "/api/users", 10, { response: "Array<{ id: number; fullName: string; email: string }>", request: "none" }),
      route("POST", "/api/users", 14, { response: "{ id: number }", request: "{ name: unknown; email: unknown }" }),
    ];
    const r = checkContract(
      input(`const users = await (await fetch("/api/users")).json();\nfor (const u of users) li.textContent = u.name + u.email;\nawait fetch("/api/users", { method: "POST", body: JSON.stringify({ name, mail }) });`, code, []),
    );
    expect(r.problems.map((p) => [p.kind, p.line, p.message])).toEqual([
      ["unknown-field", 2, 'reads "name" of each item from GET /api/users, but the backend code does not send it. It sends: id, fullName, email (server/app.js line 10).'],
      ["unknown-request-field", 3, 'sends "mail" to POST /api/users, but the backend code does not read it. It reads: name, email (server/app.js line 14).'],
    ]);
    expect(r.notChecked).toEqual([]);
    expect(r.callsWithShapes).toBe(2);
  });

  it("does not call `error` missing: it is read to see whether the answer failed. Unless an approved change removed it", () => {
    const code = [route("GET", "/api/jobs/:id", 10, { response: "{ id: number }" })];
    const page = 'const job = await (await fetch("/api/jobs/1")).json();\nif (job.error) show(job.error);\nshow(job.name);';
    expect(checkContract(input(page, code, [])).problems.map((p) => p.field)).toEqual(["name"]);
    const shapes = [shape(4, "GET", "/api/jobs/:id", "{ id: number }"), shape(1, "GET", "/api/jobs/:id", "{ id: number; error: string }")];
    expect(checkContract(input(page, code, shapes)).problems.map((p) => p.field)).toEqual(["error", "name"]);
  });

  it("gives one problem when the code and the approved change both lack a field", () => {
    const code = [route("GET", "/api/users", 10, { response: "Array<{ id: number; fullName: string }>" })];
    const shapes = [shape(4, "GET", "/api/users", "{ id: number; fullName: string }[]"), shape(1, "GET", "/api/users", "{ id: number; name: string }[]")];
    const r = checkContract(input(`const users = await (await fetch("/api/users")).json();\nusers.map((u) => u.name);`, code, shapes));
    expect(r.problems.map((p) => p.message)).toEqual([
      'reads "name" of each item from GET /api/users, but the backend does not send it (c4 removed it and added "fullName"). It sends: id, fullName (as of c4). The backend code does not send it either.',
    ]);
  });

  it("says could not verify when the code's shape cannot be read and nothing is approved", () => {
    const code = [route("GET", "/api/users", 10, { response: null, why: "it comes from db.query(), which changehop cannot follow" })];
    const r = checkContract(input(`const users = await (await fetch("/api/users")).json();\nusers.map((u) => u.name);`, code, []));
    expect(r.problems).toEqual([]);
    expect(r.notChecked.map((n) => n.reason)).toEqual([
      "GET /api/users: could not verify the field it uses. Changehop could not read its response from the backend code (it comes from db.query(), which changehop cannot follow), and no approved change describes it.",
    ]);
  });
});

describe("which files are frontend and backend", () => {
  it("finds server code and the files beside it, skips tests, config and ignored files, and honours --frontend/--backend", () => {
    const repo = makeRepo();
    const put = (path: string, text: string) => {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    put("server/app.js", 'import express from "express";');
    put("server/store.js", "export const store = {};");
    put("web/app.js", 'fetch("/api/users")');
    put("web/app.test.js", "test()");
    put("vite.config.ts", "export default {}");
    put("dist/bundle.js", 'fetch("/api")');
    put(".gitignore", "dist/\n");
    git(repo, "add", "-A");
    expect(sourceFiles(repo)).toMatchObject({ frontend: ["web/app.js"], backend: ["server/app.js", "server/store.js"], skipped: [] });
    expect(sourceFiles(repo, { frontend: "web", backend: "server" })).toMatchObject({ frontend: ["web/app.js"], backend: ["server/app.js", "server/store.js"] });
  });
});

describe("changehop check on the demo app (done when a renamed field the frontend still uses is reported)", () => {
  function demoRepo() {
    const repo = tempDir("changehop-check-");
    cpSync(DEMO, repo, { recursive: true, filter: (src) => !src.includes("node_modules") });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "demo");
    init({ cwd: repo, env: {}, launch });
    const approve = (raw: unknown) => {
      const db = openDatabase(join(repo, ".changehop", "changehop.db"));
      try {
        const c = publishChange({ db, agentId: "claude-code", worktree: repo, root: repo }, raw).change;
        approveChange(db, c.seq);
        return c;
      } finally {
        db.close();
      }
    };
    const run = async () => {
      let out = "";
      const io: Io = { cwd: repo, env: {}, interactive: false, color: false, out: (t) => (out += t), err: (t) => (out += t) };
      const code = await main(["check"], io);
      return { code, out };
    };
    return { repo, approve, run };
  }
  const users = (response: string, breaking = false) => ({
    summary: "Users list.",
    reason: "Profile page.",
    files: ["backend/app.js"],
    endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: response, breaking }],
  });

  it("passes on the demo as shipped, then reports both places that still read name after the rename is approved", async () => {
    const { approve, run } = demoRepo();
    const first = await run();
    expect(first.out).toContain("Checked 3 API calls in 1 file of frontend code against 6 backend routes (3 files)");
    expect(first.out).toContain("No problems found. All 3 calls were verified.");
    expect(first.code).toBe(0);

    approve(users("{ id: number; name: string; email: string }[]"));
    expect((await run()).out).toContain("No problems found.");

    const c2 = approve(users("{ id: number; fullName: string; email: string }[]", true));
    const after = await run();
    expect(after.code).toBe(1);
    expect(after.out).toContain("2 problems:");
    const msg = `reads "name" of each item from GET /api/users, but the backend does not send it (${c2.id} removed it and added "fullName").`;
    expect(after.out).toContain(`frontend/app.js:33  ${msg}`);
    expect(after.out).toContain(`frontend/app.js:84  ${msg}`);
  });
});
