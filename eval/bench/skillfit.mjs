// Skill fit: how well `changehop skills` picks the skills a project would want.
//
//   npm run build && node eval/bench/skillfit.mjs            every set
//   node eval/bench/skillfit.mjs dev                          one set: dev, heldout, real, real2 or real3
//   CHANGEHOP_DIST=/other/checkout/dist node eval/bench/skillfit.mjs   another build
//
// Five sets:
// - dev (skills.json): 40 skills labelled for the demo app. The matcher is
//   tuned on this set, so its score is optimistic.
// - held-out (skills-heldout.json): 56 skills labelled for three projects,
//   committed before the matcher changed and not used to tune it. Its misses
//   have been looked at since, so it is no longer fully held out.
// - real (skills-real.json): 195 real skills by other people, labelled
//   yes / no / any for the same three projects before changehop's matcher ever
//   saw them. "any" skills (useful in every project) count neither way. The
//   matcher was patched from its mistakes since (DECISIONS #112).
// - real2 (skills-real2.json): 219 real skills from other repositories,
//   labelled the same way after that patch was frozen, before scoring. The
//   unknown-product rule was built from its mistakes since (DECISIONS #114).
// - real3 (skills-real3.json): 154 real skills from yet other repositories,
//   labelled after that rule was frozen, before scoring.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");

async function load(dist) {
  const at = (m) => pathToFileURL(join(dist, m)).href;
  const [skills, db] = await Promise.all([import(at("core/skills.js")), import(at("core/db.js"))]);
  return { ...skills, openDatabase: db.openDatabase };
}

function git(dir, ...args) {
  execFileSync("git", args, { cwd: dir, stdio: "ignore" });
}

function makeProject(work, name, spec) {
  const dir = join(work, "projects", name);
  if (spec.from) cpSync(join(REPO, spec.from), dir, { recursive: true });
  else {
    for (const [path, text] of Object.entries(spec.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

function writeSkills(dir, skills) {
  for (const s of skills) {
    mkdirSync(join(dir, s.name), { recursive: true });
    writeFileSync(join(dir, s.name, "SKILL.md"), `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n# ${s.name}\n`);
  }
}

/** Signals for a project, with a fresh changehop database (and published changes, if the project says so). */
function signalsFor(b, work, name, dir, spec) {
  const db = b.openDatabase(join(work, `${name}.db`), { create: true });
  if (spec.publishedChanges) {
    db.exec("INSERT INTO agents (id, display_name, registered_at) VALUES ('backend', 'Backend', 'then')");
    for (let i = 1; i <= spec.publishedChanges; i++) {
      db.exec("INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, status) VALUES ('backend', 'then', 's', 'r', 'main', 'approved')");
      db.exec(`INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking) VALUES (${i}, 0, 'GET', '/users/{user_id}', 'none', '{}', 0)`);
    }
  }
  const signals = b.projectSignals(db, dir);
  db.close();
  return signals;
}

/** isRelevant returns true, false, or "any" (counted neither way). */
function score(b, catalog, signals, isRelevant) {
  const { fits } = b.suggest(catalog, signals);
  const anyNames = new Set(catalog.filter((k) => isRelevant(k.name) === "any").map((k) => k.name));
  const anySuggested = fits.filter((f) => anyNames.has(f.skill.name)).length;
  const suggested = new Set(fits.map((f) => f.skill.name).filter((n) => !anyNames.has(n)));
  const relevant = new Set(catalog.filter((k) => isRelevant(k.name) === true).map((k) => k.name));
  const tp = [...suggested].filter((n) => relevant.has(n)).length;
  return {
    signals: signals.map((s) => `${s.label} (${s.evidence})`),
    suggested: suggested.size,
    relevant: relevant.size,
    correct: tp,
    ...(anyNames.size ? { anySuggested, anyTotal: anyNames.size } : {}),
    precision: suggested.size ? tp / suggested.size : 1,
    recall: relevant.size ? tp / relevant.size : 1,
    missed: [...relevant].filter((n) => !suggested.has(n)),
    wrong: [...suggested].filter((n) => !relevant.has(n)).map((n) => `${n}: ${fits.find((f) => f.skill.name === n).reasons.map((r) => r.label).join(", ")}`),
  };
}

function totals(results) {
  const all = Object.values(results);
  const sum = (k) => all.reduce((t, r) => t + (r[k] ?? 0), 0);
  const t = { suggested: sum("suggested"), relevant: sum("relevant"), correct: sum("correct") };
  if (all.some((r) => r.anyTotal)) Object.assign(t, { anySuggested: sum("anySuggested"), anyTotal: sum("anyTotal") });
  return { ...t, precision: t.correct / t.suggested, recall: t.correct / t.relevant };
}

export async function evaluate({ dist = join(REPO, "dist"), sets = ["dev", "heldout", "real", "real2", "real3"] } = {}) {
  const b = await load(dist);
  const work = mkdtempSync(join(tmpdir(), "changehop-skillfit-"));
  const source = (loc) => ({ seq: 1, location: loc, kind: "folder", addedAt: "", fetchedAt: null, commit: null });
  const catalogOf = (name, skills) => {
    const dir = join(work, "skills", name);
    writeSkills(dir, skills);
    return b.findSkills(dir, source(dir)).filter(b.isSkill);
  };
  const out = {};
  try {
    if (sets.includes("dev")) {
      const dev = JSON.parse(readFileSync(join(HERE, "skills.json"), "utf8"));
      const dir = makeProject(work, "dev-demo", { from: "demo" });
      const label = new Map(dev.skills.map((s) => [s.name, s.relevant]));
      out.dev = { demo: score(b, catalogOf("dev", dev.skills), signalsFor(b, work, "dev-demo", dir, {}), (n) => label.get(n)) };
    }
    if (sets.includes("heldout")) {
      const held = JSON.parse(readFileSync(join(HERE, "skills-heldout.json"), "utf8"));
      const catalog = catalogOf("heldout", held.skills);
      const label = new Map(held.skills.map((s) => [s.name, s.relevant]));
      out.heldout = {};
      for (const [name, spec] of Object.entries(held.projects)) {
        const dir = makeProject(work, name, spec);
        out.heldout[name] = score(b, catalog, signalsFor(b, work, name, dir, spec), (n) => label.get(n)[name]);
      }
      // All three projects together: every (project, skill) pair counts once.
      out.heldout.total = totals(out.heldout);
    }
    for (const [set, file] of [["real", "skills-real.json"], ["real2", "skills-real2.json"], ["real3", "skills-real3.json"]]) {
      if (!sets.includes(set)) continue;
      const held = JSON.parse(readFileSync(join(HERE, "skills-heldout.json"), "utf8"));
      const real = JSON.parse(readFileSync(join(HERE, file), "utf8"));
      const catalog = catalogOf(set, real.skills);
      // Check that changehop read every description exactly as stored.
      const read = new Map(catalog.map((k) => [k.name, k.description]));
      const bad = real.skills.filter((s) => read.get(s.name) !== s.description.replace(/\s+/g, " ").trim() && read.get(s.name) !== s.description);
      if (catalog.length !== real.skills.length || bad.length) throw new Error(`${file}: ${real.skills.length - catalog.length} not read, ${bad.length} read differently (${bad.slice(0, 3).map((s) => s.name).join(", ")})`);
      const label = new Map(real.skills.map((s) => [s.name, s.relevant]));
      const value = (v) => (v === "yes" ? true : v === "any" ? "any" : false);
      for (const part of ["A", "B", "all"]) {
        const skills = part === "all" ? catalog : catalog.filter((k) => real.skills.find((s) => s.name === k.name).part === part);
        const res = {};
        for (const [name, spec] of Object.entries(held.projects)) {
          const dir = join(work, "projects", name);
          if (!existsSync(dir)) makeProject(work, name, spec);
          res[name] = score(b, skills, signalsFor(b, work, `${name}-${set}-${part}`, dir, spec), (n) => value(label.get(n)[name]));
        }
        res.total = totals(res);
        out[`${set}-${part}`] = res;
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return out;
}

export function report(result) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const lines = [];
  for (const [set, projects] of Object.entries(result)) {
    for (const [name, r] of Object.entries(projects)) {
      lines.push(`${set} ${name}: precision ${pct(r.precision)}, recall ${pct(r.recall)} (${r.correct} right of ${r.suggested} suggested; ${r.relevant} relevant)${r.anyTotal ? `; also suggested ${r.anySuggested} of ${r.anyTotal} "any project" skills` : ""}`);
      if (r.signals) lines.push(`  project: ${r.signals.join("; ")}`);
      if (r.missed?.length) lines.push(`  missed: ${r.missed.join(", ")}`);
      if (r.wrong?.length) lines.push(`  wrong: ${r.wrong.join("; ")}`);
    }
  }
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sets = process.argv[2] ? [process.argv[2]] : ["dev", "heldout", "real", "real2", "real3"];
  const result = await evaluate({ dist: process.env.CHANGEHOP_DIST ? resolve(process.env.CHANGEHOP_DIST) : undefined, sets });
  if (process.env.SKILLFIT_JSON) writeFileSync(process.env.SKILLFIT_JSON, JSON.stringify(result, null, 2) + "\n");
  console.log(report(result));
}
