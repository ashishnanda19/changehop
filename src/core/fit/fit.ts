/**
 * Phase 21: do the branches fit together? Merges every two of them outside
 * the project and says what breaks although git has no complaint. It needs
 * no setup, runs nothing of the project and changes nothing in it.
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { BridgeError } from "../errors.js";
import { findSecret } from "../secrets.js";
import { worktreesOf } from "../unpublished.js";
import { comparePair, Facts, type Level, type Side } from "./checks.js";
import { Repo } from "./repo.js";

export interface FitSide {
  name: string;
  /** Commits that are not in the main branch. */
  commits: number;
  /** Changed files that are not committed yet, and in which folder. */
  uncommitted: number;
  folder: string | null;
}

export interface FitFinding {
  level: Level;
  kind: string;
  file: string;
  line: number;
  /** What is wrong on that line, without the branches. */
  message: string;
  /** Whose line it is, and who made it wrong. */
  by: string;
  other: string;
  /** What the other branch did: "moved a.ts to b.ts". */
  why: string;
  /** The line itself; empty when it looks like it holds a secret. */
  code: string;
  /** Other places the same cause breaks: "b.ts:3". */
  also: string[];
  pairs: Array<[string, string]>;
}

export interface FitConflict {
  file: string;
  what: string;
  pairs: Array<[string, string]>;
}

export interface FitReport {
  /** The main branch first. */
  sides: FitSide[];
  into: string | null;
  /** Branches there was no room for. */
  leftOut: string[];
  pairs: number;
  /** Pairs without any common history. */
  strangers: number;
  findings: FitFinding[];
  conflicts: FitConflict[];
  notRead: string[];
  /** Changed code that no check read. */
  unread: number;
}

export interface FitInput {
  cwd: string;
  names: string[];
  into?: string | undefined;
}

export const MAX_SIDES = 8;
const CODE_SHOWN = 160;

interface Candidate extends Side {
  uncommitted: number;
  folder: string | null;
}

export function runFit(input: FitInput): FitReport {
  const repo = new Repo(input.cwd);
  try {
    const { sides, leftOut, into } = choose(repo, input);
    const report = compare(repo, sides, into, leftOut);
    if (!report.pairs && !report.strangers) throw nothing(input.names.length ? null : into, input.names.length > 0);
    return report;
  } finally {
    repo.close();
  }
}

/** A commit and what to call it: "#12". */
export interface Named {
  name: string;
  commit: string;
}

/**
 * One branch against the main branch and against each of the others, which
 * are not compared with each other. Several can be asked about in turn; what
 * was read once is kept.
 */
export class Around {
  private repo: Repo;
  private facts: Facts;
  private known = new Map<string, Set<string>>();

  constructor(folder: string, private main: Named) {
    this.repo = new Repo(folder);
    this.facts = new Facts(this.repo);
  }

  /** `until`: from then on only the main branch and `first` are compared; the rest is in `leftOut`. */
  of(one: Named, others: Named[], until = Infinity, first: string[] = []): FitReport {
    const side = (s: Named): Candidate => ({ ...s, uncommitted: 0, folder: null });
    const main = side(this.main);
    return compare(this.repo, [main, side(one), ...others.map(side)], main, [], { facts: this.facts, name: one.name, before: (other) => this.before(other, one.commit), late: (name) => !first.includes(name) && Date.now() >= until });
  }

  /** Where the line of a finding is in the branch it was written in; `f.line` counts in the merged code. */
  line(commit: string, f: FitFinding): number | null {
    const lines = this.repo.tree(commit).text(f.file)?.split("\n") ?? [];
    let best: number | null = null;
    lines.forEach((l, i) => {
      if (l.trim().slice(0, CODE_SHOWN) === f.code && (best === null || Math.abs(i + 1 - f.line) < Math.abs(best - f.line))) best = i + 1;
    });
    return best;
  }

  close(): void {
    this.repo.close();
  }

  /** What is wrong between the main branch and this one already, whatever else is merged. */
  private before(other: Side, one: string): Set<string> {
    let keys = this.known.get(other.commit);
    if (!keys) {
      const contained = this.repo.contains(this.main.commit, other.commit) || this.repo.contains(other.commit, this.main.commit);
      const r = contained ? null : comparePair(this.facts, this.main, other);
      this.facts.forget((tree) => tree.id !== this.main.commit && tree.id !== one);
      keys = new Set([...(r?.found.map((f) => f.key) ?? []), ...(r?.conflicts.map((c) => `${c.file} ${c.type}`) ?? [])]);
      this.known.set(other.commit, keys);
    }
    return keys;
  }
}

interface Focus {
  facts: Facts;
  name: string;
  before: (other: Side) => Set<string>;
  late: (name: string) => boolean;
}

function compare(repo: Repo, sides: Candidate[], into: Candidate | null, leftOut: string[], focus?: Focus): FitReport {
  const facts = focus?.facts ?? new Facts(repo);
  const findings = new Map<string, FitFinding>();
  const causes = new Map<string, FitFinding>();
  const conflicts = new Map<string, FitConflict>();
  const languages = new Map<string, Set<string>>();
  const files = new Map<string, string>();
  const computed = new Set<string>();
  const stopped = new Set<string>();
  const types = new Map<string, string>();
  const routes = new Set<string>();
  const moves = new Set<string>();
  const strangers: string[] = [];
  let pairs = 0;
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      const [a, b] = [sides[i]!, sides[j]!];
      if (focus && a.name !== focus.name && b.name !== focus.name) continue;
      if (focus && a !== into && focus.late(a.name === focus.name ? b.name : a.name)) {
        leftOut.push(a.name === focus.name ? b.name : a.name);
        continue;
      }
      if (repo.contains(a.commit, b.commit) || repo.contains(b.commit, a.commit)) continue;
      const r = comparePair(facts, a, b);
      const keep = focus ? [into!.commit, (a.name === focus.name ? a : b).commit] : [...sides.map((s) => s.commit), repo.base(a.commit, b.commit)];
      facts.forget((tree) => !keep.includes(tree.id));
      if (!r) {
        strangers.push(`${a.name} and ${b.name} share no history, so they were not compared.`);
        continue;
      }
      pairs++;
      const pair: [string, string] = [a.name, b.name];
      if (focus && a !== into && (r.found.length || r.conflicts.length)) {
        const before = focus.before(a.name === focus.name ? b : a);
        r.found = r.found.filter((f) => !before.has(f.key));
        r.conflicts = r.conflicts.filter((c) => !before.has(`${c.file} ${c.type}`));
      }
      for (const f of r.found) {
        const known = findings.get(f.key);
        if (known) {
          if (known.pairs.at(-1) !== pair) known.pairs.push(pair);
          continue;
        }
        const cause = f.thing ? `${f.kind} ${f.thing} ${pair.join(" ")}` : f.key;
        const first = causes.get(cause);
        if (first) {
          if (first.file !== f.file) first.also.push(`${f.file}:${f.line}`);
          findings.set(f.key, first);
          continue;
        }
        const finding: FitFinding = {
          level: f.level, kind: f.kind, file: f.file, line: f.line, message: f.message, why: f.why,
          by: pair[f.by], other: pair[f.by === 0 ? 1 : 0],
          code: findSecret([{ field: "code", value: f.code }]) ? "" : f.code.slice(0, CODE_SHOWN),
          also: [],
          pairs: [pair],
        };
        findings.set(f.key, finding);
        causes.set(cause, finding);
      }
      for (const c of r.conflicts) {
        const key = `${c.file} ${c.type}`;
        const known = conflicts.get(key);
        if (known) known.pairs.push(pair);
        else conflicts.set(key, { file: c.file, what: inWords(c.type), pairs: [pair] });
      }
      for (const [language, at] of r.notRead.languages) languages.set(language, new Set([...(languages.get(language) ?? []), ...at]));
      for (const [file, why] of r.notRead.files) files.set(file, why);
      for (const file of r.notRead.conflicts) stopped.add(file);
      for (const file of r.notRead.computed) computed.add(file);
      for (const [type, why] of r.notRead.types) types.set(type, why);
      for (const route of r.notRead.routes) routes.add(route);
      for (const m of r.notRead.migrations) moves.add(m);
    }
  }
  const some = (list: string[]) => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;
  const count = (n: number, one: string, more: string) => (n === 1 ? `1 ${one}` : `${n} ${more}`);
  const unread = [...languages.values()].reduce((n, l) => n + l.size, 0) + files.size + stopped.size;
  return {
    sides: sides.map((s) => ({ name: s.name, commits: into && s.commit !== into.commit ? Number(repo.try(["rev-list", "--count", `${into.commit}..${s.commit}`]) ?? 0) - (s.uncommitted ? 1 : 0) : 0, uncommitted: s.uncommitted, folder: s.folder })),
    into: into?.name ?? null,
    leftOut,
    pairs,
    strangers: strangers.length,
    findings: [...new Set(findings.values())].sort((a, b) => a.level.localeCompare(b.level) || a.file.localeCompare(b.file) || a.line - b.line),
    conflicts: [...conflicts.values()].sort((a, b) => a.file.localeCompare(b.file)),
    unread,
    notRead: [
      ...strangers,
      ...[...languages].sort().map(([language, at]) => `${language}: ${count(at.size, "changed file", "changed files")} (${some([...at].sort())}). changehop looked only for names that are gone.`),
      ...(stopped.size ? [`${count(stopped.size, "code file", "code files")} with a conflict (${some([...stopped].sort())}). Run this again when the conflict is solved.`] : []),
      ...[...files].sort().slice(0, 10).map(([file, why]) => `${file}: ${why}.`),
      ...(files.size > 10 ? [`${files.size - 10} more files it could not read.`] : []),
      ...(computed.size ? [`Imports whose name is computed while the program runs, in ${some([...computed].sort())}.`] : []),
      ...(moves.size ? [`What some migrations do (${some([...moves].sort())}).`] : []),
      ...(routes.size ? [`Routes it could not read (${some([...routes].sort())}).`] : []),
      ...(types.size ? [`${count(types.size, "type", "types")} only in part (${some([...types].sort().map(([type, why]) => `${type}: ${why}`))}).`] : []),
      ...(sides.length > 2 ? ["What breaks only when three or more of them come together: they were compared two at a time."] : []),
      "How the code behaves. Only running your tests on the merged code shows that.",
    ],
  };
}

function inWords(type: string): string {
  if (type.startsWith("directory rename")) return "one moved the folder that the other added it to";
  if (type.startsWith("modify/delete")) return "one changed it, the other deleted it";
  if (type.startsWith("rename")) return "both moved or renamed it, or one deleted what the other moved";
  if (type.startsWith("add/add")) return "both added it, with other contents";
  if (type.startsWith("binary")) return "both changed it, and it is not text";
  if (/^(file|directory|submodule|distinct)/.test(type)) return `git says "${type}"`;
  return "both changed the same lines";
}

function nothing(into: Side | null, named: boolean): BridgeError {
  return new BridgeError(
    `There is nothing to compare: ${named ? "one of these has everything the other has" : `no branch or worktree has work that is not in ${into?.name ?? "the main branch"}`}.`,
    "Name two branches, for example `changehop fit feature-a feature-b`, or run this again when a second branch or worktree has changes.",
  );
}

// ------------------------------------------------------------------ which branches

function choose(repo: Repo, { cwd, names, into }: FitInput): { sides: Candidate[]; leftOut: string[]; into: Candidate | null } {
  const worktrees = worktreesOf(repo.top).filter((w) => repo.try(["rev-parse", "--is-inside-work-tree"], w.path) === "true");
  const folders = new Map(worktrees.map((w) => [w.branch, w.path]));
  const commitOnly = (name: string): Candidate | null => {
    const commit = repo.commitOf(name);
    return commit ? { name: /^[0-9a-f]{40,}$/.test(name) ? name.slice(0, 10) : name, commit, uncommitted: 0, folder: null } : null;
  };
  const at = (name: string): Candidate | null => {
    // A branch somebody has checked out is what is in that folder now.
    const folder = folders.get(name) ?? worktrees.find((w) => same(w.path, resolve(cwd, name)))?.path;
    if (folder) {
      const now = repo.worktree(folder);
      const branch = [...folders].find(([, p]) => p === folder)?.[0];
      if (now) return { name: branch && branch !== "(detached)" ? branch : name, ...now, folder };
    }
    return commitOnly(name);
  };
  const must = (name: string): Candidate => {
    const found = at(name) ?? at(`origin/${name}`);
    if (found) return found;
    const known = repo.try(["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "--count=8", "refs/heads"])?.split("\n").filter(Boolean) ?? [];
    throw new BridgeError(`There is no branch, commit or worktree called "${name}" here.`, known.length ? `The newest branches are: ${known.join(", ")}.` : "Run `git branch -a` to see the branches.");
  };
  // Two names are compared with each other; the main branch is then only counted from, not looked at.
  const main = into ? must(into) : mainBranch(repo, new Set(names).size > 1 ? commitOnly : at);

  if (names.length) {
    const asked = names.map(must);
    const unique = asked.filter((s, i) => asked.findIndex((x) => x.name === s.name) === i);
    // With one name, or with --into, the main branch takes part.
    const withMain = main && (into || unique.length === 1) && !unique.some((s) => s.commit === main.commit);
    const sides = withMain ? [main, ...unique] : unique;
    if (sides.length > MAX_SIDES * 2) throw new BridgeError(`That is ${sides.length} branches, and every two are compared.`, `Name at most ${MAX_SIDES * 2}.`);
    return { sides, leftOut: [], into: main };
  }

  const refs = (where: string) => (repo.try(["for-each-ref", "--format=%(refname:short)%09%(symref)", "--sort=-committerdate", where]) ?? "").split("\n").map((l) => l.split("\t")).filter(([name, link]) => name && !link).map(([name]) => name!);
  const checkedOut = [...folders.entries()].flatMap(([branch, path]) => at(branch === "(detached)" || !branch ? path : branch) ?? []);
  const seen = new Set([main?.name, ...checkedOut.map((c) => c.name)]);
  const sides: Candidate[] = main ? [main] : [];
  const leftOut: string[] = [];
  const add = (list: Array<() => Candidate | null>, label: string[]) => {
    list.forEach((get, i) => {
      if (sides.length >= MAX_SIDES) return void leftOut.push(label[i]!);
      const c = get();
      if (c && !sides.some((s) => s.name === c.name || s.commit === c.commit) && adds(repo, main, c)) sides.push(c);
    });
  };
  add(checkedOut.map((c) => () => c), checkedOut.map((c) => c.name));
  const local = refs("refs/heads").filter((n) => !seen.has(n));
  add(local.map((n) => () => at(n)), local);
  if (sides.length <= (main ? 1 : 0)) {
    const remote = refs("refs/remotes").filter((n) => n !== main?.name && !n.endsWith("/HEAD") && n.split("/").slice(1).join("/") !== main?.name);
    add(remote.map((n) => () => at(n)), remote);
  }
  // Those that have nothing new would not have been compared either.
  const waiting = leftOut.filter((n) => !main || !repo.contains(main.commit, n));
  if (sides.length < 2) throw nothing(main, false);
  return { sides, leftOut: waiting, into: main };
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const same = (a: string, b: string) => real(a) === real(b);

/** Would merging it change anything in the main branch? Not when it is merged, or squashed into it. */
function adds(repo: Repo, main: Side | null, side: Side): boolean {
  if (!main) return true;
  if (repo.contains(main.commit, side.commit)) return false;
  const merged = repo.merge(main.commit, side.commit);
  return !merged || merged.conflicts.length > 0 || merged.tree !== repo.try(["rev-parse", `${main.commit}^{tree}`]);
}

function mainBranch(repo: Repo, at: (name: string) => Candidate | null): Candidate | null {
  const head = repo.try(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  for (const name of [head?.replace(/^origin\//, ""), "main", "master", "develop", "trunk"]) {
    if (!name) continue;
    const local = repo.commitOf(`refs/heads/${name}`);
    const remote = repo.commitOf(`refs/remotes/origin/${name}`);
    if (!local && !remote) continue;
    // A local copy that was not pulled for a while is not what the branches go into.
    const behind = local && remote && local !== remote && repo.contains(remote, local);
    return at(local && !behind ? name : `origin/${name}`);
  }
  return null;
}

/** 1: something breaks, or git stops. 2: something to look at, or changed code nobody read. 0: nothing found. */
export function fitExitCode(r: FitReport): 0 | 1 | 2 {
  if (r.conflicts.length || r.findings.some((f) => f.level === "break")) return 1;
  return r.findings.length || r.unread || r.pairs === 0 ? 2 : 0;
}
