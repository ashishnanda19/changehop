/**
 * Do the shared TypeScript types still fit the code that uses them? It
 * follows a value's type only where the code says it (annotations, result
 * types, imports) and stops where it does not. Anything else is unknown,
 * and nothing is claimed about it. It never runs `tsc`: that needs the
 * project's packages, which a branch nobody checked out does not have.
 */
import { andList } from "../words.js";
import { home, type Facts, type Found } from "./facts.js";
import type { Tree } from "./repo.js";
import { classTy, dotted, fnTy, isFunction, isNode, keyOf, lineOf, tyOf, unknown, written, type Node, type Ty, type TypeDef } from "./tsfacts.js";

/** A type, the file whose names it uses, and what its type parameters stand for. */
interface Val {
  ty: Ty;
  file: string;
  args: ReadonlyMap<string, Val>;
}

interface Field {
  val: Val;
  optional: boolean;
  line: number;
}

type Shape =
  | { k: "obj"; name: string | null; file: string; line: number; members: Map<string, Field>; /** Those it declares itself. */ own: Set<string>; open: string | null; /** What an `A & B` without a name is made of. */ parts?: Array<Shape & { k: "obj" }> }
  | { k: "words"; name: string | null; file: string; line: number; words: Set<string> }
  | { k: "enum"; name: string | null; file: string; line: number; members: Map<string, number> }
  | { k: "array"; of: Val }
  | { k: "tuple"; of: Val[] }
  | { k: "union"; of: Shape[] }
  | { k: "fn"; params: Array<{ val: Val; optional: boolean; rest: boolean }>; ret: Val }
  | { k: "nil" | "prim" }
  | { k: "unknown"; why: string };

/** `A["b"]["c"]` as A and [b, c]. */
function indexed(ty: Ty): { root: string; keys: string[] } | null {
  if (ty.k === "ref") return { root: ty.name, keys: [] };
  const of = ty.k === "index" && ty.key !== "[]" ? indexed(ty.of) : null;
  return of && { root: of.root, keys: [...of.keys, (ty as Ty & { k: "index" }).key] };
}

const NONE: ReadonlyMap<string, Val> = new Map();
const lost = (why: string): Shape => ({ k: "unknown", why });
const DEEP = "it is nested too deeply";
/** What every object has. */
const EVERY = new Set(Object.getOwnPropertyNames(Object.prototype));

type Found1 = { def: TypeDef; file: string; name: string } | string;

/** The types of one commit. */
export class Types {
  private named = new Map<string, Shape>();
  private finds = new Map<string, Found1>();

  constructor(private facts: Facts, private tree: Tree) {}

  /** The declaration a name stands for in a file, through imports and lists of re-exports. */
  find(file: string, name: string, space: "types" | "values", depth = 0): Found1 {
    const key = `${space} ${name} ${file}`;
    let f = this.finds.get(key);
    if (f === undefined) this.finds.set(key, (f = this.search(file, name, space, depth)));
    return f;
  }

  private search(file: string, name: string, space: "types" | "values", depth: number): Found1 {
    const ts = this.facts.ts(this.tree, file);
    if (!ts || depth > 8) return "its file is not TypeScript changehop can read";
    const [first, ...rest] = name.split(".") as [string, ...string[]];
    const here = ts[space].get(name);
    if (here) return { def: here, file, name };
    for (const i of this.facts.js(this.tree, file)?.imports ?? []) {
      const asked = rest.length ? (i.whole === first ? rest.join(".") : undefined) : i.names.find((n) => n.local === name)?.name;
      if (!asked) continue;
      const target = this.facts.resolver(this.tree).js(file, i.source).file;
      if (!target) return "it comes from a package";
      const at = home(this.facts, this.tree, target, asked);
      return at ? this.find(at.file, at.name, space, depth + 1) : "changehop did not find where it is declared";
    }
    return "changehop did not find where it is declared";
  }

  /** What a named type of a file is: for asking a second branch about it. */
  of(file: string, name: string): Shape {
    const key = `${file} ${name}`;
    let s = this.named.get(key);
    if (!s && name.startsWith("<")) {
      // A component, by what its properties are.
      const at = name.slice(1, -1);
      const fn = this.facts.ts(this.tree, file)?.values.get(at);
      const f = fn ? this.expand({ ty: fn.ty, file, args: NONE }) : lost("it is not there");
      s = f.k === "fn" && f.params[0] ? this.named1(this.expand(f.params[0].val), name, file, fn!.line) : lost("it is not there");
      this.named.set(key, s);
    }
    if (!s && name.endsWith('"]')) {
      const [root = "", ...keys] = name.split(/\["|"\]\["|"\]/).filter(Boolean);
      s = this.named1(this.expand({ ty: keys.reduce<Ty>((of, key) => ({ k: "index", of, key }), { k: "ref", name: root, args: [] }), file, args: NONE }), name, file, 0);
      this.named.set(key, s);
    }
    if (!s) {
      const type = this.facts.ts(this.tree, file)?.types.get(name) ?? this.facts.ts(this.tree, file)?.values.get(name);
      s = type ? this.named1(this.expand({ ty: type.ty, file, args: new Map(type.own.map((o) => [o, { ty: unknown("it is a type parameter"), file, args: NONE }])) }), name, file, type.line) : lost("it is not there");
      this.named.set(key, s);
    }
    return s;
  }

  private named1(s: Shape, name: string, file: string, line: number): Shape {
    return "name" in s && s.name === null ? { ...s, name, file, line } : s;
  }

  expand(v: Val, depth = 0): Shape {
    if (depth > 12) return lost(DEEP);
    const { ty, file, args } = v;
    const at = (t: Ty): Val => ({ ty: t, file, args });
    switch (ty.k) {
      case "nil":
      case "prim":
        return { k: ty.k };
      case "unknown":
        return lost(ty.why);
      case "array":
        return { k: "array", of: at(ty.of) };
      case "tuple":
        return { k: "tuple", of: ty.of.map(at) };
      case "enum":
        return { k: "enum", name: null, file, line: 0, members: ty.members };
      case "fn": {
        const free = ty.own.length ? new Map([...args, ...ty.own.map((o) => [o, { ty: unknown("it is a type parameter"), file, args: NONE }] as const)]) : args;
        const inner = (t: Ty): Val => ({ ty: t, file, args: free });
        return { k: "fn", params: ty.params.map((p) => ({ val: inner(p.ty), optional: p.optional, rest: p.rest })), ret: inner(ty.ret) };
      }
      case "obj": {
        const members = new Map<string, Field>();
        let open = ty.open;
        for (const p of ty.parents) {
          const s = this.expand(at(p), depth + 1);
          if (s.k !== "obj") open ??= s.k === "unknown" ? s.why : "part of it is not an object";
          else {
            for (const [n, m] of s.members) members.set(n, m);
            open ??= s.open;
          }
        }
        for (const [n, m] of ty.members) members.set(n, { val: at(m.ty), optional: m.optional, line: m.line });
        return { k: "obj", name: null, file, line: 0, members, own: new Set(ty.members.keys()), open };
      }
      case "lit":
        return { k: "words", name: null, file, line: 0, words: new Set([ty.value]) };
      case "inter": {
        const parts = ty.of.map((t) => this.expand(at(t), depth + 1));
        const members = new Map<string, Field>();
        let open: string | null = null;
        for (const s of parts) {
          if (s.k !== "obj") open ??= s.k === "unknown" ? s.why : "part of it is not an object";
          else {
            for (const [n, m] of s.members) members.set(n, m);
            open ??= s.open;
          }
        }
        return members.size ? { k: "obj", name: null, file, line: 0, members, own: new Set(parts.flatMap((s) => (s.k === "obj" && !s.name ? [...s.own] : []))), open, parts: parts.flatMap((s) => (s.k === "obj" ? (s.name ? [s] : (s.parts ?? [])) : [])) } : lost(open ?? "it is a computed type");
      }
      case "union": {
        const parts = ty.of.map((t) => this.expand(at(t), depth + 1)).flatMap((s) => (s.k === "union" ? s.of : [s])).filter((s) => s.k !== "nil");
        if (!parts.length) return { k: "nil" };
        if (parts.length === 1) return parts[0]!;
        if (parts.every((s) => s.k === "words")) return { k: "words", name: null, file, line: 0, words: new Set(parts.flatMap((s) => [...(s as Shape & { k: "words" }).words])) };
        return { k: "union", of: parts };
      }
      case "index": {
        const generated = this.inSpec(ty, v);
        if (generated) return this.expand(generated, depth + 1);
        const of = this.expand(at(ty.of), depth + 1);
        if (ty.key === "[]") return of.k === "array" ? this.expand(of.of, depth + 1) : lost("it is a computed type");
        const m = of.k === "obj" ? of.members.get(ty.key) : undefined;
        if (!m) return lost("it is a computed type");
        const path = indexed(ty);
        const top = path && this.find(file, path.root, "types");
        // Its name is the way to it: components["schemas"]["Pet"].
        return top && typeof top !== "string" ? this.named1(this.expand(m.val, depth + 1), `${top.name}${path.keys.map((k) => `[${JSON.stringify(k)}]`).join("")}`, top.file, m.line) : this.expand(m.val, depth + 1);
      }
      case "query": {
        const found = this.find(file, ty.name, "values");
        return typeof found === "string" ? lost(found) : this.named1(this.expand({ ty: found.def.ty, file: found.file, args: NONE }, depth + 1), found.name, found.file, found.def.line);
      }
      case "ref":
        return this.ref(ty, v, depth);
    }
  }

  /** Types generated from an OpenAPI file that are not in git themselves: `components["schemas"]["Pet"]`. */
  private inSpec(ty: Ty & { k: "index" }, { file }: Val): Val | null {
    const path = indexed(ty);
    if (!path || path.keys.length !== 2 || !/(^|\.)components$/.test(path.root) || path.keys[0] !== "schemas") return null;
    if (typeof this.find(file, path.root, "types") !== "string") return null;
    const at = this.facts.api(this.tree).specs.filter((s) => this.facts.ts(this.tree, s)?.types.has(path.keys[1]!));
    return at.length === 1 ? { ty: { k: "ref", name: path.keys[1]!, args: [] }, file: at[0]!, args: NONE } : null;
  }

  private ref(ty: Ty & { k: "ref" }, { file, args }: Val, depth: number): Shape {
    const bound = args.get(ty.name);
    if (bound) return this.expand(bound, depth + 1);
    const given = ty.args.map((t): Val => ({ ty: t, file, args }));
    const found = this.find(file, ty.name, "types");
    if (typeof found !== "string") {
      const { def } = found;
      const inner = new Map(def.own.map((o, i) => [o, given[i] ?? { ty: unknown("it is a type parameter"), file, args: NONE }] as const));
      return this.named1(this.expand({ ty: def.ty, file: found.file, args: inner }, depth + 1), found.name, found.file, def.line);
    }
    // A member of an enum as a type: `Status.Open`.
    if (ty.name.includes(".")) {
      const e = this.find(file, ty.name.slice(0, ty.name.lastIndexOf(".")), "types");
      if (typeof e !== "string" && e.def.ty.k === "enum") return { k: "prim" };
    }
    const name = ty.name.replace(/^React\./, "");
    const one = given[0];
    if (!one) return lost(found);
    if (/^(Readonly)?Array$/.test(name)) return { k: "array", of: one };
    if (/^(FC|FunctionComponent|VFC|MemoExoticComponent)$/.test(name)) return { k: "fn", params: [{ val: one, optional: false, rest: false }], ret: { ty: unknown(found), file, args: NONE } };
    if (/^(NonNullable|Readonly|Awaited)$/.test(name)) return this.expand(one, depth + 1);
    if (!/^(Partial|Required|Pick|Omit|PropsWithChildren)$/.test(name)) return lost(found);
    const of = this.expand(one, depth + 1);
    if (of.k !== "obj") return of.k === "unknown" ? of : lost("it is a computed type");
    if (name === "PropsWithChildren") return { ...of, members: new Map([...of.members, ["children", { val: { ty: unknown(found), file, args: NONE }, optional: true, line: 0 }]]) };
    if (name === "Partial" || name === "Required") return { ...of, members: new Map([...of.members].map(([n, m]) => [n, { ...m, optional: name === "Partial" }])) };
    const keys = given[1] ? this.expand(given[1], depth + 1) : lost("");
    if (keys.k !== "words") return lost("it is a computed type");
    const has = (n: string) => keys.words.has(JSON.stringify(n)) === (name === "Pick");
    return { ...of, open: name === "Pick" && [...keys.words].every((w) => of.members.has(JSON.parse(w) as string)) ? null : of.open, members: new Map([...of.members].filter(([n]) => has(n))) };
  }
}

const a = (name: string) => `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;

type Env = { vars: Map<string, Val | null>; up: Env | null };

const ITEM = /^(map|forEach|filter|find|findLast|findIndex|findLastIndex|some|every|flatMap)$/;
const SAME = /^(filter|slice|sort|reverse|concat|toSorted|toReversed|toSpliced|splice)$/;
const ONE = /^(find|findLast|at|pop|shift)$/;

/** What does not fit in one file, in one commit. */
export function typeUses(facts: Facts, tree: Tree, types: Types, file: string, partly?: Map<string, string>): Found[] {
  const text = tree.text(file);
  const ast = text === null ? null : facts.parsed(tree, file, text).ast;
  if (!ast || !/\.[mc]?tsx?$/.test(file) || /\.d\.[mc]?ts$/.test(file)) return [];
  const walk = new Walk(facts, types, file, partly);
  walk.run(ast.program);
  return walk.found;
}

class Walk {
  found: Found[] = [];
  private known = new WeakMap<Node, Val | null>();
  private inner = new Set<string>();
  private asked = new Set<string>();

  constructor(private facts: Facts, private types: Types, private file: string, private partly?: Map<string, string>) {}

  run(program: Node): void {
    // A type declared inside a function has a meaning only there: its name is not followed.
    const look = (n: Node, top: boolean): void => {
      if (!top && /^TS(Interface|TypeAlias)Declaration$/.test(n.type)) this.inner.add(n.id.name);
      // `"price" in order` asks first.
      if (n.type === "BinaryExpression" && n.operator === "in" && n.left.type === "StringLiteral") this.asked.add(n.left.value);
      const here = top && /^(Program|Export(Named|Default)Declaration)$/.test(n.type);
      for (const v of children(n)) look(v, here);
    };
    look(program, true);
    const env: Env = { vars: new Map(), up: null };
    for (const s of program.body as Node[]) this.visit(s, env, null);
  }

  private val(ty: Ty): Val {
    const free = new Map([...this.inner].map((n) => [n, { ty: unknown("it is declared inside a function"), file: this.file, args: NONE }] as const));
    return { ty, file: this.file, args: free };
  }

  // ---------------------------------------------------------------- what is wrong

  private put(kind: string, line: number, shape: { name: string | null; file: string; line: number }, name: string, message: string, sure: boolean, was: (s: Shape) => boolean, cause: (user: Shape, other: Shape) => string): void {
    const at = { file: shape.file, name: shape.name };
    if (!at.name) return; // nothing to ask the branches about
    const of = (t: Tree) => this.facts.types(t).of(at.file, at.name!);
    this.found.push({
      level: sure ? "break" : "look", kind, file: this.file, line,
      key: `${kind} ${this.file} ${at.name} ${name}`, thing: `${at.file} ${at.name} ${name}`, message,
      // Only what the branch that wrote the line really had.
      holds: (user) => was(of(user)),
      cause: (user, other) => cause(of(user), of(other)),
    });
  }

  private place = (s: { file: string; line: number }) => (s.line ? ` (${s.file}:${s.line})` : ` (${s.file})`);

  private gone(kind: string, s: Shape & { k: "obj" }, name: string, line: number, message: string): void {
    this.put(kind, line, s, name, `${message}${s.open ? `. changehop could not read all of ${s.name}: ${s.open}` : ""}.`, !s.open, (u) => u.k === "obj" && (s.open ? u.own : u.members).has(name), (u, o) => {
      const was = u.k === "obj" ? u.members.get(name) : undefined;
      const added = u.k === "obj" && o.k === "obj" ? [...o.members.keys()].filter((n) => !u.members.has(n)) : [];
      return `took "${name}" out of ${s.name}${was?.line ? ` (it was at ${was.val.file}:${was.line})` : ""}${added.length && added.length <= 3 ? `, which now has ${andList(added.map((a) => `"${a}"`))}` : ""}`;
    });
  }

  private lacks(kind: string, s: Shape & { k: "obj" }, name: string, line: number, message: string): void {
    this.put(kind, line, s, name, `${message}.`, true, (u) => u.k === "obj" && !u.open && u.members.get(name)?.optional !== false, (u) => (u.k === "obj" && u.members.has(name) ? `made "${name}" of ${s.name} required` : `added "${name}" to ${s.name}, and it is required`));
  }

  private word(s: Shape & { k: "words" | "enum" }, name: string, line: number, message: string): void {
    const all = (x: Shape) => (x.k === "words" ? [...x.words] : x.k === "enum" ? [...x.members.keys()] : []);
    this.put("type-value", line, s, name, message, true, (u) => all(u).includes(name), (u, o) => {
      const added = all(o).filter((w) => !all(u).includes(w));
      return `took ${name} out of ${s.name}${added.length && added.length <= 3 ? `, which now has ${andList(added)}` : ""}`;
    });
  }

  // ---------------------------------------------------------------- the type of an expression

  private lookup(name: string, env: Env): Val | null {
    for (let e: Env | null = env; e; e = e.up) if (e.vars.has(name)) return e.vars.get(name)!;
    const found = this.types.find(this.file, name, "values");
    return typeof found === "string" ? null : { ty: { k: "query", name }, file: this.file, args: NONE };
  }

  private typeOf(n: Node | null | undefined, env: Env): Val | null {
    if (!n) return null;
    if (this.known.has(n)) return this.known.get(n)!;
    this.known.set(n, null);
    const v = this.work(n, env);
    this.known.set(n, v);
    return v;
  }

  private work(n: Node, env: Env): Val | null {
    switch (n.type) {
      case "Identifier":
        return this.lookup(n.name, env);
      case "ParenthesizedExpression":
      case "TSNonNullExpression":
      case "ChainExpression":
        return this.typeOf(n.expression, env);
      case "TSSatisfiesExpression":
        return this.typeOf(n.expression, env);
      case "TSAsExpression":
      case "TSTypeAssertion":
        return n.typeAnnotation.type === "TSTypeReference" && dotted(n.typeAnnotation.typeName) === "const" ? this.typeOf(n.expression, env) : this.val(tyOf(n.typeAnnotation));
      case "AwaitExpression":
        return this.settled(this.typeOf(n.argument, env));
      case "LogicalExpression":
        return n.operator === "&&" ? this.typeOf(n.right, env) : this.typeOf(n.left, env);
      case "ConditionalExpression": {
        const [a, b] = [this.typeOf(n.consequent, env), this.typeOf(n.alternate, env)];
        const nil = (x: Node) => x.type === "NullLiteral" || (x.type === "Identifier" && x.name === "undefined");
        return nil(n.consequent) ? b : nil(n.alternate) ? a : a && b && a.file === b.file && JSON.stringify(a.ty) === JSON.stringify(b.ty) ? a : null;
      }
      case "NewExpression": {
        const name = dotted(n.callee);
        return name ? this.val({ k: "ref", name, args: (((n.typeParameters ?? n.typeArguments)?.params ?? []) as Node[]).map(tyOf) }) : null;
      }
      case "ThisExpression":
        return env.vars.has("this") || env.up ? this.lookupOnly("this", env) : null;
      case "MemberExpression":
      case "OptionalMemberExpression": {
        const of = this.typeOf(n.object, env);
        const s = of && this.types.expand(of);
        if (!s) return null;
        if (n.computed) return s.k === "array" ? s.of : s.k === "tuple" && n.property.type === "NumericLiteral" ? (s.of[n.property.value] ?? null) : null;
        return n.property.type === "Identifier" ? this.field(s, n.property.name) : null;
      }
      case "CallExpression":
      case "OptionalCallExpression":
        return this.call(n, env);
      default:
        return null;
    }
  }

  private lookupOnly(name: string, env: Env): Val | null {
    for (let e: Env | null = env; e; e = e.up) if (e.vars.has(name)) return e.vars.get(name)!;
    return null;
  }

  private field(s: Shape, name: string): Val | null {
    if (s.k === "obj") return s.members.get(name)?.val ?? null;
    if (s.k !== "union") return null;
    const all = s.of.flatMap((x) => (x.k === "obj" ? [x.members.get(name)?.val ?? null] : []));
    return all.length === 1 ? all[0]! : null;
  }

  /** What `await` gives: the T of Promise<T>. */
  private settled(v: Val | null): Val | null {
    if (v?.ty.k !== "ref" || !/^Promise(Like)?$/.test(v.ty.name)) return v;
    return v.ty.args[0] ? { ...v, ty: v.ty.args[0] } : null;
  }

  private call(n: Node, env: Env): Val | null {
    const c = n.callee as Node;
    const args = (((n.typeParameters ?? n.typeArguments)?.params ?? []) as Node[]).map(tyOf);
    const name = dotted(c)?.replace(/^React\./, "");
    if (args[0] && (name === "useState" || name === "useReducer")) return this.val({ k: "tuple", of: [args[0], unknown("it is a setter")] });
    if (/^(Optional)?MemberExpression$/.test(c.type) && !c.computed && c.property.type === "Identifier") {
      const of = this.typeOf(c.object, env);
      const s = of && this.types.expand(of);
      if (s?.k === "array") {
        if (ONE.test(c.property.name)) return s.of;
        if (SAME.test(c.property.name)) return of;
        if (c.property.name === "map" && isFunction(n.arguments[0]) && n.arguments[0].body.type !== "BlockStatement") {
          const inner = this.into(n.arguments[0], env, [s.of]);
          const one = this.typeOf(n.arguments[0].body, inner);
          // The type of a list is written with the names of one file.
          return one && one.args.size === 0 ? { ty: { k: "array", of: one.ty }, file: one.file, args: one.args } : null;
        }
        return null;
      }
    }
    const f = this.typeOf(c, env);
    const s = f && this.types.expand(f);
    return s?.k === "fn" && !args.length ? s.ret : null;
  }

  // ---------------------------------------------------------------- the walk

  private bind(p: Node | null, v: Val | null, env: Env): void {
    if (!p) return;
    const mine = p.type !== "AssignmentPattern" && p.type !== "RestElement" ? written(p) : null;
    const val = mine ? this.val(mine) : v;
    switch (p.type) {
      case "Identifier":
        env.vars.set(p.name, val);
        return;
      case "TSParameterProperty":
        return this.bind(p.parameter, val, env);
      case "AssignmentPattern":
        this.bind(p.left, v, env);
        this.visit(p.right, env, null);
        return;
      case "RestElement":
        return this.bind(p.argument, null, env);
      case "ArrayPattern": {
        const s = val && this.types.expand(val);
        (p.elements as Array<Node | null>).forEach((e, i) => this.bind(e, s?.k === "array" ? s.of : s?.k === "tuple" ? (s.of[i] ?? null) : null, env));
        return;
      }
      case "ObjectPattern": {
        const s = val && this.types.expand(val);
        for (const x of p.properties as Node[]) {
          if (x.type === "RestElement") this.bind(x.argument, null, env);
          else {
            const name = keyOf(x);
            if (s && name !== null) this.reads(s, name, lineOf(x));
            this.bind(x.value, s && name !== null ? this.field(s, name) : null, env);
          }
        }
      }
    }
  }

  private reads(s: Shape, name: string, line: number): void {
    if (EVERY.has(name) || this.asked.has(name)) return;
    if (s.k === "union") {
      // Which of them it is, the code finds out: only what none of them has.
      const all = s.of;
      if (!all.every((x) => x.k === "obj" && !x.open && !x.members.has(name))) return;
      // Each of them, and the branches tell which one had it.
      for (const x of all) this.reads(x, name, line);
      return;
    }
    if (s.k !== "obj" || s.members.has(name)) return;
    if (!s.name) {
      for (const p of s.parts ?? []) this.reads({ ...p, open: s.open }, name, line);
      return;
    }
    this.note(s);
    this.gone("type-field", s, name, line, `reads "${name}" from ${s.name}, which has no such field${this.place(s)}`);
  }

  /** A type of the project that could be read only partly. */
  private note(s: Shape): void {
    if (s.k === "obj" && s.open && s.name) this.partly?.set(`${s.name} in ${s.file}`, s.open);
  }

  /** The object or word written where a type is given. */
  private gives(n: Node | null | undefined, v: Val | null, env: Env): void {
    if (!n || !v) return;
    if (n.type === "ParenthesizedExpression") return this.gives(n.expression, v, env);
    if (n.type === "ConditionalExpression") return this.gives(n.consequent, v, env), this.gives(n.alternate, v, env);
    if (n.type === "LogicalExpression") return this.gives(n.right, v, env), n.operator === "&&" ? undefined : this.gives(n.left, v, env);
    if (n.type === "TSAsExpression" && n.typeAnnotation.type === "TSTypeReference" && dotted(n.typeAnnotation.typeName) === "const") return this.gives(n.expression, v, env);
    if (n.type !== "ObjectExpression" && n.type !== "ArrayExpression" && n.type !== "StringLiteral") return;
    const s = this.types.expand(v);
    if (n.type === "StringLiteral") {
      const word = JSON.stringify(n.value);
      if (s.k === "words" && s.name && !s.words.has(word)) this.word(s, word, lineOf(n), `uses ${word}, which is not one of the values of ${s.name}${this.place(s)}.`);
      return;
    }
    if (n.type === "ArrayExpression") {
      (n.elements as Array<Node | null>).forEach((e, i) => this.gives(e, s.k === "array" ? s.of : s.k === "tuple" ? (s.of[i] ?? null) : null, env));
      return;
    }
    const props = (n.properties as Node[]).map((p) => ({ p, name: p.type === "SpreadElement" ? null : keyOf(p) }));
    this.object(s, props.flatMap(({ p, name }) => (name === null ? [] : [{ name, line: lineOf(p) }])), props.some((x) => x.name === null), lineOf(n), "object");
    if (s.k === "obj") for (const { p, name } of props) if (p.type === "ObjectProperty" && name !== null) this.gives(p.value, s.members.get(name)?.val ?? null, env);
  }

  private object(s: Shape, given: Array<{ name: string; line: number }>, more: boolean, line: number, what: "object" | "class" | { tag: string }): void {
    if (s.k === "union") {
      if (!s.of.every((x) => x.k === "obj" && !x.open)) return;
      for (const g of given) if (!s.of.some((x) => x.k === "obj" && x.members.has(g.name))) for (const x of s.of) this.extra(x as Shape & { k: "obj" }, g, what);
      return;
    }
    if (s.k !== "obj") return;
    this.note(s);
    if (what !== "class") for (const g of given) if (!s.members.has(g.name)) this.extra(s, g, what);
    if (more || s.open) return;
    for (const [name, m] of s.members) {
      if (m.optional || given.some((g) => g.name === name)) continue;
      const of = s.name ? s : s.parts?.find((p) => p.members.get(name)?.optional === false);
      if (!of) continue;
      const line2 = m.line ? ` (${m.val.file}:${m.line})` : this.place(s);
      this.lacks("type-missing", of, name, line, what === "object" ? `makes ${a(of.name!)} without "${name}", which it needs${line2}` : what === "class" ? `has a class that is to be ${a(of.name!)}, without "${name}"${line2}` : `uses <${what.tag}> without "${name}", which it needs${line2}`);
    }
  }

  private extra(s: Shape & { k: "obj" }, g: { name: string; line: number }, what: "object" | "class" | { tag: string }): void {
    if (!s.name) {
      for (const p of s.parts ?? []) this.extra({ ...p, open: s.open }, g, what);
      return;
    }
    this.gone("type-extra", s, g.name, g.line, typeof what === "object" ? `gives "${g.name}" to <${what.tag}>, which does not take it${this.place(s)}` : `gives ${a(s.name)} the field "${g.name}", which it does not have${this.place(s)}`);
  }

  /** The names a function sees: its parameters, with what is known of them from outside. */
  private into(fn: Node, env: Env, params: Array<Val | null> = []): Env {
    const inner: Env = { vars: new Map(), up: env };
    (fn.params as Node[]).filter((p) => !(p.type === "Identifier" && p.name === "this")).forEach((p, i) => this.bind(p, params[i] ?? null, inner));
    return inner;
  }

  private enter(fn: Node, env: Env, params: Array<Val | null> = [], given: Val | null = null): void {
    const own = ((fn.typeParameters?.params ?? []) as Node[]).map((p) => (typeof p.name === "string" ? p.name : p.name.name) as string).filter((n) => !this.inner.has(n));
    // A type parameter has the same name as a type of the file only by accident: it is not that type.
    for (const n of own) this.inner.add(n);
    const inner = this.into(fn, env, params);
    const result = fn.returnType?.typeAnnotation ? this.val(tyOf(fn.returnType.typeAnnotation)) : given;
    const ret = fn.async ? this.settled(result) : result;
    if (fn.body && !fn.generator) {
      if (fn.body.type === "BlockStatement") this.visit(fn.body, inner, ret);
      else this.gives(fn.body, ret, inner), this.visit(fn.body, inner, null);
    } else if (fn.body) this.visit(fn.body, inner, null);
    for (const n of own) this.inner.delete(n);
  }

  private visit(n: Node, env: Env, ret: Val | null): void {
    switch (n.type) {
      case "TSInterfaceDeclaration":
      case "TSTypeAliasDeclaration":
      case "TSTypeAnnotation":
      case "ImportDeclaration":
      case "TSDeclareFunction":
        return;
      case "BlockStatement":
      case "StaticBlock":
      case "TSModuleBlock": {
        const inner: Env = { vars: new Map(), up: env };
        this.hoist(n.body, inner);
        for (const s of n.body as Node[]) this.visit(s, inner, ret);
        return;
      }
      case "ForStatement":
      case "ForInStatement": {
        const inner: Env = { vars: new Map(), up: env };
        for (const c of children(n)) this.visit(c, inner, ret);
        return;
      }
      case "ForOfStatement": {
        const inner: Env = { vars: new Map(), up: env };
        this.visit(n.right, env, null);
        const of = this.typeOf(n.right, env);
        const s = of && this.types.expand(of);
        if (n.left.type === "VariableDeclaration") this.bind(n.left.declarations[0].id, s?.k === "array" ? s.of : null, inner);
        this.visit(n.body, inner, ret);
        return;
      }
      case "CatchClause": {
        const inner: Env = { vars: new Map(), up: env };
        this.bind(n.param, null, inner);
        this.visit(n.body, inner, ret);
        return;
      }
      case "VariableDeclaration":
        for (const d of n.declarations as Node[]) {
          const mine = written(d.id);
          const val = mine ? this.val(mine) : null;
          if (d.init) {
            if (val) this.gives(d.init, val, env);
            if (isFunction(d.init)) this.enter(d.init, env, this.asked1(val), this.result(val));
            else this.visit(d.init, env, null);
          }
          const top = env.up === null && d.id.type === "Identifier";
          // `let x;` gets its type later; at the top of a file the declaration itself is asked.
          if (!top) this.bind(d.id, val ?? (n.kind === "const" || d.id.type !== "Identifier" ? this.typeOf(d.init, env) : d.init?.type === "NullLiteral" ? null : this.typeOf(d.init, env)), env);
        }
        return;
      case "ReturnStatement":
        this.gives(n.argument, ret, env);
        if (n.argument) this.visit(n.argument, env, null);
        return;
      case "AssignmentExpression":
        if (n.operator === "=" && n.left.type !== "ObjectPattern" && n.left.type !== "ArrayPattern") this.gives(n.right, this.typeOf(n.left, env), env);
        break;
      case "TSSatisfiesExpression":
        this.gives(n.expression, this.val(tyOf(n.typeAnnotation)), env);
        this.visit(n.expression, env, null);
        return;
      case "TSAsExpression":
      case "TSTypeAssertion":
        this.visit(n.expression, env, null);
        return;
      case "BinaryExpression":
        if (/^[!=]==?$/.test(n.operator)) {
          this.gives(n.right, n.right.type === "StringLiteral" ? this.typeOf(n.left, env) : null, env);
          this.gives(n.left, n.left.type === "StringLiteral" ? this.typeOf(n.right, env) : null, env);
        }
        break;
      case "SwitchStatement": {
        const on = this.typeOf(n.discriminant, env);
        for (const c of n.cases as Node[]) if (c.test?.type === "StringLiteral") this.gives(c.test, on, env);
        break;
      }
      case "MemberExpression":
      case "OptionalMemberExpression":
        if (!n.computed && n.property.type === "Identifier") {
          const of = this.typeOf(n.object, env);
          const s = of && this.types.expand(of);
          if (s?.k === "enum" && s.name && !s.members.has(n.property.name) && !EVERY.has(n.property.name)) this.word(s, n.property.name, lineOf(n.property), `uses ${s.name}.${n.property.name}, which ${s.name} does not have${this.place(s)}.`);
          else if (s) this.reads(s, n.property.name, lineOf(n.property));
        }
        break;
      case "CallExpression":
      case "OptionalCallExpression":
        return this.visitCall(n, env);
      case "NewExpression": {
        this.args(n, null, env);
        return;
      }
      case "JSXElement":
        this.jsx(n, env);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        return this.klass(n, env);
      case "TSEnumDeclaration":
        return;
    }
    if (isFunction(n)) return this.enter(n, env);
    for (const c of children(n)) this.visit(c, env, ret);
  }

  /** Functions and constants of a block hide what has the same name outside, also before their line. */
  private hoist(body: Node[], env: Env): void {
    for (const s of body) {
      if (s.type === "FunctionDeclaration" && s.id) env.vars.set(s.id.name, this.val(fnTy(s)));
      else if (s.type === "ClassDeclaration" && s.id) env.vars.set(s.id.name, null);
      else if (s.type === "VariableDeclaration") for (const d of s.declarations as Node[]) for (const name of names(d.id)) env.vars.set(name, null);
    }
  }

  /** The parameters and the result a function has because of where it is written. */
  private asked1(v: Val | null): Array<Val | null> {
    const s = v && this.types.expand(v);
    return s?.k === "fn" ? s.params.map((p) => (p.rest ? null : p.val)) : [];
  }

  private result(v: Val | null): Val | null {
    const s = v && this.types.expand(v);
    return s?.k === "fn" ? s.ret : null;
  }

  private args(n: Node, s: (Shape & { k: "fn" }) | null, env: Env): void {
    const spread = (n.arguments as Node[]).findIndex((a) => a.type === "SpreadElement");
    (n.arguments as Node[]).forEach((a, i) => {
      const p = spread >= 0 && i >= spread ? null : s?.params[i];
      const val = p && !p.rest ? p.val : null;
      this.gives(a, val, env);
      if (isFunction(a)) this.enter(a, env, this.asked1(val), this.result(val));
      else this.visit(a, env, null);
    });
  }

  private visitCall(n: Node, env: Env): void {
    const c = n.callee as Node;
    this.visit(c, env, null);
    const method = /^(Optional)?MemberExpression$/.test(c.type) && !c.computed && c.property.type === "Identifier" ? (c.property.name as string) : null;
    const of = method ? this.typeOf(c.object, env) : null;
    const s = of && this.types.expand(of);
    const fn = n.arguments[0] as Node | undefined;
    if (s?.k === "array" && method && fn) {
      const context = ITEM.test(method) ? [s.of] : /^(sort|toSorted)$/.test(method) ? [s.of, s.of] : /^reduce(Right)?$/.test(method) ? [null, s.of] : null;
      if (context && isFunction(fn)) {
        this.enter(fn, env, context);
        for (const a of (n.arguments as Node[]).slice(1)) this.visit(a, env, null);
        return;
      }
      if (/^(push|unshift)$/.test(method)) for (const a of n.arguments as Node[]) this.gives(a, s.of, env);
    }
    if (method === "then" && of && isFunction(fn) && of.ty.k === "ref" && of.ty.name === "Promise") {
      this.enter(fn!, env, [this.settled(of)]);
      for (const a of (n.arguments as Node[]).slice(1)) this.visit(a, env, null);
      return;
    }
    const called = this.typeOf(c, env);
    const f = called && this.types.expand(called);
    this.args(n, f?.k === "fn" ? f : null, env);
  }

  private jsx(n: Node, env: Env): void {
    const open = n.openingElement as Node;
    const tag = dotted(open.name);
    if (!tag || !/^[A-Z]|\./.test(tag)) return;
    const [first, ...rest] = tag.split(".") as [string, ...string[]];
    // A name of this file, or `Card.Title` of a whole module.
    const v = rest.length ? null : this.lookup(first, env);
    const s = v && this.types.expand(v);
    const props = s?.k === "fn" ? s.params[0]?.val : null;
    if (!props) return;
    const p = this.types.expand(props);
    const given: Array<{ name: string; line: number }> = [];
    let more = false;
    for (const a of open.attributes as Node[]) {
      if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") more = true;
      else if (!/^(key|ref)$|-/.test(a.name.name)) given.push({ name: a.name.name, line: lineOf(a) });
    }
    if ((n.children as Node[]).some((c) => c.type !== "JSXText" || c.value.trim())) given.push({ name: "children", line: lineOf(n) });
    // The parameter's type often has no name of its own: `({ value }: { value: number })`.
    const named = "name" in p && p.name === null && s?.k === "fn" && v ? this.component(p, first) : p;
    this.object(named, given.filter((g) => g.name !== "children" || (p.k === "obj" && p.members.has("children"))), more, lineOf(open), { tag });
    if (p.k === "obj") for (const a of open.attributes as Node[]) if (a.type === "JSXAttribute" && a.name.type === "JSXIdentifier") {
      const val = p.members.get(a.name.name)?.val ?? null;
      const e = a.value?.type === "JSXExpressionContainer" ? a.value.expression : a.value;
      if (e?.type && e.type !== "JSXEmptyExpression") this.gives(e, val, env);
    }
  }

  private component(p: Shape, name: string): Shape {
    const found = this.types.find(this.file, name, "values");
    // Its properties are asked for by the component's own name; types.of() knows only declared names, so a function answers for its first parameter.
    return typeof found === "string" || p.k !== "obj" ? p : { ...p, name: `<${found.name}>`, file: found.file, line: found.def.line };
  }

  private klass(n: Node, env: Env): void {
    const ty = classTy(n);
    const self = n.id && n.type === "ClassDeclaration" && !this.inner.has(n.id.name) ? this.val({ k: "ref", name: n.id.name, args: [] }) : this.val(ty);
    const inner: Env = { vars: new Map([["this", n.typeParameters ? null : self]]), up: env };
    for (const i of (n.implements ?? []) as Node[]) {
      const has = this.types.expand(this.val(ty));
      const s = this.types.expand(this.val(tyOf(i)));
      if (has.k === "obj" && !has.open && !n.abstract) this.object(s, [...has.members].map(([name, m]) => ({ name, line: m.line })), false, lineOf(n), "class");
    }
    for (const m of n.body.body as Node[]) {
      if (isFunction(m)) this.enter(m, m.static ? env : inner);
      else if (m.value) {
        const mine = written(m);
        const at = m.static ? env : inner;
        if (mine) this.gives(m.value, this.val(mine), at);
        if (isFunction(m.value)) this.enter(m.value, at, mine ? this.asked1(this.val(mine)) : []);
        else this.visit(m.value, at, null);
      } else if (m.type === "StaticBlock") this.visit(m, env, null);
    }
  }
}

const SKIP = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "range", "errors", "tokens", "typeAnnotation", "returnType", "typeParameters", "typeArguments"]);

function* children(n: Node): Generator<Node> {
  for (const k of Object.keys(n)) {
    if (SKIP.has(k)) continue;
    const v = n[k];
    if (Array.isArray(v)) {
      for (const x of v) if (isNode(x)) yield x;
    } else if (isNode(v)) yield v;
  }
}

function names(p: Node | null): string[] {
  if (!p) return [];
  if (p.type === "Identifier") return [p.name];
  if (p.type === "ObjectPattern") return (p.properties as Node[]).flatMap((x) => names(x.type === "RestElement" ? x.argument : x.value));
  if (p.type === "ArrayPattern") return (p.elements as Array<Node | null>).flatMap(names);
  if (p.type === "AssignmentPattern") return names(p.left);
  if (p.type === "RestElement") return names(p.argument);
  return [];
}
