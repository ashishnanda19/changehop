/**
 * What is wrong in the merged code of two branches and right in both of
 * them. Every check gives each thing it finds a key; what has the same key
 * in one of the branches was there before they met, and is dropped. So a
 * file changehop reads badly does no harm: it reads it the same way three
 * times.
 */
import { basename, dirname, join } from "node:path/posix";
import { checkContract, routesOf, sourceFiles, type FileSource, type Finding as ContractFinding } from "../contract/check.js";
import { scanSource, type FileScan } from "../contract/frontend.js";
import { isTestFile, languageOf } from "../languages.js";
import { isDataPath } from "../location.js";
import { routesInFile } from "../backend.js";
import { CODE_FILE, normalizePath, routeKey } from "../routes.js";
import { isSecretFile } from "../secrets.js";
import { andList } from "../words.js";
import { readJs, type JsFacts, type Signature } from "./js.js";
import { readPython, type PyFacts } from "./python.js";
import { MAX_BYTES, type Conflict, type Lines, type Repo, type Tree } from "./repo.js";
import { packageName, Resolver } from "./resolve.js";

export interface Side {
  name: string;
  commit: string;
}

/** Facts per file content, kept for all pairs. */
export class Facts {
  private jsFacts = new Map<string, JsFacts>();
  private pyFacts = new Map<string, PyFacts>();
  private scans = new Map<string, FileScan>();
  private resolvers = new Map<string, Resolver>();
  private apis = new Map<string, Api>();
  private allNames = new Map<string, Set<string>>();

  constructor(readonly repo: Repo) {}

  js(tree: Tree, file: string): JsFacts | null {
    return this.of(this.jsFacts, tree, file, (text) => readJs(file, text));
  }

  py(tree: Tree, file: string): PyFacts | null {
    return this.of(this.pyFacts, tree, file, readPython);
  }

  scan(tree: Tree, file: string): FileScan | null {
    return this.of(this.scans, tree, file, (text) => scanSource(file, text));
  }

  private of<T>(kept: Map<string, T>, tree: Tree, file: string, read: (text: string) => T): T | null {
    const key = `${tree.blob(file)} ${file}`;
    if (!kept.has(key)) {
      const text = tree.text(file);
      if (text === null) return null;
      kept.set(key, read(text));
    }
    return kept.get(key)!;
  }

  /** Every telling name in the code of a branch. Asking `git grep` for 200 names took 18 seconds in a project of 8,000 files; this takes one. */
  names(tree: Tree): Set<string> {
    const known = this.allNames.get(tree.id);
    if (known) return known;
    const files = [...tree.files.keys()].filter((f) => languageOf(f) && readable(f));
    tree.load(files);
    const out = new Set<string>();
    for (const f of files) for (const m of (tree.text(f) ?? "").matchAll(WORD)) if (!out.has(m[0]) && TELLING.test(m[0])) out.add(m[0]);
    this.allNames.set(tree.id, out);
    return out;
  }

  resolver(tree: Tree): Resolver {
    if (!this.resolvers.has(tree.id)) this.resolvers.set(tree.id, new Resolver(tree));
    return this.resolvers.get(tree.id)!;
  }

  api(tree: Tree): Api {
    if (!this.apis.has(tree.id)) this.apis.set(tree.id, readApi(tree));
    return this.apis.get(tree.id)!;
  }
}

interface Api {
  backend: string[];
  frontend: Set<string>;
  routes: ReturnType<typeof routesOf>["routes"];
  unread: ReturnType<typeof routesOf>["unread"];
}

const IGNORED = /(^|\/)(node_modules|vendor|third_party|dist|build|out|\.next|coverage|__generated__|generated)\//;
const readable = (f: string) => !isSecretFile(f) && !isDataPath(f) && !IGNORED.test(f);

function readApi(tree: Tree): Api {
  const code = [...tree.files.keys()].filter((f) => CODE_FILE.test(f) && readable(f));
  tree.load(code);
  const source: FileSource = { list: () => code, size: (f) => tree.files.get(f)?.size ?? null, read: (f) => tree.text(f) ?? "" };
  const sorted = sourceFiles("", {}, source);
  const { routes, unread } = routesOf(sorted.backend.map((file) => ({ file, text: tree.text(file) ?? "" })));
  return { backend: sorted.backend, frontend: new Set(sorted.frontend), routes, unread };
}

export type Level = "break" | "look";

export interface Found {
  level: Level;
  kind: string;
  file: string;
  line: number;
  /** The same thing in another tree has the same key. */
  key: string;
  /** What is gone: one cause that shows in many files is said once. */
  thing?: string;
  /** The sentence after "file:line", without the branches' names. */
  message: string;
  /** A last question to the branch whose line it is: false when it is not sure after all. */
  holds?: (user: Tree) => boolean;
  /** What the other branch did, as a sentence that begins with its name. Given the user's side and the other's. */
  cause?: (user: Tree, other: Tree) => string;
}

export interface PairResult {
  found: Array<Found & { by: 0 | 1; code: string; why: string }>;
  conflicts: Conflict[];
  /** Changed code that was not read, and why. */
  notRead: { conflicts: string[]; languages: Map<string, string[]>; files: Map<string, string>; computed: Set<string> };
}

type Look = (tree: Tree, files: string[]) => Found[];

export function comparePair(facts: Facts, a: Side, b: Side): PairResult | null {
  const { repo } = facts;
  const base = repo.base(a.commit, b.commit);
  const merge = base ? repo.merge(a.commit, b.commit) : null;
  if (!base || !merge) return null;
  const trees = [repo.tree(a.commit), repo.tree(b.commit)] as const;
  // A file with conflict marks in it is not what anybody will have: what it gives and declares is not known.
  const merged = repo.tree(merge.tree, new Set(merge.conflicts.map((c) => c.file)));
  const before = repo.tree(base);
  const diffs = [repo.diff(base, a.commit), repo.diff(base, b.commit)] as const;
  const changed = [new Set(diffs[0].keys()), new Set(diffs[1].keys())] as const;
  const conflicted = new Set(merge.conflicts.map((c) => c.file));
  // A new fault stands in a file that one of them changed.
  const files = [...new Set([...changed[0], ...changed[1]])].filter((f) => merged.has(f) && !conflicted.has(f) && readable(f)).sort();
  const js = files.filter((f) => CODE_FILE.test(f));
  const py = files.filter((f) => f.endsWith(".py"));
  for (const t of [merged, ...trees]) t.load([...js, ...py]);

  const found: Found[] = [];
  const run = (look: Look, at: string[]) => {
    if (!at.length) return;
    const now = look(merged, at);
    if (!now.length) return;
    const old = new Set(trees.flatMap((t) => look(t, at.filter((f) => t.has(f)))).map((f) => f.key));
    found.push(...now.filter((f) => !old.has(f.key)));
  };
  const both = (f: string) => merged.blob(f) !== trees[0].blob(f) && merged.blob(f) !== trees[1].blob(f);
  run((t, at) => jsImports(facts, t, at), js);
  run((t, at) => jsCalls(facts, t, at), js);
  run((t, at) => jsNames(facts, t, at), js.filter(both));
  run((t, at) => pyImports(facts, t, at), py);
  run((t, at) => packages(facts, t, at), js);
  found.push(...pyNames(facts, merged, trees, py.filter(both)));
  found.push(...sameNumber(before, trees, merged));
  found.push(...contract(facts, before, merged, trees, changed, js));
  found.push(...goneNames(facts, merged, trees, diffs, files, found));

  const results = [];
  const said = new Set<string>();
  for (const f of found) {
    if (said.has(`${f.file} ${f.line} ${f.key}`)) continue;
    said.add(`${f.file} ${f.line} ${f.key}`);
    const line = merged.text(f.file)?.split("\n")[f.line - 1] ?? "";
    const by = author(line, f.file, trees, changed);
    if (f.holds && !f.holds(trees[by])) continue;
    results.push({ ...f, by, code: line.trim(), why: f.cause?.(trees[by], trees[by === 0 ? 1 : 0]) ?? "" });
  }
  return { found: results, conflicts: merge.conflicts, notRead: unread(facts, merged, files, conflicted) };
}

/** Who wrote this line: the branch that has it when the other one does not. */
function author(line: string, file: string, trees: readonly [Tree, Tree], changed: readonly [Set<string>, Set<string>]): 0 | 1 {
  const has = trees.map((t) => t.text(file)?.split("\n").includes(line) ?? false);
  if (has[0] !== has[1]) return has[0] ? 0 : 1;
  return changed[1].has(file) ? 1 : 0;
}

function unread(facts: Facts, tree: Tree, files: string[], conflicted: Set<string>): PairResult["notRead"] {
  const languages = new Map<string, string[]>();
  const other = new Map<string, string>();
  const computed = new Set<string>();
  for (const f of files) {
    const language = languageOf(f);
    if (!language) continue;
    if (!CODE_FILE.test(f) && !f.endsWith(".py")) languages.set(language, [...(languages.get(language) ?? []), f]);
    else if ((tree.files.get(f)?.size ?? 0) > MAX_BYTES) other.set(f, "larger than 512 KB");
    else if (tree.files.has(f) && !conflicted.has(f) && tree.text(f) === null) other.set(f, "git takes it for a binary file");
    else if (CODE_FILE.test(f)) {
      const js = facts.js(tree, f);
      if (js?.error) other.set(f, `it does not parse: ${js.error.text}`);
      else if (js?.computed) computed.add(f);
    }
  }
  return { conflicts: [...conflicted].filter((f) => languageOf(f)), languages, files: other, computed };
}

// ------------------------------------------------------------------ JavaScript and TypeScript

/** Has this module the name? What could not be read on the way, and might have it, goes into `unknown`. */
function gives(facts: Facts, tree: Tree, file: string, name: string, unknown: Set<string>, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const f = CODE_FILE.test(file) ? facts.js(tree, file) : null;
  if (!f || f.error) {
    unknown.add(file);
    return false;
  }
  if (f.exports.has(name)) return true;
  // A file without any export is not a module, or gives its names another way.
  if (f.open || (!f.exports.size && !f.stars.length)) unknown.add(file);
  if (name === "default") return false;
  for (const s of f.stars) {
    const at = facts.resolver(tree).js(file, s).file;
    if (!at) unknown.add(`${file} ${s}`);
    else if (gives(facts, tree, at, name, unknown, seen)) return true;
  }
  return false;
}

/** The file that really defines an exported name, through `export * from` and `export { x } from`. */
function home(facts: Facts, tree: Tree, file: string, name: string, depth = 0): { file: string; name: string; line: number } | null {
  const f = facts.js(tree, file);
  if (!f || depth > 8) return null;
  const line = f.exports.get(name);
  if (line !== undefined) {
    if (f.inside.has(name)) return { file, name: f.inside.get(name)!, line };
    for (const i of f.imports) {
      const at = i.names.some((n) => n.local === "" && n.name === name) ? facts.resolver(tree).js(file, i.source).file : null;
      const there = at ? home(facts, tree, at, name, depth + 1) : null;
      if (there) return there;
    }
    return { file, name, line };
  }
  for (const s of f.stars) {
    const at = facts.resolver(tree).js(file, s).file;
    const there = at ? home(facts, tree, at, name, depth + 1) : null;
    if (there) return there;
  }
  return null;
}

/** Where a file went: the one new file with the same name. */
function movedTo(file: string, user: Tree, other: Tree): string | null {
  const now = [...other.files.keys()].filter((f) => basename(f) === basename(file) && !user.has(f));
  return now.length === 1 ? now[0]! : null;
}

const goneFile = (file: string | null) => (user: Tree, other: Tree): string => {
  if (!file) return "moved or removed it";
  const to = movedTo(file, user, other);
  return to ? `moved ${file} to ${to}` : `removed ${file}`;
};

/** Read what these files import, and what that passes on, with a few git processes and not one per file. */
function loadImported(tree: Tree, files: string[], imports: (file: string, first: boolean) => Array<string | null>): void {
  const seen = new Set(files);
  for (let wave = files, first = true; wave.length; first = false) {
    const next = [...new Set(wave.flatMap((f) => imports(f, first)))].filter((f): f is string => f !== null && !seen.has(f));
    for (const f of next) seen.add(f);
    tree.load(next);
    wave = next;
  }
}

function jsImports(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  loadImported(tree, files, (file, first) => {
    const f = CODE_FILE.test(file) ? facts.js(tree, file) : null;
    if (!f) return [];
    const passed = first ? f.imports.map((i) => i.source) : [...f.stars, ...f.imports.filter((i) => i.names.some((n) => n.local === "")).map((i) => i.source)];
    return passed.map((source) => facts.resolver(tree).js(file, source).file);
  });
  for (const file of files) {
    const f = facts.js(tree, file);
    if (!f) continue;
    const at = facts.resolver(tree);
    for (const i of f.imports) {
      const r = at.js(file, i.source);
      if (!r.file) {
        if (r.local) out.push({ level: "break", kind: "missing-file", file, line: i.line, key: `file ${file} ${i.source}`, thing: i.source.startsWith(".") ? join(dirname(file), i.source).replace(/\.[cm]?[jt]sx?$/, "") : i.source, message: `imports "${i.source}", and that file is not there.`, cause: (user, other) => goneFile(facts.resolver(user).js(file, i.source).file)(user, other) });
        continue;
      }
      const target = r.file;
      const missing = (name: string, line: number) => {
        const unknown = new Set<string>();
        if (gives(facts, tree, target, name, unknown)) return;
        out.push({
          // With something unknown on the way: only if the branch that uses it could see the name, past the same unknowns.
          holds: (user) => {
            if (!unknown.size) return true;
            const was = facts.resolver(user).js(file, i.source).file;
            const there = new Set<string>();
            return was !== null && home(facts, user, was, name) !== null && !gives(facts, user, was, "", there) && [...unknown].every((u) => there.has(u));
          },
          level: "break", kind: "missing-export", file, line, key: `export ${file} ${i.source} ${name}`, thing: `${target} ${name}`,
          message: `${i.whole ? "uses" : "imports"} ${name === "default" ? "the default export" : `"${name}"`} from ${target}, which does not export it.`,
          cause: (user, other) => {
            const was = facts.resolver(user).js(file, i.source).file;
            const from = was ? home(facts, user, was, name) : null;
            if (!from) return "";
            const now = facts.js(other, from.file)?.exports;
            if (!now) return goneFile(from.file)(user, other);
            const added = [...now.keys()].filter((n) => !facts.js(user, from.file)!.exports.has(n));
            return `took it out of ${from.file} (it was at line ${from.line})${added.length && added.length <= 3 ? `, which now exports ${andList(added)}` : ""}`;
          },
        });
      };
      for (const n of i.names) missing(n.name, n.line);
      if (i.whole) for (const m of f.members) if (m.of === i.whole && !(i.cjs && m.name === "default")) missing(m.name, m.line);
    }
  }
  return out;
}

function jsCalls(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  for (const file of files) {
    const f = facts.js(tree, file);
    if (!f || !f.calls.length) continue;
    const typed = /\.(m|c)?tsx?$/.test(file);
    const taken = (name: string, of: string | null): { sig: Signature; file: string } | null => {
      for (const i of f.imports) {
        const n = of === null ? i.names.find((x) => x.local === name)?.name : i.whole === of ? name : undefined;
        if (!n) continue;
        const target = facts.resolver(tree).js(file, i.source).file;
        const from = target && CODE_FILE.test(target) ? home(facts, tree, target, n) : null;
        const sig = from ? facts.js(tree, from.file)?.signatures.get(from.name) : undefined;
        return sig ? { sig, file: from!.file } : null;
      }
      const own = of === null ? f.signatures.get(name) : undefined;
      return own ? { sig: own, file } : null;
    };
    for (const c of f.calls) {
      const t = taken(c.name, c.of);
      if (!t) continue;
      const few = c.args < t.sig.min;
      if (!few && !(typed && c.args > t.sig.max)) continue;
      const takes = t.sig.min === t.sig.max ? `${t.sig.min}` : t.sig.max === Infinity ? `at least ${t.sig.min}` : `${t.sig.min} to ${t.sig.max}`;
      out.push({
        level: typed ? "break" : "look", kind: "arguments", file, line: c.line, key: `call ${file} ${c.of ?? ""}.${c.name} ${c.args}`,
        message: `calls ${c.name} with ${c.args === 1 ? "1 argument" : `${c.args} arguments`}, but it takes ${takes} (${t.file}:${t.sig.line}).`,
        cause: () => `changed what ${c.name} takes`,
      });
    }
  }
  return out;
}

const GLOBAL = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  ..."window document self parent top location history event name status close open alert confirm prompt print screen origin require module exports arguments undefined jest vi describe it test expect beforeEach afterEach beforeAll afterAll React JSX NodeJS HTMLElement HTMLInputElement Element Node Event KeyboardEvent MouseEvent File FileReader Image XMLHttpRequest localStorage sessionStorage IntersectionObserver ResizeObserver MutationObserver requestAnimationFrame cancelAnimationFrame getComputedStyle matchMedia Record Partial Pick Omit Readonly Required Exclude Extract ReturnType Parameters Awaited NonNullable InstanceType Array ReadonlyArray Promise PromiseLike Iterable Iterator AsyncIterable Generator const".split(" "),
]);

function jsNames(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  for (const file of files) {
    const f = facts.js(tree, file);
    if (!f) continue;
    if (f.error) {
      out.push({ level: "break", kind: "does-not-parse", file, line: f.error.line, key: `parse ${file}`, message: `does not parse any more: ${f.error.text}.`, cause: () => "changed the same file" });
      continue;
    }
    for (const t of f.twice) out.push({ level: "break", kind: "declared-twice", file, line: t.line, key: `twice ${file} ${t.name}`, message: `declares "${t.name}" a second time in the same file.`, cause: (_, other) => `declares it too${facts.js(other, file)?.declared.has(t.name) ? ` (${file}:${facts.js(other, file)!.declared.get(t.name)})` : ""}` });
    for (const [name, line] of f.used) {
      if (f.declared.has(name) || GLOBAL.has(name)) continue;
      out.push({ level: "break", kind: "undefined-name", file, line, key: `name ${file} ${name}`, message: `uses "${name}", which nothing in the file declares or imports any more.`, cause: (user) => `removed it from this file${facts.js(user, file)?.declared.has(name) ? ` (it was at line ${facts.js(user, file)!.declared.get(name)})` : ""}` });
    }
  }
  return out;
}

const BUILT_IN = /^(node:|bun:|cloudflare:|virtual:|https?:|data:|#|~|@\/|\/|\$)/;

function packages(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  for (const file of files) {
    for (const i of facts.js(tree, file)?.imports ?? []) {
      if (i.source.startsWith(".") || BUILT_IN.test(i.source) || facts.resolver(tree).js(file, i.source).file) continue;
      if (facts.resolver(tree).listed(file, i.source) !== false) continue;
      const name = packageName(i.source);
      out.push({ level: "look", kind: "package-removed", file, line: i.line, key: `package ${file} ${name}`, thing: name, message: `imports the package "${name}", which no package.json above it lists any more.`, cause: () => `took ${name} out of package.json` });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Python

function pyImports(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  loadImported(tree, files, (file, first) => (first ? (facts.py(tree, file)?.imports ?? []).map((i) => facts.resolver(tree).python(file, i.module).file) : []));
  for (const file of files) {
    for (const i of facts.py(tree, file)?.imports ?? []) {
      const r = facts.resolver(tree).python(file, i.module);
      if (!r.file) {
        // Not a file here: a package from outside, or gone. Only the branches can tell, by having it.
        out.push({ level: "break", kind: "missing-file", file, line: i.line, key: `file ${file} ${i.module}`, thing: i.module.startsWith(".") ? `${dirname(file)} ${i.module}` : i.module, message: `imports ${i.module}, and that module is not there.`, cause: (user, other) => goneFile(facts.resolver(user).python(file, i.module).file)(user, other) });
        continue;
      }
      const f = facts.py(tree, r.file);
      if (!f || f.open) continue;
      const target = r.file;
      for (const n of i.names) {
        if (f.top.has(n.name)) continue;
        if (r.folder !== null && facts.resolver(tree).python(file, `${i.module}${i.module.endsWith(".") ? "" : "."}${n.name}`).file) continue;
        out.push({
          level: "break", kind: "missing-export", file, line: n.line, key: `export ${file} ${i.module} ${n.name}`, thing: `${target} ${n.name}`, message: `imports "${n.name}" from ${target}, which does not have it.`,
          cause: (user, other) => {
            const line = facts.py(user, target)?.top.get(n.name);
            if (line === undefined) return goneFile(facts.resolver(user).python(file, `${i.module}.${n.name}`).file)(user, other);
            const added = [...(facts.py(other, target)?.top.keys() ?? [])].filter((x) => !facts.py(user, target)!.top.has(x));
            return `took it out of ${target} (it was at line ${line})${added.length && added.length <= 3 ? `, which now has ${andList(added)}` : ""}`;
          },
        });
      }
    }
  }
  return out;
}

/** A name a file used to declare, that is used in it now and declared no more. */
function pyNames(facts: Facts, merged: Tree, trees: readonly [Tree, Tree], files: string[]): Found[] {
  const out: Found[] = [];
  for (const file of files) {
    const now = facts.py(merged, file);
    if (!now || now.imports.length === 0 && now.open) continue;
    const sides = trees.map((t) => facts.py(t, file));
    for (const [user, other] of [[sides[0], sides[1]], [sides[1], sides[0]]] as const) {
      if (!user || !other) continue;
      for (const [name, line] of user.declared) {
        const used = now.used.get(name);
        if (used === undefined || now.declared.has(name) || other.declared.has(name) || other.used.has(name)) continue;
        out.push({ level: "break", kind: "undefined-name", file, line: used, key: `name ${file} ${name}`, message: `uses "${name}", which nothing in the file defines or imports any more.`, cause: () => `removed it from this file (it was at line ${line})` });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ frontend and backend

function contract(facts: Facts, before: Tree, merged: Tree, trees: readonly [Tree, Tree], changed: readonly [Set<string>, Set<string>], js: string[]): Found[] {
  if (!js.length || !changed.every((c) => js.some((f) => c.has(f)))) return [];
  const api = facts.api(merged);
  if (!api.routes.length) return [];
  const backend = new Set(api.backend);
  const touches = (i: 0 | 1, set: { has(f: string): boolean }) => js.some((f) => changed[i].has(f) && set.has(f));
  const out: Found[] = [];
  if ((touches(0, backend) && touches(1, api.frontend)) || (touches(1, backend) && touches(0, api.frontend))) {
    const check = (tree: Tree): Array<ContractFinding & { key: string }> => {
      const a = facts.api(tree);
      const files = js.filter((f) => a.frontend.has(f) && tree.has(f) && !isTestFile(f));
      const scans = files.flatMap((file) => {
        const scan = facts.scan(tree, file);
        return scan ? [{ file, scan, lines: tree.text(file)!.split("\n") }] : [];
      });
      return checkContract({ scans, routes: a.routes, unread: a.unread, shapes: [], frontendFiles: files, backendFiles: a.backend, skipped: [] }).problems.map((p) => ({ ...p, key: `api ${p.kind} ${p.file} ${p.endpoint} ${p.field ?? ""}` }));
    };
    const old = new Set(trees.flatMap(check).map((p) => p.key));
    for (const p of check(merged)) if (!old.has(p.key)) out.push({ level: "break", kind: p.kind, file: p.file, line: p.line, key: p.key, message: p.message, cause: () => "changed that route" });
  }
  if (touches(0, backend) && touches(1, backend)) {
    const byKey = (t: Tree) => new Map(facts.api(t).routes.map((r) => [routeKey(r.method, r.path), r]));
    const [old, x, y] = [byKey(before), byKey(trees[0]), byKey(trees[1])];
    for (const [key, second] of y) {
      const first = x.get(key);
      if (!first || old.has(key) || !merged.has(first.file) || !merged.has(second.file)) continue;
      const inFile = (file: string) => (routesInFile(file, merged.text(file) ?? "") ?? []).filter((r) => r.method === second.method && normalizePath(second.path).endsWith(normalizePath(r.path)));
      const at = inFile(second.file).at(-1);
      // Both may have the same commit: then it is there once.
      if (!at || (first.file === second.file && inFile(first.file).length < 2)) continue;
      const other = inFile(first.file)[0]?.line ?? first.line;
      out.push({ level: "look", kind: "same-route", file: second.file, line: at.line, key: `route ${key}`, message: `defines ${second.method} ${second.path}, and so does ${first.file}:${other}. Only one of them answers.`, cause: () => "added the same route" });
    }
  }
  return out;
}

// ------------------------------------------------------------------ any language

const MIGRATION = /(^|\/)(migrations?|migrate|versions|alembic|schema)\/([^/]+\/)*[^/]+$/i;

/** Two new migrations with one number: git sees two files that have nothing to do with each other. */
function sameNumber(before: Tree, trees: readonly [Tree, Tree], merged: Tree): Found[] {
  const added = trees.map((t, i) => [...t.files.keys()].filter((f) => MIGRATION.test(f) && !before.has(f) && !trees[i === 0 ? 1 : 0].has(f) && merged.has(f)));
  const number = (f: string) => basename(f).match(/^V?(\d+)(?=[_.-])/i)?.[1];
  const out: Found[] = [];
  for (const f of added[1]!) {
    const n = number(f);
    const twin = n && added[0]!.find((x) => dirname(x) === dirname(f) && number(x) === n);
    if (twin) out.push({ level: "look", kind: "same-number", file: f, line: 1, key: `number ${dirname(f)} ${n}`, message: `is a new migration with the number ${n}, and so is ${basename(twin)}. Their order is not clear, and some tools refuse it.`, cause: () => `added ${twin}` });
  }
  return out;
}

const DEFINES = /\b(?:function|class|interface|type|enum|struct|trait|const|let|var|val|def|fn|func|fun|record|module|protocol|sub|macro_rules!)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/g;
/** Java, C#, C++: a type, a name, a bracket: `public int total(`. */
const METHOD = /^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|suspend|inline|export)\s+)+[\w<>[\],.?\s*&]+?\s+(\w+)\s*\(/g;
const KEY = /(?:^|[{,(\s])["']?([A-Za-z_]\w*)["']?\s*\??:(?!:)/g;
const ENVIRONMENT = /\b(?:process\.env\.|import\.meta\.env\.|(?:os\.)?(?:environ(?:\.get)?|getenv|Getenv|LookupEnv)\s*[([]\s*["']|ENV\[\s*["']|env::var\(\s*")([A-Z][A-Z0-9_]+)/g;
/** A name that is not an everyday word: two words in one, or a long one. */
const TELLING = /^(?=.{5,})(?:\w*[a-z0-9][A-Z]\w*|\w*[A-Za-z0-9]_[A-Za-z0-9]\w*|\w{12,})$/;
const WORD = /[A-Za-z_$][\w$]{4,}/g;
const COMMENT = /^\s*(\/\/|#(?!\[|include|define)|\*|\/\*|--\s|<!--|;)/;

const names = (text: string, res: RegExp[]) => res.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));

/** A name that one branch removed everywhere, and that the other newly uses. */
function goneNames(facts: Facts, merged: Tree, trees: readonly [Tree, Tree], diffs: readonly [Map<string, Lines>, Map<string, Lines>], files: string[], already: Found[]): Found[] {
  const out: Found[] = [];
  const code = new Set(files.filter((f) => languageOf(f)));
  for (const [i, j] of [[0, 1], [1, 0]] as const) {
    const was = new Map<string, { file: string; line: number }>();
    for (const [file, d] of diffs[i]) {
      if (!languageOf(file) || !readable(file)) continue;
      for (const r of d.removed) {
        if (r.text.length > 500 || COMMENT.test(r.text)) continue;
        for (const n of names(r.text, [DEFINES, METHOD, KEY, ENVIRONMENT])) if (TELLING.test(n) && !was.has(n)) was.set(n, { file, line: r.line });
      }
    }
    if (!was.size) continue;
    const uses = new Map<string, Array<{ file: string; line: number }>>();
    const own = new Set<string>();
    for (const [file, d] of diffs[j]) {
      if (!languageOf(file) || !readable(file)) continue;
      for (const l of d.added) {
        if (l.text.length > 500 || COMMENT.test(l.text)) continue;
        // What this branch defines itself, or has as a local name, is there.
        for (const n of names(l.text, [DEFINES, METHOD])) own.add(n);
        for (const m of l.text.replace(/\s(\/\/|#)\s.*$/, "").matchAll(/[A-Za-z_$][\w$]*/g)) if (was.has(m[0])) uses.set(m[0], [...(uses.get(m[0]) ?? []), { file, line: l.line }]);
      }
    }
    const asked = [...uses.keys()].filter((n) => !own.has(n));
    if (!asked.length) continue;
    const there = facts.names(trees[i]);
    for (const name of asked.filter((n) => !there.has(n))) {
      const at = was.get(name)!;
      if (merged.has(at.file) && merged.text(at.file) === null) continue; // a conflict there: it may come back
      for (const file of new Set(uses.get(name)!.map((u) => u.file))) {
        if (!code.has(file)) continue;
        const lines = merged.text(file)?.split("\n") ?? [];
        const word = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
        const line = lines.findIndex((l) => word.test(l) && !COMMENT.test(l)) + 1;
        if (!line || already.some((f) => f.file === file && f.key.split(" ").includes(name)) || isLocal(lines, name)) continue;
        if (already.some((f) => f.file === file && f.line === line)) continue;
        out.push({ level: "look", kind: "name-gone", file, line, key: `gone ${file} ${name}`, thing: name, message: `uses "${name}", and nothing in the merged code defines it any more.`, cause: () => `removed it everywhere (it was at ${at.file}:${at.line})` });
      }
    }
  }
  return out;
}

/** Is it a name of the file's own: assigned, a parameter, a loop variable? */
function isLocal(lines: string[], name: string): boolean {
  const n = name.replace(/\$/g, "\\$");
  const res = [
    new RegExp(`(?<![\\w$.])${n}\\s*(?::=|=(?![=>]))`), // x = 1, x := 1
    new RegExp(`\\b(?:for|as|in|catch|except)\\s*\\(?\\s*(?:const|let|var)?\\s*${n}\\b`),
    new RegExp(`(?:function\\b[^(]*|def\\s+\\w+\\s*|fn\\s+\\w+\\s*|func\\s+[^(]*|^\\s*(?:async\\s+)?\\w+\\s*|=\\s*(?:async\\s*)?)\\((?:[^)]*[,\\s({\\[])?${n}\\s*[,:)=\\s}\\]][^)]*\\)?.*(?:\\{|=>|:\\s*$|->)`), // parameters
    new RegExp(`(?<![\\w$.])${n}\\s*=>`),
    new RegExp(`\\b(?:const|let|var)\\s*[{\\[][^=]*(?<![\\w$])${n}(?![\\w$])[^=]*=`),
  ];
  return lines.some((l) => res.some((re) => re.test(l)));
}
