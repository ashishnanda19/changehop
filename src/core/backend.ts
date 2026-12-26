/**
 * Read a backend's API from its code: every route changehop can find, with
 * the full path (mount prefixes included) and, where it can be followed,
 * the request fields and response shape the code really uses.
 *
 * Static and deliberately modest. It follows values through variables,
 * functions, object methods, imports between the given files and common
 * array and string methods. It stops at anything else (a database
 * library, an unknown function, a spread of something unknown) and says
 * why, instead of guessing. Whatever it cannot read is listed in
 * `unread`.
 */
import { parse } from "@babel/parser";
import { dirname, join, normalize } from "node:path";
import type { Method } from "./changes.js";
import { readFastApi } from "./fastapi.js";

// Kept here rather than imported, because changes.ts loads this module through routes.ts.
const METHODS: readonly Method[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = { type: string; start?: number | null; end?: number | null; loc?: { start: { line: number }; end: { line: number } } | null; [key: string]: any };

export interface SourceFile {
  file: string;
  text: string;
}

export type EndpointMethod = Method | "ANY";

export interface Endpoint {
  method: EndpointMethod;
  path: string;
  /** Where the route is defined. */
  file: string;
  line: number;
  endLine: number;
  /** The success response as a TypeScript-style shape, "none" for no body, or null when it could not be read. */
  response: string | null;
  /** Why the response could not be read. */
  why: string | null;
  /** The body fields the handler reads, as a shape ("none" for no body), or null when it could not be told. */
  request: string | null;
  /** Every file changehop read to work out the shapes, sorted. */
  deps: string[];
  /** The request is checked before the code runs (FastAPI): one without a required field is refused. */
  typed?: boolean;
}

export interface Unread {
  file: string;
  line?: number;
  reason: string;
}

export interface BackendApi {
  endpoints: Endpoint[];
  unread: Unread[];
}

const SKIP_KEYS = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "range", "typeAnnotation", "returnType", "typeParameters"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);
const TRANSPARENT = new Set(["AwaitExpression", "ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TypeCastExpression", "TSTypeAssertion"]);
const ROUTE_METHODS = new Set([...METHODS.map((m) => m.toLowerCase()), "all"]);
/** Objects whose `.get("/x")` is an HTTP client call, not a route. */
const CLIENTS = /^(axios|http|https|client|api|request|superagent|ky|got|\$http|fetcher|instance|supertest|agent)$/i;
const ROUTER_FACTORY = /^(Router|express\.Router|new Router|new KoaRouter|new koaRouter)$/;
const STRING_METHODS = new Set(["trim", "trimStart", "trimEnd", "toUpperCase", "toLowerCase", "toLocaleUpperCase", "toLocaleLowerCase", "slice", "substring", "substr", "replace", "replaceAll", "padStart", "padEnd", "repeat", "charAt", "concat", "normalize", "toString", "toFixed", "toPrecision", "toISOString", "toJSON", "toLocaleString", "toDateString", "toTimeString", "toUTCString", "join"]);
const NUMBER_METHODS = new Set(["indexOf", "lastIndexOf", "findIndex", "findLastIndex", "charCodeAt", "codePointAt", "localeCompare", "getTime", "valueOf", "push", "unshift"]);
const BOOLEAN_METHODS = new Set(["includes", "startsWith", "endsWith", "some", "every", "has", "test"]);
const ITEM_METHODS = new Set(["find", "findLast", "at", "pop", "shift"]);
const LIST_METHODS = new Set(["filter", "slice", "sort", "toSorted", "reverse", "toReversed", "concat", "flat", "splice", "toSpliced", "fill", "copyWithin"]);

function isNode(v: unknown): v is Node {
  return typeof v === "object" && v !== null && typeof (v as Node).type === "string";
}

function lineOf(n: Node): number {
  return n.loc?.start.line ?? 0;
}

function propName(member: Node): string | null {
  const p = member.property;
  if (!member.computed && p?.type === "Identifier") return p.name;
  if (p?.type === "StringLiteral") return p.value;
  if (p?.type === "NumericLiteral") return String(p.value);
  return null;
}

function literalString(n: Node | undefined): string | null {
  if (!n) return null;
  if (n.type === "StringLiteral") return n.value;
  if (n.type === "TemplateLiteral" && n.expressions.length === 0) return n.quasis.map((q: Node) => q.value.cooked).join("");
  return null;
}

function unwrap(n: Node): Node {
  while (TRANSPARENT.has(n.type)) n = n.expression ?? n.argument;
  return n;
}

export function joinPath(prefix: string, path: string): string {
  const p = prefix.replace(/\/+$/, "");
  if (path === "" || path === "/") return p || "/";
  return p + (path.startsWith("/") ? path : `/${path}`);
}

// ------------------------------------------------------------------ modules

/**
 * Text that can hold a route or mount one: a member called get, use, route
 * and so on, or a routing decorator. A file without any has none, so it is
 * parsed only when a file that has some needs it (Phase 12: parsing is what
 * made the stop hook slow in large projects).
 */
const ROUTE_HINT = /(?:\.\s*|\[\s*["'`])(?:get|post|put|patch|delete|head|options|all|use|route|register)\b|@\s*(?:Get|Post|Put|Patch|Delete|Controller|All)\b/;
const NEXT_FILE = /(?:^|\/)(?:app\/(?:.*\/)?route|pages\/api\/.*)\.(?:m|c)?[jt]sx?$/;
const RELATIVE_IMPORT = /["'](\.{1,2}(?:\/[^"'\n]*)?)["']/g;

/** One source file, parsed the first time something asks for its syntax tree. */
class Mod {
  private readonly _parents = new WeakMap<Node, Node>();
  private readonly _all: Node[] = [];
  private _ast: Node | null = null;
  private _problem: string | null = null;
  parsed = false;

  constructor(
    readonly file: string,
    readonly text: string,
  ) {}

  get parents(): WeakMap<Node, Node> {
    this.parse();
    return this._parents;
  }
  get all(): Node[] {
    this.parse();
    return this._all;
  }
  get ast(): Node | null {
    this.parse();
    return this._ast;
  }
  get problem(): string | null {
    this.parse();
    return this._problem;
  }

  mayHoldRoutes(): boolean {
    return ROUTE_HINT.test(this.text) || NEXT_FILE.test(this.file);
  }

  /** Relative paths in quotes: every import, without parsing (and maybe a little more). */
  relativeImports(): string[] {
    return [...this.text.matchAll(RELATIVE_IMPORT)].map((m) => m[1]!);
  }

  private parse(): void {
    if (this.parsed) return;
    this.parsed = true;
    const { file, text } = this;
    const typescript = /\.(m|c)?tsx?$/.test(file);
    const jsx = !/\.(m|c)?ts$/.test(file);
    try {
      this._ast = parse(text, {
        sourceType: "unambiguous",
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        plugins: [...(typescript ? (["typescript"] as const) : []), ...(jsx ? (["jsx"] as const) : []), "decorators-legacy"],
      }) as unknown as Node;
      this.index(this._ast, null);
    } catch (e) {
      this._problem = `changehop could not parse it (${(e as Error).message.split("\n")[0]})`;
    }
  }

  private index(n: Node, parent: Node | null): void {
    if (parent) this._parents.set(n, parent);
    this._all.push(n);
    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const v = n[key];
      if (Array.isArray(v)) for (const c of v) isNode(c) && this.index(c, n);
      else if (isNode(v)) this.index(v, n);
    }
  }

  src(n: Node): string {
    const t = this.text.slice(n.start ?? 0, n.end ?? 0).replace(/\s+/g, " ");
    return t.length > 60 ? `${t.slice(0, 57)}...` : t;
  }
}

/** How a name is bound where it is used. */
type Binding =
  | { k: "var"; mod: Mod; decl: Node; init: Node | null; path: string[]; def: Node | null; forOf: boolean }
  | { k: "fn"; mod: Mod; node: Node }
  | { k: "param"; mod: Mod; fn: Node; index: number; path: string[]; def: Node | null; rest: boolean }
  | { k: "import"; mod: Mod; source: string; imported: string; node: Node };

/** Names a pattern binds, each with its path into the value (field names, "[]" for an item). */
function patternNames(p: Node, path: string[] = [], def: Node | null = null, out: Array<{ name: string; path: string[]; def: Node | null; rest: boolean }> = []) {
  if (!p) return out;
  switch (p.type) {
    case "Identifier":
      out.push({ name: p.name, path, def, rest: false });
      break;
    case "AssignmentPattern":
      patternNames(p.left, path, p.right, out);
      break;
    case "ObjectPattern":
      for (const prop of p.properties) {
        if (prop.type === "RestElement") {
          if (prop.argument.type === "Identifier") out.push({ name: prop.argument.name, path, def: null, rest: true });
          continue;
        }
        const key = prop.computed ? null : prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : null;
        if (key === null) continue;
        patternNames(prop.value, [...path, key], null, out);
      }
      break;
    case "ArrayPattern":
      for (const el of p.elements) if (el) patternNames(el.type === "RestElement" ? el.argument : el, [...path, "[]"], null, out);
      break;
    case "RestElement":
      patternNames(p.argument, path, null, out);
      break;
    case "TSParameterProperty":
      patternNames(p.parameter, path, def, out);
      break;
  }
  return out;
}

// ------------------------------------------------------------------ types

type Field = { t: T; opt: boolean };
type T =
  | { k: "obj"; fields: Map<string, Field>; open: string | null }
  | { k: "arr"; el: T }
  | { k: "prim"; name: string }
  | { k: "date" }
  | { k: "fn"; node: Node; mod: Mod; env: Env }
  | { k: "global"; name: string }
  | { k: "mod"; mod: Mod }
  /** A value changehop cannot follow. `weak` ones (request input, parameters nobody passed) add nothing when merged. */
  | { k: "unk"; weak: boolean; why: string }
  | { k: "none" };

type Env = ReadonlyMap<Node, ReadonlyArray<T>>;

const UNDEF: T = { k: "prim", name: "undefined" };
const weak = (why: string): T => ({ k: "unk", weak: true, why });
const opaque = (why: string): T => ({ k: "unk", weak: false, why });
const prim = (name: string): T => ({ k: "prim", name });
const NULLISH = new Set(["undefined", "null"]);

function merge(a: T, b: T): T {
  if (a.k === "unk" && a.weak) return b;
  if (b.k === "unk" && b.weak) return a;
  if (a.k === "unk") return a;
  if (b.k === "unk") return b;
  if (a.k === "none") return b;
  if (b.k === "none") return a;
  if (a.k === "prim" && NULLISH.has(a.name)) return b;
  if (b.k === "prim" && NULLISH.has(b.name)) return a;
  if (a.k === "obj" && b.k === "obj") {
    const fields = new Map<string, Field>();
    for (const [name, f] of a.fields) {
      const other = b.fields.get(name);
      fields.set(name, other ? { t: merge(f.t, other.t), opt: f.opt || other.opt } : { t: f.t, opt: true });
    }
    for (const [name, f] of b.fields) if (!a.fields.has(name)) fields.set(name, { t: f.t, opt: true });
    return { k: "obj", fields, open: a.open ?? b.open };
  }
  if (a.k === "arr" && b.k === "arr") return { k: "arr", el: merge(a.el, b.el) };
  if (a.k === "prim" && b.k === "prim") {
    const names = [...new Set([...a.name.split(" | "), ...b.name.split(" | ")])];
    return prim(names.join(" | "));
  }
  if (a.k === "date" && (b.k === "date" || (b.k === "prim" && b.name === "string"))) return prim("string");
  if (a.k === "prim" && a.name === "string" && b.k === "date") return prim("string");
  if (a.k === "fn") return a;
  if (b.k === "fn") return b;
  return opaque("it has different shapes in different branches");
}

function fieldShape(t: T): string {
  switch (t.k) {
    case "obj":
      return t.open ? "unknown" : objectShape(t);
    case "arr":
      return `Array<${fieldShape(t.el)}>`;
    case "prim":
      return t.name;
    case "date":
      return "string";
    default:
      return "unknown";
  }
}

function objectShape(t: Extract<T, { k: "obj" }>): string {
  if (t.fields.size === 0) return "{}";
  return `{ ${[...t.fields].map(([n, f]) => `${/^[A-Za-z_$][\w$]*$/.test(n) ? n : JSON.stringify(n)}${f.opt ? "?" : ""}: ${fieldShape(f.t)}`).join("; ")} }`;
}

/** The shape string for a whole response, or why it cannot be given. */
function topShape(t: T): { shape: string | null; why: string | null } {
  if (t.k === "none") return { shape: "none", why: null };
  if (t.k === "unk") return { shape: null, why: t.why };
  if (t.k === "obj" && t.open) return { shape: null, why: t.open };
  if (t.k === "fn" || t.k === "global" || t.k === "mod") return { shape: null, why: "it sends something that is not data" };
  if (t.k === "prim" && t.name === "undefined") return { shape: "none", why: null };
  return { shape: fieldShape(t), why: null };
}

// ------------------------------------------------------------------ the reader

interface Owner {
  key: string;
  label: string;
  mod: Mod;
  line: number;
  router: boolean;
  root: boolean;
}

interface RawRoute {
  owner: string | null;
  methods: EndpointMethod[];
  path: string;
  mod: Mod;
  node: Node;
  handler: Node | null;
  style: "server" | "next-app" | "next-pages";
  /** Only for next-pages: the method whose branch is read, or null for all of it. */
  branch?: string | null;
}

interface Edge {
  parent: string;
  child: string;
  prefix: string;
}

export function readBackend(files: SourceFile[], opts: { parseAll?: boolean } = {}): BackendApi {
  const python = files.filter((f) => f.file.endsWith(".py"));
  if (!python.length) return new Reader(files).run(opts.parseAll);
  const [js, py] = [new Reader(files.filter((f) => !f.file.endsWith(".py"))).run(opts.parseAll), readFastApi(python)];
  return { endpoints: [...js.endpoints, ...py.endpoints], unread: [...js.unread, ...py.unread] };
}

/** The files `readBackend` parses. For tests. */
export function parsedFiles(files: SourceFile[]): string[] {
  const reader = new Reader(files);
  reader.run();
  return reader.parsed();
}

/**
 * The routes defined in one file, as written (no mount prefixes), in the
 * order they appear, without working out shapes. Null when the file cannot
 * be parsed.
 */
export function routesInFile(file: string, text: string): Array<{ method: EndpointMethod; path: string; line: number }> | null {
  if (file.endsWith(".py")) return readFastApi([{ file, text }]).endpoints;
  return new Reader([{ file, text }]).discover();
}

class Reader {
  private mods = new Map<string, Mod>();
  private owners = new Map<string, Owner>();
  private routes: RawRoute[] = [];
  private edges: Edge[] = [];
  private unread: Unread[] = [];
  private deps = new Set<string>();
  private visiting = new Set<Node>();
  private depth = 0;

  constructor(files: SourceFile[]) {
    for (const f of files) this.mods.set(f.file, new Mod(f.file, f.text));
  }

  discover(): Array<{ method: EndpointMethod; path: string; line: number }> | null {
    const mod = [...this.mods.values()][0];
    if (!mod || mod.problem) return null;
    if (!this.nextRoutes(mod)) for (const n of mod.all) if (n.type === "CallExpression") this.serverCall(mod, n);
    return this.routes
      .map((r, i) => ({ r, i }))
      .sort((a, b) => (a.r.node.start ?? 0) - (b.r.node.start ?? 0) || (a.r.node.end ?? 0) - (b.r.node.end ?? 0) || a.i - b.i)
      .flatMap(({ r }) => r.methods.map((method) => ({ method, path: r.path, line: lineOf(r.node) })));
  }

  parsed(): string[] {
    return [...this.mods.values()].filter((m) => m.parsed).map((m) => m.file);
  }

  /** `parseAll`: read every file, as the tests do to check that leaving files out changes nothing. */
  run(parseAll = false): BackendApi {
    const relevant = new Set([...this.mods.values()].filter((m) => parseAll || m.mayHoldRoutes()));
    for (const mod of relevant) {
      if (mod.problem) {
        this.unread.push({ file: mod.file, reason: `${mod.file}: ${mod.problem}, so its routes were not read.` });
        continue;
      }
      if (this.nextRoutes(mod)) continue;
      for (const n of mod.all) {
        if (n.type === "CallExpression") this.serverCall(mod, n);
        if (n.type === "Decorator") this.decorator(mod, n);
      }
    }
    this.addImporters(relevant);
    this.mountCalls([...this.mods.values()].filter((m) => relevant.has(m)));
    this.unmounted();
    const endpoints = this.endpoints();
    const unread = this.dedupeUnread();
    return { endpoints, unread };
  }

  /**
   * Files that define no route but may pass the app on to one that does
   * (`setup(app)` calling `users(app)`): everything that imports, directly
   * or not, a file whose routes hang on a function's parameter.
   */
  private addImporters(relevant: Set<Mod>): void {
    let reached = new Set([...this.owners.values()].filter((o) => o.key.includes(":param:")).map((o) => o.mod));
    if (!reached.size) return;
    const importers = new Map<Mod, Mod[]>();
    for (const mod of this.mods.values()) {
      for (const source of mod.relativeImports()) {
        const target = this.resolveFile(mod.file, source);
        if (target) importers.set(target, [...(importers.get(target) ?? []), mod]);
      }
    }
    const seen = new Set(reached);
    while (reached.size) {
      const next = new Set<Mod>();
      for (const mod of reached) for (const i of importers.get(mod) ?? []) if (!seen.has(i)) next.add(i), seen.add(i);
      for (const mod of next) relevant.add(mod);
      reached = next;
    }
  }

  // ---------------------------------------------------------- bindings

  private resolveFile(from: string, source: string): Mod | null {
    if (!source.startsWith(".")) return null;
    const base = normalize(join(dirname(from), source)).replace(/\\/g, "/");
    const stem = base.replace(/\.(m|c)?js$/, "");
    const tries = [base, ...["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].map((e) => stem + e), ...["ts", "tsx", "js", "jsx", "mjs"].map((e) => `${base}/index.${e}`)];
    for (const t of tries) {
      const m = this.mods.get(t);
      if (m) return m;
    }
    return null;
  }

  /** The nearest declaration of `name` visible at `at`. Shadowing inside one block is not modelled. */
  private lookup(mod: Mod, name: string, at: Node): Binding | null {
    let cur: Node | undefined = at;
    let prev: Node | undefined;
    while (cur) {
      if (FUNCTIONS.has(cur.type)) {
        if (cur.type === "FunctionExpression" && cur.id?.name === name) return { k: "fn", mod, node: cur };
        for (let i = 0; i < cur.params.length; i++) {
          const p = cur.params[i]!;
          for (const b of patternNames(p)) if (b.name === name) return { k: "param", mod, fn: cur, index: i, path: b.path, def: b.def, rest: b.rest || p.type === "RestElement" };
        }
      }
      if (cur.type === "CatchClause" && cur.param) {
        for (const b of patternNames(cur.param)) if (b.name === name) return { k: "param", mod, fn: cur, index: 0, path: b.path, def: null, rest: false };
      }
      if ((cur.type === "ForOfStatement" || cur.type === "ForInStatement") && cur.left.type === "VariableDeclaration" && prev !== cur.right) {
        for (const d of cur.left.declarations) {
          for (const b of patternNames(d.id)) {
            if (b.name === name) return { k: "var", mod, decl: d, init: cur.type === "ForOfStatement" ? cur.right : null, path: ["[]", ...b.path], def: b.def, forOf: true };
          }
        }
      }
      const body: Node[] | null = cur.type === "Program" || cur.type === "BlockStatement" || cur.type === "StaticBlock" ? cur.body : cur.type === "SwitchCase" ? cur.consequent : null;
      if (body) {
        for (const stmt of body) {
          const found = this.declared(mod, stmt, name);
          if (found) return found;
        }
      }
      prev = cur;
      cur = mod.parents.get(cur);
    }
    return null;
  }

  private declared(mod: Mod, stmt: Node, name: string): Binding | null {
    let s = stmt;
    if ((s.type === "ExportNamedDeclaration" || s.type === "ExportDefaultDeclaration") && s.declaration) s = s.declaration;
    if (s.type === "VariableDeclaration") {
      for (const d of s.declarations) {
        for (const b of patternNames(d.id)) if (b.name === name) return { k: "var", mod, decl: d, init: d.init ?? null, path: b.path, def: b.def, forOf: false };
      }
    }
    if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id?.name === name) return s.type === "FunctionDeclaration" ? { k: "fn", mod, node: s } : null;
    if (s.type === "ImportDeclaration") {
      for (const sp of s.specifiers) {
        if (sp.local.name !== name) continue;
        const imported = sp.type === "ImportDefaultSpecifier" ? "default" : sp.type === "ImportNamespaceSpecifier" ? "*" : sp.imported.type === "Identifier" ? sp.imported.name : sp.imported.value;
        return { k: "import", mod, source: s.source.value, imported, node: sp };
      }
    }
    if (s.type === "TSImportEqualsDeclaration" && s.id?.name === name) return null;
    return null;
  }

  /** The expression or declaration a module exports under `name` ("default" for the default export). */
  private exported(mod: Mod, name: string): { node: Node; mod: Mod } | null {
    const program = mod.ast;
    if (!program) return null;
    for (const stmt of program.program?.body ?? program.body ?? []) {
      if (stmt.type === "ExportDefaultDeclaration" && name === "default") return { node: stmt.declaration, mod };
      if (stmt.type === "ExportNamedDeclaration") {
        const d = stmt.declaration;
        if (d?.type === "VariableDeclaration") for (const v of d.declarations) if (v.id.type === "Identifier" && v.id.name === name) return { node: v.id, mod };
        if ((d?.type === "FunctionDeclaration" || d?.type === "ClassDeclaration") && d.id?.name === name) return { node: d, mod };
        for (const sp of stmt.specifiers ?? []) {
          const exportedName = sp.exported.type === "Identifier" ? sp.exported.name : sp.exported.value;
          if (exportedName !== name) continue;
          if (stmt.source) {
            const other = this.resolveFile(mod.file, stmt.source.value);
            return other ? this.exported(other, sp.local?.name ?? name) : null;
          }
          return { node: sp.local, mod };
        }
        continue;
      }
      // CommonJS: module.exports = X, module.exports.a = X, exports.a = X.
      const e = stmt.type === "ExpressionStatement" ? stmt.expression : null;
      if (e?.type === "AssignmentExpression" && e.left.type === "MemberExpression") {
        const left = mod.src(e.left);
        if (name === "default" && left === "module.exports") return { node: e.right, mod };
        if (left === `module.exports.${name}` || left === `exports.${name}`) return { node: e.right, mod };
        if (left === "module.exports" && e.right.type === "ObjectExpression") {
          for (const p of e.right.properties) if (p.type === "ObjectProperty" && !p.computed && p.key.name === name) return { node: p.value, mod };
        }
      }
    }
    return null;
  }

  private requireSource(n: Node): string | null {
    const c = unwrap(n);
    if (c.type === "CallExpression" && c.callee.type === "Identifier" && c.callee.name === "require") return literalString(c.arguments[0]);
    return null;
  }

  // ---------------------------------------------------------- owners: the objects routes are added to

  private ownerKey(mod: Mod, expr: Node, seen = 0): Owner | null {
    if (seen > 12) return null;
    const n = unwrap(expr);
    const req = this.requireSource(n);
    if (req !== null) {
      const other = this.resolveFile(mod.file, req);
      const ex = other && this.exported(other, "default");
      return ex ? this.ownerKey(ex.mod, ex.node, seen + 1) : null;
    }
    if (n.type === "Identifier") {
      const b = this.lookup(mod, n.name, n);
      if (!b) return null;
      if (b.k === "import") {
        const other = this.resolveFile(b.mod.file, b.source);
        const ex = other && b.imported !== "*" ? this.exported(other, b.imported) : null;
        return ex ? this.ownerKey(ex.mod, ex.node, seen + 1) : null;
      }
      if (b.k === "var") {
        if (b.path.length) return null;
        const init = b.init ? unwrap(b.init) : null;
        if (init && (init.type === "Identifier" || init.type === "MemberExpression" || this.requireSource(init) !== null)) {
          const through = this.ownerKey(b.mod, init, seen + 1);
          if (through) return through;
        }
        if (init?.type === "CallExpression") {
          const fromFactory = this.factoryOwner(b.mod, init, seen);
          if (fromFactory) return fromFactory;
        }
        const factory = init ? b.mod.src(init.type === "CallExpression" || init.type === "NewExpression" ? init.callee : init).replace(/\s+/g, "") : "";
        const isNew = init?.type === "NewExpression";
        return this.owner(`${b.mod.file}:${b.decl.start}`, n.name, b.mod, lineOf(b.decl), ROUTER_FACTORY.test(isNew ? `new ${factory}` : factory), /^(express|fastify|Fastify|newHono|Hono|newKoa)$/.test(`${isNew ? "new" : ""}${factory}`));
      }
      if (b.k === "param") {
        if (b.path.length || !FUNCTIONS.has(b.fn.type)) return null;
        return this.owner(`${b.mod.file}:param:${b.fn.start}:${b.index}`, n.name, b.mod, lineOf(b.fn), false, false);
      }
      if (b.k === "fn") return this.fnParamOwner(b.mod, b.node);
      return null;
    }
    if (n.type === "MemberExpression" && n.object.type === "ThisExpression") {
      return this.owner(`${mod.file}:this:${mod.src(n)}`, mod.src(n), mod, lineOf(n), false, false);
    }
    if (n.type === "CallExpression" || n.type === "NewExpression") {
      const factory = `${n.type === "NewExpression" ? "new " : ""}${mod.src(n.callee).replace(/\s+/g, "")}`;
      if (ROUTER_FACTORY.test(factory)) return this.owner(`${mod.file}:${n.start}`, factory, mod, lineOf(n), true, false);
      if (n.type === "NewExpression") return null;
      // sub.routes() (Koa), makeRouter()
      if (n.callee.type === "MemberExpression" && propName(n.callee) === "routes") return this.ownerKey(mod, n.callee.object, seen + 1);
      return this.factoryOwner(mod, n, seen);
    }
    if (FUNCTIONS.has(n.type)) return this.fnParamOwner(mod, n);
    return null;
  }

  /** A function that is handed the app (a Fastify plugin, `registerRoutes(app)`): its first parameter. */
  private fnParamOwner(mod: Mod, fn: Node): Owner | null {
    if (!fn.params?.length || fn.params[0].type !== "Identifier") return null;
    return this.owner(`${mod.file}:param:${fn.start}:0`, fn.params[0].name, mod, lineOf(fn), false, false);
  }

  /** `makeRouter()`: the router the function returns. */
  private factoryOwner(mod: Mod, call: Node, seen: number): Owner | null {
    if (call.callee.type !== "Identifier") return null;
    const b = this.lookup(mod, call.callee.name, call);
    let fn: { node: Node; mod: Mod } | null = null;
    if (b?.k === "fn") fn = { node: b.node, mod: b.mod };
    else if (b?.k === "var" && b.init && FUNCTIONS.has(unwrap(b.init).type)) fn = { node: unwrap(b.init), mod: b.mod };
    else if (b?.k === "import") {
      const other = this.resolveFile(b.mod.file, b.source);
      const ex = other && this.exported(other, b.imported);
      if (ex) {
        const target = unwrap(ex.node);
        if (FUNCTIONS.has(target.type)) fn = { node: target, mod: ex.mod };
        else if (target.type === "Identifier") {
          const inner = this.lookup(ex.mod, target.name, target);
          if (inner?.k === "fn") fn = { node: inner.node, mod: inner.mod };
        }
      }
    }
    if (!fn) return null;
    const body = fn.node.body;
    const returned = body.type === "BlockStatement" ? this.returnsOf(fn.node).map((r) => r.argument).filter(Boolean)[0] : body;
    return returned ? this.ownerKey(fn.mod, returned, seen + 1) : null;
  }

  private owner(key: string, label: string, mod: Mod, line: number, router: boolean, root: boolean): Owner {
    let o = this.owners.get(key);
    if (!o) {
      o = { key, label, mod, line, router, root };
      this.owners.set(key, o);
    }
    return o;
  }

  // ---------------------------------------------------------- finding routes

  private serverCall(mod: Mod, call: Node): void {
    const callee = call.callee;
    if (callee.type !== "MemberExpression") return;
    const method = propName(callee);
    if (!method) return;
    const args: Node[] = call.arguments;
    const objName = callee.object.type === "Identifier" ? callee.object.name : null;
    if (objName && CLIENTS.test(objName)) return;

    // app.route("/x").get(h).post(h)
    if (ROUTE_METHODS.has(method)) {
      let base: Node = callee.object;
      while (base.type === "CallExpression" && base.callee.type === "MemberExpression" && ROUTE_METHODS.has(propName(base.callee) ?? "")) base = base.callee.object;
      if (base.type === "CallExpression" && base.callee.type === "MemberExpression" && propName(base.callee) === "route" && base.arguments.length === 1) {
        const path = literalString(base.arguments[0]);
        const handler = args.at(-1);
        if (!handler) return;
        if (path === null) {
          this.unread.push({ file: mod.file, line: lineOf(call), reason: `a route's path is computed (${mod.src(base.arguments[0])}), so changehop cannot tell which path it serves.` });
          return;
        }
        const owner = this.ownerKey(mod, base.callee.object);
        this.addRoute(mod, call, owner, method, path, handler);
        return;
      }
    }

    // app.get("/x", ...handlers)
    if (ROUTE_METHODS.has(method) && args.length >= 2) {
      const handler = args.at(-1)!;
      if (!this.handlerLike(handler)) return;
      const first = args[0]!;
      const path = literalString(first);
      if (path === null) {
        if (["StringLiteral", "TemplateLiteral", "BinaryExpression", "Identifier", "MemberExpression", "CallExpression"].includes(first.type)) {
          this.unread.push({ file: mod.file, line: lineOf(call), reason: `a route's path is computed (${mod.src(first)}), so changehop cannot tell which path it serves.` });
        }
        return;
      }
      if (!path.startsWith("/") && path !== "" && path !== "*") return;
      this.addRoute(mod, call, this.ownerKey(mod, callee.object), method, path, handler);
      return;
    }

    // fastify.route({ method, url, handler })
    if (method === "route" && args.length === 1 && args[0]!.type === "ObjectExpression") {
      const props = new Map<string, Node>();
      for (const p of args[0]!.properties) if (p.type === "ObjectProperty" && !p.computed && p.key.type === "Identifier") props.set(p.key.name, p.value);
      const url = literalString(props.get("url") ?? props.get("path"));
      const m = props.get("method");
      const handler = props.get("handler");
      if (!m || !handler) return;
      const methods = m.type === "ArrayExpression" ? m.elements.map((e: Node) => literalString(e)) : [literalString(m)];
      if (url === null || methods.some((x: string | null) => x === null)) {
        this.unread.push({ file: mod.file, line: lineOf(call), reason: `a route's path or method is computed, so changehop cannot tell what it serves.` });
        return;
      }
      const owner = this.ownerKey(mod, callee.object);
      for (const x of methods as string[]) this.addRoute(mod, call, owner, x.toLowerCase(), url, handler);
    }
  }

  private handlerLike(n: Node): boolean {
    const u = unwrap(n);
    if (FUNCTIONS.has(u.type) || u.type === "Identifier" || u.type === "MemberExpression") return true;
    if (u.type === "CallExpression") return u.arguments.some((a: Node) => FUNCTIONS.has(unwrap(a).type) || unwrap(a).type === "Identifier");
    return u.type === "ArrayExpression";
  }

  private addRoute(mod: Mod, node: Node, owner: Owner | null, method: string, path: string, handler: Node): void {
    const methods: EndpointMethod[] = method === "all" ? ["ANY"] : [method.toUpperCase() as Method];
    if (!(METHODS as readonly string[]).includes(methods[0]!) && methods[0] !== "ANY") return;
    this.routes.push({ owner: owner?.key ?? null, methods, path, mod, node, handler, style: "server" });
  }

  private decorator(mod: Mod, n: Node): void {
    const e = n.expression;
    const name = e?.type === "CallExpression" && e.callee.type === "Identifier" ? e.callee.name : null;
    if (name && /^(Get|Post|Put|Patch|Delete|Controller|All)$/.test(name)) {
      this.unread.push({ file: mod.file, line: lineOf(n), reason: `${mod.file} declares routes with decorators (@${name}), which changehop does not read.` });
    }
  }

  // ---------------------------------------------------------- mounts

  private mountCalls(mods: Mod[]): void {
    for (const mod of mods) {
      for (const call of mod.all) {
        if (call.type !== "CallExpression") continue;
        const callee = call.callee;
        const args: Node[] = call.arguments;
        if (callee.type === "MemberExpression") {
          const m = propName(callee);
          // app.use("/prefix", router), app.use(router), app.route("/prefix", sub) (Hono)
          if ((m === "use" || (m === "route" && args.length === 2)) && args.length >= 1) {
            const first = args[0]!;
            const hasPrefix = args.length >= 2 && !FUNCTIONS.has(unwrap(first).type) && !this.ownerKey(mod, first);
            const prefix = hasPrefix ? literalString(first) : "";
            const targets = hasPrefix ? args.slice(1) : args;
            for (const t of targets) {
              if (FUNCTIONS.has(unwrap(t).type)) continue;
              const child = this.ownerKey(mod, t);
              if (!child) continue;
              if (prefix === null) {
                this.unread.push({ file: mod.file, line: lineOf(call), reason: `a router is mounted under a computed prefix (${mod.src(first)}), so changehop cannot tell the paths of its routes.` });
                child.root = true; // do not report it as never mounted as well
                continue;
              }
              const parent = this.ownerKey(mod, callee.object);
              if (parent && parent.key !== child.key) this.edges.push({ parent: parent.key, child: child.key, prefix });
            }
            continue;
          }
          // fastify.register(plugin, { prefix: "/api" })
          if (m === "register" && args.length >= 1) {
            const child = this.ownerKey(mod, args[0]!);
            const parent = this.ownerKey(mod, callee.object);
            if (!child || !parent) continue;
            let prefix: string | null = "";
            const opts = args[1] ? unwrap(args[1]) : null;
            if (opts?.type === "ObjectExpression") {
              for (const p of opts.properties) if (p.type === "ObjectProperty" && !p.computed && p.key.name === "prefix") prefix = literalString(p.value);
            }
            if (prefix === null) {
              this.unread.push({ file: mod.file, line: lineOf(call), reason: `a plugin is registered under a computed prefix, so changehop cannot tell the paths of its routes.` });
              child.root = true;
              continue;
            }
            this.edges.push({ parent: parent.key, child: child.key, prefix });
            continue;
          }
        }
        // registerRoutes(app): the function's parameter is the app.
        if (callee.type === "Identifier" || callee.type === "MemberExpression") {
          const fnOwners = this.calleeParamOwners(mod, callee);
          if (!fnOwners) continue;
          args.forEach((a, i) => {
            const childKey = fnOwners(i);
            if (!childKey || !this.owners.has(childKey)) return;
            const parent = this.ownerKey(mod, a);
            if (parent && parent.key !== childKey) this.edges.push({ parent: parent.key, child: childKey, prefix: "" });
          });
        }
      }
    }
  }

  private calleeParamOwners(mod: Mod, callee: Node): ((i: number) => string | null) | null {
    if (callee.type !== "Identifier") return null;
    const b = this.lookup(mod, callee.name, callee);
    let fn: { node: Node; mod: Mod } | null = null;
    if (b?.k === "fn") fn = { node: b.node, mod: b.mod };
    else if (b?.k === "var" && b.init && FUNCTIONS.has(unwrap(b.init).type)) fn = { node: unwrap(b.init), mod: b.mod };
    else if (b?.k === "import") {
      const other = this.resolveFile(b.mod.file, b.source);
      const ex = other && this.exported(other, b.imported);
      if (ex && FUNCTIONS.has(unwrap(ex.node).type)) fn = { node: unwrap(ex.node), mod: ex.mod };
      else if (ex && unwrap(ex.node).type === "Identifier") {
        const inner = this.lookup(ex.mod, unwrap(ex.node).name, ex.node);
        if (inner?.k === "fn") fn = { node: inner.node, mod: inner.mod };
      }
    }
    if (!fn) return null;
    const f = fn;
    return (i) => `${f.mod.file}:param:${f.node.start}:${i}`;
  }

  private unmounted(): void {
    const children = new Set(this.edges.map((e) => e.child));
    const withRoutes = new Set(this.routes.map((r) => r.owner).filter(Boolean));
    for (const o of this.owners.values()) {
      if (children.has(o.key) || o.root || !withRoutes.has(o.key)) continue;
      if (o.router) {
        this.unread.push({ file: o.mod.file, line: o.line, reason: `router "${o.label}" in ${o.mod.file} is never mounted where changehop can see, so its routes are listed without a prefix.` });
      } else if (o.key.includes(":param:")) {
        this.unread.push({ file: o.mod.file, line: o.line, reason: `the routes added to "${o.label}" in ${o.mod.file} go on an app passed in from somewhere changehop cannot see, so they are listed without a prefix.` });
      }
    }
  }

  /** Every full prefix an owner is reachable under. */
  private prefixes(key: string | null, seen: Set<string> = new Set()): string[] {
    if (!key) return [""];
    if (seen.has(key)) return [];
    const parents = this.edges.filter((e) => e.child === key);
    if (parents.length === 0) return [""];
    const next = new Set([...seen, key]);
    const out: string[] = [];
    for (const e of parents) for (const p of this.prefixes(e.parent, next)) out.push(joinPath(p, e.prefix));
    return [...new Set(out)].slice(0, 10);
  }

  // ---------------------------------------------------------- Next.js file routes

  private nextRoutes(mod: Mod): boolean {
    const app = mod.file.match(/(?:^|\/)app\/((?:.*\/)?)route\.(?:m|c)?[jt]sx?$/);
    const pages = mod.file.match(/(?:^|\/)pages\/api\/(.*)\.(?:m|c)?[jt]sx?$/);
    if (!app && !pages) return false;
    const program = mod.ast!.program ?? mod.ast!;
    if (app) {
      const segs = app[1]!.split("/").filter(Boolean);
      if (segs.some((s) => s.startsWith("_"))) return true;
      const path = "/" + segs.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith("@")).map(nextSegment).join("/");
      for (const stmt of program.body) {
        if (stmt.type !== "ExportNamedDeclaration" || !stmt.declaration) continue;
        const d = stmt.declaration;
        const decls: Array<[string, Node]> = d.type === "FunctionDeclaration" ? [[d.id.name, d]] : d.type === "VariableDeclaration" ? d.declarations.filter((v: Node) => v.id.type === "Identifier" && v.init).map((v: Node) => [v.id.name, v.init]) : [];
        for (const [name, fn] of decls) {
          if (!(METHODS as readonly string[]).includes(name)) continue;
          this.routes.push({ owner: null, methods: [name as Method], path: path === "/" ? "/" : path, mod, node: stmt, handler: fn, style: "next-app" });
        }
      }
      return true;
    }
    const rel = pages![1]!.split("/").filter(Boolean);
    if (rel.at(-1) === "index") rel.pop();
    const path = "/" + ["api", ...rel.map(nextSegment)].join("/");
    const def = this.exported(mod, "default");
    if (!def) return true;
    let handler = unwrap(def.node);
    if (handler.type === "Identifier") {
      const b = this.lookup(mod, handler.name, handler);
      if (b?.k === "fn") handler = b.node;
      else if (b?.k === "var" && b.init) handler = unwrap(b.init);
    }
    if (!FUNCTIONS.has(handler.type)) return true;
    const methods = new Set<string>();
    for (const n of mod.all) {
      if (n.type === "BinaryExpression" && /^[!=]==?$/.test(n.operator)) {
        const [a, b] = [n.left, n.right];
        const lit = literalString(a) ?? literalString(b);
        const other = literalString(a) !== null ? b : a;
        if (lit && other.type === "MemberExpression" && propName(other) === "method" && (METHODS as readonly string[]).includes(lit)) methods.add(lit);
      }
      if (n.type === "SwitchCase" && n.test) {
        const sw = mod.parents.get(n);
        const lit = literalString(n.test);
        if (lit && sw?.discriminant?.type === "MemberExpression" && propName(sw.discriminant) === "method" && (METHODS as readonly string[]).includes(lit)) methods.add(lit);
      }
    }
    if (methods.size === 0) {
      this.unread.push({ file: mod.file, line: lineOf(handler), reason: `${mod.file} handles every method in one function, so changehop cannot tell which methods it takes; it is listed as ANY.` });
      this.routes.push({ owner: null, methods: ["ANY"], path, mod, node: handler, handler, style: "next-pages", branch: null });
      return true;
    }
    const sends = this.sendsIn(mod, handler, 1, 0);
    if (sends.some((s) => this.methodBranch(mod, s.node, handler) === null)) {
      this.unread.push({ file: mod.file, line: lineOf(handler), reason: `${mod.file} checks req.method, and also handles more than the methods changehop could read (${[...methods].join(", ")}).` });
    }
    for (const m of methods) this.routes.push({ owner: null, methods: [m as Method], path, mod, node: handler, handler, style: "next-pages", branch: m });
    return true;
  }

  /** The method whose `if (req.method === "X")` branch holds this node, or null. */
  private methodBranch(mod: Mod, node: Node, stop: Node): string | null {
    let cur: Node | undefined = node;
    let child: Node | undefined;
    while (cur && cur !== stop) {
      if ((cur.type === "IfStatement" || cur.type === "ConditionalExpression") && child === cur.consequent) {
        const t = cur.test;
        if (t.type === "BinaryExpression" && /^===?$/.test(t.operator)) {
          const lit = literalString(t.left) ?? literalString(t.right);
          const other = literalString(t.left) !== null ? t.right : t.left;
          if (lit && other.type === "MemberExpression" && propName(other) === "method") return lit;
        }
      }
      if (cur.type === "SwitchCase" && cur.test) {
        const lit = literalString(cur.test);
        if (lit) return lit;
      }
      child = cur;
      cur = mod.parents.get(cur);
    }
    return null;
  }

  // ---------------------------------------------------------- endpoints and shapes

  private endpoints(): Endpoint[] {
    const out: Endpoint[] = [];
    const seen = new Set<string>();
    for (const r of this.routes) {
      const shapes = this.shapes(r);
      for (const prefix of r.style === "server" ? this.prefixes(r.owner) : [""]) {
        for (const method of r.methods) {
          const path = joinPath(prefix, r.path);
          const key = `${method} ${path}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            method,
            path,
            file: r.mod.file,
            line: lineOf(r.node),
            endLine: r.node.loc?.end.line ?? lineOf(r.node),
            ...shapes,
          });
        }
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  }

  private shapes(r: RawRoute): Pick<Endpoint, "response" | "why" | "request" | "deps"> {
    this.deps = new Set([r.mod.file]);
    const fail = (why: string) => ({ response: null, why, request: null, deps: [...this.deps].sort() });
    if (!r.handler) return fail("changehop could not find its handler");
    const resolved = this.handlerFn(r.mod, r.handler);
    if (!resolved) return fail(`its handler (${r.mod.src(r.handler)}) is not a function changehop can follow`);
    const { fn, mod } = resolved;
    let response: T | null = null;
    const style = r.style;
    const resIndex = style === "next-app" ? -1 : style === "next-pages" ? 1 : this.responseParam(fn);
    for (const s of this.sendsIn(mod, fn, resIndex, style === "next-app" ? -1 : 0)) {
      if (r.style === "next-pages" && r.branch && this.methodBranch(mod, s.node, fn) !== r.branch) continue;
      if (!s.success) continue;
      const t = s.value ? this.infer(s.mod, s.value, new Map()) : ({ k: "none" } as T);
      response = response ? merge(response, t) : t;
    }
    if (style !== "next-pages") {
      for (const ret of this.returnValues(mod, fn, resIndex)) {
        const t = this.responseFromReturn(mod, ret);
        if (t) response = response ? merge(response, t) : t;
      }
    }
    const request = this.requestFields(mod, fn, style === "next-app" ? 0 : 0, r);
    const deps = [...this.deps].sort();
    if (!response) return { response: null, why: "changehop could not find where it sends its response", request, deps };
    const top = topShape(response);
    return { response: top.shape, why: top.why, request, deps };
  }

  private handlerFn(mod: Mod, handler: Node, depth = 0): { fn: Node; mod: Mod } | null {
    if (depth > 6) return null;
    let h = unwrap(handler);
    if (h.type === "ArrayExpression") h = h.elements.at(-1);
    if (!h) return null;
    if (FUNCTIONS.has(h.type)) return { fn: h, mod };
    if (h.type === "CallExpression") {
      // asyncHandler(fn), wrap(async (req, res) => ...)
      const inner = [...h.arguments].reverse().find((a: Node) => FUNCTIONS.has(unwrap(a).type) || unwrap(a).type === "Identifier");
      return inner ? this.handlerFn(mod, inner, depth + 1) : null;
    }
    if (h.type === "Identifier") {
      const b = this.lookup(mod, h.name, h);
      if (b?.k === "fn") return { fn: b.node, mod: b.mod };
      if (b?.k === "var" && b.init && !b.path.length) return this.handlerFn(b.mod, b.init, depth + 1);
      if (b?.k === "import") {
        const other = this.resolveFile(b.mod.file, b.source);
        const ex = other && b.imported !== "*" ? this.exported(other, b.imported) : null;
        if (ex) {
          this.deps.add(ex.mod.file);
          return this.handlerFn(ex.mod, ex.node, depth + 1);
        }
      }
      return null;
    }
    if (h.type === "MemberExpression") {
      const obj = this.infer(mod, h, new Map());
      if (obj.k === "fn") return { fn: obj.node, mod: obj.mod };
    }
    return null;
  }

  /** Express, Fastify and Next pages send through the second parameter; Hono and Koa through the first. */
  private responseParam(fn: Node): number {
    return fn.params.length >= 2 ? 1 : 0;
  }

  /** The places a handler sends a response, with the value sent and whether it is a success. */
  private sendsIn(mod: Mod, fn: Node, resIndex: number, ctxIndex: number): Array<{ node: Node; value: Node | null; success: boolean; mod: Mod }> {
    const out: Array<{ node: Node; value: Node | null; success: boolean; mod: Mod }> = [];
    if (resIndex < 0) return out;
    const isRes = (n: Node): boolean => {
      const u = unwrap(n);
      if (u.type !== "Identifier") return false;
      const b = this.lookup(mod, u.name, u);
      return b?.k === "param" && b.fn === fn && (b.index === resIndex || b.index === ctxIndex) && b.path.length === 0;
    };
    for (const n of mod.all) {
      if (!this.inside(mod, n, fn)) continue;
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && propName(n.left) === "body" && isRes(n.left.object)) {
        out.push({ node: n, value: n.right, success: true, mod }); // Koa: ctx.body = ...
        continue;
      }
      if (n.type !== "CallExpression" || n.callee.type !== "MemberExpression") continue;
      const m = propName(n.callee);
      if (!m || !["json", "send", "end", "sendStatus", "text", "body", "jsonp"].includes(m)) continue;
      // Walk the chain down: res.status(404).json(x)
      let obj: Node = n.callee.object;
      let status: number | null = null;
      let statusUnknown = false;
      while (obj.type === "CallExpression" && obj.callee.type === "MemberExpression" && ["status", "code", "type", "set", "header", "setHeader", "cookie", "location"].includes(propName(obj.callee) ?? "")) {
        const pm = propName(obj.callee);
        if (pm === "status" || pm === "code") {
          const a = obj.arguments[0];
          if (a?.type === "NumericLiteral") status = a.value;
          else statusUnknown = true;
        }
        obj = obj.callee.object;
      }
      if (!isRes(obj)) continue;
      const args: Node[] = n.arguments;
      if (m === "sendStatus") {
        const a = args[0];
        out.push({ node: n, value: null, success: a?.type === "NumericLiteral" ? a.value < 300 : true, mod });
        continue;
      }
      if (m === "json" && args[1]?.type === "NumericLiteral") status = args[1].value; // Hono c.json(x, 201)
      const success = statusUnknown || status === null || (status >= 200 && status < 300);
      if (m === "text") {
        out.push({ node: n, value: null, success, mod });
        continue;
      }
      out.push({ node: n, value: args[0] ?? null, success, mod });
    }
    return out;
  }

  private inside(mod: Mod, n: Node, fn: Node): boolean {
    for (let cur = mod.parents.get(n); cur; cur = mod.parents.get(cur)) if (cur === fn) return true;
    return false;
  }

  /** `return` statements of the function itself, not of functions inside it. */
  private returnsOf(fn: Node): Node[] {
    const out: Node[] = [];
    const visit = (n: Node) => {
      for (const key of Object.keys(n)) {
        if (SKIP_KEYS.has(key)) continue;
        const v = n[key];
        for (const c of Array.isArray(v) ? v : [v]) {
          if (!isNode(c)) continue;
          if (FUNCTIONS.has(c.type) || c.type === "ClassDeclaration" || c.type === "ClassExpression") continue;
          if (c.type === "ReturnStatement") out.push(c);
          visit(c);
        }
      }
    };
    if (fn.body.type === "BlockStatement") visit(fn.body);
    return out;
  }

  /** Values a handler returns that are not sends (Fastify, Next, Hono). */
  private returnValues(mod: Mod, fn: Node, resIndex: number): Node[] {
    const values = fn.body.type === "BlockStatement" ? this.returnsOf(fn).map((r) => r.argument).filter(Boolean) : [fn.body];
    return values.filter((v: Node) => !this.containsSend(mod, v, fn, resIndex));
  }

  private containsSend(mod: Mod, v: Node, fn: Node, resIndex: number): boolean {
    const u = unwrap(v);
    if (u.type === "ConditionalExpression") return this.containsSend(mod, u.consequent, fn, resIndex) || this.containsSend(mod, u.alternate, fn, resIndex);
    if (u.type === "LogicalExpression" || u.type === "SequenceExpression") return true;
    if (u.type === "CallExpression") {
      // res.json(...), next(), reply.send(...), anything called on a parameter
      let c: Node = u.callee;
      while (c.type === "MemberExpression" || c.type === "CallExpression") c = c.type === "MemberExpression" ? c.object : c.callee;
      if (c.type === "Identifier") {
        const b = this.lookup(mod, c.name, c);
        if (b?.k === "param" && b.fn === fn) return true;
      }
    }
    if (u.type === "Identifier" && u.name === "undefined") return true;
    if (u.type === "UnaryExpression" && u.operator === "void") return true;
    return false;
  }

  private responseFromReturn(mod: Mod, v: Node): T | null {
    const u = unwrap(v);
    // NextResponse.json(x, init), Response.json(x, init)
    if (u.type === "CallExpression" && u.callee.type === "MemberExpression" && propName(u.callee) === "json" && u.callee.object.type === "Identifier" && /^(NextResponse|Response)$/.test(u.callee.object.name)) {
      if (!this.successInit(u.arguments[1])) return null;
      return u.arguments[0] ? this.infer(mod, u.arguments[0], new Map()) : { k: "none" };
    }
    // new Response(JSON.stringify(x), init), new Response(null, { status: 204 })
    if (u.type === "NewExpression" && u.callee.type === "Identifier" && /^(NextResponse|Response)$/.test(u.callee.name)) {
      if (!this.successInit(u.arguments[1])) return null;
      const body = u.arguments[0] ? unwrap(u.arguments[0]) : null;
      if (!body || body.type === "NullLiteral") return { k: "none" };
      if (body.type === "CallExpression" && mod.src(body.callee) === "JSON.stringify" && body.arguments[0]) return this.infer(mod, body.arguments[0], new Map());
      return opaque("it sends a body that is not JSON");
    }
    if (u.type === "ConditionalExpression") {
      const a = this.responseFromReturn(mod, u.consequent);
      const b = this.responseFromReturn(mod, u.alternate);
      return a && b ? merge(a, b) : (a ?? b);
    }
    return this.infer(mod, u, new Map());
  }

  private successInit(init: Node | undefined): boolean {
    if (!init || init.type !== "ObjectExpression") return true;
    for (const p of init.properties) {
      if (p.type === "ObjectProperty" && !p.computed && p.key.name === "status" && p.value.type === "NumericLiteral") return p.value.value >= 200 && p.value.value < 300;
    }
    return true;
  }

  /** The request body fields a handler reads, as a shape. */
  private requestFields(mod: Mod, fn: Node, _reqIndex: number, r: RawRoute): string | null {
    const fields = new Set<string>();
    let whole = false;
    let readsBody = false;
    const isBody = (n: Node): boolean => {
      const u = unwrap(n);
      if (u.type === "MemberExpression" && propName(u) === "body") {
        const o = unwrap(u.object);
        if (o.type === "Identifier") {
          const b = this.lookup(mod, o.name, o);
          return b?.k === "param" && b.fn === fn && b.path.length === 0;
        }
        if (o.type === "MemberExpression" && propName(o) === "request") return true; // ctx.request.body
      }
      // await req.json() (Next), await c.req.json() (Hono)
      if (u.type === "CallExpression" && u.callee.type === "MemberExpression" && propName(u.callee) === "json" && u.arguments.length === 0) {
        const o = unwrap(u.callee.object);
        const root = o.type === "MemberExpression" ? unwrap(o.object) : o;
        if (root.type === "Identifier") {
          const b = this.lookup(mod, root.name, root);
          return b?.k === "param" && b.fn === fn;
        }
      }
      return false;
    };
    const bodyVars = new Set<Node>();
    for (const n of mod.all) {
      if (!this.inside(mod, n, fn) || !isBody(n)) continue;
      readsBody = true;
      let at: Node = n;
      let parent = mod.parents.get(at);
      while (parent && (TRANSPARENT.has(parent.type) || (parent.type === "LogicalExpression" && parent.left === at))) {
        at = parent;
        parent = mod.parents.get(at);
      }
      if (parent?.type === "MemberExpression" && parent.object === at) {
        const name = propName(parent);
        if (name) fields.add(name);
        else whole = true;
      } else if (parent?.type === "VariableDeclarator" && parent.init === at) {
        if (parent.id.type === "ObjectPattern") {
          for (const b of patternNames(parent.id)) {
            if (b.rest) whole = true;
            else if (b.path[0]) fields.add(b.path[0]);
          }
        } else if (parent.id.type === "Identifier") bodyVars.add(parent);
        else whole = true;
      } else whole = true;
    }
    // const body = req.body; body.name / const { name } = body
    for (const decl of bodyVars) {
      const name = decl.id.name;
      for (const n of mod.all) {
        if (n.type !== "Identifier" || n.name !== name || n === decl.id || !this.inside(mod, n, fn)) continue;
        const b = this.lookup(mod, name, n);
        if (b?.k !== "var" || b.decl !== decl) continue;
        const parent = mod.parents.get(n);
        if (parent?.type === "MemberExpression" && parent.object === n && propName(parent)) fields.add(propName(parent)!);
        else if (parent?.type === "VariableDeclarator" && parent.init === n && parent.id.type === "ObjectPattern") for (const p of patternNames(parent.id)) p.rest ? (whole = true) : p.path[0] && fields.add(p.path[0]);
        else if (parent?.type === "LogicalExpression" || parent?.type === "ParenthesizedExpression") continue;
        else whole = true;
      }
    }
    if (whole) return null;
    if (!readsBody) return r.methods.every((m) => m === "GET" || m === "HEAD" || m === "DELETE" || m === "OPTIONS") ? "none" : null;
    return fields.size ? `{ ${[...fields].map((f) => `${f}: unknown`).join("; ")} }` : null;
  }

  // ---------------------------------------------------------- type inference

  private infer(mod: Mod, node: Node, env: Env): T {
    if (!node) return UNDEF;
    if (this.depth > 40) return weak("it is nested too deeply to follow");
    if (this.visiting.has(node)) return weak("it refers to itself");
    this.deps.add(mod.file);
    this.depth++;
    this.visiting.add(node);
    try {
      return this.inferInner(mod, node, env);
    } finally {
      this.visiting.delete(node);
      this.depth--;
    }
  }

  private inferInner(mod: Mod, n: Node, env: Env): T {
    if (TRANSPARENT.has(n.type)) return this.infer(mod, n.expression ?? n.argument, env);
    switch (n.type) {
      case "StringLiteral":
      case "TemplateLiteral":
        return prim("string");
      case "NumericLiteral":
      case "BigIntLiteral":
        return prim("number");
      case "BooleanLiteral":
        return prim("boolean");
      case "NullLiteral":
        return prim("null");
      case "ObjectExpression":
        return this.inferObject(mod, n, env);
      case "ArrayExpression": {
        let el: T = weak("an empty list");
        for (const e of n.elements) {
          if (!e) continue;
          if (e.type === "SpreadElement") {
            const s = this.infer(mod, e.argument, env);
            el = merge(el, s.k === "arr" ? s.el : s.k === "unk" ? s : opaque(`it spreads ${mod.src(e.argument)}`));
          } else el = merge(el, this.infer(mod, e, env));
        }
        return { k: "arr", el };
      }
      case "UnaryExpression":
        return n.operator === "!" || n.operator === "delete" ? prim("boolean") : n.operator === "typeof" ? prim("string") : n.operator === "void" ? UNDEF : prim("number");
      case "UpdateExpression":
        return prim("number");
      case "BinaryExpression": {
        if (["==", "!=", "===", "!==", "<", ">", "<=", ">=", "in", "instanceof"].includes(n.operator)) return prim("boolean");
        if (n.operator === "+") {
          const a = this.infer(mod, n.left, env);
          const b = this.infer(mod, n.right, env);
          const str = (t: T) => (t.k === "prim" && t.name === "string") || t.k === "date";
          return str(a) || str(b) ? prim("string") : a.k === "prim" && b.k === "prim" ? prim("number") : weak("it adds values changehop cannot read");
        }
        return prim("number");
      }
      case "LogicalExpression": {
        const a = this.infer(mod, n.left, env);
        const b = this.infer(mod, n.right, env);
        // \`req.body ?? {}\`: the empty fallback says nothing about the input's fields, so they stay unknown, not undefined.
        if (n.operator !== "&&" && a.k === "unk" && a.weak && b.k === "obj" && b.fields.size === 0) return a;
        return n.operator === "&&" ? b : merge(a, b);
      }
      case "ConditionalExpression":
        return merge(this.infer(mod, n.consequent, env), this.infer(mod, n.alternate, env));
      case "AssignmentExpression":
        return this.infer(mod, n.right, env);
      case "SequenceExpression":
        return this.infer(mod, n.expressions.at(-1), env);
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "FunctionDeclaration":
      case "ObjectMethod":
        return { k: "fn", node: n, mod, env };
      case "Identifier":
        return this.inferIdentifier(mod, n, env);
      case "MemberExpression":
      case "OptionalMemberExpression":
        return this.inferMember(mod, n, env);
      case "CallExpression":
      case "OptionalCallExpression":
        return this.inferCall(mod, n, env);
      case "NewExpression": {
        const name = mod.src(n.callee);
        if (name === "Date") return { k: "date" };
        if (/^(Map|Set|WeakMap|WeakSet)$/.test(name)) return opaque(`it is a ${name}, which is not sent as JSON fields`);
        return opaque(`it comes from new ${name}(), which changehop cannot follow`);
      }
      case "TaggedTemplateExpression":
        return opaque(`it comes from ${mod.src(n)}, which changehop cannot follow`);
      case "ThisExpression":
        return opaque("it uses `this`, which changehop does not follow");
      default:
        return opaque(`changehop cannot follow ${mod.src(n)}`);
    }
  }

  private inferObject(mod: Mod, n: Node, env: Env): T {
    const fields = new Map<string, Field>();
    let open: string | null = null;
    for (const p of n.properties) {
      if (p.type === "SpreadElement") {
        const s = this.infer(mod, p.argument, env);
        if (s.k === "obj") {
          for (const [k, f] of s.fields) fields.set(k, f);
          open = open ?? s.open;
        } else if (!(s.k === "prim" && NULLISH.has(s.name))) open = open ?? `it spreads ${mod.src(p.argument)}, which changehop cannot read`;
        continue;
      }
      const key = p.computed ? null : p.key.type === "Identifier" ? p.key.name : p.key.type === "StringLiteral" ? p.key.value : p.key.type === "NumericLiteral" ? String(p.key.value) : null;
      if (key === null) {
        open = open ?? `it has a computed key (${mod.src(p.key)})`;
        continue;
      }
      const value = p.type === "ObjectMethod" ? ({ k: "fn", node: p, mod, env } as T) : this.infer(mod, p.value, env);
      fields.set(key, { t: value, opt: false });
    }
    return { k: "obj", fields, open };
  }

  private follow(t: T, path: string[]): T {
    let cur = t;
    for (const step of path) {
      if (step === "[]") cur = cur.k === "arr" ? cur.el : cur.k === "unk" ? cur : weak("an item of something that is not a list");
      else if (cur.k === "obj") {
        const f = cur.fields.get(step);
        cur = f ? f.t : cur.open ? opaque(cur.open) : UNDEF;
      } else if (cur.k === "unk") return cur;
      else return weak(`a field of something changehop cannot read`);
    }
    return cur;
  }

  private inferIdentifier(mod: Mod, n: Node, env: Env): T {
    if (n.name === "undefined") return UNDEF;
    const b = this.lookup(mod, n.name, n);
    if (!b) {
      if (/^(Math|JSON|Date|Number|String|Boolean|Object|Array|Promise|parseInt|parseFloat|structuredClone|crypto|Symbol)$/.test(n.name)) return { k: "global", name: n.name };
      return opaque(`it uses ${n.name}, which changehop cannot find`);
    }
    switch (b.k) {
      case "fn":
        return { k: "fn", node: b.node, mod: b.mod, env };
      case "param": {
        const bound = env.get(b.fn)?.[b.index];
        let t: T | undefined = bound;
        if (b.rest && bound === undefined) return weak(`a rest parameter`);
        if (t === undefined || (t.k === "prim" && t.name === "undefined")) {
          t = b.def ? this.infer(b.mod, b.def, env) : undefined;
        }
        if (t === undefined) {
          // A default inside the pattern, or nothing passed: what the caller gives is unknown.
          return weak(`it is the parameter "${n.name}"`);
        }
        const followed = this.follow(t, b.path);
        if (followed.k === "prim" && followed.name === "undefined" && b.def) return this.infer(b.mod, b.def, env);
        return followed;
      }
      case "var": {
        if (!b.init) return weak(`"${n.name}" has no value changehop can read`);
        let t = this.infer(b.mod, b.init, env);
        if (t.k === "arr" && b.path.length === 0 && !b.forOf) t = { k: "arr", el: merge(t.el, this.pushed(b, env)) };
        const followed = this.follow(t, b.path);
        if (followed.k === "prim" && followed.name === "undefined" && b.def) return this.infer(b.mod, b.def, env);
        return followed;
      }
      case "import": {
        const other = this.resolveFile(b.mod.file, b.source);
        if (!other) return opaque(`it comes from "${b.source}", which changehop does not read`);
        if (b.imported === "*") return { k: "mod", mod: other };
        const ex = this.exported(other, b.imported);
        if (!ex) return opaque(`changehop could not find "${b.imported}" exported from ${other.file}`);
        return this.infer(ex.mod, ex.node, new Map());
      }
    }
  }

  /** What `list.push(x)` adds to a list declared as `const list = [...]`. */
  private pushed(b: Extract<Binding, { k: "var" }>, env: Env): T {
    let el: T = weak("nothing pushed");
    const name = b.decl.id.type === "Identifier" ? b.decl.id.name : null;
    if (!name) return el;
    for (const n of b.mod.all) {
      if (n.type !== "CallExpression" || n.callee.type !== "MemberExpression" || n.callee.object.type !== "Identifier" || n.callee.object.name !== name) continue;
      const m = propName(n.callee);
      if (m !== "push" && m !== "unshift") continue;
      const target = this.lookup(b.mod, name, n.callee.object);
      if (target?.k !== "var" || target.decl !== b.decl) continue;
      for (const a of n.arguments) el = merge(el, a.type === "SpreadElement" ? weak("spread") : this.infer(b.mod, a, env));
    }
    return el;
  }

  private inferMember(mod: Mod, n: Node, env: Env): T {
    const obj = this.infer(mod, n.object, env);
    const name = propName(n);
    if (obj.k === "mod") {
      const ex = name ? this.exported(obj.mod, name) : null;
      return ex ? this.infer(ex.mod, ex.node, new Map()) : opaque(`changehop could not find ${mod.src(n)}`);
    }
    if (obj.k === "global") return name && obj.name === "Math" ? prim("number") : opaque(`it uses ${mod.src(n)}`);
    if (obj.k === "unk") return obj;
    if (name === null) {
      if (obj.k === "arr") return obj.el;
      if (obj.k === "obj") return opaque(`it reads a computed field (${mod.src(n)})`);
      return weak("a computed field");
    }
    if (obj.k === "arr") return name === "length" ? prim("number") : /^\d+$/.test(name) ? obj.el : opaque(`it uses ${mod.src(n)}`);
    if (obj.k === "prim") return name === "length" ? prim("number") : weak(`a property of a ${obj.name}`);
    if (obj.k === "obj") {
      const f = obj.fields.get(name);
      if (f) return f.t;
      return obj.open ? opaque(obj.open) : UNDEF;
    }
    if (obj.k === "fn" && name === "name") return prim("string");
    return opaque(`it uses ${mod.src(n)}`);
  }

  private inferCall(mod: Mod, n: Node, env: Env): T {
    const callee = n.callee;
    const args: Node[] = n.arguments;
    if (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") {
      const m = propName(callee);
      const obj = this.infer(mod, callee.object, env);
      if (obj.k === "unk") return obj.weak ? obj : opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
      if (m && obj.k === "arr") {
        if (ITEM_METHODS.has(m)) return obj.el;
        if (LIST_METHODS.has(m)) return obj;
        if (m === "map" || m === "flatMap") {
          const cb = args[0] ? this.infer(mod, args[0], env) : null;
          if (cb?.k !== "fn") return { k: "arr", el: weak("a list mapped with something changehop cannot read") };
          const r = this.callFn(cb, [obj.el, prim("number"), obj]);
          return m === "flatMap" && r.k === "arr" ? r : { k: "arr", el: r };
        }
        if (m === "reduce" || m === "reduceRight") return args[1] ? this.infer(mod, args[1], env) : obj.el;
        if (m === "forEach") return UNDEF;
        if (m === "keys" || m === "entries") return opaque(`it uses ${mod.src(callee)}()`);
      }
      if (m && (STRING_METHODS.has(m) || (obj.k === "date" && /^to/.test(m)))) return m === "split" ? { k: "arr", el: prim("string") } : prim("string");
      if (m === "split") return { k: "arr", el: prim("string") };
      if (m && NUMBER_METHODS.has(m)) return prim("number");
      if (m && BOOLEAN_METHODS.has(m)) return prim("boolean");
      if (m && obj.k === "date" && /^get/.test(m)) return prim("number");
      if (obj.k === "global") return this.globalCall(mod, obj.name, m, args, env);
      if (obj.k === "mod" && m) {
        const ex = this.exported(obj.mod, m);
        const fn = ex ? this.infer(ex.mod, ex.node, new Map()) : null;
        if (fn?.k === "fn") return this.callFn(fn, args.map((a) => this.infer(mod, a, env)));
        return opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
      }
      if (obj.k === "obj" && m) {
        const f = obj.fields.get(m);
        if (f?.t.k === "fn") return this.callFn(f.t, args.map((a) => this.infer(mod, a, env)));
        if (m === "then" || m === "catch" || m === "finally") return opaque(`it uses ${mod.src(callee)}()`);
        return opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
      }
      if (obj.k === "fn" && (m === "call" || m === "apply")) return opaque(`it uses ${mod.src(callee)}()`);
      if (obj.k === "prim" && m === "toString") return prim("string");
      return opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
    }
    if (callee.type === "Identifier") {
      if (/^(Number|parseInt|parseFloat)$/.test(callee.name) && !this.lookup(mod, callee.name, callee)) return prim("number");
      if (callee.name === "String" && !this.lookup(mod, "String", callee)) return prim("string");
      if (callee.name === "Boolean" && !this.lookup(mod, "Boolean", callee)) return prim("boolean");
      if (callee.name === "structuredClone" && !this.lookup(mod, callee.name, callee)) return args[0] ? this.infer(mod, args[0], env) : UNDEF;
      if (callee.name === "require") return opaque("it is required at run time");
    }
    const fn = this.infer(mod, callee, env);
    if (fn.k === "fn") return this.callFn(fn, args.map((a) => (a.type === "SpreadElement" ? weak("spread") : this.infer(mod, a, env))));
    if (fn.k === "unk") return fn.weak ? fn : opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
    return opaque(`it comes from ${mod.src(callee)}(), which changehop cannot follow`);
  }

  private globalCall(mod: Mod, name: string, m: string | null, args: Node[], env: Env): T {
    if (name === "Math" || (name === "Date" && m === "now") || (name === "Number" && m)) return prim(m === "isInteger" || m === "isFinite" || m === "isNaN" ? "boolean" : "number");
    if (name === "JSON" && m === "stringify") return prim("string");
    if (name === "Object" && m === "keys") return { k: "arr", el: prim("string") };
    if (name === "Object" && (m === "assign" || m === "freeze")) {
      let t: T = { k: "obj", fields: new Map(), open: null };
      for (const a of m === "freeze" ? args.slice(0, 1) : args) {
        const s = this.infer(mod, a, env);
        if (s.k !== "obj") return opaque(`it uses Object.${m}() with ${mod.src(a)}`);
        t = { k: "obj", fields: new Map([...(t.k === "obj" ? t.fields : []), ...s.fields]), open: s.open };
      }
      return t;
    }
    if (name === "Array" && m === "isArray") return prim("boolean");
    if (name === "Array" && m === "from" && args[0]) {
      const s = this.infer(mod, args[0], env);
      if (args[1]) {
        const cb = this.infer(mod, args[1], env);
        return cb.k === "fn" ? { k: "arr", el: this.callFn(cb, [s.k === "arr" ? s.el : weak("an item"), prim("number")]) } : opaque("Array.from() with a function changehop cannot read");
      }
      return s.k === "arr" ? s : opaque(`it uses Array.from(${mod.src(args[0])})`);
    }
    if (name === "Promise" && (m === "resolve") && args[0]) return this.infer(mod, args[0], env);
    if (name === "Promise" && m === "all" && args[0]) {
      const s = this.infer(mod, args[0], env);
      return s.k === "arr" ? s : opaque("it uses Promise.all()");
    }
    if (name === "crypto" && m === "randomUUID") return prim("string");
    if (name === "String" || name === "Boolean") return prim(name.toLowerCase());
    return opaque(`it uses ${name}${m ? `.${m}` : ""}(), which changehop cannot follow`);
  }

  /** What calling a function with these argument types returns. */
  private callFn(fn: Extract<T, { k: "fn" }>, args: T[]): T {
    const env = new Map(fn.env);
    env.set(fn.node, args);
    const body = fn.node.body;
    if (!body) return opaque("a function with no body");
    if (body.type !== "BlockStatement") return this.infer(fn.mod, body, env);
    let out: T | null = null;
    for (const r of this.returnsOf(fn.node)) {
      const t = r.argument ? this.infer(fn.mod, r.argument, env) : UNDEF;
      out = out ? merge(out, t) : t;
    }
    return out ?? UNDEF;
  }

  private dedupeUnread(): Unread[] {
    const seen = new Set<string>();
    const out: Unread[] = [];
    for (const u of this.unread) {
      const key = `${u.file}|${u.line ?? ""}|${u.reason}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(u);
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  }
}

function nextSegment(s: string): string {
  const m = s.match(/^\[\[?(?:\.\.\.)?([^\]]+)\]?\]$/);
  return m ? `:${m[1]}` : s;
}
