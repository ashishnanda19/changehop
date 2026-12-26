// How many breaks of Phase 27 does `changehop fit` miss? It plants them in a real project:
//   node eval/fit/kinds.mjs <types|openapi|migrations|fastapi> <clone> [how many] [seconds]
// The places are picked by plain text search, not by changehop's own readers.
// It leaves loose objects in the clone and changes no file or branch in it.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runFit } from "../../dist/core/fit/fit.js";
import { kinds } from "./kinds-pick.mjs";

const [kind, repo, many = "40", seconds = "50"] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "planted-"));
const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index"), GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a" };
// Input as a file: git now and then misses the end of a pipe on macOS 27.
function git(args, input = "", trim = true) {
  writeFileSync(join(dir, "input"), input);
  const fd = openSync(join(dir, "input"), "r");
  try {
    const out = execFileSync("git", args, { cwd: repo, env, stdio: [fd, "pipe", "ignore"], encoding: "utf8", maxBuffer: 1e9 });
    return trim ? out.trim() : out;
  } finally {
    closeSync(fd);
  }
}
const grep = (...a) => spawnSync("git", ["grep", ...a], { cwd: repo, encoding: "utf8", maxBuffer: 1e9 }).stdout.split("\n").filter(Boolean).map((l) => l.replace(/^HEAD:/, ""));
const head = git(["rev-parse", "HEAD"]);
const show = (file) => git(["show", `${head}:${file}`], "", false);
function commit(files) {
  git(["read-tree", head]);
  const rows = Object.entries(files).map(([path, text]) => (text === null ? `0 ${"0".repeat(40)}\t${path}` : `100644 ${git(["hash-object", "-w", "--stdin"], text)}\t${path}`));
  git(["update-index", "--add", "--index-info"], `${rows.join("\n")}\n`);
  return git(["commit-tree", git(["write-tree"]), "-p", head, "-m", "planted"]);
}
// The same picks each time.
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const shuffled = (l) => l.map((x) => [random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const pick = (l) => l[Math.floor(random() * l.length)];

const end = Date.now() + Number(seconds) * 1000;
let planted = 0, hit = 0, look = 0;
const missed = [];
for (const p of kinds[kind]({ grep, show, shuffled, pick, dirname, join, files: () => git(["ls-tree", "-r", "--name-only", head]).split("\n") })) {
  if (planted >= Number(many) || Date.now() > end) break;
  if (!p) continue; // time to look at the clock
  planted++;
  const r = runFit({ cwd: repo, names: [commit(p.a), commit(p.b)] });
  const found = r.findings.filter((f) => p.at.includes(f.file) || f.also.some((x) => p.at.some((a) => x.startsWith(`${a}:`))));
  if (found.some((f) => f.level === "break" && p.kinds.includes(f.kind))) hit++;
  else if (found.some((f) => p.kinds.includes(f.kind))) look++;
  else missed.push(`${p.what}  found: ${r.findings.map((f) => f.kind).join() || "nothing"}`);
}
rmSync(dir, { recursive: true, force: true });
console.log(`${kind} ${repo}: ${planted} planted, ${hit} found as breaks, ${look} as something to look at, ${missed.length} missed`);
for (const m of missed) console.log(`  missed ${m}`);
