// Makes a project with changes in it, for the app's tests and for looking at the screens.
// Usage: node seed.mjs <folder to make> [empty|full|tour|job|long]; needs `npm run build` and its own CHANGEHOP_*_DIR.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

for (const v of ["CHANGEHOP_KEYS_DIR", "CHANGEHOP_STATE_DIR"]) if (!process.env[v]) throw new Error(`Set ${v}: the seed must not touch your own projects.`);
const dist = new URL("../../../dist/", import.meta.url).href;
const [{ init }, { openDatabase }, { publishChange, approveChange, rejectChange }, { recordRequest, reportWork, setCapture }, { setCommand }, { addDecision }, { saveProgress }, { turnCaptureOn }, { createJob }, { endJob, setJobStep }] = await Promise.all(["core/init.js", "core/db.js", "core/changes.js", "core/work.js", "core/projectcmds.js", "core/decisions.js", "core/memory.js", "core/capture.js", "core/jobrun.js", "core/jobs.js"].map((f) => import(dist + f)));

const [root, kind = "full"] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
const write = (path, text) => (mkdirSync(join(root, path, ".."), { recursive: true }), writeFileSync(join(root, path), text));
mkdirSync(root, { recursive: true });
git("init", "-q", "-b", "main");
write("backend/users.js", 'const app = require("express")();\napp.get("/api/users/:id", (req, res) => {\n  res.json({\n    id: user.id,\n    name: user.name,\n    email: user.email,\n  });\n});\n');
write("backend/orders.js", 'const app = require("express")();\napp.get("/api/orders", (req, res) => res.json([{ id: 1, total_cents: 1999 }]));\n');
write("frontend/app.js", 'fetch("/api/users/1").then((r) => r.json()).then((u) => {\n  show(u.name);\n  title(u.name);\n});\n');
git("add", "-A");
git("commit", "-q", "-m", "Shop demo");
init({ cwd: root });
const db = openDatabase(join(root, ".changehop", "changehop.db"));
if (kind !== "empty") {
  const publish = (agentId, change) => publishChange({ db, agentId, worktree: root, root }, change);
  const users = (response_shape, breaking) => [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape, breaking }];
  setCommand(db, { kind: "test", folder: "", command: "node --check backend/users.js", timeoutSec: 60, afterAgent: true });
  publish("claude-code", { summary: "The users API returns a user's id, name and email.", reason: "The account page needs them.", files: ["backend/users.js"], endpoints: users("{ id: number; name: string; email: string }", false) });
  approveChange(db, 1);
  publish("claude-code", { summary: "Orders are listed newest first.", reason: "Easier to scan.", files: ["backend/orders.js"], endpoints: [{ method: "GET", path: "/api/orders", request_shape: "none", response_shape: "Array<{ id: number; total_cents: number }>", breaking: false }] });
  rejectChange(db, 2, "Keep the order the shop sends.");
  write("backend/users.js", 'const app = require("express")();\napp.get("/api/users/:id", (req, res) => {\n  res.json({\n    id: user.id,\n    fullName: `${user.first} ${user.last}`,\n    email: user.email,\n  });\n});\n');
  publish("claude-code", { summary: "The users API now returns fullName instead of name", reason: "The account page shows first and last name together, and “name” was unclear.", files: ["backend/users.js"], endpoints: users("{ id: number; fullName: string; email: string }", true), decisions: [{ decision: "A person has one name field, fullName", why: "Two fields were filled in differently." }] });
  write("backend/payments.js", 'const app = require("express")();\napp.post("/api/payments", async (req, res) => {\n  const p = await charge(req.body.cardToken);\n  res.json({ paymentId: p.id, status: p.status });\n});\n');
  publish("antigravity", { summary: "You can now take a card payment for an order", reason: "The Pay button needs somewhere to send the card. This works with the test key only.", files: ["backend/payments.js"], endpoints: [{ method: "POST", path: "/api/payments", request_shape: "{ orderId: number; cardToken: string }", response_shape: "{ paymentId: string; status: string }", breaking: false }] });
  turnCaptureOn(db, root);
  recordRequest(db, { agentId: "cursor", worktree: root, text: "Add a Pay button to each order", source: "typed" });
}
// For the demo and for pictures: requests with work, a decision and notes.
if (kind === "tour" || kind === "job") {
  write("package.json", '{ "scripts": { "test": "node --check backend/users.js", "lint": "node --check backend/orders.js" } }\n');
  const at = { db, agentId: "claude-code", worktree: root };
  recordRequest(db, { agentId: "antigravity", worktree: root, text: "Write down how payments work", source: "typed" });
  recordRequest(db, { agentId: "claude-code", worktree: root, text: "Let people cancel an order, and say why if it is too late", source: "typed" });
  write("backend/cancel.js", 'const app = require("express")();\napp.post("/api/orders/:id/cancel", (req, res) => res.json({ cancelled: true }));\n');
  write("frontend/cancel-button.js", 'document.querySelector("#cancel").onclick = cancel;\n');
  write("backend/customers.js", 'const app = require("express")();\napp.get("/api/customers", (req, res) => res.json(customers));\n');
  write("backend/log.js", "console.log('orders');\n");
  reportWork(at, { items: [
    { did: "Orders can be cancelled until they are sent", files: ["backend/cancel.js"], request: "q3" },
    { did: "Added a Cancel button to each order", files: ["frontend/cancel-button.js", "frontend/app.js"], request: "q3" },
    { did: "Added a list of every customer", files: ["backend/customers.js"], request: null },
  ] });
  publishChange({ db, agentId: "claude-code", worktree: root, root }, { summary: "You can now list every customer", reason: "It may be useful for an admin page.", files: ["backend/customers.js"], endpoints: [{ method: "GET", path: "/api/customers", request_shape: "none", response_shape: "Array<{ id: number; email: string }>", breaking: false }] });
  addDecision(db, { decision: "Money is whole cents", why: "Fractions of a cent were rounded in two different ways.", files: ["backend/orders.js", "backend/payments.js"] }, root);
  saveProgress(at, { goal: "Cancelling orders", next: ["Show why an order can no longer be cancelled"], failed: [{ tried: "Cancelling inside the payment call", why: "The bank answers too late, so the page hung.", files: ["backend/payments.js"] }], questions: ["How long after ordering may someone cancel?"] });
  write("backend/payments.js", 'const app = require("express")();\napp.post("/api/payments", async (req, res) => {\n  const p = await charge(req.body.cardToken);\n  res.json({ paymentId: p.id, status: p.status, at: p.at });\n});\n');
  // A finished job for the demo: nothing in it can start an agent. "job" has one that still runs, for pictures and tests only.
  const step = (task, folders, after = []) => ({ agentId: "antigravity", task, folders, after });
  const job = createJob(db, { root, worktree: root, task: "Customers see their orders", steps: [step("Orders API with a test", ["backend"]), step("Orders page", ["frontend"], [1]), step("Order emails", ["backend"], [1])], minutes: 120, tries: 3, perHour: 12, allow: [] }, process.env);
  // Written in afterwards: createJob would make a folder for Claude Code's window.
  for (const [n, id] of [[1, "claude-code"], [3, "cursor"]]) db.prepare("UPDATE job_steps SET agent_id = ? WHERE n = ?").run(id, n);
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  db.prepare("UPDATE jobs SET created_at = ?").run(ago(48));
  const done = (n, from, to, says, files) => setJobStep(db, job.seq, n, { status: "done", startedAt: ago(from), finishedAt: ago(to), tries: 1, says, files });
  done(1, 47, 28, "GET /api/orders lists a customer's orders, newest first.", ["backend/orders.js", "backend/orders.test.js"]);
  if (kind === "job") {
    setJobStep(db, job.seq, 2, { status: "running", startedAt: ago(9), tries: 1 });
    setJobStep(db, job.seq, 3, { status: "question", startedAt: ago(27), finishedAt: ago(12), tries: 3, says: "Emails need a mail package.", files: ["package.json"], why: "package.json (nodemailer): this touches new packages, and you did not allow that for this job.", branch: job.branch, commitHash: job.baseCommit });
  } else {
    done(2, 28, 12, "The page shows each order with its date and price.", ["frontend/app.js"]);
    done(3, 27, 11, "A customer gets an email when an order is sent.", ["backend/mail.js"]);
    endJob(db, job.seq, "done", null, { commands: [{ kind: "test", folder: "", command: "npm test", ok: true, exitCode: 0, ms: 2100, output: "" }], contract: [], notAllChecked: false });
  }
}
// An agent that writes too much, as real ones do.
if (kind === "long") {
  const order = "{ id: number; customer: string; items: Array<{ itemId: number; name: string; quantity: number; price: number }>; total: number; paid: boolean }";
  const at = (method, path, response_shape, request_shape = "none", breaking = false) => ({ method, path, request_shape, response_shape, breaking });
  write("server.js", "// orders\n");
  publishChange({ db, agentId: "claude-code", worktree: root, root }, {
    summary: "New orders API in server.js: list, get one, create (customer + items, total computed by the server) and mark paid/unpaid. GET /api/items is unchanged.",
    reason: "The person asked for a backend API for orders: who ordered, which items, how much, and whether it is paid.",
    files: ["server.js"],
    endpoints: [at("GET", "/api/shop/orders", `Array<${order}>`), at("GET", "/api/shop/orders/:id", order), at("POST", "/api/shop/orders", order, "{ customer: string; items: Array<{ itemId: number; quantity: number }> }"), at("PATCH", "/api/shop/orders/:id", order, "{ paid: boolean }")],
    decisions: [{ decision: "The server computes the total", why: "A page could send a wrong one." }, { decision: "Orders are kept in memory for now", why: "There is no database yet." }],
  });
  // The person asks one agent; changehop starts the next one with a long brief of its own.
  const said = (agentId, worktree, text, items) => {
    const q = recordRequest(db, { agentId, worktree, text, source: "hook", conversation: `long-${agentId}` });
    items(q.id);
  };
  setCapture(db, true);
  const asked = "Add an API for the orders in server.js: who ordered, which items, how much, and whether it is paid. Only the backend.";
  said("claude-code", root, asked, (request) => {
    write("server.js", "// orders API\n");
    write("README.md", "# Shop\n");
    reportWork({ db, agentId: "claude-code", worktree: root }, { items: [{ did: "Added an orders API: list all orders, get one, create an order (who ordered and which items; the server works out the total), and mark an order paid or unpaid.", files: ["server.js"], request }] });
  });
  const tree = join(root, "..", "step1");
  git("worktree", "add", "-q", "-b", "changehop/antigravity-step1", tree);
  const then = "2020-01-01T00:00:00.000Z";
  db.prepare("INSERT INTO receipts (seq, agent_id, session, worktree, since, created_at, from_tree, to_tree, background, status, data) VALUES (90, 'claude-code', 'x', ?, ?, ?, '', '', 0, 'done', ?)").run(root, then, then, JSON.stringify({ asked: [{ id: "q2", text: asked }], says: [], message: null, changed: ["server.js"], commands: [], notShown: [], outside: [], look: [], lookAtFiles: 0, proven: ["test: passed in 169 ms", "git shows 1 changed file: server.js."], notProven: [] }));
  db.prepare("INSERT INTO next_steps (seq, worktree, to_agent, created_at, status, receipt_seq) VALUES (90, ?, 'antigravity', ?, 'done', 90)").run(root, then);
  db.prepare("INSERT INTO agent_runs (step_seq, agent_id, branch, worktree, base_commit, started_at, finished_at, status) VALUES (90, 'antigravity', 'changehop/antigravity-step1', ?, '', ?, '2099-01-01T00:00:00.000Z', 'done')").run(tree, then);
  said("antigravity", tree, `You go on from the work of Claude Code, another coding agent. The person said yes to this and is not there to answer questions.\n\nYour task\n${"Read what Claude Code did below, and build what is missing on your side.\n".repeat(30)}`, (request) => {
    for (const f of ["web/index.html", "web/items.js", "web/orders.js", "test/web.test.js"]) (mkdirSync(join(tree, f, ".."), { recursive: true }), writeFileSync(join(tree, f), "// new\n"));
    reportWork({ db, agentId: "antigravity", worktree: tree }, { items: [
      { did: "Added the orders UI (create form with customer, item rows, quantities, and paid toggle; orders list; detail panel; and mark paid/unpaid buttons) and connected it to GET /api/orders, GET /api/orders/:id, POST /api/orders, and PATCH /api/orders/:id using the server's field names while reusing the items fetch.", files: ["web/index.html", "web/items.js", "web/orders.js"], request },
      { did: "Added tests verifying the orders UI markup, exported items list, and orders API calls and field names.", files: ["test/web.test.js"], request },
    ] });
  });
}
db.close();
