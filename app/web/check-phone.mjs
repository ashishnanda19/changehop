// Opens the phone's page in a real browser the size of a phone: pairs, unlocks, approves, rejects, allows, starts and stops by tapping.
// The browser's own stand-in for a phone's passkey signs (WebAuthn's virtual authenticator).
// Usage: node check-phone.mjs [<folder for pictures>], after `npm run build` and `npm run build:web` in the project's folder.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";

const top = mkdtempSync(join(tmpdir(), "changehop-phone-"));
const pictures = process.argv[2] ?? null;
if (pictures) mkdirSync(pictures, { recursive: true });
// Nothing real is started: what a yes would start in the background is only written down.
process.env.CHANGEHOP_NO_BACKGROUND = "1";
const env = { ...process.env, CHANGEHOP_KEYS_DIR: join(top, "keys"), CHANGEHOP_STATE_DIR: join(top, "state"), CHANGEHOP_NOTIFY_COMMAND: "true" };
const repo = join(top, "shop");
const root = new URL("../../", import.meta.url);
const dist = (f) => import(new URL(`dist/${f}.js`, root));
const cli = (args, input = {}) => execFileSync(process.execPath, [new URL("bin/changehop.js", root).pathname, ...args], { cwd: repo, env, encoding: "utf8", input: JSON.stringify(input) });
const [{ startPhoneServer }, { Pairing }, { writePhone, joinPhone, readPhone }, { vapidKeys }] = await Promise.all(["phone/server", "phone/pairing", "core/phone", "phone/push"].map(dist));

let failed = 0;
const check = (what, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
};
const port = await new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port: p } = s.address();
    s.close(() => done(p));
  });
});
const address = `http://localhost:${port}`;

execFileSync(process.execPath, [new URL("app/macos/Tests/seed.mjs", root).pathname, repo, "tour"], { env });
const db = new DatabaseSync(join(repo, ".changehop", "changehop.db"));
const status = (seq) => db.prepare("SELECT status FROM changes WHERE seq = ?").get(seq).status;
const now = new Date().toISOString();

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const isPerson = (yes) => cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: yes });
const said = [];
const hosts = new Set();
// changehop takes only ES256 keys, which every phone makes; the browser would like a second kind.
page.on("console", (m) => ["error", "warning"].includes(m.type()) && !m.text().includes("pubKeyCredParams") && !(later && m.text().includes("403")) && said.push(m.text()));
page.on("pageerror", (e) => said.push(e.message));
page.on("request", (r) => hosts.add(new URL(r.url()).host));
await page.addInitScript(() => {
  window.broken = [];
  document.addEventListener("securitypolicyviolation", (e) => window.broken.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`));
});
const picture = async (name) => {
  await page.waitForTimeout(300);
  if (pictures) await page.screenshot({ path: join(pictures, `${name}.png`) });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`${name}: nothing is wider than the phone`, wide <= 0, wide);
};
const h1 = (name) => page.getByRole("heading", { level: 1, name });
const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
const dialog = page.getByRole("dialog");
const yes = async (name) => {
  await page.waitForFunction(() => !document.querySelector("dialog[open]")?.textContent?.includes("Asking changehop"));
  await dialog.getByRole("button", { name, exact: true }).tap();
};

let server = null;
let later = 0;
try {
  // Pairing, as `changehop phone on` does it.
  let digits = null;
  const { openDatabase } = await dist("core/db");
  const core = openDatabase(join(repo, ".changehop", "changehop.db"));
  const pairing = new Pairing(address, "Mac", async ({ publicKey, credential, code }) => {
    digits = code;
    await page.getByText(code).waitFor();
    await picture("pair-digits");
    const phone = { publicKey, credential, pairedAt: now, address, port, tailscale: false, vapid: vapidKeys(), alerts: null, lastAlert: null };
    writePhone(phone, env);
    joinPhone(core, phone);
    return true;
  });
  server = await startPhoneServer({ env, address, port, pairing, now: () => Date.now() + later });
  await page.goto(`${address}/pair#${pairing.key}`);
  await h1("Pair this phone").waitFor();
  await picture("pair");
  await tap("Make the key");
  await tap("Show the digits");
  await h1("This phone is paired").waitFor();
  check("both sides show the same four digits", /^\d{4}$/.test(digits ?? ""), digits);
  await picture("paired");
  await page.getByRole("link", { name: "Open changehop" }).tap();

  await h1("changehop is locked").waitFor();
  check("the lock names no project", !/shop/i.test(await page.locator("body").innerText()), await page.locator("body").innerText());
  await picture("locked");
  await isPerson(false);
  await tap("Unlock");
  await page.getByText("did not confirm that it is you").waitFor();
  await picture("locked-refused");
  await isPerson(true);
  await tap("Unlock");
  await h1(/things wait for you/).waitFor();
  await picture("home");

  await page.getByRole("link", { name: /fullName/ }).tap();
  await h1(/fullName/).waitFor();
  await picture("change");
  check("the phone does not offer what it cannot do", (await page.getByRole("button", { name: /^(Send to|Undo)/ }).count()) === 0, "a button is there");
  await isPerson(false);
  await tap("Approve and send");
  await picture("question");
  await yes("Approve and send");
  await dialog.getByText("did not confirm that it is you").waitFor();
  await picture("question-refused");
  check("without the person's face nothing is approved", status(3) === "pending", status(3));
  await isPerson(true);
  await yes("Approve and send");
  await dialog.getByRole("button", { name: "Done" }).waitFor();
  await picture("approved");
  check("c3 is approved", status(3) === "approved", status(3));
  await dialog.getByRole("button", { name: "Done" }).tap();
  await page.goto(`${address}/#/changes/c4?project=${encodeURIComponent(db.prepare("SELECT 1").get() && readPhone(env) ? (await dist("core/install")).listProjects(env)[0].root : "")}`);
  await h1(/card payment/).waitFor();
  await page.getByRole("textbox", { name: /^Note for/ }).fill("Not now, please.");
  await tap("Reject");
  await yes("Reject");
  await dialog.getByRole("button", { name: "Done" }).tap();
  await page.getByText("Your note: Not now, please.").waitFor();
  check("c4 is rejected", status(4) === "rejected", status(4));

  // Claude Code finishes a turn, and Antigravity was named as the next.
  const real = (await dist("core/install")).listProjects(env)[0].root;
  db.prepare("INSERT INTO next_steps (worktree, to_agent, task, created_at, status) VALUES (?, 'antigravity', 'Build the page that lists the orders, with the design we have.', ?, 'waiting')").run(real, now);
  const hook = (event, input) => cli(["hook", event, "--agent", "claude-code", "--worktree", real], { session_id: "one", ...input });
  hook("prompt", { hook_event_name: "UserPromptSubmit", prompt: "Add an address to every order, and a test for it" });
  execFileSync("sh", ["-c", "echo '// address' >> backend/orders.js"], { cwd: repo });
  hook("stop", { hook_event_name: "Stop", stop_hook_active: true, last_assistant_message: "Every order has an address now." });
  cli(["receipt-run", String(db.prepare("SELECT max(seq) AS n FROM receipts").get().n)]);
  // A job whose second step needs more than it was allowed.
  db.prepare("INSERT INTO jobs (seq, worktree, task, branch, base_commit, created_at, finished_at, status, why, minutes, tries, per_hour, allow) VALUES (1, ?, 'Customers can download their invoices', 'changehop/job1', 'x', ?, ?, 'incomplete', NULL, 240, 3, 6, '[]')").run(real, now, now);
  const step = db.prepare("INSERT INTO job_steps (job_seq, n, agent_id, task, folders, after, status, tries, commit_hash, says, files, why, branch, start_commit) VALUES (1, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, 'b', 'x')");
  step.run(1, "claude-code", "Write the API that makes an invoice as PDF", "[]", "done", 1, "x", "GET /api/invoices/:id returns a PDF.", '["backend/invoices.js"]', null);
  step.run(2, "antigravity", "Add the download button to each order", "[1]", "question", 2, "x", "Added the button. It needs file-saver.", '["frontend/invoice.js","package.json"]', "package.json (file-saver): this touches new packages, and you did not allow that for this job.");
  step.run(3, "claude-code", "Write the tests", "[2]", "skipped", 0, null, null, "[]", "It needs step 2.");
  await page.goto(`${address}/#/`);
  server.tick();
  await page.getByRole("link", { name: /Antigravity can go on/ }).waitFor();
  await picture("home-next");
  await page.getByRole("link", { name: /Every order|Add an address/ }).tap();
  await h1(/says it is done/).waitFor();
  await picture("receipt");
  await page.getByRole("link", { name: "Back" }).tap();
  await page.getByRole("link", { name: /Antigravity can go on/ }).tap();
  await h1(/can go on/).waitFor();
  await picture("next");
  const canRun = (await page.getByRole("button", { name: "Start Antigravity" }).count()) === 1;
  check("the next step can be started", canRun, await page.locator("body").innerText());
  await tap("Start Antigravity");
  await picture("next-question");
  await yes("Start");
  await dialog.getByRole("button", { name: "Done" }).or(dialog.getByRole("alert")).first().waitFor();
  await picture("next-started");
  check("the yes to the next step is written down", db.prepare("SELECT yes_at FROM next_steps").get().yes_at !== null, "no yes");
  await dialog.getByRole("button", { name: "Done" }).tap();

  await page.getByRole("link", { name: /needs your permission/ }).tap();
  await h1(/Job 1/).waitFor();
  await picture("job");
  await tap("Allow step 2");
  await picture("job-question");
  await yes("Allow");
  await dialog.getByRole("button", { name: "Done" }).tap();
  check("step 2 is allowed", db.prepare("SELECT allowed_at FROM job_steps WHERE n = 2").get().allowed_at !== null, "not allowed");
  await h1(/is running/).waitFor();
  await picture("job-running");
  await tap("Stop");
  await picture("stop");
  await dialog.getByRole("button", { name: "Stop" }).tap();
  await h1(/was stopped/).waitFor();
  check("the job is stopped", db.prepare("SELECT status FROM jobs").get().status === "stopped", db.prepare("SELECT status FROM jobs").get());

  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("link", { name: "Back" }).tap();
  await h1(/wait/).waitFor();
  await picture("home-dark");
  await page.getByText("Alerts", { exact: true }).evaluate((e) => e.scrollIntoView());
  await picture("alerts");
  await tap("Lock");
  await h1("changehop is locked").waitFor();
  await picture("locked-dark");
  await tap("Unlock");
  await h1(/wait/).waitFor();
  later = 16 * 60_000;
  server.tick();
  await h1("changehop is locked").waitFor();
  check("after a while without use nothing stays on the screen", !/shop|customer/i.test(await page.locator("body").innerText()), await page.locator("body").innerText());
  // The worker that shows the alerts is allowed by the page's own rules.
  const worker = await page.evaluate(async () => (await navigator.serviceWorker.register(window.trustedTypes ? window.trustedTypes.createPolicy("changehop-worker", { createScriptURL: (u) => u }).createScriptURL("/phone-worker.js") : "/phone-worker.js")).scope).catch((e) => e.message);
  check("the worker for alerts can be started", worker === `${address}/`, worker);
  check("the page kept its own rules", (await page.evaluate(() => window.broken)).length === 0, await page.evaluate(() => window.broken));
  check("no errors in the console", said.length === 0, said);
  check("it only asked this computer", [...hosts].every((h) => h === `localhost:${port}`), [...hosts]);
  core.close();
} catch (e) {
  failed++;
  console.log(`FAIL the walk stopped: ${e.message}`);
  if (pictures) await page.screenshot({ path: join(pictures, "stopped.png") });
  console.log(said.join("\n"));
} finally {
  await server?.close();
  await browser.close();
  db.close();
  rmSync(top, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "Everything passed");
process.exit(failed ? 1 : 0);
