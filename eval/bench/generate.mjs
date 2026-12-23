// Generates a changehop database with a realistic history of API changes, in
// the end state changehop's own code would leave it (approved, superseded,
// rejected, pending, acknowledgements), without running git for each change.
// Deterministic: the same size and seed give the same database.
import { openDatabase } from "../../dist/core/db.js";
import { routeKey } from "../../dist/core/routes.js";

const RESOURCES = [
  "users", "orders", "products", "invoices", "payments", "carts", "reviews", "categories", "coupons", "shipments",
  "addresses", "sessions", "teams", "projects", "tasks", "comments", "notifications", "messages", "files", "reports",
  "subscriptions", "plans", "customers", "vendors", "inventory", "warehouses", "returns", "refunds", "tickets", "webhooks",
];
const FIELDS = ["name", "fullName", "email", "status", "createdAt", "updatedAt", "total", "items", "price", "title", "notes", "ownerId", "currency", "quantity", "tags", "dueDate", "priority", "url", "role", "count"];
const VERBS = [
  (e, a, b) => `${e} now returns ${b} instead of ${a}.`,
  (e, a, b) => `Renamed ${a} to ${b} in ${e}.`,
  (e, a) => `${e} no longer includes ${a}.`,
  (e, a, b) => `${e} adds ${b} to the response.`,
  (e, a, b) => `${e} accepts ${b} in the request body.`,
];
const REASONS = [
  "The page needs it.", "Product asked for it.", "It was confusing for clients.", "Matches the new design.",
  "Removes a field nobody used.", "Needed for the mobile app.", "Makes pagination possible.", "Fixes a bug report.",
];

/** Small seeded PRNG (mulberry32), so runs are repeatable. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function endpointsOf(resource) {
  return [
    ["GET", `/api/${resource}`],
    ["GET", `/api/${resource}/:id`],
    ["POST", `/api/${resource}`],
    ["PATCH", `/api/${resource}/:id`],
    ["DELETE", `/api/${resource}/:id`],
  ];
}

/**
 * changes: how many changes to generate.
 * Agents: claude-code publishes most (backend), cursor the rest. Cursor is up
 * to date (it handled everything but the last three approved changes);
 * Antigravity was added late and has published and acknowledged nothing (the
 * worst case for get_updates); Claude Code handled everything. Each agent has
 * seen its own rejections.
 */
export function generate(path, { changes, seed = 1, pending = 20 }) {
  const rand = rng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  // Popular resources change more often (a rough Zipf curve).
  const weights = RESOURCES.map((_, i) => 1 / (i + 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const resource = () => {
    let r = rand() * total;
    for (let i = 0; i < RESOURCES.length; i++) if ((r -= weights[i]) <= 0) return RESOURCES[i];
    return RESOURCES[0];
  };

  const db = openDatabase(path, { create: true });
  const t0 = Date.parse("2026-01-01T09:00:00Z");
  const iso = (i) => new Date(t0 + i * 37 * 60_000).toISOString(); // about 39 a day
  db.exec("BEGIN");
  for (const [id, name] of [["claude-code", "Claude Code"], ["cursor", "Cursor"], ["antigravity", "Antigravity"]]) {
    db.prepare("INSERT INTO agents (id, display_name, registered_at) VALUES (?, ?, ?)").run(id, name, iso(0));
  }
  const reqCount = Math.max(10, Math.round(changes / 20));
  for (let r = 1; r <= reqCount; r++) db.prepare("INSERT INTO requirements (title, created_at) VALUES (?, ?)").run(`Requirement ${r}: ${pick(RESOURCES)} ${pick(FIELDS)}`, iso(0));

  const insChange = db.prepare(
    `INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, git_commit, git_dirty, status, decided_at, approved_at, reject_reason)
     VALUES (?, ?, ?, ?, 'main', ?, 0, ?, ?, ?, ?)`,
  );
  const insEndpoint = db.prepare("INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking, route_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const insFile = db.prepare("INSERT INTO change_files (change_seq, path) VALUES (?, ?)");
  const insWarning = db.prepare("INSERT INTO change_warnings (change_seq, position, kind, message) VALUES (?, 0, 'unpublished-route', ?)");
  const insSkill = db.prepare("INSERT INTO change_skills (change_seq, skill) VALUES (?, ?)");
  const insReq = db.prepare("INSERT INTO change_requirements (change_seq, requirement_seq, linked_at) VALUES (?, ?, ?)");

  const truth = []; // per change: { seq, agent, status, endpoints }
  for (let i = 0; i < changes; i++) {
    const r = rand();
    const agent = r < 0.88 ? "claude-code" : "cursor";
    const res = resource();
    const all = endpointsOf(res);
    const n = 1 + Math.floor(rand() * 3);
    const eps = [...new Set(Array.from({ length: n }, () => Math.floor(rand() * all.length)))].map((k) => all[k]);
    const isPending = i >= changes - pending;
    const status = isPending ? "pending" : rand() < 0.06 ? "rejected" : "approved";
    const [a, b] = [pick(FIELDS), pick(FIELDS)];
    const summary = pick(VERBS)(`${eps[0][0]} ${eps[0][1]}`, a, b);
    const decided = status === "pending" ? null : iso(i + 0.5);
    const result = insChange.run(agent, iso(i), summary, pick(REASONS), (Math.floor(rand() * 2 ** 32)).toString(16).padStart(8, "0").repeat(5), status, decided, status === "approved" ? decided : null, status === "rejected" ? "Not now." : null);
    const seq = Number(result.lastInsertRowid);
    eps.forEach(([m, p], pos) => {
      const fields = [...new Set(Array.from({ length: 3 + Math.floor(rand() * 5) }, () => pick(FIELDS)))];
      const shape = `{ id: number; ${fields.map((f) => `${f}: string`).join("; ")} }`;
      insEndpoint.run(seq, pos, m, p, m === "GET" || m === "DELETE" ? "none" : shape, p.endsWith(":id") || m === "POST" ? shape : `Array<${shape}>`, rand() < 0.25 ? 1 : 0, routeKey(m, p));
    });
    insFile.run(seq, agent === "claude-code" ? `backend/routes/${res}.js` : `frontend/${res}.js`);
    if (rand() < 0.3) insWarning.run(seq, `GET /api/${res}/:id changed but is not in endpoints.`);
    if (rand() < 0.1) insSkill.run(seq, pick(["api-design", "express-errors", "testing"]));
    if (rand() < 0.4) insReq.run(seq, 1 + Math.floor(rand() * reqCount), iso(i));
    truth.push({ seq, agent, status, endpoints: eps.map(([m, p]) => `${m} ${p}`) });
  }

  // Supersede: an approved change is replaced once a later approved change
  // from the same agent covers all its endpoints (what approveChange does).
  const latest = new Map(); // agent + endpoint -> newest approved seq
  for (const c of [...truth].reverse()) {
    if (c.status !== "approved") continue;
    const covers = c.endpoints.map((e) => latest.get(`${c.agent} ${e}`)).filter((x) => x !== undefined);
    if (covers.length === c.endpoints.length) {
      const by = Math.max(...covers);
      db.prepare("UPDATE changes SET status = 'superseded', superseded_by = ? WHERE seq = ?").run(by, c.seq);
      c.status = "superseded";
    }
    for (const e of c.endpoints) if (!latest.has(`${c.agent} ${e}`)) latest.set(`${c.agent} ${e}`, c.seq);
  }

  // Acknowledgements.
  const everApproved = truth.filter((c) => c.status === "approved" || c.status === "superseded");
  const ack = db.prepare("INSERT INTO acks (agent_id, change_seq, acked_at, auto_reason) VALUES (?, ?, ?, ?)");
  const fromOthers = (me) => everApproved.filter((c) => c.agent !== me);
  for (const c of fromOthers("claude-code")) ack.run("claude-code", c.seq, iso(c.seq), null);
  const cursorSees = fromOthers("cursor");
  const unread = new Set(cursorSees.slice(-3).map((c) => c.seq)); // the last three are new for Cursor
  for (const c of cursorSees) if (!unread.has(c.seq)) ack.run("cursor", c.seq, iso(c.seq), c.status === "superseded" && rand() < 0.3 ? "replaced" : null);
  for (const c of truth) if (c.status === "rejected") ack.run(c.agent, c.seq, iso(c.seq), null); // publishers saw their rejections
  db.exec("COMMIT");
  db.exec("ANALYZE");
  db.close();
  return { truth, cursorUnread: [...unread], everApproved: everApproved.map((c) => c.seq) };
}
