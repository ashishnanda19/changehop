/**
 * Read a FastAPI backend from its code: the routes with their full paths,
 * through `include_router` in other files, and the fields of requests and
 * answers from the Pydantic classes. Python is never run. What is worked
 * out while it runs is said, not guessed.
 */
import type { Endpoint, EndpointMethod, SourceFile, Unread } from "./backend.js";
import { expressions, parsePython, pathOf, within, type Expr, type Stmt } from "./pysyntax.js";

export const usesFastApi = (text: string): boolean => /^\s*(from\s+fastapi\b|import\s+fastapi\b)/m.test(text);
/** Is it worth a look at all? */
const HAS_ROUTES = /\b(APIRouter|FastAPI|include_router|add_api_route)\b|^\s*@\w+(\.\w+)*\.(get|post|put|patch|delete|head|options|api_route)\(/m;

export interface PyField {
  /** The name in the JSON. */
  key: string;
  /** The name in the code. */
  name: string;
  type: Expr | null;
  /** It need not be sent. */
  optional: boolean;
  line: number;
  env: Env;
  vars: Vars;
}

export interface PyFields {
  /** By the name in the code. */
  fields: Map<string, PyField>;
  /** Why this may not be all of them. */
  open: string | null;
  /** Both names are taken in a request. */
  both: boolean;
}

export type ClassDef = Extract<Def, { k: "class" }>;
type ClassStmt = Stmt & { k: "class" };
export type DefStmt = Stmt & { k: "def" };
type Call = Expr & { k: "call" };
export type Def =
  | { k: "class"; stmt: ClassStmt; env: Env }
  | { k: "def"; stmt: DefStmt; env: Env }
  | { k: "value"; expr: Expr; env: Env }
  | { k: "import"; module: string; name: string | null; env: Env }
  | { k: "module"; mod: Mod }
  /** From a package that is not part of the project: "fastapi.APIRouter". */
  | { k: "outside"; path: string }
  | { k: "unknown" };

/** The names of a file or of a function in it. */
export interface Env {
  mod: Mod;
  names: Map<string, Def>;
  stars: string[];
  up: Env | null;
}

interface Mod {
  file: string;
  body: Stmt[];
  env: Env;
}

/** What stands for a type variable: `Page[Item]`. */
type Vars = Map<string, { type: Expr; env: Env; vars: Vars }>;

const parsedFiles = new Map<string, Stmt[]>();
function parsed(text: string): Stmt[] {
  let hit = parsedFiles.get(text);
  if (!hit) {
    if (parsedFiles.size > 6000) parsedFiles.clear();
    parsedFiles.set(text, (hit = parsePython(text)));
  }
  return hit;
}

const NO_VARS: Vars = new Map();
const METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const last = (path: string) => path.split(".").at(-1)!;

/** Names a list of statements gives, also inside `if`, `try` and `with`. */
function fill(env: Env, list: Stmt[], fallback = false): void {
  const put = (name: string, def: Def) => {
    if (!fallback || !env.names.has(name)) env.names.set(name, def);
  };
  for (const s of list) {
    if (s.k === "class") put(s.name, { k: "class", stmt: s, env });
    else if (s.k === "def") put(s.name, { k: "def", stmt: s, env });
    else if (s.k === "assign") {
      for (const t of s.targets) if (t.k === "name" && s.value) put(t.id, { k: "value", expr: s.value, env });
    } else if (s.k === "import") {
      if (s.names) {
        for (const n of s.names) n.name === "*" ? env.stars.push(s.module) : put(n.as, { k: "import", module: s.module, name: n.name, env });
      } else put(s.as ?? s.module.split(".")[0]!, { k: "import", module: s.as ? s.module : s.module.split(".")[0]!, name: null, env });
    } else if (s.k === "block" && s.word !== "for") fill(env, s.body, fallback || s.word === "except" || s.word === "else");
  }
}

export class PyProject {
  private mods = new Map<string, Mod>();
  private byName = new Map<string, string[]>();
  private later: ((file: string) => string | null) | null = null;
  private texts = new Map<string, string>();
  /** The files that were needed for the answer that is being worked out. */
  private used = new Set<string>();

  /** Either the files, or their names and a way to read them. */
  constructor(files: SourceFile[] | { names: string[]; read: (file: string) => string | null }) {
    if (!Array.isArray(files)) this.later = files.read;
    for (const { file, text } of Array.isArray(files) ? files : files.names.map((file) => ({ file, text: "" }))) {
      this.texts.set(file, text);
      const path = file.replace(/(\/__init__)?\.py$/, "").split("/");
      const name = path.at(-1)!;
      this.byName.set(name, [...(this.byName.get(name) ?? []), file]);
    }
  }

  mod(file: string): Mod | null {
    if (!this.texts.has(file)) return null;
    let m = this.mods.get(file);
    if (!m) {
      const text = this.later ? (this.later(file) ?? "") : this.texts.get(file)!;
      m = { file, body: parsed(text), env: null as unknown as Env };
      m.env = { mod: m, names: new Map(), stars: [], up: null };
      fill(m.env, m.body);
      this.mods.set(file, m);
    }
    return m;
  }

  /** `app.models`, `.models`, `..core.db`, seen from a file. */
  private module(name: string, from: Mod): Mod | null {
    const dots = name.match(/^\.*/)![0].length;
    const words = name.slice(dots).split(".").filter(Boolean);
    const here = from.file.split("/").slice(0, -1);
    const at = (base: string[]) => {
      const p = [...base, ...words].join("/");
      return [`${p}.py`, `${p ? `${p}/` : ""}__init__.py`].find((f) => this.texts.has(f));
    };
    if (dots) {
      const f = at(here.slice(0, here.length - dots + 1));
      return f ? this.mod(f) : null;
    }
    if (!words.length) return null;
    // Python starts at a folder that the code does not name: the nearest one that fits.
    for (let i = here.length; i >= 0; i--) {
      const f = at(here.slice(0, i));
      if (f && f !== from.file) return this.mod(f);
    }
    const tail = words.join("/");
    const all = (this.byName.get(words.at(-1)!) ?? []).filter((f) => new RegExp(`(^|/)${tail}(/__init__)?\\.py$`).test(f));
    return words.length > 1 && all.length === 1 ? this.mod(all[0]!) : null;
  }

  private lookup(env: Env, name: string, depth = 0): Def {
    if (depth > 12) return { k: "unknown" };
    for (let e: Env | null = env; e; e = e.up) {
      const hit = e.names.get(name);
      if (hit) return hit.k === "import" ? this.imported(hit, depth) : hit;
      for (const star of e.stars) {
        const m = this.module(star, e.mod);
        const d = m && this.lookup(m.env, name, depth + 1);
        if (d && d.k !== "outside" && d.k !== "unknown") return this.use(m, d);
      }
    }
    return { k: "outside", path: name };
  }

  private use(m: Mod, d: Def): Def {
    this.used.add(m.file);
    return d;
  }

  private imported(d: Def & { k: "import" }, depth: number): Def {
    if (d.name === null) {
      const m = this.module(d.module, d.env.mod);
      return m ? this.use(m, { k: "module", mod: m }) : { k: "outside", path: d.module };
    }
    const m = this.module(d.module, d.env.mod);
    const sub = () => this.module(`${d.module}${d.module.endsWith(".") ? "" : "."}${d.name}`, d.env.mod);
    // `from . import users` in the folder's own __init__.py means the file beside it.
    if (!m || m === d.env.mod) {
      const s = sub();
      return s ? this.use(s, { k: "module", mod: s }) : { k: "outside", path: `${d.module}.${d.name}` };
    }
    const own = this.lookup(m.env, d.name, depth + 1);
    if (own.k !== "outside" || own.path !== d.name) return this.use(m, own);
    const s = sub();
    return s ? this.use(s, { k: "module", mod: s }) : { k: "unknown" };
  }

  resolve(env: Env, e: Expr, depth = 0): Def {
    if (depth > 12) return { k: "unknown" };
    if (e.k === "name") return this.lookup(env, e.id, depth);
    if (e.k !== "attr") return { k: "value", expr: e, env };
    const of = this.resolve(env, e.of, depth + 1);
    if (of.k === "outside") {
      // `import a.b.c` and then `a.b.c.x`: the folders on the way need no file of their own.
      const path = pathOf(e);
      const m = path && this.module(path, env.mod);
      return m ? this.use(m, { k: "module", mod: m }) : { k: "outside", path: `${of.path}.${e.name}` };
    }
    if (of.k === "module") {
      const d = this.lookup(of.mod.env, e.name, depth + 1);
      if (d.k !== "outside" || d.path !== e.name) return d;
      const base = of.mod.file.replace(/(\/__init__)?\.py$/, "");
      const m = this.mod(`${base}/${e.name}.py`) ?? this.mod(`${base}/${e.name}/__init__.py`);
      return m ? this.use(m, { k: "module", mod: m }) : { k: "unknown" };
    }
    // `settings.API_PREFIX`, where `settings = Settings()`: the value it has when nobody sets another one.
    let cls: Def = of;
    if (of.k === "value" && of.expr.k === "call") {
      cls = this.resolve(of.env, of.expr.fn, depth + 1);
      if (cls.k === "def") {
        const back = this.returned(cls.stmt, cls.env);
        if (back?.expr.k === "call") cls = this.resolve(back.env, back.expr.fn, depth + 1);
      }
    }
    if (cls.k === "class") {
      for (const c of this.line(cls)) {
        const s = c.stmt.body.find((x) => x.k === "assign" && x.targets[0]?.k === "name" && x.targets[0].id === e.name);
        if (s?.k === "assign" && s.value) return { k: "value", expr: s.value, env: c.env };
      }
    }
    return { k: "unknown" };
  }

  /** What a small function gives back, when it is always one thing. */
  private returned(def: DefStmt, up: Env): { expr: Expr; env: Env } | null {
    const env = inner(def, up);
    const all: Expr[] = [];
    returns(def.body, all);
    if (all.length !== 1) return null;
    const e = all[0]!;
    const d = e.k === "name" ? env.names.get(e.id) : null;
    return d?.k === "value" ? { expr: d.expr, env } : { expr: e, env };
  }

  /** A class and the classes it comes from that are in the project, itself first. */
  line(c: Def & { k: "class" }, seen = new Set<Stmt>()): Array<Def & { k: "class" }> {
    if (seen.has(c.stmt)) return [];
    seen.add(c.stmt);
    return [c, ...c.stmt.bases.flatMap((b) => {
      const d = this.resolve(c.env, b.k === "sub" ? b.of : b);
      return d.k === "class" ? this.line(d, seen) : [];
    })];
  }

  /** The packages' classes at the end of the line: "pydantic.BaseModel". Null for one that could not be found. */
  roots(c: Def & { k: "class" }): Array<string | null> {
    return this.line(c).flatMap((x) => x.stmt.bases.flatMap((b) => {
      const d = this.resolve(x.env, b.k === "sub" ? b.of : b);
      return d.k === "class" ? [] : d.k === "outside" ? [d.path] : [null];
    }));
  }

  // ---------------------------------------------------------------- texts

  private text(env: Env, e: Expr | null | undefined, depth = 0): string | null {
    if (!e || depth > 6) return null;
    if (e.k === "str") {
      if (!e.parts) return e.value;
      let i = 0;
      const pieces = e.parts.map((p) => {
        const s = parsed(p.replace(/![rsa]$/, ""))[0];
        return s?.k === "expr" ? this.text(env, s.value, depth + 1) : null;
      });
      return pieces.includes(null) ? null : e.value.replace(/\u0000/g, () => pieces[i++]!);
    }
    if (e.k === "bin" && e.op === "+") {
      const [a, b] = [this.text(env, e.left, depth + 1), this.text(env, e.right, depth + 1)];
      return a === null || b === null ? null : a + b;
    }
    if (e.k === "name" || e.k === "attr") {
      const d = this.resolve(env, e);
      if (d.k !== "value" || d.expr === e) return null;
      return this.text(d.env, d.expr, depth + 1);
    }
    // `Field("/api", description=…)`, `os.getenv("PREFIX", "/api")`
    if (e.k === "call") {
      const fn = last(pathOf(e.fn) ?? "");
      if (fn === "Field") return this.text(env, e.args[0] ?? e.kw.get("default"), depth + 1);
      if (/^(getenv|get)$/.test(fn) && /environ|getenv/.test(pathOf(e.fn) ?? "")) return this.text(env, e.args[1], depth + 1);
    }
    return null;
  }

  // ---------------------------------------------------------------- routers

  private kindOf(env: Env, e: Expr, depth = 0): "FastAPI" | "APIRouter" | null {
    if (e.k !== "call" || depth > 6) return null;
    const d = this.resolve(env, e.fn);
    const names = d.k === "outside" ? [d.path] : d.k === "class" ? this.roots(d) : [];
    return names.some((n) => n && /^fastapi\b.*\bFastAPI$/.test(n)) ? "FastAPI" : names.some((n) => n && /^fastapi\b.*\bAPIRouter$/.test(n)) ? "APIRouter" : null;
  }

  /** The place where the router was made, which stands for it. */
  private router(env: Env, e: Expr | undefined, depth = 0): { at: Call; env: Env; kind: "FastAPI" | "APIRouter" } | null {
    if (!e || depth > 8) return null;
    const kind = this.kindOf(env, e);
    if (kind) return { at: e as Call, env, kind };
    if (e.k === "call") {
      const d = this.resolve(env, e.fn);
      const back = d.k === "def" ? this.returned(d.stmt, d.env) : null;
      return back ? this.router(back.env, back.expr, depth + 1) : null;
    }
    if (e.k !== "name" && e.k !== "attr") return null;
    const d = this.resolve(env, e);
    return d.k === "value" && d.expr !== e ? this.router(d.env, d.expr, depth + 1) : null;
  }

  api(): { endpoints: Endpoint[]; unread: Unread[]; files: string[] } {
    interface R {
      at: Call;
      label: string;
      file: string;
      kind: "FastAPI" | "APIRouter";
      prefix: string | null;
      into: Array<{ parent: Call; prefix: string | null }>;
      routes: number;
    }
    const routers = new Map<Call, R>();
    const unread: Unread[] = [];
    const raw: Array<{ of: Call; methods: EndpointMethod[]; path: string | null; call: Call; def: Def; env: Env; file: string; line: number }> = [];
    const files = new Set<string>();
    const add = (r: { at: Call; env: Env; kind: "FastAPI" | "APIRouter" } | null, label = "router"): R | null => {
      if (!r) return null;
      let have = routers.get(r.at);
      if (!have) {
        const p = r.at.kw.get("prefix");
        routers.set(r.at, (have = { at: r.at, label, file: r.env.mod.file, kind: r.kind, prefix: p ? this.text(r.env, p) : "", into: [], routes: 0 }));
        files.add(r.env.mod.file);
      }
      return have;
    };

    const visit = (env: Env, list: Stmt[]): void => {
      for (const s of list) {
        if (s.k === "def") {
          for (const d of s.decorators) {
            if (d.k !== "call" || d.fn.k !== "attr" || !(METHODS.has(d.fn.name) || d.fn.name === "api_route")) continue;
            const r = add(this.router(env, d.fn.of), pathOf(d.fn.of) ?? undefined);
            if (r) route(r, env, d, d.args[0] ?? d.kw.get("path"), d.fn.name === "api_route" ? d.kw.get("methods") : d.fn.name, { k: "def", stmt: s, env }, d.line);
          }
          visit(inner(s, env), s.body);
          continue;
        }
        if (s.k === "class") {
          visit(env, s.body);
          continue;
        }
        if (s.k === "block" && s.word === "for" && s.head && s.target?.k === "name") {
          const from = s.head.k === "name" || s.head.k === "attr" ? this.resolve(env, s.head) : ({ k: "value", expr: s.head, env } as Def);
          const items = from.k === "value" && (from.expr.k === "list" || from.expr.k === "tuple") ? from.expr.items : null;
          for (const item of items ?? []) {
            const one: Env = { mod: env.mod, names: new Map([[s.target.id, { k: "value", expr: item, env: (from as { env: Env }).env }]]), stars: [], up: env };
            visit(one, s.body);
          }
          if (items) continue;
        }
        for (const top of expressions(s)) for (const e of within(top)) if (e.k === "call" && e.fn.k === "attr") join(env, e, e.fn);
        if (s.k === "assign") for (const t of s.targets) if (t.k === "name" && s.value) add(this.kindOf(env, s.value) ? this.router(env, s.value) : null, t.id);
        if ("body" in s) visit(env, s.body);
      }
    };

    const route = (r: R, env: Env, call: Call, path: Expr | undefined, how: string | Expr | undefined, def: Def, line: number): void => {
      const file = env.mod.file;
      let methods: EndpointMethod[] = ["GET"];
      if (typeof how === "string") methods = [how.toUpperCase() as EndpointMethod];
      else if (how) {
        const words = how.k === "list" || how.k === "tuple" || how.k === "set" ? how.items.map((x) => this.text(env, x)) : [null];
        if (words.includes(null)) unread.push({ file, line, reason: "the methods of this route are worked out while it runs, so it may take more than the methods changehop sees." });
        methods = words.some((w) => w === null) ? ["ANY"] : words.map((w) => w!.toUpperCase() as EndpointMethod);
      }
      const at = this.text(env, path);
      if (at === null) return void unread.push({ file, line, reason: "a route has a computed path, so changehop does not know it." });
      files.add(file);
      r.routes++;
      raw.push({ of: r.at, methods, path: at, call, def, env, file, line });
    };

    const join = (env: Env, e: Call, fn: Expr & { k: "attr" }): void => {
      const file = env.mod.file;
      if (fn.name === "add_api_route") {
        const r = add(this.router(env, fn.of), pathOf(fn.of) ?? undefined);
        const target = e.args[1] ?? e.kw.get("endpoint");
        if (r) route(r, env, e, e.args[0] ?? e.kw.get("path"), e.kw.get("methods"), target ? this.resolve(env, target) : { k: "unknown" }, e.line);
        return;
      }
      if (fn.name !== "include_router" && fn.name !== "mount") return;
      const parent = add(this.router(env, fn.of), pathOf(fn.of) ?? undefined);
      if (!parent) return;
      files.add(file);
      const what = fn.name === "mount" ? (e.args[1] ?? e.kw.get("app")) : (e.args[0] ?? e.kw.get("router"));
      const child = add(this.router(env, what), pathOf(what) ?? undefined);
      if (!child) {
        // Something else is mounted, such as a folder of files.
        if (fn.name === "include_router") {
          const d = what && (what.k === "name" || what.k === "attr") ? this.resolve(env, what) : null;
          const name = (what && pathOf(what)) ?? "a router";
          unread.push({ file, line: e.line, reason: d?.k === "outside" ? `${name} comes from a package, so changehop does not know the paths of its routes; they are passed in from somewhere it does not read.` : `which router is included here (${name}) is computed, so changehop cannot tell the paths of its routes.` });
        }
        return;
      }
      const given = fn.name === "mount" ? (e.args[0] ?? e.kw.get("path")) : e.kw.get("prefix");
      const prefix = given ? this.text(env, given) : "";
      if (prefix === null) unread.push({ file, line: e.line, reason: `${child.label} is included under a computed prefix, so changehop cannot tell the paths of its routes.` });
      if (!child.into.some((x) => x.parent === parent.at && x.prefix === prefix)) child.into.push({ parent: parent.at, prefix });
    };

    for (const [file, text] of this.texts) {
      if (!HAS_ROUTES.test(text)) continue;
      const m = this.mod(file)!;
      visit(m.env, m.body);
    }
    // Where prefixes, router classes and routers themselves come from.
    if (raw.length) for (const f of this.used) files.add(f);

    const paths = new Map<Call, string[]>();
    const pathsOf = (r: R, seen: Set<Call>): string[] => {
      const known = paths.get(r.at);
      if (known) return known;
      if (seen.has(r.at) || r.prefix === null) return [];
      const own = r.prefix;
      const under = r.into.flatMap((x) => (x.prefix === null ? [] : pathsOf(routers.get(x.parent)!, new Set([...seen, r.at])).map((p) => p + x.prefix + own)));
      const out = [...new Set(r.kind === "FastAPI" && !r.into.length ? [own] : r.into.length ? under : [own])];
      if (!seen.size) paths.set(r.at, out);
      return out;
    };
    for (const r of routers.values()) {
      if (!r.routes && !r.into.length) continue;
      if (r.prefix === null) unread.push({ file: r.file, line: r.at.line, reason: `${r.label} has a computed prefix, so changehop cannot tell the paths of its routes.` });
      else if (r.kind === "APIRouter" && !r.into.length) unread.push({ file: r.file, line: r.at.line, reason: `router "${r.label}" in ${r.file} is never mounted where changehop can see, so its routes are listed without a prefix.` });
    }

    const endpoints: Endpoint[] = [];
    const known = new Set<string>();
    for (const x of raw) {
      const all = pathsOf(routers.get(x.of)!, new Set());
      if (!all.length) continue;
      this.used = new Set([x.file]);
      const answer = this.answer(x.env, x.call, x.def, x.methods[0]!);
      const request = this.request(x.env, x.def, x.methods[0]!);
      const deps = [...this.used].sort();
      for (const d of deps) files.add(d);
      const end = x.def.k === "def" && x.def.env.mod.file === x.file ? x.def.stmt.endLine : x.line;
      for (const base of all) {
        for (const method of x.methods) {
          // `{path:path}` takes slashes, too.
          const path = (base + x.path).replace(/\{(\w+):path\}/g, "*$1").replace(/\{(\w+)(:\w+)?\}/g, "{$1}") || "/";
          // The first one that fits answers.
          if (known.has(`${method} ${path}`)) continue;
          known.add(`${method} ${path}`);
          endpoints.push({ method, path, file: x.file, line: x.line, endLine: end, ...answer, request, deps, typed: true });
        }
      }
    }
    return { endpoints, unread, files: [...files].sort() };
  }

  // ---------------------------------------------------------------- answers and requests

  private answer(env: Env, call: Call, def: Def, method: string): { response: string | null; why: string | null } {
    const no = (why: string) => ({ response: null, why });
    const status = call.kw.get("status_code");
    if (method === "HEAD" || (status && (status.k === "num" ? status.value === "204" : /204/.test(pathOf(status) ?? "")))) return { response: "none", why: null };
    const model = call.kw.get("response_model");
    if (call.kw.has("response_model_include") || call.kw.has("response_model_exclude")) return no("the route leaves out some of the answer's fields (response_model_include or response_model_exclude)");
    const fewer = ["response_model_exclude_none", "response_model_exclude_unset", "response_model_exclude_defaults"].some((k) => pathOf(call.kw.get(k) ?? null) === "True");
    const names = pathOf(call.kw.get("response_model_by_alias") ?? null) === "False";
    const none = pathOf(model ?? null) === "None";
    const type = model && !none ? { e: model, env } : def.k === "def" && def.stmt.returns && !none ? { e: def.stmt.returns, env: def.env } : null;
    if (type) {
      const path = pathOf(type.e);
      if (path === "None") return { response: "none", why: null };
      const shape = this.shape(type.env, type.e, { way: "out", fewer, names }, 0, NO_VARS, []);
      if (shape.text !== null) return /^\{|^Array</.test(shape.text) ? { response: shape.text, why: null } : no(`its answer is declared as ${path ?? shape.text}, which names no fields`);
      return no(shape.why);
    }
    if (def.k !== "def") return no("changehop could not find the function that answers");
    return this.said(def);
  }

  /** No type is given: what the function returns, when it is written out there. */
  private said(def: Def & { k: "def" }): { response: string | null; why: string | null } {
    const all: Expr[] = [];
    returns(def.stmt.body, all);
    const env = inner(def.stmt, def.env);
    const why = "the route gives no type for its answer (response_model), and what it returns is not written out there";
    if (!all.length) return { response: null, why };
    const shapes = new Set(all.map((e) => this.written(env, e, 0)));
    const one = [...shapes][0]!;
    return shapes.size === 1 && one && /^\{|^Array<\{/.test(one) ? { response: one, why: null } : { response: null, why };
  }

  private written(env: Env, e: Expr, depth: number): string | null {
    if (depth > 4) return "unknown";
    if (e.k === "await") return "unknown";
    if (e.k === "str") return "string";
    if (e.k === "num") return "number";
    if (e.k === "name" && /^(True|False)$/.test(e.id)) return "boolean";
    if (e.k === "list" && e.items.length) return `Array<${this.written(env, e.items[0]!, depth + 1) ?? "unknown"}>`;
    if (e.k === "comp" && e.kind === "list") return `Array<${this.written(env, e.of, depth + 1) ?? "unknown"}>`;
    if (e.k === "dict") {
      const parts: string[] = [];
      for (const { key, value } of e.entries) {
        if (key?.k !== "str" || key.parts) return depth ? "unknown" : null;
        parts.push(`${quoted(key.value)}: ${this.written(env, value, depth + 1) ?? "unknown"}`);
      }
      return parts.length ? `{ ${parts.join("; ")} }` : depth ? "unknown" : null;
    }
    if (e.k === "call") {
      const d = this.resolve(env, e.fn);
      if (d.k === "class") return this.shape(env, e.fn, { way: "out", fewer: false, names: false }, depth, NO_VARS, []).text;
    }
    if (e.k === "name" && depth === 0) {
      // Set once, with everything in it. `d["x"] = …` later would change it.
      const d = env.names.get(e.id);
      if (d?.k === "value" && (d.expr.k === "dict" || d.expr.k === "comp") && !this.changed(env, e.id)) return this.written(env, d.expr, depth);
      return null;
    }
    return "unknown";
  }

  /** Is this name of a function set again, or what it holds changed in place? */
  private changed(env: Env, name: string): boolean {
    const def = BODY.get(env);
    return !def || changes(def.body, name);
  }

  private request(env: Env, def: Def, method: string): string | null {
    if (def.k !== "def") return null;
    const body: Array<{ name: string; type: Expr; env: Env; embed: boolean; optional: boolean }> = [];
    let other = false;
    for (const p of def.stmt.params) {
      if (p.name === "self" || p.star) continue;
      let type = p.type;
      let mark: Expr | null = p.value?.k === "call" ? p.value : null;
      // `CurrentUser = Annotated[User, Depends(get_user)]`
      for (let i = 0; i < 4 && type; i++) {
        if (type.k === "name" || type.k === "attr") {
          const d = this.resolve(def.env, type);
          if (d.k !== "value" || (d.expr.k !== "sub" && d.expr.k !== "name")) break;
          type = d.expr;
          continue;
        }
        if (type.k !== "sub" || last(pathOf(type.of) ?? "") !== "Annotated" || type.index.k !== "tuple") break;
        mark = type.index.items.find((x) => x.k === "call" && MARKS.test(last(pathOf(x.fn) ?? ""))) ?? mark;
        type = type.index.items[0] ?? null;
      }
      const how = mark?.k === "call" ? last(pathOf(mark.fn) ?? "") : null;
      if (how && /^(Query|Path|Header|Cookie)$/.test(how)) continue;
      const plain = type && pathOf(type);
      if ((how && /^(Depends|Security|File|Form)$/.test(how)) || (plain && /(^|\.)(Request|UploadFile)$/.test(plain))) {
        other = true;
        continue;
      }
      if (!type) continue;
      const model = this.modelIn(def.env, type);
      if (!model && how !== "Body") {
        // A plain list or dict is taken from the body, too.
        if (/^(dict|Dict|list|List)$/.test(last(pathOf(type.k === "sub" ? type.of : type) ?? "")) && method !== "GET") return null;
        continue;
      }
      body.push({ name: p.name, type, env: def.env, embed: mark?.k === "call" && pathOf(mark.kw.get("embed") ?? null) === "True", optional: Boolean(p.value) && !(mark?.k === "call" && (!mark.args[0] || isDots(mark.args[0]))) });
    }
    if (!body.length) return other ? null : "none";
    const way = { way: "in" as const, fewer: false, names: false };
    if (body.length === 1 && !body[0]!.embed) {
      const s = this.shape(env === def.env ? env : def.env, body[0]!.type, way, 0, NO_VARS, []);
      return s.text?.startsWith("{") ? s.text : null;
    }
    return `{ ${body.map((b) => `${quoted(b.name)}${b.optional ? "?" : ""}: ${this.shape(b.env, b.type, way, 1, NO_VARS, []).text ?? "unknown"}`).join("; ")} }`;
  }

  /** Is this a class with fields, or one of them, or nothing? */
  private modelIn(env: Env, type: Expr): boolean {
    if (type.k === "bin" && type.op === "|") return this.modelIn(env, type.left) || this.modelIn(env, type.right);
    if (type.k === "sub") {
      const items = type.index.k === "tuple" ? type.index.items : [type.index];
      const d = this.resolve(env, type.of);
      return d.k === "class" ? this.isModel(d) : items.some((x) => this.modelIn(env, x));
    }
    if (type.k !== "name" && type.k !== "attr") return false;
    const d = this.resolve(env, type);
    return d.k === "class" && this.isModel(d);
  }

  isModel(c: Def & { k: "class" }): boolean {
    return this.roots(c).some((r) => r && /(^|\.)(BaseModel|SQLModel|BaseSettings|RootModel|TypedDict)$/.test(r)) || c.stmt.decorators.some((d) => /(^|\.)dataclass$/.test(pathOf(d.k === "call" ? d.fn : d) ?? ""));
  }

  // ---------------------------------------------------------------- classes with fields

  fields(c: Def & { k: "class" }, way: Way, vars: Vars = NO_VARS): PyFields | null {
    if (!this.isModel(c)) return null;
    const line = this.line(c);
    let open: string | null = null;
    if (this.roots(c).some((r) => r === null || !HARMLESS.test(r))) open = `${c.stmt.name} comes from a class changehop could not find`;
    if (this.roots(c).some((r) => r && /(^|\.)RootModel$/.test(r))) open = `${c.stmt.name} is a RootModel`;
    const config = { alias: null as string | null, extra: false, both: false };
    const setting = (env: Env, name: string, value: Expr) => {
      if (name === "alias_generator") config.alias = pathOf(value) === "None" ? null : last(pathOf(value) ?? (value.k === "call" ? (pathOf(value.kw.get(way.way === "out" ? "serialization_alias" : "validation_alias") ?? value.kw.get("alias") ?? null) ?? "") : "")) || "?";
      if (name === "extra") config.extra = (this.text(env, value) ?? pathOf(value) ?? "").endsWith("allow");
      if (/^(populate_by_name|validate_by_name|allow_population_by_field_name)$/.test(name)) config.both = pathOf(value) === "True";
    };
    // From the first parent to the class itself: the last word counts.
    const chain = [...line].reverse();
    for (const k of chain) {
      for (const s of k.stmt.body) {
        if (s.k === "assign" && s.targets[0]?.k === "name" && s.targets[0].id === "model_config" && s.value) {
          if (s.value.k === "call") for (const [n, v] of s.value.kw) setting(k.env, n, v);
          if (s.value.k === "dict") for (const x of s.value.entries) if (x.key?.k === "str") setting(k.env, x.key.value, x.value);
        }
        if (s.k === "class" && s.name === "Config") for (const x of s.body) if (x.k === "assign" && x.targets[0]?.k === "name" && x.value) setting(k.env, x.targets[0].id, x.value);
      }
      for (const [n, v] of k.stmt.kw) setting(k.env, n, v);
    }
    if (config.extra) open ??= `${c.stmt.name} takes any other field, too (extra="allow")`;
    const camel = config.alias && /camel/i.test(config.alias);
    if (config.alias && !camel) open ??= `${c.stmt.name} makes its names with a function of its own (${config.alias})`;
    const fields = new Map<string, PyField>();
    let renamed = false;
    for (const k of chain) {
      const own = this.varsOf(c, k, vars);
      for (const s of k.stmt.body) {
        if (s.k === "assign" && s.type && s.targets[0]?.k === "name") {
          const name = s.targets[0].id;
          if (name.startsWith("_") || name === "model_config" || /^(ClassVar|InitVar)$/.test(last(pathOf(s.type.k === "sub" ? s.type.of : s.type) ?? ""))) continue;
          let mark: Call | null = s.value?.k === "call" && /^(Field|PrivateAttr|Relationship|field)$/.test(last(pathOf(s.value.fn) ?? "")) ? s.value : null;
          let type: Expr = s.type;
          if (type.k === "sub" && last(pathOf(type.of) ?? "") === "Annotated" && type.index.k === "tuple") {
            mark ??= (type.index.items.find((x) => x.k === "call" && last(pathOf(x.fn) ?? "") === "Field") as Call | undefined) ?? null;
            type = type.index.items[0]!;
          }
          const kind = mark && last(pathOf(mark.fn) ?? "");
          if (kind === "PrivateAttr") continue;
          if (kind === "Relationship" || (way.way === "out" && pathOf(mark?.kw.get("exclude") ?? null) === "True")) {
            fields.delete(name);
            continue;
          }
          const word = (key: string) => (mark?.kw.has(key) ? (this.text(k.env, mark.kw.get(key)) ?? "\u0000") : null);
          const alias = (way.way === "out" ? word("serialization_alias") : word("validation_alias")) ?? word("alias");
          if (alias === "\u0000") open ??= `the name of ${c.stmt.name}.${name} is worked out while it runs`;
          const key = way.names ? name : (alias ?? (camel ? toCamel(name) : name));
          if (key !== name) renamed = true;
          const first = mark?.args[0] ?? mark?.kw.get("default");
          const given = mark && s.value === mark ? Boolean(mark.kw.get("default_factory")) || (first !== undefined && !isDots(first)) : Boolean(s.value) && !isDots(s.value!);
          // `x: int | None` without a value must be sent to Pydantic 2 and need not be to Pydantic 1.
          const optional = way.way === "out" ? way.fewer : given || mayBeNone(type);
          fields.set(name, { key, name, type, optional, line: s.line, env: k.env, vars: own });
        } else if (s.k === "assign" && !s.type && s.targets[0]?.k === "name" && fields.has(s.targets[0].id)) {
          fields.set(s.targets[0].id, { ...fields.get(s.targets[0].id)!, optional: way.way === "out" ? way.fewer : true });
        } else if (s.k === "def" && way.way === "out") {
          const marks = s.decorators.map((d) => last(pathOf(d.k === "call" ? d.fn : d) ?? ""));
          if (marks.includes("computed_field")) fields.set(s.name, { key: camel && !way.names ? toCamel(s.name) : s.name, name: s.name, type: s.returns, optional: false, line: s.line, env: k.env, vars: own });
          if (marks.includes("model_serializer")) open ??= `${c.stmt.name} writes its JSON with a function of its own (model_serializer)`;
        } else if (s.k === "def" && way.way === "in" && s.decorators.some((d) => d.k === "call" && last(pathOf(d.fn) ?? "") === "model_validator" && this.text(k.env, d.kw.get("mode")) === "before")) {
          // It may turn other fields into these before they are checked.
          open ??= `${c.stmt.name} changes what comes in before it is checked (model_validator)`;
        }
      }
    }
    return { fields, open, both: config.both && renamed };
  }

  /** `class ItemPage(Page[Item])`: what `T` stands for in `Page`. */
  private varsOf(c: Def & { k: "class" }, of: Def & { k: "class" }, vars: Vars): Vars {
    if (c.stmt === of.stmt) return vars;
    for (const b of c.stmt.bases) {
      const d = this.resolve(c.env, b.k === "sub" ? b.of : b);
      if (d.k !== "class") continue;
      const next = b.k === "sub" ? this.bind(d, b, c.env, vars) : NO_VARS;
      if (this.line(d).some((x) => x.stmt === of.stmt)) return this.varsOf(d, of, next);
    }
    return NO_VARS;
  }

  private bind(c: Def & { k: "class" }, sub: Expr & { k: "sub" }, env: Env, vars: Vars): Vars {
    const given = sub.index.k === "tuple" ? sub.index.items : [sub.index];
    const names = c.stmt.bases.flatMap((b) => (b.k === "sub" && /(^|\.)(Generic|Protocol)$/.test(pathOf(b.of) ?? "") ? (b.index.k === "tuple" ? b.index.items : [b.index]) : [])).map((x) => (x.k === "name" ? x.id : ""));
    // `class Page(BaseModel, Generic[T])`; or the letters of a generic parent, in their order.
    const free = c.stmt.letters ?? (names.length ? names : c.stmt.bases.flatMap((b) => (b.k === "sub" ? (b.index.k === "tuple" ? b.index.items : [b.index]) : [])).flatMap((x) => (x.k === "name" ? [x.id] : [])));
    return new Map(free.flatMap((n, i) => (given[i] ? [[n, { type: given[i]!, env, vars }] as const] : [])));
  }

  /** A type as the words of TypeScript; `text` null: it has fields that are not all known. */
  shape(env: Env, type: Expr, way: Way, depth: number, vars: Vars, on: Stmt[]): { text: string | null; why: string } {
    const ok = (text: string) => ({ text, why: "" });
    const inside = (e: Expr, d = depth) => this.shape(env, e, way, d, vars, on).text ?? "unknown";
    if (type.k === "str") {
      const s = parsed(type.value)[0];
      return s?.k === "expr" ? this.shape(env, s.value, way, depth, vars, on) : ok("unknown");
    }
    if (type.k === "bin" && type.op === "|") return this.either(env, flat(type), way, depth, vars, on);
    if (type.k === "sub") {
      const items = type.index.k === "tuple" ? type.index.items : [type.index];
      const d = this.resolve(env, type.of);
      if (d.k === "class") return this.classShape(d, way, depth, this.bind(d, type, env, vars), on);
      const name = last(d.k === "outside" ? d.path : (pathOf(type.of) ?? ""));
      if (name === "Optional") return this.either(env, [...items, { k: "name", id: "None", line: type.line }], way, depth, vars, on);
      if (name === "Union") return this.either(env, items, way, depth, vars, on);
      if (name === "Annotated") return this.shape(env, items[0]!, way, depth, vars, on);
      if (name === "Literal") return ok(items.every((x) => x.k === "str" && !x.parts) ? items.map((x) => JSON.stringify((x as { value: string }).value)).join(" | ") : "unknown");
      if (/^(list|List|set|Set|frozenset|FrozenSet|Sequence|Iterable|Collection|tuple|Tuple)$/.test(name)) return items.length === 1 || (items.length === 2 && isDots(items[1]!)) ? ok(`Array<${inside(items[0]!, depth + (depth ? 1 : 0))}>`) : ok("Array<unknown>");
      return ok("unknown");
    }
    if (type.k !== "name" && type.k !== "attr") return ok("unknown");
    const bound = type.k === "name" ? vars.get(type.id) : undefined;
    if (bound) return this.shape(bound.env, bound.type, way, depth, bound.vars, on);
    const d = this.resolve(env, type);
    if (d.k === "class") return this.classShape(d, way, depth, NO_VARS, on);
    if (d.k === "value" && d.expr !== type && depth < 12) return d.expr.k === "call" ? ok("unknown") : this.shape(d.env, d.expr, way, depth + (depth ? 1 : 0), NO_VARS, on);
    return ok(PLAIN[last(d.k === "outside" ? d.path : (pathOf(type) ?? ""))] ?? "unknown");
  }

  private either(env: Env, items: Expr[], way: Way, depth: number, vars: Vars, on: Stmt[]): { text: string | null; why: string } {
    const real = items.filter((x) => pathOf(x) !== "None");
    if (real.length !== 1) return { text: "unknown", why: "" };
    const s = this.shape(env, real[0]!, way, depth, vars, on);
    return s.text === null || s.text === "unknown" || real.length === items.length ? s : { text: `${s.text} | null`, why: "" };
  }

  private classShape(c: Def & { k: "class" }, way: Way, depth: number, vars: Vars, on: Stmt[]): { text: string | null; why: string } {
    const roots = this.roots(c);
    if (roots.some((r) => r && /(^|\.)(StrEnum)$/.test(r)) || (roots.some((r) => r && /(^|\.)Enum$/.test(r)) && roots.includes("str"))) return { text: "string", why: "" };
    if (roots.some((r) => r && /(^|\.)(IntEnum|IntFlag)$/.test(r))) return { text: "number", why: "" };
    const name = c.stmt.name;
    if (depth > 3 || on.includes(c.stmt)) return { text: name, why: "" };
    const f = this.fields(c, way, vars);
    if (!f) return { text: null, why: `${name} is not a Pydantic class changehop can read` };
    if (f.open || (way.way === "in" && f.both)) return depth ? { text: name, why: "" } : { text: null, why: f.open ?? `${name} takes two names for a field` };
    if (!f.fields.size) return depth ? { text: name, why: "" } : { text: null, why: `${name} has no fields` };
    const parts = [...f.fields.values()].map((x) => `${quoted(x.key)}${x.optional ? "?" : ""}: ${x.type ? (this.shape(x.env, x.type, way, depth + 1, x.vars, [...on, c.stmt]).text ?? "unknown") : "unknown"}`);
    const text = `{ ${parts.join("; ")} }`;
    // Far inside, a very large thing is only named.
    return { text: depth > 1 && text.length > 1500 ? name : text, why: "" };
  }
}

export interface Way {
  way: "in" | "out";
  /** Fields that are empty or not set are left out. */
  fewer: boolean;
  /** The names of the code, not the other ones. */
  names: boolean;
}

const MARKS = /^(Depends|Security|Query|Path|Header|Cookie|Body|File|Form)$/;
const PLAIN: Record<string, string> = {
  str: "string", bytes: "string", EmailStr: "string", HttpUrl: "string", AnyUrl: "string", AnyHttpUrl: "string", UUID: "string", UUID1: "string", UUID3: "string", UUID4: "string", UUID5: "string",
  datetime: "string", date: "string", time: "string", timedelta: "string", Path: "string", SecretStr: "string", AwareDatetime: "string", NaiveDatetime: "string",
  int: "number", float: "number", PositiveInt: "number", NonNegativeInt: "number", PositiveFloat: "number", NonNegativeFloat: "number", bool: "boolean", StrictBool: "boolean", StrictStr: "string", StrictInt: "number",
  list: "Array<unknown>", List: "Array<unknown>", set: "Array<unknown>", None: "null",
};

/** Parents that add no fields. */
const HARMLESS = /(^|\.)(BaseModel|SQLModel|BaseSettings|RootModel|TypedDict|Generic|Protocol|ABC|object|Enum|StrEnum|str|int)$/;
const isDots = (e: Expr): boolean => e.k === "other" || (e.k === "name" && (e.id === "..." || e.id === "Ellipsis"));
const quoted = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key));
const toCamel = (s: string) => s.replace(/(?<=[A-Za-z0-9])_+([a-z0-9])/gi, (_, c: string) => c.toUpperCase());
export const flat = (e: Expr): Expr[] => (e.k === "bin" && e.op === "|" ? [...flat(e.left), ...flat(e.right)] : [e]);
function mayBeNone(type: Expr): boolean {
  if (type.k === "bin") return flat(type).some((x) => pathOf(x) === "None");
  return type.k === "sub" && (last(pathOf(type.of) ?? "") === "Optional" || (last(pathOf(type.of) ?? "") === "Union" && type.index.k === "tuple" && type.index.items.some((x) => pathOf(x) === "None")));
}

/** The names inside a function. Its parameters hide the ones outside. */
const BODY = new WeakMap<Env, DefStmt>();
const INNER = new WeakMap<Stmt, WeakMap<Env, Env>>();
export function inner(def: DefStmt, up: Env): Env {
  let byUp = INNER.get(def);
  if (!byUp) INNER.set(def, (byUp = new WeakMap()));
  let env = byUp.get(up);
  if (!env) {
    env = { mod: up.mod, names: new Map(def.params.map((p) => [p.name, { k: "unknown" } as Def])), stars: [], up };
    fill(env, def.body);
    byUp.set(up, env);
    BODY.set(env, def);
  }
  return env;
}

function returns(list: Stmt[], out: Expr[]): void {
  for (const s of list) {
    if (s.k === "return" && s.value) out.push(s.value);
    else if (s.k === "block") returns(s.body, out);
  }
}

function changes(list: Stmt[], name: string): boolean {
  let times = 0;
  const look = (all: Stmt[]): boolean =>
    all.some((s) => {
      if (s.k === "assign") {
        if (s.targets.some((t) => t.k === "sub" && t.of.k === "name" && t.of.id === name)) return true;
        if (s.targets.some((t) => t.k === "name" && t.id === name) && ++times > 1) return true;
      }
      for (const top of expressions(s)) for (const e of within(top)) if (e.k === "call" && ((e.fn.k === "attr" && e.fn.of.k === "name" && e.fn.of.id === name) || e.args.some((a) => a.k === "name" && a.id === name))) return true;
      return "body" in s && s.k !== "class" && look(s.body);
    });
  return look(list);
}

export function readFastApi(files: SourceFile[]): { endpoints: Endpoint[]; unread: Unread[]; files: string[] } {
  if (!files.some((f) => HAS_ROUTES.test(f.text) && usesFastApi(f.text))) return { endpoints: [], unread: [], files: [] };
  return new PyProject(files).api();
}
