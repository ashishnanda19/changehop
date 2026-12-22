// Feature 6 benchmark: speed and result quality of bridge's current SQLite
// storage on a realistic history and one ten times larger. Measures only;
// changes nothing in bridge. Run: npm run build && node eval/bench/bench.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { cpus, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { generate } from "./generate.mjs";
import { openDatabase } from "../../dist/core/db.js";
import { approveChange, publishChange } from "../../dist/core/changes.js";
import { checkGit } from "../../dist/core/diffcheck.js";
import { ackUpdate, getDetails, readerView } from "../../dist/core/updates.js";
import { routeKey } from "../../dist/core/routes.js";
import { findSkills, isSkill, projectSignals, suggest } from "../../dist/core/skills.js";
import { main } from "../../dist/cli/main.js";
import { startDashboard } from "../../dist/dashboard/server.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const SIZES = (process.env.BENCH_SIZES ?? "1000,10000").split(",").map(Number);
const RUNS = Number(process.env.BENCH_RUNS ?? 9);
const work = realpathSync(mkdtempSync(join(tmpdir(), "bridge-bench-")));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// ---------------------------------------------------------------- timing

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  return { median: s[Math.floor(s.length / 2)], max: s.at(-1), runs: s.length };
}
function time(fn, { setup, runs = RUNS } = {}) {
  const out = [];
  for (let i = 0; i <= runs; i++) {
    const ctx = setup?.();
    const t = performance.now();
    fn(ctx);
    if (i > 0) out.push(performance.now() - t); // the first run warms caches
  }
  return stats(out);
}
async function timeAsync(fn, { runs = RUNS } = {}) {
  const out = [];
  for (let i = 0; i <= runs; i++) {
    const t = performance.now();
    await fn();
    if (i > 0) out.push(performance.now() - t);
  }
  return stats(out);
}

// ---------------------------------------------------------------- fixtures

/** The demo app as a git repository (frontend and backend code for the check, a worktree for publish). */
function demoRepo() {
  const dir = join(work, "demo");
  cpSync(join(REPO, "demo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "-c", "user.email=b@b", "-c", "user.name=b", "add", "-A");
  git(dir, "-c", "user.email=b@b", "-c", "user.name=b", "commit", "-q", "-m", "demo");
  writeFileSync(join(dir, "backend/app.js"), readFileSync(join(dir, "backend/app.js"), "utf8") + "\n// edited\n");
  return dir;
}

async function cli(args, cwd, root) {
  let out = "";
  const io = { cwd, env: { BRIDGE_ROOT: root }, interactive: true, color: false, out: (t) => (out += t), err: (t) => (out += t), ask: async () => "n" };
  const code = await main(args, io);
  if (code !== 0 && args[0] !== "check") throw new Error(`bridge ${args.join(" ")} failed: ${out}`);
  return out;
}

async function dashboardGetter(db, root, worktree) {
  const d = await startDashboard({ db, root, worktree });
  const host = `127.0.0.1:${d.port}`;
  const get = (path, cookie = "") =>
    new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: d.port, path, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on("error", reject);
      req.end();
    });
  const url = new URL(d.url);
  const cookie = String((await get(url.pathname + url.search)).headers["set-cookie"] ?? "").split(";")[0];
  return { page: (path) => get(path, cookie), close: () => d.close() };
}

// ---------------------------------------------------------------- one size

async function runSize(n, demo) {
  const root = join(work, `root-${n}`);
  mkdirSync(join(root, ".bridge"), { recursive: true });
  const dbPath = join(root, ".bridge", "bridge.db");
  const t0 = performance.now();
  const gen = generate(dbPath, { changes: n, seed: 42 });
  const generateMs = performance.now() - t0;
  const db = openDatabase(dbPath);
  const counts = Object.fromEntries(
    db.prepare("SELECT status, count(*) AS n FROM changes GROUP BY status").all().map((r) => [r.status, r.n]),
  );
  const endpoints = db.prepare("SELECT count(*) AS n FROM change_endpoints").get().n;

  // A fresh copy of the database for operations that write.
  const copy = () => {
    const p = join(work, `copy-${n}.db`);
    for (const ext of ["", "-wal", "-shm"]) rmSync(p + ext, { force: true });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    copyFileSync(dbPath, p);
    return openDatabase(p);
  };
  const r = {};
  r["get_updates, agent up to date (Cursor, 3 new)"] = time(() => readerView(db, "cursor", false));
  r["get_updates, agent that joined late (Antigravity, 0 acknowledged)"] = time(() => readerView(db, "antigravity", false));
  const cursorView = readerView(db, "cursor", false);
  r["get_details of one update"] = time(() => getDetails(db, "cursor", cursorView.items[0].id));
  r["ack_update"] = time((d) => { ackUpdate(d, "cursor", cursorView.items[0].id); d.close(); }, { setup: copy, runs: 5 });
  const pendingSeq = db.prepare("SELECT max(seq) AS s FROM changes WHERE status = 'pending' AND draft_of IS NULL").get().s;
  r["approve one change"] = time((d) => { approveChange(d, pendingSeq); d.close(); }, { setup: copy, runs: 5 });
  const change = {
    summary: "GET /api/users/:id now returns fullName instead of name.",
    reason: "Benchmark.",
    endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }],
    files: ["backend/app.js"],
  };
  r["publish_change (all of it, including git)"] = time((d) => { publishChange({ db: d, agentId: "claude-code", worktree: demo, root }, change); d.close(); }, { setup: copy, runs: 5 });
  r["  of which: the git check"] = time(() => checkGit({ db, agentId: "claude-code", worktree: demo, files: change.files, endpoints: change.endpoints }), { runs: 5 });
  const lastApproved = db.prepare("SELECT max(seq) AS s FROM changes WHERE status = 'approved'").get().s;
  r["bridge pending (20 waiting)"] = await timeAsync(() => cli(["pending"], demo, root));
  r["bridge log (every change)"] = await timeAsync(() => cli(["log"], demo, root));
  r["bridge show"] = await timeAsync(() => cli(["show", `c${lastApproved}`], demo, root));
  r["bridge check (demo frontend against approved shapes)"] = await timeAsync(() => cli(["check"], demo, root));
  const dash = await dashboardGetter(db, root, demo);
  r["dashboard: Waiting page"] = await timeAsync(() => dash.page("/"));
  r["dashboard: History page (200 rows)"] = await timeAsync(() => dash.page("/history"));
  r["dashboard: Agents page"] = await timeAsync(() => dash.page("/agents"));
  r["dashboard: one change"] = await timeAsync(() => dash.page(`/c/c${lastApproved}`));
  await dash.close();

  // A history search box, which bridge does not have: SQLite's built-in full-text index (FTS5).
  db.exec("DROP TABLE IF EXISTS temp.search; CREATE VIRTUAL TABLE temp.search USING fts5(summary, reason)");
  db.exec("INSERT INTO temp.search (rowid, summary, reason) SELECT seq, summary, reason FROM changes");
  const terms = ["fullName", "email", "pagination", "users", "\"no longer includes\""];
  r["(hypothetical) full-text search of all changes, FTS5"] = time(() => {
    for (const t of terms) db.prepare("SELECT rowid FROM temp.search WHERE search MATCH ? ORDER BY rank LIMIT 20").all(t);
  });
  r["(hypothetical) full-text search of all changes, FTS5"].note = `${terms.length} queries per run`;
  db.exec("DROP TABLE temp.search");

  // ------------------------------------------------ quality: are the results right?
  const seqOf = (id) => id.split("+").map((x) => Number(x.replace(/^c/, "")));
  const delivered = (view) => new Set([...view.items.flatMap((i) => i.members.map((m) => m.seq)), ...view.dropped.flatMap((d) => d.ids.flatMap(seqOf))]);
  const score = (got, want) => {
    const tp = [...got].filter((s) => want.has(s)).length;
    return { expected: want.size, returned: got.size, precision: got.size ? tp / got.size : 1, recall: want.size ? tp / want.size : 1 };
  };
  // What each agent should get, from the generator's own record (not from bridge's queries):
  // every change from someone else that was ever approved and that it has not handled.
  const agentOf = new Map(gen.truth.map((c) => [c.seq, c.agent]));
  const expectFor = (me) => new Set(me === "cursor" ? gen.cursorUnread : gen.everApproved.filter((s) => agentOf.get(s) !== me));
  const unapproved = new Set(gen.truth.filter((c) => c.status === "pending" || c.status === "rejected").map((c) => c.seq));
  const quality = {};
  for (const [label, me] of [["get_updates, Cursor", "cursor"], ["get_updates, Antigravity", "antigravity"]]) {
    const view = readerView(db, me, false);
    const got = delivered(view);
    quality[label] = { ...score(got, expectFor(me)), updates: view.items.length, leakedUnapproved: [...got].filter((s) => unapproved.has(s)).length };
  }

  // Endpoint lookups: the same endpoint written another way.
  const rows = db.prepare("SELECT change_seq, method, path, route_key FROM change_endpoints").all();
  const target = { method: "GET", path: "/api/users/:id" };
  const truthCount = rows.filter((x) => x.method === target.method && x.path === target.path).length;
  quality["same endpoint, other spellings"] = Object.fromEntries(
    ["/api/users/:id", "/api/users/{id}", "/api/users/:userId", "/api/users/:id/"].map((spelling) => [
      spelling,
      {
        exactKey: rows.filter((x) => x.method === "GET" && x.path === spelling).length / truthCount,
        normalized: rows.filter((x) => x.route_key === routeKey("GET", spelling)).length / truthCount,
      },
    ]),
  );

  const size = statSync(dbPath).size;
  db.close();
  return { changes: n, counts, endpointRows: endpoints, dbBytes: size, generateMs, timings: r, quality };
}

// ---------------------------------------------------------------- skills: quality and speed

function skillsBench(demo) {
  const labelled = JSON.parse(readFileSync(join(HERE, "skills.json"), "utf8"));
  const write = (dir, skills) => {
    for (const s of skills) {
      mkdirSync(join(dir, s.name), { recursive: true });
      writeFileSync(join(dir, s.name, "SKILL.md"), `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n# ${s.name}\n`);
    }
  };
  const one = join(work, "skills-1x");
  write(one, labelled.skills);
  const ten = join(work, "skills-10x");
  write(ten, Array.from({ length: 10 }, (_, k) => labelled.skills.map((s) => ({ ...s, name: `${s.name}-v${k}` }))).flat());
  const source = (loc) => ({ seq: 1, location: loc, kind: "folder", addedAt: "", fetchedAt: null, commit: null });
  const dbPath = join(work, "skills.db");
  const db = openDatabase(dbPath, { create: true });
  const signals = projectSignals(db, demo);
  const catalog = findSkills(one, source(one)).filter(isSkill);
  const { fits } = suggest(catalog, signals);
  const better = new Set(betterWordMatch(catalog, signals).map((k) => k.name));
  const suggested = new Set(fits.map((f) => f.skill.name));
  const relevant = new Set(labelled.skills.filter((s) => s.relevant).map((s) => s.name));
  const tp = [...suggested].filter((n) => relevant.has(n)).length;
  const result = {
    signals: signals.map((s) => `${s.label} (${s.evidence})`),
    precision: tp / suggested.size,
    recall: tp / relevant.size,
    missed: [...relevant].filter((n) => !suggested.has(n)),
    wrong: [...suggested].filter((n) => !relevant.has(n)).map((n) => `${n}: ${fits.find((f) => f.skill.name === n).reasons.map((r) => r.label).join(", ")}`),
    betterWords: {
      precision: [...better].filter((n) => relevant.has(n)).length / better.size,
      recall: [...better].filter((n) => relevant.has(n)).length / relevant.size,
      missed: [...relevant].filter((n) => !better.has(n)),
      wrong: [...better].filter((n) => !relevant.has(n)),
    },
    timings: {
      "read the project (signals)": time(() => projectSignals(db, demo)),
      "read 40 skills and match them": time(() => suggest(findSkills(one, source(one)).filter(isSkill), signals)),
      "read 400 skills and match them": time(() => suggest(findSkills(ten, source(ten)).filter(isSkill), signals)),
    },
  };
  db.close();
  return result;
}

// ---------------------------------------------------------------- experiments (not in bridge)

/**
 * A better word match, to see how far plain words go: plural endings, a few
 * more synonyms, and leaving out skills about a stack the project does not use.
 */
function betterWordMatch(skills, signals) {
  const terms = new Set(signals.map((s) => s.term));
  const ALIASES = {
    api: ["api", "rest", "endpoint", "openapi", "route", "http verb", "request body", "request bodies"],
    frontend: ["frontend", "front-end", "web page", "website", "browser"],
    javascript: ["javascript", "js"],
    node: ["node", "node.js", "nodejs", "npm"],
    css: ["css"],
    html: ["html"],
    express: ["express"],
  };
  const STACKS = ["python", "django", "fastapi", "flask", "go", "golang", "java", "spring", "kotlin", "swift", "swiftui", "ios", "android", "rust", "react", "vue", "angular", "svelte", "c#", "unity", "php", "ruby", "rails", "aws", "lambda", "kubernetes", "terraform", "graphql", "email"];
  const has = (text, w) => new RegExp(`(^|[^a-z0-9#.])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|es)?($|[^a-z0-9#])`).test(text);
  return skills.filter((k) => {
    const foreign = STACKS.filter((w) => !terms.has(w) && has(k.text, w));
    if (foreign.length) return false;
    return Object.entries(ALIASES).some(([term, words]) => terms.has(term) && words.some((w) => has(k.text, w)));
  });
}

/** Brute-force cosine similarity over random vectors the size of a small embedding model's (384 numbers). */
function vectorScan(count, dims = 384) {
  const data = new Float32Array(count * dims);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() - 0.5;
  const q = new Float32Array(dims).map(() => Math.random() - 0.5);
  return time(() => {
    let best = -Infinity;
    for (let r = 0; r < count; r++) {
      let dot = 0;
      const off = r * dims;
      for (let d = 0; d < dims; d++) dot += data[off + d] * q[d];
      if (dot > best) best = dot;
    }
    return best;
  });
}

// ---------------------------------------------------------------- report

const demo = demoRepo();
const results = { date: new Date().toISOString(), machine: `${cpus()[0].model}, ${cpus().length} cores, Node ${process.version}`, sizes: [] };
for (const n of SIZES) {
  process.stderr.write(`size ${n}...\n`);
  results.sizes.push(await runSize(n, demo));
}
results.skills = skillsBench(demo);
results.vectors = Object.fromEntries([1_000, 10_000, 100_000].map((n) => [n, vectorScan(n)]));
const out = join(HERE, `results-${results.date.slice(0, 10)}.json`);
writeFileSync(out, JSON.stringify(results, null, 2) + "\n");

const ms = (t) => (t.median < 1 ? t.median.toFixed(2) : t.median < 10 ? t.median.toFixed(1) : Math.round(t.median).toString());
const lines = [`Machine: ${results.machine}`, ""];
lines.push(`| Operation | ${results.sizes.map((s) => `${s.changes.toLocaleString("en")} changes (median / slowest, ms)`).join(" | ")} |`);
lines.push(`| --- | ${results.sizes.map(() => "---").join(" | ")} |`);
for (const op of Object.keys(results.sizes[0].timings)) {
  lines.push(`| ${op} | ${results.sizes.map((s) => `${ms(s.timings[op])} / ${ms({ median: s.timings[op].max })}`).join(" | ")} |`);
}
lines.push("", `| | ${results.sizes.map((s) => s.changes.toLocaleString("en")).join(" | ")} |`, `| --- | ${results.sizes.map(() => "---").join(" | ")} |`);
lines.push(`| Database size | ${results.sizes.map((s) => `${(s.dbBytes / 1024 / 1024).toFixed(1)} MB`).join(" | ")} |`);
lines.push(`| Statuses | ${results.sizes.map((s) => Object.entries(s.counts).map(([k, v]) => `${k} ${v}`).join(", ")).join(" | ")} |`);
for (const q of ["get_updates, Cursor", "get_updates, Antigravity"]) {
  lines.push(`| ${q}: precision / recall, updates, unapproved leaked | ${results.sizes.map((s) => `${(s.quality[q].precision * 100).toFixed(1)}% / ${(s.quality[q].recall * 100).toFixed(1)}% of ${s.quality[q].expected}, ${s.quality[q].updates} updates, ${s.quality[q].leakedUnapproved}`).join(" | ")} |`);
}
for (const [spelling, v] of Object.entries(results.sizes.at(-1).quality["same endpoint, other spellings"])) {
  lines.push(`| GET ${spelling}: found by the exact text (bridge before) / by route_key (bridge now) | ${results.sizes.map((s) => { const x = s.quality["same endpoint, other spellings"][spelling]; return `${Math.round(x.exactKey * 100)}% / ${Math.round(x.normalized * 100)}%`; }).join(" | ")} |`);
  void v;
}
const sk = results.skills;
lines.push("", `Skill fit on ${JSON.parse(readFileSync(join(HERE, "skills.json"), "utf8")).skills.length} labelled skills: precision ${(sk.precision * 100).toFixed(0)}%, recall ${(sk.recall * 100).toFixed(0)}%.`);
lines.push(`Project signals: ${sk.signals.join("; ")}`);
lines.push(`Missed: ${sk.missed.join(", ") || "none"}`, `Wrongly suggested: ${sk.wrong.join("; ") || "none"}`);
for (const [k, t] of Object.entries(sk.timings)) lines.push(`${k}: ${ms(t)} ms median`);
const bw = sk.betterWords;
lines.push(`Experiment, better word match: precision ${(bw.precision * 100).toFixed(0)}%, recall ${(bw.recall * 100).toFixed(0)}%. Missed: ${bw.missed.join(", ") || "none"}. Wrong: ${bw.wrong.join(", ") || "none"}.`);
lines.push(`Experiment, brute-force similarity over 384-number vectors: ${Object.entries(results.vectors).map(([n, t]) => `${Number(n).toLocaleString("en")}: ${ms(t)} ms`).join("; ")}.`);
console.log(lines.join("\n"));
console.log(`\nFull results: ${out}`);
rmSync(work, { recursive: true, force: true });
