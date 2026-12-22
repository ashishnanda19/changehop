// Skill fit: how well `bridge skills` picks the skills a project would want.
//
//   npm run build && node eval/bench/skillfit.mjs            both sets
//   node eval/bench/skillfit.mjs dev                          the tuning set only
//   BRIDGE_DIST=/other/checkout/dist node eval/bench/skillfit.mjs   another build
//
// Two sets:
// - dev (skills.json): 40 skills labelled for the demo app. The matcher is
//   tuned on this set, so its score is optimistic.
// - held-out (skills-heldout.json): 56 skills labelled for three projects,
//   committed before the matcher changed and not used to tune it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Signals for a project, with a fresh bridge database (and published changes, if the project says so). */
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

function score(b, catalog, signals, isRelevant) {
  const { fits } = b.suggest(catalog, signals);
  const suggested = new Set(fits.map((f) => f.skill.name));
  const relevant = new Set(catalog.filter((k) => isRelevant(k.name)).map((k) => k.name));
  const tp = [...suggested].filter((n) => relevant.has(n)).length;
  return {
    signals: signals.map((s) => `${s.label} (${s.evidence})`),
    suggested: suggested.size,
    relevant: relevant.size,
    correct: tp,
    precision: suggested.size ? tp / suggested.size : 1,
    recall: relevant.size ? tp / relevant.size : 1,
    missed: [...relevant].filter((n) => !suggested.has(n)),
    wrong: [...suggested].filter((n) => !relevant.has(n)).map((n) => `${n}: ${fits.find((f) => f.skill.name === n).reasons.map((r) => r.label).join(", ")}`),
  };
}

export async function evaluate({ dist = join(REPO, "dist"), sets = ["dev", "heldout"] } = {}) {
  const b = await load(dist);
  const work = mkdtempSync(join(tmpdir(), "bridge-skillfit-"));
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
      const all = Object.values(out.heldout);
      const sum = (k) => all.reduce((t, r) => t + r[k], 0);
      out.heldout.total = { suggested: sum("suggested"), relevant: sum("relevant"), correct: sum("correct") };
      out.heldout.total.precision = out.heldout.total.correct / out.heldout.total.suggested;
      out.heldout.total.recall = out.heldout.total.correct / out.heldout.total.relevant;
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
      lines.push(`${set} ${name}: precision ${pct(r.precision)}, recall ${pct(r.recall)} (${r.correct} right of ${r.suggested} suggested; ${r.relevant} relevant)`);
      if (r.signals) lines.push(`  project: ${r.signals.join("; ")}`);
      if (r.missed?.length) lines.push(`  missed: ${r.missed.join(", ")}`);
      if (r.wrong?.length) lines.push(`  wrong: ${r.wrong.join("; ")}`);
    }
  }
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sets = process.argv[2] ? [process.argv[2]] : ["dev", "heldout"];
  const result = await evaluate({ dist: process.env.BRIDGE_DIST ? resolve(process.env.BRIDGE_DIST) : undefined, sets });
  if (process.env.SKILLFIT_JSON) writeFileSync(process.env.SKILLFIT_JSON, JSON.stringify(result, null, 2) + "\n");
  console.log(report(result));
}
