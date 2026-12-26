/**
 * Python source as statements and expressions: as much of the grammar as
 * reading routes, models and migrations needs. It never runs Python. What it
 * does not know becomes "other", so a new kind of statement hides itself and
 * nothing around it.
 */

export type Expr = { line: number } & (
  | { k: "name"; id: string }
  | { k: "attr"; of: Expr; name: string }
  | { k: "call"; fn: Expr; args: Expr[]; kw: Map<string, Expr>; /** `*a` or `**b`: more than is written. */ more: boolean }
  /** Computed parts of an f-string are "\u0000". */
  | { k: "str"; value: string; /** What stands in those places, as text. */ parts?: string[] }
  | { k: "num"; value: string }
  | { k: "list" | "tuple" | "set"; items: Expr[] }
  | { k: "dict"; entries: Array<{ key: Expr | null; value: Expr }> }
  | { k: "sub"; of: Expr; index: Expr }
  | { k: "bin"; op: string; left: Expr; right: Expr }
  | { k: "if"; yes: Expr; no: Expr }
  | { k: "comp"; kind: "list" | "set" | "dict" | "gen"; of: Expr; each: Array<{ target: Expr; from: Expr }> }
  | { k: "await"; of: Expr }
  | { k: "other" }
);

export interface PyParam {
  name: string;
  type: Expr | null;
  value: Expr | null;
  star: "" | "*" | "**";
  line: number;
}

export type Stmt = { line: number; endLine: number } & (
  | { k: "def"; name: string; async: boolean; params: PyParam[]; returns: Expr | null; decorators: Expr[]; body: Stmt[] }
  | { k: "class"; name: string; bases: Expr[]; kw: Map<string, Expr>; decorators: Expr[]; body: Stmt[]; /** `class Page[T]:` */ letters?: string[] }
  | { k: "assign"; targets: Expr[]; type: Expr | null; value: Expr | null }
  | { k: "return"; value: Expr | null }
  | { k: "import"; module: string; names: Array<{ name: string; as: string; line: number }> | null; as: string | null }
  | { k: "expr"; value: Expr }
  /** if, for, while, with, try … and what stands in it. */
  | { k: "block"; word: string; head: Expr | null; target: Expr | null; body: Stmt[] }
  | { k: "other"; word: string }
);

interface Token {
  t: "name" | "num" | "str" | "op" | "end";
  v: string;
  line: number;
  parts?: string[];
}

interface Row {
  indent: number;
  line: number;
  endLine: number;
  tokens: Token[];
}

const OPS = /^(\*\*=|\/\/=|>>=|<<=|\.\.\.|->|:=|\*\*|\/\/|>>|<<|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|@=|[-+*/%@&|^~<>()[\]{},:.;=!])/;

/** Logical lines: a bracket or a backslash carries a line on. */
function rowsOf(source: string): Row[] {
  const rows: Row[] = [];
  let at = 0;
  let line = 1;
  let depth = 0;
  let row: Row | null = null;
  const put = (t: Token) => (row ??= { indent: 0, line, endLine: line, tokens: [] }).tokens.push(t);
  const done = () => {
    if (row?.tokens.length) rows.push(row);
    row = null;
  };
  let fresh = true;
  while (at < source.length) {
    if (fresh && depth === 0) {
      const space = source.slice(at).match(/^[ \t\f]*/)![0];
      at += space.length;
      fresh = false;
      if (source[at] !== "\n" && source[at] !== "\r" && source[at] !== "#" && at < source.length) row = { indent: space.replace(/\t/g, "        ").length, line, endLine: line, tokens: [] };
      continue;
    }
    const c = source[at]!;
    if (c === "\n") {
      if (depth === 0) {
        if (row) (row as Row).endLine = line;
        done();
        fresh = true;
      }
      line++;
      at++;
      continue;
    }
    if (c === "\\" && /^\\\r?\n/.test(source.slice(at, at + 3))) {
      at += source[at + 1] === "\r" ? 3 : 2;
      line++;
      continue;
    }
    if (/\s/.test(c)) {
      at++;
      continue;
    }
    if (c === "#") {
      while (at < source.length && source[at] !== "\n") at++;
      continue;
    }
    const quote = source.slice(at, at + 6).match(/^([rRbBuUfFtT]{0,2})("""|'''|"|')/);
    if (quote) {
      const [open, prefix, mark] = quote as unknown as [string, string, string];
      const start = line;
      let i = at + open.length;
      let text = "";
      while (i < source.length && !source.startsWith(mark, i)) {
        if (mark.length === 1 && source[i] === "\n") break; // not closed: a mistake in the source
        if (source[i] === "\\") {
          if (source[i + 1] === "\n") line++;
          else text += /r/i.test(prefix) ? source.slice(i, i + 2) : ({ n: "\n", t: "\t" }[source[i + 1]!] ?? source[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (source[i] === "\n") line++;
        text += source[i++];
      }
      at = i + (source.startsWith(mark, i) ? mark.length : 0);
      const parts: string[] = [];
      if (/[ft]/i.test(prefix)) text = text.replace(/\{\{|\}\}|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, (m) => (m === "{{" ? "{" : m === "}}" ? "}" : (parts.push(m.slice(1, -1).trim()), "\u0000")));
      put({ t: "str", v: text, line: start, ...(parts.length ? { parts } : {}) });
      continue;
    }
    const word = source.slice(at, at + 200).match(/^[\p{L}_][\p{L}\p{N}_]*/u)?.[0];
    if (word) {
      put({ t: "name", v: word, line });
      at += word.length;
      continue;
    }
    const num = source.slice(at, at + 60).match(/^(0[xob][\da-f_]+|\d[\d_]*(\.[\d_]*)?(e[+-]?\d+)?j?|\.\d[\d_]*)/i)?.[0];
    if (num) {
      put({ t: "num", v: num, line });
      at += num.length;
      continue;
    }
    const op = source.slice(at, at + 3).match(OPS)?.[0] ?? c;
    if ("([{".includes(op)) depth++;
    else if (")]}".includes(op)) depth = Math.max(0, depth - 1);
    put({ t: "op", v: op, line });
    at += op.length;
  }
  if (row) (row as Row).endLine = line;
  done();
  return rows;
}

const BINARY = new Set(["or", "and", "in", "is", "<", ">", "<=", ">=", "==", "!=", "|", "^", "&", "<<", ">>", "+", "-", "*", "/", "//", "%", "@", "**"]);
const NOT_A_VALUE = new Set(["for", "if", "else", "in", "is", "and", "or", "as", "async"]);

class Reader {
  private i = 0;

  constructor(private tokens: Token[]) {}

  private get now(): Token {
    return this.tokens[this.i] ?? { t: "end", v: "", line: this.tokens.at(-1)?.line ?? 0 };
  }

  get over(): boolean {
    return this.i >= this.tokens.length;
  }

  is(v: string): boolean {
    return this.now.v === v && this.now.t !== "str";
  }

  take(v?: string): Token | null {
    if (v !== undefined && !this.is(v)) return null;
    const t = this.now;
    this.i++;
    return t;
  }

  /** `a, b` is a tuple. */
  many(end: string[] = []): Expr {
    const first = this.one();
    if (!this.is(",")) return first;
    const items = [first];
    while (this.take(",") && !this.over && !end.some((e) => this.is(e)) && !this.is("=") && !this.is(")")) items.push(this.one());
    return { k: "tuple", items, line: first.line };
  }

  one(): Expr {
    const line = this.now.line;
    if (this.is("lambda")) {
      let depth = 0;
      for (this.take(); !this.over && !(depth === 0 && this.is(":")); this.take()) depth += "([{".includes(this.now.v) ? 1 : ")]}".includes(this.now.v) ? -1 : 0;
      this.take(":");
      this.one();
      return { k: "other", line };
    }
    if (this.is("yield")) {
      this.take();
      this.take("from");
      if (!this.over && !this.is(")")) this.many();
      return { k: "other", line };
    }
    let left = this.binary();
    if (this.take(":=")) left = this.one();
    if (this.is("if")) {
      this.take();
      this.binary();
      if (this.take("else")) return { k: "if", yes: left, no: this.one(), line };
    }
    return left;
  }

  private binary(): Expr {
    let left = this.unary();
    for (;;) {
      const op = this.now;
      const not = op.v === "not" && this.tokens[this.i + 1]?.v === "in";
      if (op.t === "str" || (!BINARY.has(op.v) && !not)) return left;
      this.take();
      if (not) this.take();
      if (op.v === "is") this.take("not");
      left = { k: "bin", op: op.v, left, right: this.unary(), line: left.line };
    }
  }

  private unary(): Expr {
    const line = this.now.line;
    if (this.now.t !== "str" && ["not", "-", "+", "~"].includes(this.now.v)) {
      this.take();
      const of = this.unary();
      return of.k === "num" ? of : { k: "other", line };
    }
    if (this.take("await")) return { k: "await", of: this.unary(), line };
    if (this.is("*") || this.is("**")) {
      this.take();
      this.unary();
      return { k: "other", line };
    }
    return this.after(this.atom());
  }

  private atom(): Expr {
    const t = this.now;
    if (t.t === "end") return { k: "other", line: t.line };
    if (t.t === "name" && !NOT_A_VALUE.has(t.v)) return this.take(), { k: "name", id: t.v, line: t.line };
    if (t.t === "num") return this.take(), { k: "num", value: t.v, line: t.line };
    if (t.t === "str") {
      let value = "";
      const parts = [...(t.parts ?? [])];
      while (this.now.t === "str") {
        const next = this.take()!;
        value += next.v;
        parts.push(...(next.parts ?? []));
      }
      return { k: "str", value, line: t.line, ...(parts.length ? { parts } : {}) };
    }
    this.take();
    if (t.v === "(") {
      if (this.take(")")) return { k: "tuple", items: [], line: t.line };
      const e = this.many([")"]);
      const each = this.each();
      this.close(")");
      return each.length ? { k: "comp", kind: "gen", of: e, each, line: t.line } : e;
    }
    if (t.v === "[") {
      const items: Expr[] = [];
      while (!this.over && !this.is("]")) {
        items.push(this.one());
        const each = this.each();
        if (each.length) return this.close("]"), { k: "comp", kind: "list", of: items[0]!, each, line: t.line };
        if (!this.take(",")) break;
      }
      this.close("]");
      return { k: "list", items, line: t.line };
    }
    if (t.v === "{") {
      const entries: Array<{ key: Expr | null; value: Expr }> = [];
      const items: Expr[] = [];
      while (!this.over && !this.is("}")) {
        if (this.take("**")) entries.push({ key: null, value: this.unary() });
        else {
          const key = this.one();
          if (this.take(":")) entries.push({ key, value: this.one() });
          else items.push(key);
        }
        const each = this.each();
        if (each.length) return this.close("}"), { k: "comp", kind: items.length ? "set" : "dict", of: items[0] ?? entries[0]!.value, each, line: t.line };
        if (!this.take(",")) break;
      }
      this.close("}");
      return items.length ? { k: "set", items, line: t.line } : { k: "dict", entries, line: t.line };
    }
    return { k: "other", line: t.line };
  }

  /** `for x in y if z`, as often as it is there. */
  private each(): Array<{ target: Expr; from: Expr }> {
    const out: Array<{ target: Expr; from: Expr }> = [];
    while (this.is("for") || this.is("async")) {
      this.take("async");
      this.take("for");
      const target = this.targets();
      this.take("in");
      out.push({ target, from: this.binary() });
      while (this.take("if")) this.binary();
    }
    return out;
  }

  /** The names after `for`: without `in`, which would be an operator. */
  targets(): Expr {
    const line = this.now.line;
    const items: Expr[] = [];
    const paren = this.take("(");
    do {
      if (this.is("in") || this.is(")")) break;
      this.take("*");
      items.push(this.is("(") ? this.targets() : this.after(this.atom()));
    } while (this.take(","));
    if (paren) this.take(")");
    return items.length === 1 ? items[0]! : { k: "tuple", items, line };
  }

  private close(v: string): void {
    // Something in here is not known: go on after the bracket that closes it.
    let depth = 0;
    while (!this.over && !(depth === 0 && this.is(v))) {
      if (this.now.t === "op") depth += "([{".includes(this.now.v) ? 1 : ")]}".includes(this.now.v) ? -1 : 0;
      this.take();
    }
    this.take(v);
  }

  private after(e: Expr): Expr {
    let of = e;
    for (;;) {
      if (this.now.t === "str") return of;
      if (this.take(".")) {
        const name = this.take()!;
        of = { k: "attr", of, name: name.v, line: name.line };
      } else if (this.take("(")) {
        const args: Expr[] = [];
        const kw = new Map<string, Expr>();
        let more = false;
        while (!this.over && !this.is(")")) {
          if (this.is("*") || this.is("**")) {
            this.take();
            this.one();
            more = true;
          } else if (this.now.t === "name" && this.tokens[this.i + 1]?.v === "=" && this.tokens[this.i + 1]?.t === "op") {
            const name = this.take()!.v;
            this.take("=");
            kw.set(name, this.one());
          } else {
            const a = this.one();
            const each = this.each();
            args.push(each.length ? { k: "comp", kind: "gen", of: a, each, line: a.line } : a);
          }
          if (!this.take(",")) break;
        }
        this.close(")");
        of = { k: "call", fn: of, args, kw, more, line: of.line };
      } else if (this.take("[")) {
        const items: Expr[] = [];
        while (!this.over && !this.is("]")) {
          if (this.take(":")) items.push({ k: "other", line: this.now.line });
          else items.push(this.one());
          if (!this.take(",") && !this.is(":")) break;
        }
        this.close("]");
        of = { k: "sub", of, index: items.length === 1 ? items[0]! : { k: "tuple", items, line: of.line }, line: of.line };
      } else return of;
    }
  }

  params(end: string): PyParam[] {
    const out: PyParam[] = [];
    while (!this.over && !this.is(end)) {
      if (this.take("/")) {
        this.take(",");
        continue;
      }
      const star = this.take("**") ? "**" : this.take("*") ? "*" : "";
      if (star === "*" && this.take(",")) continue;
      const name = this.take()!;
      const type = this.take(":") ? this.one() : null;
      const value = this.take("=") ? this.one() : null;
      out.push({ name: name.v, type, value, star, line: name.line });
      if (!this.take(",")) break;
    }
    return out;
  }
}

/** Where the colon that opens a block stands: outside of brackets, and not one of a lambda. */
function colon(tokens: Token[]): number {
  let depth = 0;
  let lambda = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.t === "name" && t.v === "lambda") lambda++;
    if (t.t !== "op") continue;
    if ("([{".includes(t.v)) depth++;
    else if (")]}".includes(t.v)) depth--;
    else if (t.v === ":" && depth === 0) {
      if (lambda) lambda--;
      else return i;
    }
  }
  return -1;
}

const BLOCK = new Set(["if", "elif", "else", "for", "while", "with", "try", "except", "finally", "match", "case"]);

export function parsePython(source: string): Stmt[] {
  const rows = rowsOf(source);
  let at = 0;

  const block = (indent: number): Stmt[] => {
    const out: Stmt[] = [];
    let decorators: Expr[] = [];
    while (at < rows.length && rows[at]!.indent >= indent) {
      const row = rows[at]!;
      if (row.tokens[0]!.v === "@" && row.tokens[0]!.t === "op") {
        decorators.push(new Reader(row.tokens.slice(1)).one());
        at++;
        continue;
      }
      out.push(...statement(row, decorators));
      decorators = [];
    }
    return out;
  };

  const last = (body: Stmt[], line: number) => Math.max(line, ...body.slice(-1).map((s) => s.endLine));

  const statement = (row: Row, decorators: Expr[]): Stmt[] => {
    at++;
    const words = row.tokens;
    const async = words[0]!.v === "async";
    const first = words[async ? 1 : 0];
    const rest = words.slice(async ? 2 : 1);
    const named = first?.t === "name";
    if (named && (first.v === "def" || first.v === "class") && rest[0]) {
      const body = () => {
        const c = colon(words);
        const inline = c >= 0 ? words.slice(c + 1) : [];
        if (inline.length) return simple({ ...row, tokens: inline });
        return at < rows.length && rows[at]!.indent > row.indent ? block(rows[at]!.indent) : [];
      };
      const r = new Reader(rest.slice(1));
      // Type parameters: `class Page[T]:`
      const letters: string[] = [];
      let after = 1;
      if (r.is("[")) {
        let depth = 0;
        let fresh = false;
        do {
          const t = rest[after]!;
          if (fresh && t.t === "name") letters.push(t.v);
          fresh = depth === 1 ? t.v === "," : depth === 0;
          depth += r.is("[") ? 1 : r.is("]") ? -1 : 0;
          after++;
        } while ((r.take(), depth > 0 && !r.over));
      }
      if (first.v === "def") {
        const params = r.take("(") ? r.params(")") : [];
        r.take(")");
        const returns = r.take("->") ? r.one() : null;
        const inner = body();
        return [{ k: "def", name: rest[0].v, async, params, returns, decorators, body: inner, line: row.line, endLine: last(inner, row.endLine) }];
      }
      const call = rest[after]?.v === "(" ? new Reader([rest[0], ...rest.slice(after)]).one() : null;
      const inner = body();
      return [{ k: "class", name: rest[0].v, bases: call?.k === "call" ? call.args : [], kw: call?.k === "call" ? call.kw : new Map(), decorators, body: inner, ...(letters.length ? { letters } : {}), line: row.line, endLine: last(inner, row.endLine) }];
    }
    const c = named && BLOCK.has(first.v) ? colon(words) : -1;
    // `match` and `case` are names, too.
    if (named && c >= 0 && !(/^(match|case)$/.test(first.v) && (rest[0]?.v === "=" || rest[0]?.v === "." || c !== words.length - 1))) {
      const r = new Reader(words.slice(async ? 2 : 1, c));
      let head: Expr | null = null;
      let target: Expr | null = null;
      if (first.v === "for") {
        target = r.targets();
        r.take("in");
        head = r.over ? null : r.many();
      } else if (!r.over) {
        head = r.one();
        if (r.take("as")) target = r.over ? null : r.targets();
      }
      const inline = words.slice(c + 1);
      const body = inline.length ? simple({ ...row, tokens: inline }) : at < rows.length && rows[at]!.indent > row.indent ? block(rows[at]!.indent) : [];
      return [{ k: "block", word: first.v, head, target, body, line: row.line, endLine: last(body, row.endLine) }];
    }
    return simple(row);
  };

  return block(0);
}

/** One line, which may hold several statements: `a = 1; b = 2`. */
function simple(row: Row): Stmt[] {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (const t of row.tokens) {
    if (t.t === "op") depth += "([{".includes(t.v) ? 1 : ")]}".includes(t.v) ? -1 : 0;
    if (t.t === "op" && t.v === ";" && depth === 0) parts.push([]);
    else parts.at(-1)!.push(t);
  }
  return parts.filter((p) => p.length).map((tokens) => plain(tokens, { line: tokens[0]!.line, endLine: row.endLine }));
}

function plain(tokens: Token[], span: { line: number; endLine: number }): Stmt {
  const first = tokens[0]!;
  if (first.t === "name") {
    if (first.v === "return") return { k: "return", value: tokens.length > 1 ? new Reader(tokens.slice(1)).many() : null, ...span };
    if (first.v === "import" || first.v === "from") return imported(tokens, span);
    if (/^(pass|break|continue|raise|del|assert|global|nonlocal|type)$/.test(first.v) && tokens[1]?.v !== "=" && tokens[1]?.v !== "." && tokens[1]?.v !== ":") return { k: "other", word: first.v, ...span };
  }
  const r = new Reader(tokens);
  const left = r.many(["="]);
  const type = r.take(":") ? r.one() : null;
  const targets = [left];
  let value: Expr | null = null;
  while (r.take("=")) {
    if (value) targets.push(value);
    value = r.many(["="]);
  }
  if (type || value) return { k: "assign", targets, type, value, ...span };
  return r.over ? { k: "expr", value: left, ...span } : { k: "other", word: first.v, ...span };
}

function imported(tokens: Token[], span: { line: number; endLine: number }): Stmt {
  const names = (list: Token[]) => {
    const out: Array<{ name: string; as: string; line: number }> = [];
    let part: Token[] = [];
    const end = () => {
      const as = part.findIndex((t) => t.v === "as");
      const name = (as < 0 ? part : part.slice(0, as)).map((t) => t.v).join("");
      if (name) out.push({ name, as: as < 0 ? name : (part[as + 1]?.v ?? name), line: part[0]!.line });
      part = [];
    };
    for (const t of list) t.v === "," ? end() : t.v === "(" || t.v === ")" ? undefined : part.push(t);
    end();
    return out;
  };
  const at = tokens.findIndex((t) => t.v === "import");
  if (tokens[0]!.v === "from") return { k: "import", module: tokens.slice(1, at).map((t) => t.v).join(""), names: names(tokens.slice(at + 1)), as: null, ...span };
  const all = names(tokens.slice(1));
  // `import a, b` is rare: the first one is enough to know the statement, the others are names, too.
  return { k: "import", module: all[0]?.name ?? "", names: null, as: all[0] && all[0].as !== all[0].name ? all[0].as : null, ...span };
}

/** "op.drop_column", "router", or null for anything computed. */
export function pathOf(e: Expr | null | undefined): string | null {
  if (e?.k === "name") return e.id;
  if (e?.k !== "attr") return null;
  const of = pathOf(e.of);
  return of && `${of}.${e.name}`;
}

/** Every statement, also those inside blocks and functions. */
export function* statements(list: Stmt[]): Generator<Stmt> {
  for (const s of list) {
    yield s;
    if ("body" in s) yield* statements(s.body);
  }
}

/** Every expression in one, itself first. */
export function* within(e: Expr | null | undefined): Generator<Expr> {
  if (!e) return;
  yield e;
  switch (e.k) {
    case "attr":
    case "await":
      return yield* within(e.of);
    case "call":
      yield* within(e.fn);
      for (const a of e.args) yield* within(a);
      for (const a of e.kw.values()) yield* within(a);
      return;
    case "list":
    case "tuple":
    case "set":
      for (const a of e.items) yield* within(a);
      return;
    case "dict":
      for (const x of e.entries) {
        yield* within(x.key);
        yield* within(x.value);
      }
      return;
    case "sub":
      yield* within(e.of);
      return yield* within(e.index);
    case "bin":
      yield* within(e.left);
      return yield* within(e.right);
    case "if":
      yield* within(e.yes);
      return yield* within(e.no);
    case "comp":
      yield* within(e.of);
      for (const x of e.each) yield* within(x.from);
  }
}

/** The expressions that stand in a statement itself, not in its body. */
export function expressions(s: Stmt): Expr[] {
  switch (s.k) {
    case "expr":
      return [s.value];
    case "return":
      return s.value ? [s.value] : [];
    case "assign":
      return [...s.targets, ...(s.value ? [s.value] : [])];
    case "block":
      return s.head ? [s.head] : [];
    case "def":
      return [...s.decorators, ...s.params.flatMap((p) => (p.value ? [p.value] : []))];
    case "class":
      return [...s.decorators, ...s.bases];
    default:
      return [];
  }
}
