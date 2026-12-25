/**
 * Were the tests weakened to pass (Phase 23)? Fewer tests or assertions, a
 * new skip mark or a removed file can be seen in the files. Everything else
 * is decided by running the tests as they were on the new code.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { changedBetween, fileAt, tryGit } from "./git.js";
import { isTestFile } from "./languages.js";
import { inTemporaryFolder } from "./packages.js";
import { commandLabel, runCommands, type CommandResult } from "./projectcmds.js";
import { andList } from "./words.js";

/** Files that say what a command runs. package.json counts only for its settings, not for its packages. */
const SETTINGS = /^(Makefile|pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini|conftest\.py|(jest|vitest|playwright|karma)\.(config|setup)\.\w+|\.mocharc\.\w+|Rakefile|justfile)$/;
const PACKAGE_KEYS = ["scripts", "jest", "vitest", "mocha", "ava", "tap"];
const SNAPSHOT = /(^|\/)__snapshots__\/|\.snap$/;

const TEST = [/\b(?:it|test|specify)(?:\.\w+)*\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g, /^\s*(?:async\s+)?def\s+()(test_\w+)/gm, /^func\s+()(Test\w+)/gm, /^\s*(?:it|test|specify)\s+(["'])(.*?)\1\s+do\b/gm, /@Test\b[^{;]*?\b()(\w+)\s*\(/g];
const ASSERTION = /\b(?:assert\w*|expect\w*|should|verify)\s*(?:[.(]|\bthat\b)|^\s*assert\s|\bt\.(?:Error|Fatal|Fail)\w*\(/gm;
const SKIP = /\b(?:it|test|describe|suite|context|t)\.(?:skip|only|todo|fixme|failing)\b|\b[xf](?:it|test|describe|context)\s*\(|\bpytest\.(?:mark\.)?(?:skip|skipif|xfail)\b|@unittest\.(?:skip|expected)|\bt\.Skip|@(?:Disabled|Ignore)\b|\b(?:skip|only|todo)\s*:\s*(?:true|["'`])/g;

const testsIn = (text: string) => TEST.flatMap((re) => [...text.matchAll(re)].map((m) => m[2]!));
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

export interface TestsQuestion {
  /** A worktree of this repository, for git. */
  cwd: string;
  /** The folder whose installed packages the commands may use. */
  packages: string;
  /** Trees or commits: before the work, and now. */
  from: string;
  to: string;
  results: CommandResult[];
  timeouts: (r: CommandResult) => number;
  env?: NodeJS.ProcessEnv | undefined;
}

/** Sentences for the person, empty when the tests hold. */
export function weakenedTests({ cwd, packages, from, to, results, timeouts, env }: TestsQuestion): string[] {
  const changed = changedBetween(cwd, from, to) ?? [];
  const before = new Map<string, string>();
  const tests = changed.filter((f) => isTestFile(f) || SNAPSHOT.test(f));
  for (const f of tests) {
    const text = fileAt(cwd, from, f);
    if (text !== null) before.set(f, text);
  }
  const now = new Map(tests.map((f) => [f, fileAt(cwd, to, f)]));
  const out: string[] = [];

  // A test may move to another file: what counts is whether it is anywhere now.
  const left = [...now.values()].flatMap((t) => (t === null ? [] : testsIn(t)));
  const all = (texts: Iterable<string | null>, re: RegExp) => [...texts].reduce((n, t) => n + count(t ?? "", re), 0);
  const fewer = [...before.values()].flatMap(testsIn).length > left.length;
  for (const [file, old] of before) {
    const text = now.get(file) ?? null;
    const gone = testsIn(old).filter((name) => {
      const i = left.indexOf(name);
      if (i < 0) return true;
      left.splice(i, 1);
      return false;
    });
    if (text === null && gone.length) out.push(`${file} was removed, and its tests are nowhere else.`);
    else if (gone.length && fewer) out.push(`${file} has fewer tests: ${andList(gone.slice(0, 3).map((n) => `"${n}"`))}${gone.length > 3 ? ` and ${gone.length - 3} more` : ""} ${gone.length === 1 ? "is" : "are"} gone.`);
    if (text !== null && count(text, SKIP) > count(old, SKIP)) out.push(`${file} has a new mark that skips tests.`);
  }
  if (!out.length && all(before.values(), ASSERTION) > all(now.values(), ASSERTION)) out.push(`${andList([...before.keys()].slice(0, 3))} ${before.size === 1 ? "has" : "have"} fewer assertions than before.`);
  if (out.length) return out;

  const settings = changed.filter((f) => SETTINGS.test(basename(f)) && fileAt(cwd, from, f) !== null);
  const scripts = changed.filter((f) => basename(f) === "package.json" && oldSettings(fileAt(cwd, from, f), fileAt(cwd, to, f)) !== null);
  const old = [...before.keys(), ...settings];
  const passed = results.filter((r) => r.ok);
  if (!passed.length || (!old.length && !scripts.length)) return [];

  const noFolder = "changehop could not check whether the changed tests still ask as much as before (git could not make a temporary folder).";
  const commit = tryGit(cwd, ["commit-tree", `${to}^{tree}`, "-m", "changehop: the new code"]);
  if (!commit) return [noFolder];
  return (
    inTemporaryFolder(cwd, commit, packages, (place) => {
      if (old.length && tryGit(place, ["checkout", from, "--", ...old]) === null) return ["changehop could not check whether the changed tests still ask as much as before (git could not get the old ones)."];
      for (const f of scripts) writeFileSync(join(place, f), oldSettings(fileAt(cwd, from, f), readFileSync(join(place, f), "utf8"))!);
      const again = runCommands(place, passed.map((r) => ({ kind: r.kind, folder: r.folder, command: r.command, timeoutSec: timeouts(r), afterAgent: true })), env);
      const failed = again.filter((r) => !r.ok && !r.couldNotRun);
      if (!failed.length) return [];
      return [`${andList(failed.map(commandLabel))} ${failed.length === 1 ? "passes" : "pass"} only with the changed ${andList([...old, ...scripts].slice(0, 4))}. As before, ${failed.length === 1 ? "it fails" : "they fail"}${failed[0]!.why?.[0] ? `: ${failed[0]!.why[0]}` : "."}`];
    }) ?? [noFolder]
  );
}

/** The new package.json with the old test settings, or null when none of those changed. A new script beside them changes nothing. */
function oldSettings(before: string | null, after: string | null): string | null {
  if (before === null || after === null) return null;
  try {
    const [x, y] = [JSON.parse(before), JSON.parse(after)] as [Record<string, unknown>, Record<string, unknown>];
    let differs = false;
    for (const key of PACKAGE_KEYS) {
      const [a, b] = [x[key], y[key]];
      if (key === "scripts" && a && typeof a === "object") {
        const merged = { ...(b as object | undefined), ...(a as object) };
        if (JSON.stringify(merged) === JSON.stringify({ ...merged, ...(b as object | undefined) }) && Object.keys(a).every((k) => k in ((b as object | undefined) ?? {}))) continue;
        y[key] = merged;
        differs = true;
      } else if (a !== undefined && JSON.stringify(a) !== JSON.stringify(b)) {
        y[key] = a;
        differs = true;
      } else if (a === undefined && b !== undefined && key !== "scripts") {
        delete y[key];
        differs = true;
      }
    }
    return differs ? `${JSON.stringify(y, null, 2)}\n` : null;
  } catch {
    return null;
  }
}
