// How often is `changehop fit` right? It looks at merges people really made:
//   node eval/fit/history.mjs <clone> [seconds] [skip] [repaired]
// For each merge commit it compares the two parents as if nobody had merged
// them, and prints what it finds. "in the real merge": that line is still
// there in what people made of it (a false alarm, or a break nobody saw), or
// they changed it by hand. With "repaired" it takes only merges in
// which people changed by hand a file that git had merged without a complaint. It needs a
// clone with history, costs nothing and changes no file or branch in it.
import { execFileSync, spawnSync } from "node:child_process";
import { runFit } from "../../dist/core/fit/fit.js";

const [repo, seconds = "50", skip = "0", only = ""] = process.argv.slice(2);
const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", maxBuffer: 1e9, stdio: ["ignore", "pipe", "ignore"] }).trim();
const merges = git("rev-list", "--merges", "--parents", "HEAD").split("\n").slice(Number(skip)).map((l) => l.split(" ")).filter((l) => l.length === 3);
const end = Date.now() + Number(seconds) * 1000;
let looked = 0, n = 0, clean = 0, slowest = 0, total = 0;
const found = [];
for (const [merge, a, b] of merges) {
  if (Date.now() > end) break;
  const [tree, ...stops] = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "--no-messages", a, b], { cwd: repo, encoding: "utf8", maxBuffer: 1e9 }).stdout.trim().split("\n");
  const byHand = tree ? git("diff-tree", "-r", "--name-only", "--no-renames", tree, merge).split("\n").filter((f) => f && !stops.includes(f)) : [];
  looked++;
  if (only && !byHand.length) continue;
  const t = Date.now();
  let r;
  try {
    r = runFit({ cwd: repo, names: [a, b] });
  } catch (e) {
    if (!/nothing to compare/i.test(e.message)) console.log("ERROR", merge, e.stack);
    continue;
  }
  if (!r.pairs) continue;
  const ms = Date.now() - t;
  n++, (total += ms), (slowest = Math.max(slowest, ms));
  if (!r.conflicts.length) clean++;
  for (const f of r.findings) found.push({ merge, a, b, ...f, repaired: byHand.includes(f.file), conflicts: r.conflicts.length });
  if (only) console.log(`${merge.slice(0, 10)} changed by hand: ${byHand.slice(0, 6).join(" ")}${byHand.length > 6 ? ` +${byHand.length - 6}` : ""}  found: ${r.findings.map((f) => `${f.kind} ${f.file}`).join(", ") || "-"}`);
}
console.log(`${repo}: ${looked} merges looked at, ${n} compared, ${clean} that git makes without a complaint, ${Math.round(total / Math.max(n, 1))} ms each, the slowest ${slowest} ms`);
console.log(`breaks: ${found.filter((f) => f.level === "break").length} in ${new Set(found.filter((f) => f.level === "break").map((f) => f.merge)).size} merges; to look at: ${found.filter((f) => f.level === "look").length} in ${new Set(found.filter((f) => f.level === "look").map((f) => f.merge)).size}`);
for (const f of found) console.log(`\n${f.level} ${f.kind} ${f.merge.slice(0, 10)} ${f.file}:${f.line}\n   | ${f.code.slice(0, 140)}\n   ${f.message}\n   ${f.a.startsWith(f.by) ? "2nd" : "1st"} parent ${f.why}\n   ${f.conflicts} conflicts elsewhere; ${f.repaired ? "people changed this file by hand in the merge" : "the file is as git merged it"}`);
