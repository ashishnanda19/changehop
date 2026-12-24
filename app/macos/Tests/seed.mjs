// Makes a project with changes in it, for the app's tests and for looking at the screens.
// Usage: node seed.mjs <folder to make> [empty|full]; needs `npm run build` and its own CHANGEHOP_*_DIR.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

for (const v of ["CHANGEHOP_KEYS_DIR", "CHANGEHOP_STATE_DIR"]) if (!process.env[v]) throw new Error(`Set ${v}: the seed must not touch your own projects.`);
const dist = new URL("../../../dist/", import.meta.url).href;
const [{ init }, { openDatabase }, { publishChange, approveChange, rejectChange }, { recordRequest, setCapture }, { setCommand }] = await Promise.all(["core/init.js", "core/db.js", "core/changes.js", "core/work.js", "core/projectcmds.js"].map((f) => import(dist + f)));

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
if (kind === "full") {
  const publish = (agentId, change) => publishChange({ db, agentId, worktree: root, root }, change);
  const users = (response_shape, breaking) => [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape, breaking }];
  setCommand(db, { kind: "test", folder: "", command: "node --check backend/users.js", timeoutSec: 60 });
  publish("claude-code", { summary: "The users API returns a user's id, name and email.", reason: "The account page needs them.", files: ["backend/users.js"], endpoints: users("{ id: number; name: string; email: string }", false) });
  approveChange(db, 1);
  publish("claude-code", { summary: "Orders are listed newest first.", reason: "Easier to scan.", files: ["backend/orders.js"], endpoints: [{ method: "GET", path: "/api/orders", request_shape: "none", response_shape: "Array<{ id: number; total_cents: number }>", breaking: false }] });
  rejectChange(db, 2, "Keep the order the shop sends.");
  write("backend/users.js", 'const app = require("express")();\napp.get("/api/users/:id", (req, res) => {\n  res.json({\n    id: user.id,\n    fullName: `${user.first} ${user.last}`,\n    email: user.email,\n  });\n});\n');
  publish("claude-code", { summary: "The users API now returns fullName instead of name", reason: "The account page shows first and last name together, and “name” was unclear.", files: ["backend/users.js"], endpoints: users("{ id: number; fullName: string; email: string }", true), decisions: [{ decision: "A person has one name field, fullName", why: "Two fields were filled in differently." }] });
  write("backend/payments.js", 'const app = require("express")();\napp.post("/api/payments", async (req, res) => {\n  const p = await charge(req.body.cardToken);\n  res.json({ paymentId: p.id, status: p.status });\n});\n');
  publish("antigravity", { summary: "You can now take a card payment for an order", reason: "The Pay button needs somewhere to send the card. This works with the test key only.", files: ["backend/payments.js"], endpoints: [{ method: "POST", path: "/api/payments", request_shape: "{ orderId: number; cardToken: string }", response_shape: "{ paymentId: string; status: string }", breaking: false }] });
  setCapture(db, true);
  recordRequest(db, { agentId: "cursor", worktree: root, text: "Add a Pay button to each order", source: "typed" });
}
db.close();
