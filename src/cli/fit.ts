import { fitExitCode, runFit, type FitFinding, type FitReport } from "../core/fit/fit.js";
import { andList } from "../core/words.js";
import type { CommandIo } from "./commands.js";
import { makeStyle, type Style } from "./format.js";

/** `changehop fit [names] [--into <branch>]`. Returns the exit code. */
export function fit(io: CommandIo, names: string[], into: string | undefined): number {
  const began = Date.now();
  const report = runFit({ cwd: io.cwd, names, into });
  io.out(formatFit(report, makeStyle(io.color), Date.now() - began));
  return fitExitCode(report);
}

const count = (n: number, one: string, more = `${one}s`) => (n === 1 ? `1 ${one}` : `${n} ${more}`);
const SHOWN = 20;

export function formatFit(r: FitReport, s: Style, ms: number): string {
  const out: string[] = [];
  const width = Math.min(40, Math.max(...r.sides.map((x) => x.name.length)));
  out.push(s.bold(`Do these ${r.sides.length} fit together?`) + s.dim(r.sides.length > 2 ? "  (every two of them, merged outside your project)" : "  (merged outside your project)"));
  for (const x of r.sides) {
    const parts = [
      x.name === r.into ? "the main branch" : x.commits ? count(x.commits, "commit") : "",
      x.uncommitted ? `${count(x.uncommitted, "changed file")} not committed yet` : "",
      x.folder && x.name !== r.into ? `in ${x.folder}` : "",
    ].filter(Boolean);
    out.push(`  ${x.name.padEnd(width)}  ${s.dim(parts.join(", "))}`.trimEnd());
  }
  if (r.leftOut.length) out.push(s.dim(`  Left out, name them to compare them: ${r.leftOut.slice(0, 5).join(", ")}${r.leftOut.length > 5 ? ` and ${r.leftOut.length - 5} more` : ""}`));
  out.push("");

  const breaks = r.findings.filter((f) => f.level === "break");
  const looks = r.findings.filter((f) => f.level === "look");
  if (breaks.length) {
    out.push(s.red(s.bold(`${count(breaks.length, "break")} that git does not see`)));
    out.push(...list(breaks, s));
  }
  if (looks.length) {
    out.push(s.yellow(s.bold(`${count(looks.length, "thing")} to look at`)) + s.dim("  (probably a break, but not sure from the code)"));
    out.push(...list(looks, s));
  }
  if (r.conflicts.length) {
    out.push(s.bold(`${count(r.conflicts.length, "conflict")} that git stops at by itself`));
    for (const c of r.conflicts.slice(0, SHOWN)) out.push(`  ${c.file}  ${s.dim(`${c.what}: ${pairText(c.pairs)}`)}`);
    if (r.conflicts.length > SHOWN) out.push(s.dim(`  and ${r.conflicts.length - SHOWN} more`));
    out.push("");
  }
  if (!r.findings.length && !r.conflicts.length && r.pairs) {
    out.push(s.green(`changehop found nothing that breaks${r.pairs > 1 ? ` in ${r.pairs} pairs` : ""}.`) + " That is not a proof: see below.");
    out.push("");
  }
  out.push(s.bold("Not checked"));
  for (const n of r.notRead) out.push(`  - ${n}`);
  out.push("");
  out.push(s.dim(`${(ms / 1000).toFixed(1)} s. Nothing in your project was changed, and none of its code ran.`));
  return `${out.join("\n")}\n`;
}

function list(found: FitFinding[], s: Style): string[] {
  const out: string[] = [];
  for (const f of found.slice(0, SHOWN)) {
    out.push(`  ${s.bold(`${f.file}:${f.line}`)}  ${s.dim(`written in ${f.by}`)}`);
    if (f.code) out.push(`      ${s.dim(f.code)}`);
    out.push(`      ${f.message[0]!.toUpperCase()}${f.message.slice(1)}`);
    if (f.why) out.push(`      ${f.other} ${f.why}.`);
    if (f.also.length) out.push(`      The same in ${andList(f.also.slice(0, 3))}${f.also.length > 3 ? ` and ${f.also.length - 3} more files` : ""}.`);
    if (f.pairs.length > 1) out.push(s.dim(`      The same between ${pairText(f.pairs.slice(1))}.`));
    out.push("");
  }
  if (found.length > SHOWN) out.push(s.dim(`  and ${found.length - SHOWN} more`), "");
  return out;
}

const pairText = (pairs: Array<[string, string]>) => andList(pairs.slice(0, 4).map(([a, b]) => `${a} and ${b}`)) + (pairs.length > 4 ? ` and ${pairs.length - 4} more pairs` : "");
