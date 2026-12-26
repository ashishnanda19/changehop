/**
 * Python: `order.total`, where it is known which class `order` is, and that
 * class has no `total`. Classes can get names in ways nobody can read, so a
 * finding only counts where the class of the one who wrote the line had it.
 */
import { flat, inner, type ClassDef, type DefStmt, type Env, type PyProject } from "../fastapi.js";
import { expressions, pathOf, within, type Expr, type Stmt } from "../pysyntax.js";
import type { Facts, Found } from "./facts.js";
import type { Tree } from "./repo.js";


interface Attributes {
  names: Map<string, number>;
  /** Fields a Pydantic class or a dataclass must be given; null when they are not all known. */
  needs: string[] | null;
  /** The packages' classes it comes from: when they are others, it may have other names. */
  from: string;
}

const kept = new WeakMap<PyProject, Map<Stmt, Attributes>>();

function attributes(p: PyProject, c: ClassDef): Attributes {
  let known = kept.get(p);
  if (!known) kept.set(p, (known = new Map()));
  const hit = known.get(c.stmt);
  if (hit) return hit;
  const names = new Map<string, number>();
  const put = (name: string, line: number) => names.has(name) || names.set(name, line);
  const own = (list: Stmt[], self: string | null): void => {
    for (const s of list) {
      if (s.k === "def") {
        if (!self) put(s.name, s.line);
        own(s.body, self ?? s.params[0]?.name ?? "self");
      } else if (s.k === "class") {
        if (!self) put(s.name, s.line);
      } else {
        if (s.k === "assign") {
          for (const t of s.targets.flatMap((x) => (x.k === "tuple" || x.k === "list" ? x.items : [x]))) {
            if (!self && t.k === "name") put(t.id, s.line);
            else if (self && t.k === "attr" && t.of.k === "name" && t.of.id === self) put(t.name, s.line);
          }
        }
        if ("body" in s) own(s.body, self);
      }
    }
  };
  for (const x of p.line(c)) own(x.stmt.body, null);
  const f = p.fields(c, { way: "in", fewer: false, names: true });
  const out = { names, needs: f && !f.open ? [...f.fields.values()].filter((x) => !x.optional).map((x) => x.name) : null, from: [...new Set(p.roots(c).map(String))].sort().join(" ") };
  known.set(c.stmt, out);
  return out;
}

export function pyFields(facts: Facts, tree: Tree, file: string): Found[] {
  const p = facts.python(tree);
  const mod = p.mod(file);
  if (!mod) return [];
  const out: Found[] = [];
  /** The same class in another tree. */
  const there = (other: Tree, c: ClassDef): Attributes | null => {
    const m = facts.python(other).mod(c.env.mod.file);
    const d = m?.env.names.get(c.stmt.name);
    return d?.k === "class" ? attributes(facts.python(other), d) : null;
  };
  const where = (c: ClassDef) => (c.env.mod.file === file ? "" : ` (${c.env.mod.file}:${c.stmt.line})`);
  const missing = (c: ClassDef, name: string, line: number, how: string) => {
    const a = attributes(p, c);
    if (a.names.has(name) || c.env.mod.env.names.get(c.stmt.name)?.k !== "class") return;
    out.push({
      level: "break", kind: "py-field", file, line, key: `pyfield ${file} ${c.stmt.name} ${name}`, thing: `pyfield ${c.env.mod.file} ${c.stmt.name} ${name}`,
      message: `${how} "${name}" ${how === "reads" ? "from" : "to"} ${c.stmt.name}, which has no such field${where(c)}.`,
      holds: (user) => ((u) => u !== null && u.names.has(name) && u.from === a.from)(there(user, c)),
      cause: (user) => ((at) => `took "${name}" out of ${c.stmt.name}${at ? ` (it was at line ${at})` : ""}`)(there(user, c)?.names.get(name)),
    });
  };

  const classAt = (env: Env, e: Expr): ClassDef | null => {
    if (e.k !== "name" && e.k !== "attr") return null;
    const d = p.resolve(env, e);
    return d.k === "class" ? d : null;
  };
  /** The class a value of this type has: `Order`, `Order | None`, `Annotated[Order, …]`. */
  const ofType = (env: Env, type: Expr | null, depth = 0): ClassDef | null => {
    if (!type || depth > 5) return null;
    const real = flat(type).filter((x) => pathOf(x) !== "None");
    if (type.k === "bin") return real.length === 1 ? ofType(env, real[0]!, depth + 1) : null;
    if (type.k === "sub") {
      const what = pathOf(type.of)?.split(".").at(-1);
      const first = type.index.k === "tuple" ? type.index.items[0] : type.index;
      return what === "Optional" || what === "Annotated" ? ofType(env, first ?? null, depth + 1) : classAt(env, type.of);
    }
    const d = type.k === "name" || type.k === "attr" ? p.resolve(env, type) : null;
    return d?.k === "class" ? d : d?.k === "value" && d.expr.k === "sub" ? ofType(d.env, d.expr, depth + 1) : null;
  };
  const ofItems = (env: Env, type: Expr | null): ClassDef | null => (type?.k === "sub" && /(^|\.)(list|List|Sequence|Iterable|set|tuple|Tuple)$/.test(pathOf(type.of) ?? "") ? ofType(env, type.index.k === "tuple" ? type.index.items[0]! : type.index) : null);

  type Known = Map<string, ClassDef | null>;
  const lists = new WeakMap<Known, Map<string, ClassDef>>();
  const ofValue = (env: Env, known: Known, e: Expr): ClassDef | null => {
    if (e.k === "await") return ofValue(env, known, e.of);
    if (e.k === "name") return known.get(e.id) ?? null;
    if (e.k !== "call") return null;
    const c = classAt(env, e.fn);
    if (c) return c;
    const d = e.fn.k === "name" || e.fn.k === "attr" ? p.resolve(env, e.fn) : null;
    return d?.k === "def" && !d.stmt.decorators.length ? ofType(d.env, d.stmt.returns) : null;
  };

  const read = (env: Env, known: Known, list: Stmt[], cls: ClassDef | null): void => {
    for (const s of list) {
      for (const top of expressions(s)) {
        for (const e of within(top)) {
          if (e.k === "attr" && !e.name.startsWith("__")) {
            const c = e.of.k === "name" ? (known.has(e.of.id) ? known.get(e.of.id)! : classAt(env, e.of)) : null;
            // Assigning makes the name.
            if (c && !(s.k === "assign" && s.targets.includes(e))) missing(c, e.name, e.line, "reads");
          }
          if (e.k === "call" && !e.more) {
            const c = classAt(env, e.fn);
            if (!c || !p.isModel(c)) continue;
            for (const name of e.kw.keys()) missing(c, name, e.line, "gives");
            const a = attributes(p, c);
            const lacks = e.args.length ? [] : (a.needs ?? []).filter((n) => !e.kw.has(n));
            if (lacks.length && c.env.mod.env.names.get(c.stmt.name)?.k === "class") {
              out.push({
                level: "break", kind: "py-missing", file, line: e.line, key: `pymissing ${file} ${c.stmt.name} ${lacks.join()}`, thing: `pymissing ${c.env.mod.file} ${c.stmt.name} ${lacks.join()}`,
                message: `makes ${c.stmt.name} without ${lacks.map((n) => `"${n}"`).join(", ")}, which it needs${where(c)}.`,
                holds: (user) => ((u) => u?.needs !== null && u !== null && lacks.every((n) => !u.needs!.includes(n)))(there(user, c)),
                cause: () => `made ${lacks.map((n) => `"${n}"`).join(", ")} a field that ${c.stmt.name} needs`,
              });
            }
          }
        }
      }
      if (s.k === "class") read(env, known, s.body, { k: "class", stmt: s, env });
      else if (s.k === "def") read(inner(s as DefStmt, env), names(inner(s as DefStmt, env), known, s as DefStmt, cls), s.body, null);
      else if (s.k === "block") {
        const item = s.word === "for" && s.target?.k === "name" && s.head?.k === "name" ? lists.get(known)?.get(s.head.id) : undefined;
        if (s.target?.k === "name") {
          const before = known.get(s.target.id);
          known.set(s.target.id, item ?? null);
          read(env, known, s.body, cls);
          if (before) known.set(s.target.id, before);
        } else read(env, known, s.body, cls);
      }
    }
  };

  /** What the names in a function are: its parameters, and what is set once. */
  const names = (env: Env, up: Known, def: DefStmt, cls: ClassDef | null): Known => {
    const known: Known = new Map(up);
    const many = new Map<string, ClassDef>();
    lists.set(known, many);
    def.params.forEach((x, i) => {
      known.set(x.name, i === 0 && cls && !x.type && !def.decorators.some((d) => pathOf(d) === "staticmethod") ? cls : x.star ? null : ofType(env.up!, x.type));
      const items = x.star ? null : ofItems(env.up!, x.type);
      if (items) many.set(x.name, items);
    });
    const seen = new Set(def.params.map((x) => x.name));
    const look = (list: Stmt[]): void => {
      for (const s of list) {
        if (s.k === "assign") {
          for (const t of s.targets.flatMap((x) => (x.k === "tuple" || x.k === "list" ? x.items : [x]))) {
            if (t.k !== "name") continue;
            known.set(t.id, seen.has(t.id) || !s.targets.includes(t) ? null : s.type ? ofType(env, s.type) : s.value ? ofValue(env, known, s.value) : null);
            const items = !seen.has(t.id) && s.type ? ofItems(env, s.type) : null;
            items ? many.set(t.id, items) : many.delete(t.id);
            seen.add(t.id);
          }
        } else if (s.k === "block") {
          if (s.target) for (const t of within(s.target)) if (t.k === "name") known.set(t.id, null), seen.add(t.id);
          look(s.body);
        } else if (s.k === "def" || s.k === "class") known.set(s.name, null);
      }
    };
    look(def.body);
    // A class made or imported in the function is still a class.
    for (const [n, d] of env.names) if (d.k === "class" || d.k === "import") known.delete(n);
    return known;
  };

  read(mod.env, new Map(), mod.body, null);
  return out;
}
