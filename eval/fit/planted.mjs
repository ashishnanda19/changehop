// How many breaks does `changehop fit` miss? It plants them in a real project:
//   node eval/fit/planted.mjs <clone> [how many] [seconds]
// It takes an import that is really in the project, picked by a plain text
// search and not by changehop's own reader. One branch renames that name
// everywhere, the other adds a file with the same import line. git merges both
// without a complaint. Then it asks fit. It leaves loose objects in the clone
// and changes no file or branch in it.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runFit } from "../../dist/core/fit/fit.js";

const [repo, many = "40", seconds = "50"] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "planted-"));
const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index"), GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a" };
// Input as a file: git now and then misses the end of a pipe on macOS 27.
function git(args, input = "") {
  writeFileSync(join(dir, "input"), input);
  const fd = openSync(join(dir, "input"), "r");
  try {
    return execFileSync("git", args, { cwd: repo, env, stdio: [fd, "pipe", "ignore"], encoding: "utf8", maxBuffer: 1e9 }).trim();
  } finally {
    closeSync(fd);
  }
}
const grep = (...a) => spawnSync("git", ["grep", ...a], { cwd: repo, encoding: "utf8", maxBuffer: 1e9 }).stdout.split("\n").filter(Boolean).map((l) => l.replace(/^HEAD:/, ""));
const head = git(["rev-parse", "HEAD"]);
function commit(files) {
  git(["read-tree", head]);
  const rows = Object.entries(files).map(([path, text]) => `100644 ${git(["hash-object", "-w", "--stdin"], text)}\t${path}`);
  git(["update-index", "--add", "--index-info"], `${rows.join("\n")}\n`);
  return git(["commit-tree", git(["write-tree"]), "-p", head, "-m", "planted"]);
}
// The same picks each time.
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const shuffled = (l) => l.map((x) => [random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

const lines = [
  ...grep("-E", "^import (type )?\\{ [^}]+ \\} from ['\"][^'\"]+['\"];?$", "HEAD", "--", "*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs"),
  ...grep("-E", "^from [.a-zA-Z_0-9]+ import [A-Za-z_0-9]+$", "HEAD", "--", "*.py"),
];
const end = Date.now() + Number(seconds) * 1000;
let planted = 0, hit = 0;
const missed = [];
for (const l of shuffled(lines)) {
  if (planted >= Number(many) || Date.now() > end) break;
  const [, file, line] = l.match(/^([^:]+):(.*)$/);
  const python = file.endsWith(".py");
  const name = python ? line.split(" import ")[1] : line.match(/\{ (?:type )?(\w+)/)[1];
  // Only names of the project itself, defined in one place.
  const at = grep("-l", "-w", "-E", python ? `^(def|class|async def) ${name}` : `^export (declare |abstract |default |async )*(const|function|class|interface|type|enum|let) ${name}`, "HEAD");
  if (at.length !== 1 || at[0] === file) continue;
  const users = grep("-l", "-w", name, "HEAD");
  if (users.length > 150) continue;
  // Not in a path: "./name.js" is a file, which keeps its name.
  const word = new RegExp(`(?<![\\w$/])${name}(?![\\w$])`, "g");
  const renamed = Object.fromEntries(users.map((f) => [f, git(["show", `${head}:${f}`]).concat("\n").replace(word, `${name}Renamed`)]));
  const mine = join(dirname(file), `planted_new.${python ? "py" : file.split(".").pop()}`);
  const a = commit(renamed);
  const b = commit({ [mine]: `${line}\n\n${python ? "" : "export default "}[${python ? name : line.includes("import type") || /type \w/.test(line) ? "1 as unknown as " + name : name}]\n` });
  planted++;
  const found = runFit({ cwd: repo, names: [a, b] }).findings.filter((f) => f.file === mine);
  if (found.some((f) => f.level === "break")) hit++;
  else missed.push(`${file}: ${line}   (defined in ${at[0]})  ${found.map((f) => f.kind).join() || "nothing"}`);
}
rmSync(dir, { recursive: true, force: true });
console.log(`${repo}: found ${hit} of ${planted} planted breaks`);
for (const m of missed) console.log(`  missed ${m}`);
