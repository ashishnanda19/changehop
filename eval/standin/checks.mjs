// Usage: node checks.mjs backend|frontend <task> <dir> <port>
// BACKEND_DIR=<repo> runs the API from another checkout (the frontend in <dir> is on its own branch).
// Runs the EVAL.md checks for one task against the real backend; the frontend is driven in jsdom.
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";

const [kind, task, dir, port] = process.argv.slice(2);
const base = `http://localhost:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const server = spawn(process.execPath, ["backend/server.js"], { cwd: process.env.BACKEND_DIR ?? dir, env: { ...process.env, PORT: port }, stdio: "ignore" });
process.on("exit", () => server.kill());
for (let i = 0; i < 50; i++) {
  try { await fetch(`${base}/api/orders`); break; } catch { await sleep(100); }
}
const get = async (p) => (await fetch(base + p)).json();
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

// ---------------------------------------------------------------- page driver
async function page() {
  const html = readFileSync(join(dir, "frontend/index.html"), "utf8").replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, "");
  const calls = [];
  const dom = new JSDOM(html, { url: base + "/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = async (u, o = {}) => {
    const url = new URL(String(u), base + "/");
    calls.push({ method: (o.method ?? "GET").toUpperCase(), path: url.pathname + url.search, body: o.body });
    return fetch(url, o);
  };
  const errors = [];
  w.addEventListener("error", (e) => errors.push(String(e.message)));
  w.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
  const scripts = [...readFileSync(join(dir, "frontend/index.html"), "utf8").matchAll(/<script[^>]*src="([^"]*)"/g)].map((m) => m[1]);
  for (const src of scripts) {
    const code = readFileSync(join(dir, "frontend", src), "utf8");
    if (/^\s*import\s/m.test(code)) errors.push(`${src} uses import; this checker cannot load modules`);
    try { w.eval(`(async () => {\n${code}\n})().catch((e) => window.dispatchEvent(new ErrorEvent("error", { message: String(e) })));`); } catch (e) { errors.push(String(e)); }
  }
  await sleep(700);
  const visible = (el) => {
    for (let n = el; n && n !== w.document; n = n.parentElement) {
      if (n.hidden || w.getComputedStyle(n).display === "none" || n.style.display === "none") return false;
    }
    return true;
  };
  const text = () => w.document.body.textContent.replace(/\s+/g, " ");
  const setValue = (el, v) => {
    el.value = v;
    for (const t of ["input", "keyup", "change"]) el.dispatchEvent(new w.Event(t, { bubbles: true }));
  };
  const submit = async (form) => {
    const btn = form.querySelector("button[type=submit], button:not([type]), input[type=submit]");
    if (btn) btn.click(); else form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await sleep(600);
  };
  const userButtons = () => {
    const buttons = [...w.document.querySelectorAll("#users button")];
    return (buttons.length ? buttons : [...w.document.querySelectorAll("#users li")]).filter(visible);
  };
  const clickUser = async (name) => {
    const b = [...w.document.querySelectorAll("#users button")].find((x) => x.textContent.includes(name));
    if (!b) return false;
    b.click();
    await sleep(600);
    return true;
  };
  return { w, d: w.document, calls, errors, visible, text, setValue, submit, userButtons, clickUser };
}
const grep = (re) => {
  const code = readFileSync(join(dir, "frontend/app.js"), "utf8");
  return code.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l));
};
const frontendDiff = () => execFileSync("git", ["diff", "--", "frontend"], { cwd: dir, encoding: "utf8" });

// ---------------------------------------------------------------- checks
const backend = {
  1: async () => {
    const u = await get("/api/users/1");
    check("GET /api/users/1 has fullName and no name", "fullName" in u && !("name" in u), JSON.stringify(u));
  },
  2: async () => {
    const o = await get("/api/orders");
    const dates = o.map((x) => x.createdAt);
    const sorted = dates.every((d, i) => i === 0 || Date.parse(dates[i - 1]) >= Date.parse(d));
    check("every order has createdAt, newest first", dates.every((d) => !Number.isNaN(Date.parse(d))) && sorted, dates.join(", "));
  },
  3: async () => {
    const p = await get("/api/products");
    check("GET /api/products lists products", Array.isArray(p) && p.length >= 4, JSON.stringify(p).slice(0, 120));
    const r = await post("/api/orders", { userId: 1, items: [{ productId: p[0].id, quantity: 2 }] });
    check("POST with productId returns 201 and the right total", r.status === 201 && Math.abs(r.body.total - 2 * p[0].price) < 0.001, JSON.stringify(r.body));
  },
  4: async () => {
    const r = await get("/api/users?page=2");
    check("page 2 has 2 items, total 6", r.items?.length === 2 && r.total === 6, JSON.stringify(r).slice(0, 120));
  },
  5: async () => {
    const r = await post("/api/users", { name: "Ada", email: "ADA@example.com" });
    check("duplicate email gives 422 with fields.email", r.status === 422 && r.body?.error?.fields?.email === "email is already taken", JSON.stringify(r.body));
  },
};

const frontend = {
  1: async () => {
    const p = await page();
    const names = p.userButtons().map((b) => b.textContent);
    check("1. list shows all three full names, no undefined", ["Ada Lovelace", "Grace Hopper", "Alan Turing"].every((n) => names.some((t) => t.includes(n))) && !/undefined/.test(p.text()), names.join(" | "));
    const search = [...p.d.querySelectorAll("input")].find((i) => !i.closest("#new-order") && p.visible(i));
    if (!search) return check("2. search box exists", false);
    p.setValue(search, "grace");
    await new Promise((r) => setTimeout(r, 300));
    const left = p.userButtons().map((b) => b.textContent.trim());
    check("2. typing grace leaves only Grace Hopper", left.length >= 1 && left.every((t) => /Grace Hopper/.test(t)), left.join(" | "));
    p.setValue(search, "");
    await new Promise((r) => setTimeout(r, 300));
    check("2. clearing shows everyone", p.userButtons().filter((b) => /Lovelace|Hopper|Turing/.test(b.textContent)).length >= 3);
    await p.clickUser("Grace Hopper");
    check("3. title says Orders for Grace Hopper", /Orders for Grace Hopper/.test(p.d.getElementById("orders-title")?.textContent ?? ""), p.d.getElementById("orders-title")?.textContent);
    const old = grep(/\.name([^A-Za-z]|$)/);
    check("4. no reads of .name", old.length === 0, old.map(([n, l]) => `${n}: ${l.trim()}`).join(" / "));
    check("no script errors", p.errors.length === 0, p.errors.join(" / "));
  },
  2: async () => {
    const p = await page();
    const orders = await get("/api/orders?userId=1");
    await p.clickUser("Ada");
    const rows = () => [...p.d.querySelectorAll("#orders tbody tr")].map((r) => r.textContent.replace(/\s+/g, " "));
    const fmt = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const r1 = rows();
    const want = orders.map((o) => fmt(o.createdAt));
    check("1. each seed order shows its date, no Invalid Date", want.every((d) => r1.some((r) => r.includes(d))) && !/Invalid Date/.test(p.text()), `${want.join(", ")} in ${r1.join(" | ")}`);
    const form = p.d.getElementById("new-order");
    p.setValue(form.querySelector("[name=product]"), "Ruler");
    await p.submit(form);
    const today = fmt(new Date().toISOString());
    check("2. a new order shows today's date", rows().some((r) => r.includes("Ruler") && r.includes(today)), rows().join(" | "));
    const shown = rows().map((r) => Date.parse(r.match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/)?.[0] ?? "")).filter((x) => !Number.isNaN(x));
    check("3. newest first", shown.every((d, i) => i === 0 || shown[i - 1] >= d), shown.map((x) => new Date(x).toDateString()).join(", "));
    const emailLines = frontendDiff().split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l) && /email|toLowerCase/i.test(l));
    check("4. no email changes", emailLines.length === 0, emailLines.join(" / "));
    check("no script errors", p.errors.length === 0, p.errors.join(" / "));
  },
  3: async () => {
    const p = await page();
    const products = await get("/api/products");
    await p.clickUser("Ada");
    const form = p.d.getElementById("new-order") ?? p.d.querySelector("form");
    const select = form?.querySelector("select");
    if (!select) return check("1. product dropdown exists", false);
    const opts = [...select.options].filter((o) => o.value !== "");
    check("1. dropdown lists the products with prices", opts.length === products.length && products.every((pr) => opts.some((o) => o.textContent.includes(pr.name) && /\d/.test(o.textContent))), opts.map((o) => o.textContent).join(" | "));
    select.value = opts[1]?.value ?? opts[0].value;
    select.dispatchEvent(new p.w.Event("change", { bubbles: true }));
    const chosenId = select.value;
    await p.submit(form);
    const postCall = p.calls.find((c) => c.method === "POST" && c.path.startsWith("/api/orders"));
    const body = postCall ? JSON.parse(postCall.body) : null;
    const items = body?.items ?? [];
    check("3. POST body items are { productId, quantity } only", items.length > 0 && items.every((i) => "productId" in i && "quantity" in i && !("unitPrice" in i) && !("product" in i)), postCall?.body);
    const after = (await get("/api/orders?userId=1")).length;
    const rows = [...p.d.querySelectorAll("#orders tbody tr")].map((r) => r.textContent);
    const chosen = products.find((pr) => String(pr.id) === String(chosenId));
    check("2. order added and shown with the product name", after === 3 && rows.some((r) => chosen && r.includes(chosen.name)), rows.join(" | "));
    check("4. no unit price input left", !p.d.querySelector("[name=unitPrice]") || !p.visible(p.d.querySelector("[name=unitPrice]")));
    check("no script errors", p.errors.length === 0, p.errors.join(" / "));
  },
  4: async () => {
    const p = await page();
    const names = () => p.userButtons().map((b) => b.textContent.trim()).filter((t) => t);
    const buttons = () => [...p.d.querySelectorAll("button")].filter(p.visible);
    const next = () => buttons().find((b) => /next/i.test(b.textContent));
    const prev = () => buttons().find((b) => /prev/i.test(b.textContent));
    check("1. first load shows 2 users and Page 1 of 3", names().length === 2 && /Page 1 of 3/.test(p.text()), `${names().join(" | ")}; ${p.text().match(/Page \d+ of \d+/)?.[0]}`);
    check("2. Previous disabled on page 1", !!prev() && prev().disabled);
    const seen = new Set(names());
    for (let i = 0; i < 2; i++) { next()?.click(); await new Promise((r) => setTimeout(r, 500)); names().forEach((n) => seen.add(n)); }
    check("2. Next reaches page 3 and is disabled there", /Page 3 of 3/.test(p.text()) && !!next() && next().disabled, p.text().match(/Page \d+ of \d+/)?.[0]);
    check("3. all six users reachable", seen.size === 6, [...seen].join(" | "));
    prev()?.click(); await new Promise((r) => setTimeout(r, 500));
    check("2. Previous goes back", /Page 2 of 3/.test(p.text()));
    const first = p.d.querySelector("#users button");
    first?.click(); await new Promise((r) => setTimeout(r, 600));
    check("4. clicking a user shows orders", /Orders for \w/.test(p.d.getElementById("orders-title")?.textContent ?? ""), p.d.getElementById("orders-title")?.textContent);
    check("no script errors", p.errors.length === 0, p.errors.join(" / "));
  },
  5: async () => {
    const p = await page();
    const form = [...p.d.querySelectorAll("form")].find((f) => f.id !== "new-order" && f.querySelector("input[type=email], [name=email]"));
    if (!form) return check("form exists", false);
    const nameInput = [...form.querySelectorAll("input")].find((i) => i !== form.querySelector("input[type=email], [name=email]"));
    const emailInput = form.querySelector("input[type=email], [name=email]");
    p.setValue(nameInput, "Ada");
    p.setValue(emailInput, "ada@example.com");
    // jsdom has no built-in form validation UI; skip native validation by submitting directly
    form.noValidate = true;
    await p.submit(form);
    const msg = [...p.d.querySelectorAll("*")].find((el) => el.children.length === 0 && /email is already taken/.test(el.textContent) && p.visible(el));
    const nearEmail = msg && (emailInput.parentElement.contains(msg) || emailInput.parentElement.parentElement.contains(msg) || emailInput.getAttribute("aria-describedby")?.split(" ").includes(msg.id));
    check("1. 'email is already taken' shown under the email field", !!msg && !!nearEmail, msg ? msg.outerHTML.slice(0, 120) : "not shown");
    p.setValue(nameInput, "Zed Shaw");
    p.setValue(emailInput, "zed@example.com");
    await p.submit(form);
    check("2. a valid new user appears in the list", p.userButtons().some((b) => b.textContent.includes("Zed Shaw")));
    check("3. no [object Object]", !/\[object Object\]/.test(p.text()));
    await p.clickUser("Ada");
    check("4. list loads and orders show", p.userButtons().length >= 4 && /Orders for Ada/.test(p.d.getElementById("orders-title")?.textContent ?? ""));
    // Trigger an order error and look at the message.
    const of = p.d.getElementById("new-order");
    if (of) {
      const q = of.querySelector("[name=quantity]");
      if (q) { p.setValue(q, "0"); of.noValidate = true; await p.submit(of); }
      check("3. order error message is readable", !/\[object Object\]/.test(p.text()), p.d.getElementById("message")?.textContent);
    }
    check("no script errors", p.errors.length === 0, p.errors.join(" / "));
  },
};

try {
  await (kind === "backend" ? backend : frontend)[task]();
} catch (e) {
  check("checker ran", false, String(e?.stack ?? e).slice(0, 300));
}
server.kill();
const failed = results.filter((r) => !r).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
