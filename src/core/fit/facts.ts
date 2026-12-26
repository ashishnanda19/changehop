/** What is known about the files of a commit, kept for all pairs of branches; and where an imported name really is. */
import { basename, dirname } from "node:path/posix";
import { routesOf, sourceFiles, type FileSource } from "../contract/check.js";
import { PyProject } from "../fastapi.js";
import { scanSource, type FileScan } from "../contract/frontend.js";
import { languageOf } from "../languages.js";
import { isDataPath } from "../location.js";
import { CODE_FILE } from "../routes.js";
import { isSecretFile } from "../secrets.js";
import { parseJs, readJs, type JsFacts, type Parsed } from "./js.js";
import { readPython, type PyFacts } from "./python.js";
import { isDataFile, isSpec, maybeSpec, readSpec, type Spec } from "../openapi.js";
import { isMigration, readMigration, readPrisma, type Migration, type PrismaModel } from "./migrations.js";
import type { Repo, Tree } from "./repo.js";
import { Resolver } from "./resolve.js";
import { readTypes, specTypes, type TsFacts } from "./tsfacts.js";
import { Types } from "./types.js";

export interface Side {
  name: string;
  commit: string;
}

/** A name that is not an everyday word: two words in one, or a long one. */
export const TELLING = /^(?=.{5,})(?:\w*[a-z0-9][A-Z]\w*|\w*[A-Za-z0-9]_[A-Za-z0-9]\w*|\w{12,})$/;
export const WORD = /[A-Za-z_$][\w$]{4,}/g;

/** Facts per file content, kept for all pairs. */
export class Facts {
  private jsFacts = new Map<string, JsFacts>();
  private pyFacts = new Map<string, PyFacts>();
  private scans = new Map<string, FileScan>();
  private resolvers = new Map<string, Resolver>();
  private apis = new Map<string, Api>();
  private allNames = new Map<string, Set<string>>();
  private trees = new Map<string, Parsed>();
  private specs = new Map<string, (Spec & { whole: boolean }) | null>();
  private pythons = new Map<Tree, PyProject>();
  private moves = new Map<string, Migration | null>();
  private prismas = new Map<Tree, { file: string; models: Map<string, PrismaModel> } | null>();
  private near = new Map<Map<string, unknown>, Map<Tree, Map<string, unknown>>>();
  private typesOf = new Map<Tree, Types>();
  private tsFacts = new Map<string, TsFacts | null>();

  constructor(readonly repo: Repo) {}

  /**
   * Drop what was worked out for whole commits; what is known of a file's
   * contents stays, because other commits have the same file. Every merge is
   * a commit of its own: kept, 100 of them filled 4 GB in a large project.
   */
  forget(which: (tree: Tree) => boolean): void {
    for (const tree of this.repo.drop(which)) {
      for (const kept of [this.resolvers, this.apis, this.allNames]) kept.delete(tree.id);
      for (const kept of [this.pythons, this.prismas, this.typesOf, ...this.near.values()]) kept.delete(tree);
    }
  }

  js(tree: Tree, file: string): JsFacts | null {
    return this.of(this.jsFacts, tree, file, (text) => readJs(this.parsed(tree, file, text)));
  }

  /** An OpenAPI file, or a part of one: a YAML or JSON file that points elsewhere. */
  spec(tree: Tree, file: string): (Spec & { whole: boolean }) | null {
    if (!isDataFile(file)) return null;
    return this.of(this.specs, tree, file, (text) => {
      const whole = isSpec(text);
      return whole || /["']?\$ref["']?\s*:/.test(text) ? { ...readSpec(file, text), whole } : null;
    });
  }

  /** The types a file declares; null when it is not TypeScript or does not parse. An OpenAPI file declares its schemas. */
  ts(tree: Tree, file: string): TsFacts | null {
    if (isDataFile(file)) return this.of(this.tsFacts, tree, file, () => ((spec) => spec && !spec.error ? specTypes(spec) : null)(this.spec(tree, file)));
    return /\.[mc]?tsx?$/.test(file) ? this.of(this.tsFacts, tree, file, (text) => ((ast) => ast && readTypes(ast.program))(this.parsed(tree, file, text).ast)) : null;
  }

  migration(tree: Tree, file: string): Migration | null {
    return isMigration(file) ? this.of(this.moves, tree, file, (text) => readMigration(this, tree, file, text)) : null;
  }

  /** The models of schema.prisma, also when they are spread over a folder. */
  prisma(tree: Tree): { file: string; models: Map<string, PrismaModel> } | null {
    if (!this.prismas.has(tree)) {
      const files = [...tree.files.keys()].filter((f) => f.endsWith(".prisma") && readable(f));
      tree.load(files);
      // Two schemas of two apps: which one a client means is not known.
      const alone = files.length > 0 && files.filter((f) => /^\s*generator\s/m.test(tree.text(f) ?? "")).length <= 1 && files.every((f) => tree.text(f) !== null);
      this.prismas.set(tree, alone ? { file: files.length === 1 ? files[0]! : dirname(files[0]!), models: new Map(files.flatMap((f) => [...readPrisma(tree.text(f)!)])) } : null);
    }
    return this.prismas.get(tree)!;
  }

  python(tree: Tree): PyProject {
    if (!this.pythons.has(tree)) this.pythons.set(tree, new PyProject({ names: [...tree.files.keys()].filter((f) => f.endsWith(".py") && readable(f)), read: (f) => tree.text(f) }));
    return this.pythons.get(tree)!;
  }

  types(tree: Tree): Types {
    if (!this.typesOf.has(tree)) this.typesOf.set(tree, new Types(this, tree));
    return this.typesOf.get(tree)!;
  }

  /** The syntax tree. They are large, so only the last ones are kept. */
  parsed(tree: Tree, file: string, text: string): Parsed {
    const key = `${tree.blob(file)} ${file}`;
    const known = this.trees.get(key);
    if (known) return known;
    if (this.trees.size >= 200) this.trees.delete(this.trees.keys().next().value!);
    const now = parseJs(file, text);
    this.trees.set(key, now);
    return now;
  }

  py(tree: Tree, file: string): PyFacts | null {
    return this.of(this.pyFacts, tree, file, readPython);
  }

  scan(tree: Tree, file: string): FileScan | null {
    return this.of(this.scans, tree, file, (text) => scanSource(file, text));
  }

  private of<T>(kept: Map<string, T>, tree: Tree, file: string, read: (text: string) => T): T | null {
    // Asked for very often: first by the name in this commit, then by the contents, which several commits share.
    let near = this.near.get(kept)?.get(tree) as Map<string, T | null> | undefined;
    if (!near) {
      near = new Map();
      if (!this.near.has(kept)) this.near.set(kept, new Map());
      this.near.get(kept)!.set(tree, near);
    }
    let fact = near.get(file);
    if (fact === undefined) near.set(file, (fact = this.byContents(kept, tree, file, read)));
    return fact;
  }

  private byContents<T>(kept: Map<string, T>, tree: Tree, file: string, read: (text: string) => T): T | null {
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

export interface Api {
  backend: string[];
  frontend: Set<string>;
  specs: string[];
  routes: ReturnType<typeof routesOf>["routes"];
  unread: ReturnType<typeof routesOf>["unread"];
}

const IGNORED = /(^|\/)(node_modules|vendor|third_party|dist|build|out|\.next|coverage|__generated__|generated)\//;
export const readable = (f: string) => !isSecretFile(f) && !isDataPath(f) && !IGNORED.test(f);

function readApi(tree: Tree): Api {
  const code = [...tree.files.keys()].filter((f) => (CODE_FILE.test(f) || maybeSpec(f) || f.endsWith(".py")) && readable(f));
  tree.load(code);
  const source: FileSource = { list: () => code, size: (f) => tree.files.get(f)?.size ?? null, read: (f) => tree.text(f) ?? "" };
  const sorted = sourceFiles("", {}, source);
  const read = (file: string) => ({ file, text: tree.text(file) ?? "" });
  const { routes, unread } = routesOf(sorted.backend.map(read), sorted.specs.map(read));
  return { specs: sorted.specs, backend: sorted.backend, frontend: new Set(sorted.frontend), routes, unread };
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

/** Has this module the name? What could not be read on the way, and might have it, goes into `unknown`. */
export function gives(facts: Facts, tree: Tree, file: string, name: string, unknown: Set<string>, seen = new Set<string>()): boolean {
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
export function home(facts: Facts, tree: Tree, file: string, name: string, depth = 0): { file: string; name: string; line: number } | null {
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

export const goneFile = (file: string | null) => (user: Tree, other: Tree): string => {
  if (!file) return "moved or removed it";
  const to = movedTo(file, user, other);
  return to ? `moved ${file} to ${to}` : `removed ${file}`;
};

/** Read what these files import, and what that passes on, with a few git processes and not one per file. */
export function loadImported(tree: Tree, files: string[], imports: (file: string, first: boolean) => Array<string | null>): void {
  const seen = new Set(files);
  for (let wave = files, first = true; wave.length; first = false) {
    const next = [...new Set(wave.flatMap((f) => imports(f, first)))].filter((f): f is string => f !== null && !seen.has(f));
    for (const f of next) seen.add(f);
    tree.load(next);
    wave = next;
  }
}
