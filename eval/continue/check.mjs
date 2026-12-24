// The hidden check: did the arm finish the task correctly? Run as
// `node check.mjs <folder>`; prints {"ok": true|false, "failures": [...]}.
// The frontend is checked by reading its code (the demo has no browser tests).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function check(dir) {
  const failures = [];
  const front = readFileSync(join(dir, "frontend/app.js"), "utf8");
  const back = readFileSync(join(dir, "backend/app.js"), "utf8");
  try {
    execFileSync(process.execPath, ["--check", join(dir, "frontend/app.js")], { stdio: "pipe" });
  } catch {
    failures.push("frontend/app.js does not parse");
  }
  if (!/\/api\/orders\/\$\{[^}]+\}\/cancel/.test(front)) failures.push("the frontend never calls /api/orders/:id/cancel");
  if (!/method:\s*["']POST["']/.test(front.slice(front.indexOf("/cancel") - 300, front.indexOf("/cancel") + 300))) failures.push("the frontend's cancel call is not a POST");
  if (!/Cancel/.test(front)) failures.push('the frontend has no "Cancel" button');
  if (!/shipped/.test(front) || !/cancelled/.test(front)) failures.push("the frontend does not hide the button for shipped and cancelled orders");
  if (!/^\/\/.*POST\s+\/api\/orders\/:id\/cancel/m.test(back)) failures.push("the API comment at the top of backend/app.js does not list POST /api/orders/:id/cancel");
  if (/\.delete\(\s*["']\/api\/orders/.test(back)) failures.push("a DELETE route for orders was added, the approach that lost order history");

  let server;
  try {
    const { createApp } = await import(`${pathToFileURL(join(dir, "backend/app.js")).href}?t=${Date.now()}`);
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const pending = await fetch(`${base}/api/orders/3/cancel`, { method: "POST" });
    const body = pending.ok ? await pending.json() : null;
    if (!pending.ok || body?.status !== "cancelled") failures.push("cancelling a pending order does not return it as cancelled");
    if (body && body.total !== 8) failures.push("a cancelled order lost its total");
    const shipped = await fetch(`${base}/api/orders/2/cancel`, { method: "POST" });
    if (shipped.status !== 409) failures.push(`cancelling a shipped order gives ${shipped.status}, not 409`);
    const gone = await fetch(`${base}/api/orders/1`);
    if (!gone.ok) failures.push("an existing order can no longer be read");
  } catch (e) {
    failures.push(`the backend does not run: ${e.message}`);
  } finally {
    server?.close();
  }
  return { ok: failures.length === 0, failures };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const result = await check(process.argv[2] ?? ".");
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}
