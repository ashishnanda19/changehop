/**
 * Find the API calls in frontend code and what it reads from each
 * response. Static and deliberately modest: it follows a response through
 * variables, `await`, `.then`, `.json()`, axios's `.data`, destructuring,
 * loops, array callbacks and functions in the same file. Anything it
 * cannot follow is left out rather than guessed; the caller reports what
 * could not be checked.
 */
import { parse } from "@babel/parser";

/** A Babel AST node, loosely typed: we only read a few properties. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = { type: string; start?: number | null; end?: number | null; loc?: { start: { line: number } } | null; [key: string]: any };

/** One step into a response: a field name, or "[]" for "each item of a list". */
export type Step = string;

export interface Read {
  path: Step[];
  line: number;
}

export interface ApiCall {
  file: string;
  line: number;
  /** The URL as written in the code. */
  url: string;
  /** Path segments with ":" for anything computed, query removed; null when unreadable. */
  segments: string[] | null;
  /** The URL starts with something computed (a base URL variable): match the rest only. */
  prefixUnknown: boolean;
  /** The last word has something computed behind it, which may be a further word: `/models/download${"/1" or ""}`. */
  tail?: string;
  /** What it starts with, as written: `API_URL`. */
  base?: string;
  /** Another server (an absolute URL to a different host). */
  external: boolean;
  /** "GET", "POST", ...; null when it could not be told. */
  method: string | null;
  /** Fields of a JSON request body written as an object literal. */
  body: { keys: string[]; complete: boolean; line: number } | null;
  reads: Read[];
}

export interface ScanProblem {
  file: string;
  line?: number;
  reason: string;
}

export interface FileScan {
  calls: ApiCall[];
  problems: ScanProblem[];
}

const SKIP_KEYS = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "range", "typeAnnotation", "returnType", "typeParameters"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);
const TRANSPARENT = new Set(["AwaitExpression", "ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TypeCastExpression", "TSTypeAssertion"]);
const HTTP = ["get", "post", "put", "patch", "delete", "head", "options"];
const CLIENT = /^(\$?http|api|axios\w*|\w*(Api|API|Client|Http|Axios))$/i;
/** Array methods whose callback gets each item, and what the call returns. */
const EACH: Record<string, "list" | "item" | "none"> = {
  map: "none", forEach: "none", flatMap: "none", some: "none", every: "none",
  filter: "list", find: "item", findLast: "item", findIndex: "none", findLastIndex: "none", reduce: "none", reduceRight: "none",
};
const LIST_RESULT: Record<string, "list" | "item"> = { slice: "list", toSorted: "list", toReversed: "list", sort: "list", reverse: "list", concat: "list", at: "item", pop: "item", shift: "item" };
const IGNORED_PROPS = new Set(["length", "constructor", "toString", "valueOf", "hasOwnProperty", "toJSON", "then", "catch", "finally"]);

type Kind = { t: "response"; lib: "fetch" | "axios" } | { t: "body"; path: Step[] };

interface Frame {
  fn: Node;
  callSite: Node;
}

function isNode(v: unknown): v is Node {
  return typeof v === "object" && v !== null && typeof (v as Node).type === "string";
}

function lineOf(n: Node): number {
  return n.loc?.start.line ?? 0;
}

function propName(member: Node): string | null {
  const p = member.property;
  if (!member.computed && p?.type === "Identifier") return p.name;
  if (member.computed && p?.type === "StringLiteral") return p.value;
  return null;
}

function isMember(n: Node | undefined): boolean {
  return n?.type === "MemberExpression" || n?.type === "OptionalMemberExpression";
}

function isCall(n: Node | undefined): boolean {
  return n?.type === "CallExpression" || n?.type === "OptionalCallExpression";
}

export function scanSource(file: string, text: string): FileScan {
  const typescript = /\.(m|c)?tsx?$/.test(file);
  const jsx = !/\.(m|c)?ts$/.test(file);
  let ast: Node;
  try {
    ast = parse(text, {
      sourceType: "unambiguous",
      errorRecovery: true,
      allowReturnOutsideFunction: true,
      plugins: [...(typescript ? (["typescript"] as const) : []), ...(jsx ? (["jsx"] as const) : [])],
    }) as unknown as Node;
  } catch (e) {
    return { calls: [], problems: [{ file, reason: `changehop could not parse it (${(e as Error).message.split("\n")[0]})` }] };
  }
  return new Scanner(file, text, ast).run();
}

class Scanner {
  private parents = new WeakMap<Node, Node>();
  private all: Node[] = [];
  private calls: ApiCall[] = [];
  private problems: ScanProblem[] = [];
  private seen = new Set<string>();
  /** The variables that hold a call's response, to know what `!res.ok` is about. */
  private responses = new Map<ApiCall, Set<Node>>();

  constructor(
    private file: string,
    private text: string,
    private ast: Node,
  ) {}

  run(): FileScan {
    this.index(this.ast, null);
    for (const n of this.all) if (isCall(n)) this.source(n);
    return { calls: this.calls, problems: this.problems };
  }

  private index(n: Node, parent: Node | null): void {
    if (parent) this.parents.set(n, parent);
    this.all.push(n);
    for (const key of Object.keys(n)) {
      if (SKIP_KEYS.has(key)) continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) if (isNode(c)) this.index(c, n);
      } else if (isNode(v)) {
        this.index(v, n);
      }
    }
  }

  private parent(n: Node): Node | undefined {
    return this.parents.get(n);
  }

  private src(n: Node): string {
    return this.text.slice(n.start ?? 0, n.end ?? 0);
  }

  // ------------------------------------------------------------ scopes

  /** Names a scope node declares, mapped to their identifier nodes. */
  private declared(scope: Node, name: string): Node | null {
    const fromPattern = (p: Node | null | undefined): Node | null => {
      if (!p) return null;
      if (p.type === "Identifier") return p.name === name ? p : null;
      if (p.type === "ObjectPattern") {
        for (const prop of p.properties) {
          const hit = fromPattern(prop.type === "RestElement" ? prop.argument : prop.value);
          if (hit) return hit;
        }
      }
      if (p.type === "ArrayPattern") for (const el of p.elements) { const hit = fromPattern(el); if (hit) return hit; }
      if (p.type === "AssignmentPattern") return fromPattern(p.left);
      if (p.type === "RestElement") return fromPattern(p.argument);
      if (p.type === "TSParameterProperty") return fromPattern(p.parameter);
      return null;
    };
    const fromStatements = (body: Node[]): Node | null => {
      for (const s of body) {
        const d = s.type === "ExportNamedDeclaration" || s.type === "ExportDefaultDeclaration" ? s.declaration : s;
        if (!d) continue;
        if (d.type === "VariableDeclaration") for (const v of d.declarations) { const hit = fromPattern(v.id); if (hit) return hit; }
        if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id?.name === name) return d.id;
        if (s.type === "ImportDeclaration") for (const sp of s.specifiers) if (sp.local?.name === name) return sp.local;
      }
      return null;
    };
    if (FUNCTIONS.has(scope.type)) {
      for (const p of scope.params) { const hit = fromPattern(p); if (hit) return hit; }
      if (scope.type === "FunctionExpression" && scope.id?.name === name) return scope.id;
      return null;
    }
    if (scope.type === "Program" || scope.type === "BlockStatement" || scope.type === "StaticBlock") return fromStatements(scope.body);
    if (scope.type === "SwitchCase") return fromStatements(scope.consequent);
    if ((scope.type === "ForOfStatement" || scope.type === "ForInStatement") && scope.left?.type === "VariableDeclaration") return fromPattern(scope.left.declarations[0]?.id);
    if (scope.type === "ForStatement" && scope.init?.type === "VariableDeclaration") for (const v of scope.init.declarations) { const hit = fromPattern(v.id); if (hit) return hit; }
    if (scope.type === "CatchClause") return fromPattern(scope.param);
    return null;
  }

  /** The identifier node that declares the name `ref` refers to, or null (a global). */
  private resolve(ref: Node): Node | null {
    let n: Node | undefined = ref;
    while (n) {
      const hit = this.declared(n, ref.name);
      if (hit) return hit;
      n = this.parent(n);
    }
    return null;
  }

  private isReference(id: Node): boolean {
    const p = this.parent(id);
    if (!p) return false;
    if (isMember(p) && p.property === id && !p.computed) return false;
    if ((p.type === "ObjectProperty" || p.type === "ObjectMethod" || p.type === "ClassMethod" || p.type === "ClassProperty") && p.key === id && !p.computed) return false;
    if (p.type.startsWith("TS") && p.type !== "TSAsExpression" && p.type !== "TSNonNullExpression" && p.type !== "TSSatisfiesExpression") return false;
    if (p.type === "LabeledStatement" || p.type === "BreakStatement" || p.type === "ContinueStatement") return false;
    return true;
  }

  /** Every place that reads the binding declared by `decl`. */
  private references(decl: Node): Node[] {
    return this.all.filter((n) => n.type === "Identifier" && n !== decl && n.name === decl.name && this.isReference(n) && this.resolve(n) === decl);
  }

  /** The function a declaration identifier names, if it is one. */
  private functionOf(decl: Node | null): Node | null {
    if (!decl) return null;
    const p = this.parent(decl);
    if (p?.type === "FunctionDeclaration" && p.id === decl) return p;
    if (p?.type === "VariableDeclarator" && p.id === decl && p.init && FUNCTIONS.has(p.init.type)) return p.init;
    return null;
  }

  /** The identifier naming a function, if any (declaration or `const f = () => ...`). */
  private nameOf(fn: Node): Node | null {
    if (fn.type === "FunctionDeclaration") return fn.id ?? null;
    const p = this.parent(fn);
    if (p?.type === "VariableDeclarator" && p.init === fn && p.id.type === "Identifier") return p.id;
    return null;
  }

  private inside(n: Node, fn: Node): boolean {
    for (let p = this.parent(n); p; p = this.parent(p)) if (p === fn) return true;
    return false;
  }

  private enclosingFunction(n: Node): Node | null {
    let p = this.parent(n);
    while (p && !FUNCTIONS.has(p.type)) p = this.parent(p);
    return p ?? null;
  }

  private callSitesOf(fn: Node): Node[] {
    const name = this.nameOf(fn);
    if (!name) return [];
    return this.references(name)
      .map((ref) => ({ ref, call: this.parent(ref) }))
      .filter(({ ref, call }) => isCall(call) && call!.callee === ref)
      .map(({ call }) => call!);
  }

  // ------------------------------------------------------------ sources

  /** Is this call fetch or axios? Returns where its URL, options and body are. */
  private client(call: Node): { lib: "fetch" | "axios"; url: Node | null; options: Node | null; body: Node | null; method: string | null; own?: boolean } | null {
    const c = call.callee;
    const args = call.arguments as Node[];
    const global = (id: Node) => id.type === "Identifier" && this.resolve(id) === null;
    if (c.type === "Identifier" && c.name === "fetch" && global(c)) return { lib: "fetch", url: args[0] ?? null, options: args[1] ?? null, body: null, method: null };
    if (isMember(c) && propName(c) === "fetch" && c.object.type === "Identifier" && ["window", "globalThis", "self"].includes(c.object.name)) {
      return { lib: "fetch", url: args[0] ?? null, options: args[1] ?? null, body: null, method: null };
    }
    // openapi-fetch: client.GET("/pets/{id}", { body }) gives { data, error }.
    const typed = isMember(c) ? propName(c) : null;
    if (typed && /^(GET|POST|PUT|PATCH|DELETE)$/.test(typed) && args[0]?.type === "StringLiteral" && args[0].value.startsWith("/")) {
      const body = args[1]?.type === "ObjectExpression" ? (args[1].properties.find((p: Node) => p.type === "ObjectProperty" && !p.computed && p.key.name === "body")?.value ?? null) : null;
      return { lib: "axios", url: args[0], options: null, body, method: typed };
    }
    const axiosLike = (id: Node) => id.type === "Identifier" && (id.name === "axios" || this.isAxiosInstance(id));
    if (isMember(c) && axiosLike(c.object)) {
      const m = propName(c);
      if (m && HTTP.includes(m)) {
        const withData = m === "post" || m === "put" || m === "patch";
        return { lib: "axios", url: args[0] ?? null, options: (withData ? args[2] : args[1]) ?? null, body: withData ? (args[1] ?? null) : null, method: m.toUpperCase() };
      }
      if (m === "request") return this.axiosConfig(args[0] ?? null);
      return null;
    }
    // A client of the project's own, from another file: `import API from "@/api"`. What it returns is not known.
    if (isMember(c) && c.object.type === "Identifier" && CLIENT.test(c.object.name) && this.isImported(c.object)) {
      const m = propName(c);
      if (m && HTTP.includes(m) && args[0] && this.isPath(args[0])) return { lib: "axios", own: true, url: args[0], options: null, body: /^(post|put|patch)$/.test(m) ? (args[1] ?? null) : null, method: m.toUpperCase() };
    }
    if (axiosLike(c)) {
      if (args[0]?.type === "ObjectExpression") return this.axiosConfig(args[0]);
      return { lib: "axios", url: args[0] ?? null, options: args[1] ?? null, body: null, method: null };
    }
    return null;
  }

  private axiosConfig(config: Node | null) {
    const get = (key: string) => (config?.type === "ObjectExpression" ? config.properties.find((p: Node) => p.type === "ObjectProperty" && !p.computed && (p.key.name ?? p.key.value) === key)?.value ?? null : null);
    return { lib: "axios" as const, url: get("url"), options: config, body: get("data"), method: null };
  }

  private isImported(id: Node): boolean {
    const decl = this.resolve(id);
    return /^Import/.test((decl && this.parent(decl)?.type) ?? "") || /^Import/.test(decl?.type ?? "");
  }

  /** "/users", `/users/${id}`, `${resource}/${id}` with a constant of this file. */
  private isPath(n: Node): boolean {
    return /^\/?[A-Za-z][\w-]*(\/|$)/.test(this.stringOf(n));
  }

  private isAxiosInstance(id: Node): boolean {
    const decl = this.resolve(id);
    const p = decl && this.parent(decl);
    const init = p?.type === "VariableDeclarator" ? p.init : null;
    return Boolean(init && isCall(init) && isMember(init.callee) && init.callee.object.type === "Identifier" && init.callee.object.name === "axios" && propName(init.callee) === "create");
  }

  /** A base URL set with axios.create({ baseURL: "/api" }). */
  private axiosBase(call: Node): string | null {
    const target = isMember(call.callee) ? call.callee.object : call.callee;
    if (target.type !== "Identifier" || target.name === "axios") return null;
    const decl = this.resolve(target);
    const init = decl ? this.parent(decl)?.init : null;
    const config = init?.arguments?.[0];
    if (config?.type !== "ObjectExpression") return null;
    const base = config.properties.find((p: Node) => p.type === "ObjectProperty" && (p.key.name ?? p.key.value) === "baseURL")?.value;
    return base?.type === "StringLiteral" ? base.value : "\u0000";
  }

  private source(call: Node): void {
    const client = this.client(call);
    if (!client) return;
    if (!client.url) return;
    this.expand(call, client, client.url, client.options, client.body, []);
  }

  /**
   * A URL may come from a parameter of the function around the call (a
   * wrapper such as `api(path, options)`). Then each call of that
   * function is an API call of its own, with its own URL and options.
   */
  private expand(origin: Node, client: NonNullable<ReturnType<Scanner["client"]>>, url: Node, options: Node | null, body: Node | null, frames: Frame[]): void {
    const param = this.paramIndex(url);
    if (param && frames.length < 4) {
      const optParam = options ? this.paramIndex(options) : null;
      const bodyParam = body ? this.paramIndex(body) : null;
      const sites = this.callSitesOf(param.fn);
      for (const site of sites) {
        const args = site.arguments as Node[];
        const u = args[param.index];
        if (!u) continue;
        const o = optParam && optParam.fn === param.fn ? (args[optParam.index] ?? null) : options;
        const b = bodyParam && bodyParam.fn === param.fn ? (args[bodyParam.index] ?? null) : body;
        this.expand(origin, client, u, o, b, [...frames, { fn: param.fn, callSite: site }]);
      }
      if (sites.length === 0 && frames.length === 0) {
        this.problems.push({ file: this.file, line: lineOf(origin), reason: `a ${client.lib} call whose URL is a parameter of a function that is never called in this file` });
      }
      return;
    }
    const at = frames.length ? frames[frames.length - 1]!.callSite : origin;
    const api: ApiCall = {
      file: this.file,
      line: lineOf(at),
      url: this.src(url),
      ...this.readUrl(url, isMember(origin.callee) && /^[A-Z]+$/.test(propName(origin.callee) ?? "") ? "\u0000" : client.own ? "\u0000" : client.lib === "axios" ? this.axiosBase(origin) : null),
      method: client.method ?? this.methodOf(client.lib, options),
      body: this.bodyOf(client.lib, client.lib === "axios" ? body : options),
      reads: [],
    };
    if (api.prefixUnknown) {
      const base = client.own ? (isMember(origin.callee) ? this.src(origin.callee.object) : null) : this.baseOf(url);
      if (base) api.base = base;
    }
    if (api.external) {
      this.calls.push(api);
      return;
    }
    if (!api.segments) {
      this.problems.push({ file: this.file, line: api.line, reason: `an API call whose URL is built at run time (${api.url.length > 60 ? api.url.slice(0, 57) + "..." : api.url})` });
      return;
    }
    this.calls.push(api);
    if (!client.own) this.track(origin, { t: "response", lib: client.lib }, api, frames);
  }

  private paramIndex(n: Node): { fn: Node; index: number } | null {
    if (n.type !== "Identifier") return null;
    const decl = this.resolve(n);
    if (!decl) return null;
    const fn = this.parent(decl);
    if (!fn || !FUNCTIONS.has(fn.type)) return null;
    const index = (fn.params as Node[]).indexOf(decl);
    return index >= 0 && this.nameOf(fn) ? { fn, index } : null;
  }

  /** The first part of a URL that starts with something computed, as written. */
  private baseOf(n: Node, depth = 0): string | null {
    if (depth > 4) return null;
    if (n.type === "TemplateLiteral" && n.expressions.length && n.quasis[0].value.raw === "") return this.baseOf(n.expressions[0], depth + 1);
    if (n.type === "BinaryExpression" && n.operator === "+") return this.baseOf(n.left, depth + 1);
    if (n.type === "Identifier") {
      const decl = this.resolve(n);
      const p = decl ? this.parent(decl) : null;
      if (p?.type === "VariableDeclarator" && p.id === decl && (p.init?.type === "TemplateLiteral" || p.init?.type === "BinaryExpression")) return this.baseOf(p.init, depth + 1);
    }
    return this.src(n);
  }

  /** Static text of a string expression; "\u0000" marks a computed part. */
  private stringOf(n: Node, depth = 0): string {
    if (depth > 4) return "\u0000";
    if (n.type === "StringLiteral") return n.value;
    if (n.type === "TemplateLiteral") {
      let out = "";
      n.quasis.forEach((q: Node, i: number) => {
        out += q.value.cooked ?? q.value.raw;
        if (i < n.expressions.length) out += this.stringOf(n.expressions[i], depth + 1);
      });
      return out;
    }
    if (n.type === "BinaryExpression" && n.operator === "+") return this.stringOf(n.left, depth + 1) + this.stringOf(n.right, depth + 1);
    if (n.type === "Identifier") {
      const decl = this.resolve(n);
      const p = decl ? this.parent(decl) : null;
      const kind = p?.type === "VariableDeclarator" ? this.parent(p)?.kind : null;
      if (p?.type === "VariableDeclarator" && p.id === decl && kind === "const" && p.init) return this.stringOf(p.init, depth + 1);
    }
    return "\u0000";
  }

  private readUrl(n: Node, base: string | null): Pick<ApiCall, "segments" | "prefixUnknown" | "external" | "tail"> {
    let s = this.stringOf(n);
    if (base !== null && !/^[a-z]+:\/\//i.test(s)) s = base.replace(/\/+$/, "") + (s.startsWith("/") ? s : `/${s}`);
    s = s.split(/[?#]/)[0]!;
    let prefixUnknown = false;
    const abs = s.match(/^(?:[a-z]+:)?\/\/([^/\u0000]*)(\/.*)?$/i);
    if (abs) {
      const host = abs[1]!.split(":")[0]!.toLowerCase();
      if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return { segments: null, prefixUnknown: false, external: true };
      s = abs[2] ?? "/";
    }
    if (s.startsWith("\u0000")) {
      prefixUnknown = true;
      s = s.replace(/^\u0000+/, "");
    }
    if (s === "") return { segments: null, prefixUnknown, external: false };
    if (!s.startsWith("/")) {
      if (s.includes("\u0000") && s.indexOf("\u0000") < s.indexOf("/")) return { segments: null, prefixUnknown, external: false };
      prefixUnknown = true;
      s = `/${s}`;
    }
    const segments = s
      .split("/")
      .filter((x) => x !== "")
      .map((x) => (x.includes("\u0000") || /^\{[^}]+\}$/.test(x) ? ":" : x));
    if (segments.length === 0) return { segments: null, prefixUnknown, external: false };
    const tail = s.match(/\/([\w-]*\w)\u0000+$/)?.[1];
    return { segments, prefixUnknown, external: false, ...(tail ? { tail } : {}) };
  }

  private methodOf(lib: "fetch" | "axios", options: Node | null): string | null {
    if (!options) return "GET";
    if (options.type !== "ObjectExpression") return null;
    const prop = options.properties.find((p: Node) => p.type === "ObjectProperty" && !p.computed && (p.key.name ?? p.key.value) === "method");
    if (!prop) return options.properties.some((p: Node) => p.type === "SpreadElement") ? null : "GET";
    const v = this.stringOf(prop.value);
    return v.includes("\u0000") ? null : v.toUpperCase();
    void lib;
  }

  private bodyOf(lib: "fetch" | "axios", from: Node | null): ApiCall["body"] {
    let obj: Node | null = null;
    if (lib === "axios") obj = from;
    else if (from?.type === "ObjectExpression") {
      const prop = from.properties.find((p: Node) => p.type === "ObjectProperty" && !p.computed && (p.key.name ?? p.key.value) === "body");
      const v = prop?.value;
      if (v && isCall(v) && isMember(v.callee) && v.callee.object.type === "Identifier" && v.callee.object.name === "JSON" && propName(v.callee) === "stringify") obj = v.arguments[0] ?? null;
    }
    if (obj?.type !== "ObjectExpression") return null;
    const keys: string[] = [];
    let complete = true;
    for (const p of obj.properties as Node[]) {
      if (p.type === "SpreadElement" || p.computed) complete = false;
      else keys.push(p.key.name ?? String(p.key.value));
    }
    return { keys, complete, line: lineOf(obj) };
  }

  // ------------------------------------------------------------ following a value

  private record(api: ApiCall, path: Step[], at: Node): void {
    const line = lineOf(at);
    const key = `${path.join(".")}@${line}`;
    if (!api.reads.some((r) => `${r.path.join(".")}@${r.line}` === key)) api.reads.push({ path, line });
  }

  private holdsResponse(api: ApiCall, decl: Node): void {
    this.responses.set(api, (this.responses.get(api) ?? new Set()).add(decl));
  }

  /** `res.ok` or `res.status` of this call's response. */
  private ofResponse(n: Node, prop: string, api: ApiCall): boolean {
    if (!isMember(n) || propName(n) !== prop || n.object.type !== "Identifier") return false;
    const decl = this.resolve(n.object);
    return decl !== null && (this.responses.get(api)?.has(decl) ?? false);
  }

  /** Does `test` say how the call went? true: holds only when it failed; false: holds always when it went well; null: neither. */
  private saysFailed(test: Node, api: ApiCall): boolean | null {
    if (test.type === "ParenthesizedExpression") return this.saysFailed(test.expression, api);
    if (this.ofResponse(test, "ok", api)) return false;
    if (test.type === "UnaryExpression" && test.operator === "!" && this.ofResponse(test.argument, "ok", api)) return true;
    if (test.type === "LogicalExpression") {
      const sides = [this.saysFailed(test.left, api), this.saysFailed(test.right, api)];
      if (test.operator === "&&" && sides.includes(true)) return true;
      if (test.operator === "||" && sides.includes(false)) return false;
      return null;
    }
    if (test.type === "BinaryExpression" && test.right.type === "NumericLiteral" && this.ofResponse(test.left, "status", api)) {
      const [op, code] = [test.operator as string, test.right.value as number];
      const good = code >= 200 && code < 300;
      if (op === "===" || op === "==") return good ? false : code >= 300 ? true : null;
      if (op === "!==" || op === "!=") return good ? true : null;
      if (op === ">=" || op === ">") return code >= 299 ? true : null;
      if (op === "<" || op === "<=") return code >= 299 ? false : null;
    }
    return null;
  }

  /** Is `n` reached only when this call failed? Then what it reads is not the answer the backend's shape describes. */
  private onFailure(n: Node, api: ApiCall): boolean {
    if (!this.responses.has(api)) return false;
    for (let cur = n, p = this.parent(n); p; cur = p, p = this.parent(p)) {
      if (p.type === "IfStatement" || p.type === "ConditionalExpression") {
        if (cur === p.consequent && this.saysFailed(p.test, api) === true) return true;
        if (cur === p.alternate && this.saysFailed(p.test, api) === false) return true;
      } else if (p.type === "LogicalExpression" && cur === p.right) {
        if (this.saysFailed(p.left, api) === (p.operator === "&&") && p.operator !== "??") return true;
      } else if (p.type === "BlockStatement" || p.type === "Program") {
        // After `if (res.ok) return ...;`
        const before = (p.body as Node[]).slice(0, Math.max(0, (p.body as Node[]).indexOf(cur)));
        const leaves = (s: Node | undefined): boolean => s?.type === "ReturnStatement" || s?.type === "ThrowStatement" || (s?.type === "BlockStatement" && leaves((s.body as Node[]).at(-1)));
        if (before.some((s) => s.type === "IfStatement" && this.saysFailed(s.test, api) === false && leaves(s.consequent))) return true;
      }
    }
    return false;
  }

  /** Follow the value of expression `n` (of kind `k`) to where it is used. */
  private track(n: Node, k: Kind, api: ApiCall, frames: Frame[], depth = 0): void {
    if (depth > 40 || this.onFailure(n, api)) return;
    const key = `${n.start}:${n.end}:${n.type}:${k.t}:${k.t === "body" ? k.path.join(".") : k.lib}:${frames.map((f) => f.callSite.start).join(",")}:${api.line}:${api.url}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);

    let cur = n;
    let p = this.parent(cur);
    // Look through await, parentheses, type assertions, `x ?? []`, `cond ? x : y`.
    while (p && (TRANSPARENT.has(p.type) || (p.type === "LogicalExpression" && p.left === cur) || (p.type === "ConditionalExpression" && p.test !== cur))) {
      cur = p;
      p = this.parent(cur);
    }
    if (!p) return;
    const next = (m: Node, kk: Kind, f = frames) => this.track(m, kk, api, f, depth + 1);

    if (p.type === "VariableDeclarator" && p.init === cur) return this.bind(p.id, k, api, frames, depth);
    if (p.type === "AssignmentExpression" && p.right === cur && p.operator === "=" && p.left.type === "Identifier") {
      const decl = this.resolve(p.left);
      if (decl && k.t === "response") this.holdsResponse(api, decl);
      if (decl) for (const ref of this.references(decl)) if (!(this.parent(ref)?.type === "AssignmentExpression" && this.parent(ref)!.left === ref)) next(ref, k);
      return;
    }
    if ((p.type === "ForOfStatement") && p.right === cur && k.t === "body") {
      this.record(api, [...k.path, "[]"], p);
      const target = p.left.type === "VariableDeclaration" ? p.left.declarations[0]?.id : p.left;
      if (target) this.bind(target, { t: "body", path: [...k.path, "[]"] }, api, frames, depth);
      return;
    }
    if (p.type === "ReturnStatement" || (p.type === "ArrowFunctionExpression" && p.body === cur)) {
      return this.returned(p.type === "ReturnStatement" ? this.enclosingFunction(p) : p, k, api, frames, depth);
    }
    if (isCall(p) && (p.arguments as Node[]).includes(cur)) {
      const index = (p.arguments as Node[]).indexOf(cur);
      const fn = p.callee.type === "Identifier" ? this.functionOf(this.resolve(p.callee)) : null;
      if (fn && fn.params[index]) this.bind(fn.params[index], k, api, frames, depth);
      return;
    }
    if (isMember(p) && p.object === cur) {
      const name = propName(p);
      const gp = this.parent(p);
      const called = isCall(gp) && gp!.callee === p;
      if (name === "then" && called) {
        const cb = gp!.arguments[0];
        if (cb && FUNCTIONS.has(cb.type) && cb.params[0]) this.bind(cb.params[0], k, api, frames, depth);
        return;
      }
      if ((name === "catch" || name === "finally") && called) return next(gp!, k);
      if (k.t === "response") {
        if (k.lib === "fetch" && name === "json" && called) return next(gp!, { t: "body", path: [] });
        if (k.lib === "axios" && name === "data") return next(p, { t: "body", path: [] });
        return;
      }
      const path = k.path;
      if (name === null) {
        if (p.computed && (p.property.type === "NumericLiteral" || p.property.type === "Identifier")) {
          this.record(api, [...path, "[]"], p);
          next(p, { t: "body", path: [...path, "[]"] });
        }
        return;
      }
      if (called && name in EACH) {
        this.record(api, [...path, "[]"], p);
        const cb = gp!.arguments[0];
        const fn = cb && FUNCTIONS.has(cb.type) ? cb : cb?.type === "Identifier" ? this.functionOf(this.resolve(cb)) : null;
        const itemParam = name === "reduce" || name === "reduceRight" ? 1 : 0;
        if (fn?.params[itemParam]) this.bind(fn.params[itemParam], { t: "body", path: [...path, "[]"] }, api, frames, depth);
        const result = EACH[name];
        if (result === "list") next(gp!, { t: "body", path });
        if (result === "item") next(gp!, { t: "body", path: [...path, "[]"] });
        return;
      }
      if (called && name in LIST_RESULT) return next(gp!, { t: "body", path: LIST_RESULT[name] === "item" ? [...path, "[]"] : path });
      if (IGNORED_PROPS.has(name)) return;
      // Code inside a shared wrapper (such as api(path)) runs for every
      // endpoint, so what it reads (often an error field) says nothing
      // about one endpoint's response. Do not count it.
      if (frames.some((f) => this.inside(p, f.fn))) return;
      this.record(api, [...path, name], p);
      return next(p, { t: "body", path: [...path, name] });
    }
  }

  /** A value returned from a function reaches the places that call it. */
  private returned(fn: Node | null, k: Kind, api: ApiCall, frames: Frame[], depth: number): void {
    if (!fn) return;
    const top = frames[frames.length - 1];
    if (top && top.fn === fn) return this.track(top.callSite, k, api, frames.slice(0, -1), depth + 1);
    // A `.then(cb)` callback: its result is the result of the .then call.
    const p = this.parent(fn);
    if (isCall(p) && p!.arguments[0] === fn && isMember(p!.callee) && propName(p!.callee) === "then") return this.track(p!, k, api, frames, depth + 1);
    for (const site of this.callSitesOf(fn)) this.track(site, k, api, frames, depth + 1);
  }

  /** A value is stored in a variable or a destructuring pattern. */
  private bind(target: Node, k: Kind, api: ApiCall, frames: Frame[], depth: number): void {
    if (target.type === "AssignmentPattern") return this.bind(target.left, k, api, frames, depth);
    if (target.type === "Identifier") {
      if (k.t === "response") this.holdsResponse(api, target);
      for (const ref of this.references(target)) this.track(ref, k, api, frames, depth + 1);
      return;
    }
    if (target.type === "ObjectPattern") {
      for (const prop of target.properties as Node[]) {
        if (prop.type === "RestElement" || prop.computed) continue;
        const key = prop.key.name ?? String(prop.key.value);
        if (k.t === "response") {
          if (k.lib === "axios" && key === "data") this.bind(prop.value, { t: "body", path: [] }, api, frames, depth);
          continue;
        }
        if (IGNORED_PROPS.has(key)) continue;
        if (frames.some((f) => this.inside(prop, f.fn))) continue;
        this.record(api, [...k.path, key], prop);
        this.bind(prop.value, { t: "body", path: [...k.path, key] }, api, frames, depth);
      }
      return;
    }
    if (target.type === "ArrayPattern" && k.t === "body") {
      for (const el of target.elements as Array<Node | null>) if (el && el.type !== "RestElement") this.bind(el, { t: "body", path: [...k.path, "[]"] }, api, frames, depth);
    }
  }
}
