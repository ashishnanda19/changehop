/**
 * Database migrations of two branches: do they still make one line, and is
 * every table and column there that the other branch's code needs? They are
 * read, never run.
 */
import { basename, dirname } from "node:path/posix";
import { languageOf } from "../languages.js";
import { expressions, parsePython, pathOf, statements, within, type Expr, type Stmt } from "../pysyntax.js";
import { CODE_FILE } from "../routes.js";
import type { Facts, Found } from "./facts.js";
import type { Lines, Tree } from "./repo.js";
import { looksLikeSql, plainName, sqlOps, type Op } from "./sql.js";
import { dotted, isFunction, isNode, keyOf, lineOf, type Node } from "./tsfacts.js";

export interface Migration {
  tool: "Alembic" | "Django" | "SQL" | "JavaScript" | "Rails";
  /** What others name to come after it. */
  id: string | null;
  /** What it comes after; null where files have no such line. */
  after: string[] | null;
  ops: Op[];
  /** What it does that cannot be read. */
  unread: string[];
}

const FOLDER = /(^|\/)(migrations?|migrate|versions|alembic|flyway|drizzle)\/([^/]+\/)*[^/]+\.(sql|py|[cm]?[jt]s|rb)$/i;
const FLYWAY = /(^|\/)[VU]\d[\d._]*__\w+\.sql$/;
export const isMigration = (file: string): boolean => (FOLDER.test(file) || FLYWAY.test(file)) && !/(^|\/)(__init__\.py|env\.py|index\.[jt]s|_[^/]+)$|\.(test|spec|snap)\.|\.d\.ts$/.test(file);

export function readMigration(facts: Facts, tree: Tree, file: string, text: string): Migration | null {
  if (/\.sql$/i.test(file)) return /\.down\.sql$|(^|\/)U\d[^/]*\.sql$|(^|\/)down\.sql$/i.test(file) ? null : { tool: "SQL", id: null, after: null, ops: sqlOps(text), unread: [] };
  if (file.endsWith(".py")) return readPy(file, text);
  if (file.endsWith(".rb")) return /ActiveRecord::Migration/.test(text) ? readRuby(text) : null;
  const ast = facts.parsed(tree, file, text).ast;
  return ast && /\b(up|change)\b/.test(text) ? new JsMigration().read(ast.program) : null;
}

// ------------------------------------------------------------------ Python: Alembic and Django

const word = (e: Expr | null | undefined): string | null => (e?.k === "str" && !e.value.includes("\u0000") ? e.value : null);
const COMPUTED = "a table or column whose name is computed";
const OWN = "code of its own that changes the data or calls something else";

function readPy(file: string, text: string): Migration | null {
  if (!/down_revision|migrations\.Migration/.test(text)) return null;
  const all = parsePython(text);
  const value = (name: string, list: Stmt[] = all): Expr | null => list.flatMap((s) => (s.k === "assign" && s.targets.some((t) => t.k === "name" && t.id === name) && s.value ? [s.value] : []))[0] ?? null;
  const cls = all.find((s): s is Stmt & { k: "class" } => s.k === "class" && s.name === "Migration");
  if (cls) return django(file, cls, value("dependencies", cls.body), value("operations", cls.body));
  const id = word(value("revision"));
  if (id === null) return null;
  const m: Migration = { tool: "Alembic", id, after: items(value("down_revision")).flatMap((e) => word(e) ?? []), ops: [], unread: [] };
  const consts = new Map(all.flatMap((s) => (s.k === "assign" && s.targets[0]?.k === "name" && word(s.value) !== null ? [[s.targets[0].id, word(s.value)!] as const] : [])));
  const up = all.find((s): s is Stmt & { k: "def" } => s.k === "def" && s.name === "upgrade");
  const text1 = (e: Expr | null | undefined): string | null => word(e) ?? (e?.k === "name" ? (consts.get(e.id) ?? null) : null);
  // `with op.batch_alter_table("users") as batch:`
  const batches = new Map<string, string>();
  const helpers = new Map(all.flatMap((s) => (s.k === "def" && !/^(up|down)grade$/.test(s.name) ? [[s.name, s.body] as const] : [])));
  const walk = (list: Stmt[], careful: boolean): void => {
    for (const s of list) {
      if (s.k === "block" && s.word === "with" && s.head?.k === "call" && /\.batch_alter_table$/.test(pathOf(s.head.fn) ?? "") && s.target?.k === "name") {
        const table = text1(s.head.args[0] ?? s.head.kw.get("table_name"));
        if (table) batches.set(s.target.id, table);
      }
      for (const top of expressions(s)) for (const e of within(top)) if (e.k === "call") {
        alembic(m, e, batches, text1, careful);
        const helper = e.fn.k === "name" ? helpers.get(e.fn.id) : undefined;
        if (helper) {
          helpers.delete((e.fn as { id: string }).id);
          walk(helper, careful);
        }
        if (e.fn.k === "attr" && /^(execute|commit|query|bulk_\w+)$/.test(e.fn.name) && pathOf(e.fn.of) !== "op") m.unread.push(OWN);
      }
      if ("body" in s && s.k !== "def" && s.k !== "class") walk(s.body, careful || (s.k === "block" && /^(if|elif|else|for|try|except|while)$/.test(s.word)));
    }
  };
  walk(up?.body ?? [], false);
  return m;
}

const items = (e: Expr | null): Expr[] => (!e ? [] : e.k === "tuple" || e.k === "list" || e.k === "set" ? e.items : [e]);

function alembic(m: Migration, e: Expr & { k: "call" }, batches: Map<string, string>, text: (e: Expr | null | undefined) => string | null, careful: boolean): void {
  if (e.fn.k !== "attr" || e.fn.of.k !== "name") return;
  const batch = batches.get(e.fn.of.id);
  if (e.fn.of.id !== "op" && batch === undefined) return;
  const what = e.fn.name;
  const args = batch === undefined ? e.args : [{ k: "str", value: batch, line: e.line } as Expr, ...e.args];
  const table = text(args[0] ?? e.kw.get("table_name") ?? e.kw.get("old_table_name"));
  const put = (kind: Op["do"], t: string | null, column: string | null | undefined, more: Partial<Op> = {}) => {
    if (t === null || column === undefined) return void m.unread.push(COMPUTED);
    m.ops.push({ do: kind, table: plainName(t), column: column === null ? null : plainName(column), line: e.line, ...(careful ? { careful } : {}), ...more });
  };
  const col = (x: Expr | null | undefined): string | undefined => (x?.k === "call" ? text(x.args[0] ?? x.kw.get("name")) : text(x)) ?? undefined;
  const rename = (t: string | null, from: string | undefined, to: string | undefined) => (put("gone", t, from, to ? { to: plainName(to) } : {}), put("new", t, to));
  switch (what) {
    case "create_table":
      return put("new", table, null);
    case "drop_table":
      return put("gone", table, null);
    case "rename_table": {
      const to = text(args[1] ?? e.kw.get("new_table_name"));
      put("gone", table, null, to ? { to: plainName(to) } : {});
      return put("new", to, null);
    }
    case "add_column":
      return put("new", table, col(args[1] ?? e.kw.get("column")));
    case "drop_column":
      return put("gone", table, col(args[1] ?? e.kw.get("column_name")));
    case "alter_column": {
      const from = col(args[1] ?? e.kw.get("column_name"));
      const to = e.kw.get("new_column_name") ?? e.kw.get("name");
      return to ? rename(table, from, col(to)) : put("use", table, from);
    }
    case "create_index":
    case "create_unique_constraint": {
      const at = batch === undefined ? text(args[1] ?? e.kw.get("table_name")) : batch;
      const cols = args[2] ?? e.kw.get("columns");
      for (const c of items(cols ?? null)) if (text(c)) put("use", at, text(c)!);
      return;
    }
    case "create_foreign_key": {
      const [from, to, own, other] = batch === undefined ? args.slice(1) : [args[0], args[2], args[3], args[4]];
      for (const c of items(own ?? null)) if (text(c)) put("use", text(from), text(c)!);
      for (const c of items(other ?? null)) if (text(c)) put("use", text(to), text(c)!);
      return;
    }
    case "execute": {
      const sql = e.args[0]?.k === "call" ? e.args[0].args[0] : e.args[0];
      if (word(sql) === null) return void m.unread.push("SQL that is put together while it runs");
      return void m.ops.push(...sqlOps(word(sql)!, sql!.line).map((o) => (careful ? { ...o, careful } : o)));
    }
  }
}

function django(file: string, _cls: Stmt, dependencies: Expr | null, operations: Expr | null): Migration {
  const app = basename(dirname(dirname(file)));
  const m: Migration = { tool: "Django", id: basename(file, ".py"), after: [], ops: [], unread: [] };
  for (const d of items(dependencies)) if (d.k === "tuple" && word(d.items[0]) === app && word(d.items[1]) !== null) m.after!.push(word(d.items[1])!);
  const one = (e: Expr): void => {
    if (e.k !== "call") return;
    const what = (pathOf(e.fn) ?? "").split(".").at(-1)!;
    const arg = (name: string, i: number) => word(e.kw.get(name) ?? e.args[i]);
    const table = (model: string | null) => (model === null ? null : `${app}.${model}`.toLowerCase());
    const put = (kind: Op["do"], model: string | null, column: string | null, more: Partial<Op> = {}) => {
      const t = table(model);
      if (t) m.ops.push({ do: kind, table: t, column: column?.toLowerCase() ?? null, line: e.line, ...more });
      else m.unread.push(COMPUTED);
    };
    const model = arg("model_name", 0);
    const name = arg("name", 1);
    const [from, to] = [arg("old_name", 0), arg("new_name", 1)];
    switch (what) {
      case "CreateModel":
        return put("new", arg("name", 0), null);
      case "DeleteModel":
        return put("gone", arg("name", 0), null);
      case "RenameModel":
        put("gone", from, null, to ? { to: to.toLowerCase() } : {});
        return put("new", to, null);
      case "AddField":
        return name ? put("new", model, name) : undefined;
      case "RemoveField":
        return name ? put("gone", model, name) : undefined;
      case "AlterField":
        return name ? put("use", model, name) : undefined;
      case "RenameField": {
        const [a, b] = [arg("old_name", 1), arg("new_name", 2)];
        if (a) put("gone", model, a, b ? { to: b.toLowerCase() } : {});
        if (b) put("new", model, b);
        return;
      }
      case "AddIndex":
      case "AddIndexConcurrently":
      case "AddConstraint":
      case "AlterModelTable":
        return put("use", model, null);
      case "SeparateDatabaseAndState":
        for (const x of items(e.kw.get("database_operations") ?? e.args[0] ?? null)) one(x);
        return;
      case "RunSQL": {
        const sql = e.kw.get("sql") ?? e.args[0];
        const texts = items(sql ?? null).map(word);
        if (!texts.length || texts.some((t) => t === null)) m.unread.push("SQL that is put together while it runs");
        else for (const [i, t] of texts.entries()) m.ops.push(...sqlOps(t!, items(sql ?? null)[i]!.line));
        return;
      }
      case "RunPython":
        return void m.unread.push("code that runs (RunPython)");
      case "AlterModelOptions":
      case "AlterModelManagers":
      case "AlterUniqueTogether":
      case "AlterIndexTogether":
      case "AlterOrderWithRespectTo":
      case "RemoveIndex":
      case "RemoveIndexConcurrently":
      case "RenameIndex":
      case "RemoveConstraint":
        return;
      default:
        m.unread.push(`an operation of its own (${what})`);
    }
  };
  if (operations && operations.k !== "list") m.unread.push("operations that are computed");
  for (const o of items(operations)) one(o);
  return m;
}

// ------------------------------------------------------------------ Rails

function readRuby(text: string): Migration {
  const m: Migration = { tool: "Rails", id: null, after: null, ops: [], unread: [] };
  let down = false;
  const N = String.raw`[:"']([\w.]+)["']?`;
  text.split("\n").forEach((l, i) => {
    if (/^\s*def\s+/.test(l)) down = /^\s*def\s+(self\.)?down\b/.test(l);
    if (down || /^\s*#/.test(l)) return;
    const put = (kind: Op["do"], table: string, column: string | null, more: Partial<Op> = {}) => m.ops.push({ do: kind, table: plainName(table), column: column === null ? null : plainName(column), line: i + 1, ...(/if_(not_)?exists:\s*true|\b(if|unless)\b/.test(l) ? { careful: true } : {}), ...more });
    const is = (what: string, ...args: string[]) => l.match(new RegExp(`\\b${what}[\\s(]+${args.join("\\s*,\\s*")}`));
    let x: RegExpMatchArray | null;
    if ((x = is("create_table", N))) put("new", x[1]!, null);
    else if ((x = is("drop_table", N))) put("gone", x[1]!, null);
    else if ((x = is("rename_table", N, N))) put("gone", x[1]!, null, { to: x[2]! }), put("new", x[2]!, null);
    else if ((x = is("add_column", N, N))) put("new", x[1]!, x[2]!);
    else if ((x = is("remove_column", N, N))) put("gone", x[1]!, x[2]!);
    else if ((x = is("rename_column", N, N, N))) put("gone", x[1]!, x[2]!, { to: x[3]! }), put("new", x[1]!, x[3]!);
    else if ((x = is("(?:change_column\\w*|add_index)", N, N))) put("use", x[1]!, x[2]!);
    else if ((x = is("change_table", N))) put("use", x[1]!, null), m.unread.push("change_table");
    else if (/\bexecute\b/.test(l)) m.unread.push("SQL in its own code");
  });
  return m;
}

// ------------------------------------------------------------------ JavaScript: Knex, Kysely, Sequelize, TypeORM, plain SQL

class JsMigration {
  private m: Migration = { tool: "JavaScript", id: null, after: null, ops: [], unread: [] };
  private consts = new Map<string, string>();
  private helpers = new Map<string, Node>();
  private imported = new Set<string>();
  /** What `up` gets: `knex`, `db`, `queryInterface`. */
  private db: string | null = null;

  read(program: Node): Migration | null {
    const ups: Node[] = [];
    const look = (n: Node): void => {
      const f = isFunction(n) ? n : null;
      const named = f && ((n.id?.name as string | undefined) ?? (n.key ? keyOf(n) : null));
      if (n.type === "ImportDeclaration") for (const x of n.specifiers as Node[]) this.imported.add(x.local.name);
      if (n.type === "VariableDeclarator" && n.id.type === "Identifier") {
        if (isFunction(n.init) && !/^(up|down|change)$/.test(n.id.name)) this.helpers.set(n.id.name, n.init);
        if (n.init?.type === "StringLiteral") this.consts.set(n.id.name, n.init.value);
        if (/^(up|change)$/.test(n.id.name) && isFunction(n.init)) ups.push(n.init);
      }
      if (n.type === "AssignmentExpression" && /(^|\.)up$/.test(dotted(n.left) ?? "") && isFunction(n.right)) ups.push(n.right);
      if ((n.type === "ObjectProperty" || n.type === "ClassProperty") && keyOf(n) === "up" && isFunction(n.value)) ups.push(n.value);
      const own = f && (named ?? null);
      if (named === "up" || named === "change") ups.push(n);
      else if (own) this.helpers.set(own, n);
      else for (const c of kids(n)) look(c);
    };
    look(program);
    if (!ups.length) return null;
    const db = ups[0]!.params[0] as Node | undefined;
    this.db = db?.type === "Identifier" ? db.name : null;
    this.walk(ups[0]!.body, false, new Map());
    if (!this.m.ops.length && !this.m.unread.length && ups[0]!.body.body?.length !== 0) this.m.unread.push(OWN);
    return this.m;
  }

  /** A name as it is known: its text, a constant of the file, or a member of a list of names (`MetaTable.USERS`), which is a name, too. */
  private name(n: Node | null | undefined): string | null {
    if (n?.type === "StringLiteral") return n.value;
    if (n?.type === "TemplateLiteral" && n.quasis.length === 1) return n.quasis[0].value.cooked;
    if (n?.type === "Identifier") return this.consts.get(n.name) ?? null;
    return dotted(n)?.replaceAll(".", "$") ?? null;
  }

  private put(kind: Op["do"], table: string | null | undefined, column: string | null | undefined, n: Node, careful: boolean, more: Partial<Op> = {}): void {
    if (table === undefined || table === null || column === undefined) return void this.m.unread.push(COMPUTED);
    this.m.ops.push({ do: kind, table: plainName(table), column: column === null ? null : plainName(column), line: lineOf(n), ...(careful ? { careful } : {}), ...more });
  }

  private sql(n: Node, careful: boolean): boolean {
    const quasis = n.type === "StringLiteral" ? [n.value as string] : n.type === "TemplateLiteral" ? (n.quasis as Node[]).map((q) => (q.value.cooked ?? "") as string) : null;
    if (!quasis) return false;
    const text = quasis.join(" \u0000 ");
    if (!looksLikeSql(text)) return false;
    if (/\b(table|from|into|update|column|join)\s+["`]?\s?\u0000/i.test(text)) this.m.unread.push("SQL that is put together while it runs");
    this.m.ops.push(...sqlOps(text, lineOf(n)).filter((o) => !`${o.table}${o.column}`.includes("\u0000")).map((o) => (careful ? { ...o, careful } : o)));
    return true;
  }

  private walk(n: Node, careful: boolean, tables: Map<string, string>): void {
    if (this.sql(n, careful)) return;
    if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && !n.callee.computed) this.call(n, careful, tables);
    if (n.type === "CallExpression" && n.callee.type === "Identifier") {
      const name = n.callee.name as string;
      const helper = this.helpers.get(name);
      this.helpers.delete(name);
      if (helper) this.walk(helper.body, careful, new Map());
      else if (name === this.db && this.name(n.arguments[0]) !== null) this.put("use", this.name(n.arguments[0]), null, n, careful);
      else if (this.imported.has(name) && (n.arguments as Node[]).some((a) => dotted(a)?.split(".")[0] === this.db)) this.m.unread.push(OWN);
    }
    const inside = careful || /^(IfStatement|ConditionalExpression|TryStatement|LogicalExpression)$/.test(n.type) || /^For|^While/.test(n.type);
    for (const c of kids(n)) this.walk(c, inside, tables);
  }

  private call(n: Node, careful: boolean, tables: Map<string, string>): void {
    const what = n.callee.property.name as string;
    const a = n.arguments as Node[];
    const of = n.callee.object as Node;
    const on = dotted(of) ?? "";
    const wait = careful || /IfExists$|IfNotExists$/.test(what);
    /** `new TableColumn({ name: "x" })`, `{ name: "x" }` */
    const inObject = (x: Node | undefined): string | undefined => {
      const o = x?.type === "NewExpression" ? (x.arguments[0] as Node | undefined) : x;
      const p = o?.type === "ObjectExpression" ? (o.properties as Node[]).find((y) => y.type === "ObjectProperty" && keyOf(y) === "name") : undefined;
      return (p && this.name(p.value)) ?? undefined;
    };
    const rename = (table: string | null | undefined, from: string | null, to: string | null) => (this.put("gone", table, from ?? undefined, n, wait, to ? { to: plainName(to) } : {}), this.put("new", table, to ?? undefined, n, wait));

    // Inside `alterTable("users", (table) => { table.dropColumn("name") })`.
    let root = of;
    while (root.type === "CallExpression" && root.callee.type === "MemberExpression") root = root.callee.object;
    const table = root.type === "Identifier" ? tables.get(root.name) : undefined;
    if (table !== undefined) {
      if (of !== root) return; // .notNullable().defaultTo()
      if (/^dropColumns?$/.test(what)) for (const x of a) this.put("gone", table, this.name(x) ?? undefined, n, wait);
      else if (what === "renameColumn") rename(table, this.name(a[0]), this.name(a[1]));
      else if (/^(index|unique|foreign|primary)$/.test(what)) for (const x of a[0]?.type === "ArrayExpression" ? (a[0].elements as Node[]) : a.slice(0, 1)) this.name(x) !== null && this.put("use", table, this.name(x)!, n, wait);
      else if (!/^(drop|set|comment|engine|charset|collate|check|queryContext|timestamps)/.test(what) && a[0] && this.name(a[0]) !== null) this.put(this.altered.has(n) ? "use" : "new", table, this.name(a[0])!, n, wait);
      return;
    }

    if (/^(selectFrom|insertInto|updateTable|deleteFrom)$/.test(what) && this.name(a[0]) !== null) return this.put("use", this.name(a[0])!.split(/\s+as\s+/i)[0], null, n, wait);

    if (/\bqueryInterface$/i.test(on) || /\bqueryRunner$/i.test(on)) {
      const t = this.name(a[0]) ?? inObject(a[0]);
      if (what === "createTable") return this.put("new", t, null, n, wait || a[1]?.type === "BooleanLiteral");
      if (what === "dropTable") return this.put("gone", t, null, n, wait);
      if (what === "renameTable") return this.put("gone", t, null, n, wait, this.name(a[1]) ? { to: plainName(this.name(a[1])!) } : {}), this.put("new", this.name(a[1]), null, n, wait);
      if (what === "addColumn") return this.put("new", t, this.name(a[1]) ?? inObject(a[1]), n, wait);
      if (/^(removeColumn|dropColumn)$/.test(what)) return this.put("gone", t, this.name(a[1]) ?? undefined, n, wait);
      if (what === "renameColumn") return rename(t, this.name(a[1]), this.name(a[2]) ?? inObject(a[2]) ?? null);
      if (what === "changeColumn") return this.put("use", t, this.name(a[1]) ?? inObject(a[1]), n, wait);
      return;
    }

    // Knex and Kysely: `knex.schema.createTable(…)`, `db.schema.alterTable("t").addColumn("c")`.
    const chain: Node[] = [];
    for (let x: Node = of; x.type === "CallExpression" && x.callee.type === "MemberExpression"; x = x.callee.object) chain.push(x);
    const start = chain.at(-1)?.callee.object ?? of;
    if (!/(^|\.)schema$/.test(dotted(start) ?? "") && !chain.some((x) => /(^|\.)schema$/.test(dotted(x.callee.object) ?? ""))) return;
    if (/^(createTable|createTableIfNotExists|createTableLike)$/.test(what)) this.put("new", this.name(a[0]), null, n, wait);
    else if (/^dropTable(IfExists)?$/.test(what)) this.put("gone", this.name(a[0]), null, n, wait);
    else if (what === "renameTable") this.put("gone", this.name(a[0]), null, n, wait, this.name(a[1]) ? { to: plainName(this.name(a[1])!) } : {}), this.put("new", this.name(a[1]), null, n, wait);
    else if (/^(alterTable|table)$/.test(what)) {
      const t = this.name(a[0]);
      const p = a[1] && isFunction(a[1]) ? (a[1].params[0] as Node | undefined) : undefined;
      if (t === null) this.m.unread.push(COMPUTED);
      else if (p?.type === "Identifier") {
        tables.set(p.name, t);
        this.marks(a[1]!);
      } else this.put("use", t, null, n, wait);
    } else {
      const alter = chain.find((x) => x.callee.property.name === "alterTable");
      if (!alter || !/^(addColumn|dropColumn|renameColumn|alterColumn)$/.test(what)) return;
      const t = this.name(alter.arguments[0]);
      if (what === "addColumn") this.put("new", t, this.name(a[0]) ?? undefined, n, wait);
      else if (what === "dropColumn") this.put("gone", t, this.name(a[0]) ?? undefined, n, wait);
      else if (what === "renameColumn") rename(t, this.name(a[0]), this.name(a[1]));
      else this.put("use", t, this.name(a[0]) ?? undefined, n, wait);
    }
  }

  /** `table.string("name").alter()` changes a column that is there. */
  private altered = new Set<Node>();
  private marks(fn: Node): void {
    const look = (n: Node): void => {
      if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.property.name === "alter") for (let x: Node = n.callee.object; x.type === "CallExpression"; x = x.callee.type === "MemberExpression" ? x.callee.object : x.callee) this.altered.add(x);
      for (const c of kids(n)) look(c);
    };
    look(fn);
  }
}

function kids(n: Node): Node[] {
  const out: Node[] = [];
  for (const k of Object.keys(n)) {
    if (/^(loc|start|end|extra|\w+Comments|range|errors|tokens|typeAnnotation|returnType|typeParameters)$/.test(k)) continue;
    const v = n[k];
    if (Array.isArray(v)) out.push(...v.filter(isNode));
    else if (isNode(v)) out.push(v);
  }
  return out;
}

// ------------------------------------------------------------------ what does not fit

/** The last ones of the line, by folder: more than one, and the tool does not know which is the newest. */
export function lineEnds(facts: Facts, tree: Tree, files: string[]): Found[] {
  const out: Found[] = [];
  for (const folder of new Set(files.filter((f) => f.endsWith(".py") && isMigration(f)).map(dirname))) {
    const all = [...tree.files.keys()].filter((f) => dirname(f) === folder && f.endsWith(".py") && isMigration(f));
    tree.load(all);
    const read = all.flatMap((file) => ((m) => (m?.id && m.after ? [{ file, m }] : []))(facts.migration(tree, file)));
    const followed = new Set(read.flatMap((x) => x.m.after!));
    const ends = read.filter((x) => !followed.has(x.m.id!)).sort((a, b) => a.file.localeCompare(b.file));
    if (ends.length < 2) continue;
    // Said at a file that one of the branches brought.
    const at = ends.filter((x) => files.includes(x.file)).at(-1) ?? ends.at(-1)!;
    const others = ends.filter((x) => x !== at).map((x) => basename(x.file));
    out.push({
      level: "break", kind: "two-ends", file: at.file, line: 1, key: `ends ${folder}`,
      message: `is a last migration of ${folder}, and so ${others.length === 1 ? `is ${others[0]}` : `are ${others.slice(0, 3).join(", ")}`}. ${at.m.tool} does not run with ${ends.length === 2 ? "two" : ends.length} ends: one has to come after the other, or a merge migration has to join them.`,
      cause: () => `added ${others.slice(0, 2).join(" and ")}, which does not come after this one either`,
    });
  }
  return out;
}

const same = (a: Op, b: Op) => a.table === b.table && a.column === b.column;
type Placed = Op & { file: string };

/** What new migrations of a branch leave behind, when all of them have run. */
function left(ops: Placed[]): { made: Placed[]; gone: Placed[] } {
  const now = new Map<string, Placed>();
  const before = new Map<string, "new" | "gone">();
  for (const o of ops) {
    if (o.do === "use") continue;
    const key = `${o.table} ${o.column}`;
    if (!before.has(key)) before.set(key, o.do);
    now.set(key, o);
  }
  const all = [...now].filter(([key, o]) => before.get(key) === o.do).map(([, o]) => o);
  return { made: all.filter((o) => o.do === "new"), gone: all.filter((o) => o.do === "gone") };
}

const thing = (o: Op) => (o.column === null ? `the table ${o.table}` : `the column ${o.table}.${o.column}`);

export function migrations(facts: Facts, before: Tree, trees: readonly [Tree, Tree], merged: Tree, diffs: readonly [Map<string, Lines>, Map<string, Lines>], unread: Set<string>): Found[] {
  const out: Found[] = [];
  const fresh = trees.map((t, i) => [...diffs[i]!.keys()].filter((f) => isMigration(f) && !before.has(f) && t.has(f) && merged.has(f)).sort());
  const ops = trees.map((t, i) => fresh[i]!.flatMap((file) => {
    const m = facts.migration(t, file);
    for (const why of m?.unread ?? []) unread.add(`${file}: ${why}`);
    return (m?.ops ?? []).map((o): Placed => ({ ...o, file }));
  }));
  const nets = ops.map(left);

  // The same one twice.
  for (const o of nets[1]!.made) {
    const twin = nets[0]!.made.find((x) => same(x, o));
    // Both may have the same file: then it is there once.
    if (!twin || twin.file === o.file || o.careful || twin.careful) continue;
    out.push({ level: "break", kind: "made-twice", file: o.file, line: o.line, key: `made ${o.file} ${o.table} ${o.column}`, thing: `${o.table} ${o.column}`, message: `adds ${thing(o)}, which ${basename(twin.file)} adds, too (line ${twin.line}). The second one fails.`, cause: () => `added it in ${twin.file}` });
  }

  for (const [i, j] of [[0, 1], [1, 0]] as const) {
    const gone = nets[i]!.gone.filter((g) => !nets[j]!.made.some((m) => same(m, g)));
    if (!gone.length) continue;
    const hit = (o: { table: string; column: string | null }) => gone.find((g) => g.table === o.table && (g.column === null || g.column === o.column));
    const why = (g: Placed) => () => `${g.to ? `renamed it to ${g.to}` : "dropped it"} (${g.file}:${g.line})`;
    const say = (o: Op, file: string, level: Found["level"], text: (g: Placed) => string) => {
      const g = hit(o);
      if (g && !out.some((f) => f.file === file && f.line === o.line)) out.push({ level, kind: "gone-from-database", file, line: o.line, key: `gone ${file} ${g.table} ${g.column}`, thing: `${g.table} ${g.column} ${g.file} ${isMigration(file)}`, message: text(g), cause: why(g) });
    };
    // New migrations of the other one. In a new database the older name runs first.
    for (const o of ops[j]!) {
      if (o.careful || nets[j]!.made.some((m) => m.column === null && m.table === o.table)) continue;
      const g = hit(o);
      if (!g || (o.do === "gone" && g.column === null && o.column === null && !g.to)) continue;
      const later = basename(o.file) > basename(g.file) && !o.file.endsWith(".py");
      say(o, o.file, later ? "break" : "look", (x) => `changes ${thing(x)}, which ${basename(x.file)} ${x.to ? "renames" : "drops"}. ${later ? "It runs after that and fails." : "Which of them runs first decides whether it fails."}`);
    }
    // SQL in the code the other one wrote.
    for (const [file, d] of diffs[j]) {
      if (isMigration(file) || !(languageOf(file) || file.endsWith(".sql")) || !d.added.length || !merged.has(file)) continue;
      const added = new Set(d.added.map((l) => l.line));
      const text = trees[j].text(file);
      const now = merged.text(file);
      if (text === null || now === null || !gone.some((g) => text.toLowerCase().includes(g.table))) continue;
      const mine = queries(file, text).filter((o) => added.has(o.line));
      for (const o of queries(file, now)) if (hit(o) && mine.some((m) => same(m, o))) say(o, file, "break", (g) => `its SQL uses ${thing(g)}, which a migration ${g.to ? "renames" : "drops"}.`);
    }
  }
  return out;
}

/** The SQL that stands as text in a file. */
function queries(file: string, text: string): Op[] {
  if (file.endsWith(".sql")) return sqlOps(text).filter((o) => o.do === "use");
  const out: Op[] = [];
  let line = 1;
  let from = 0;
  for (const m of text.matchAll(/"""([\s\S]*?)"""|'''([\s\S]*?)'''|`((?:\\[\s\S]|[^`\\])*)`|"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'/g)) {
    line += count(text, from, m.index);
    from = m.index;
    const inner = m.slice(1).find((x) => x !== undefined) ?? "";
    if (inner.length < 12 || !looksLikeSql(inner)) continue;
    out.push(...sqlOps(inner.replace(/\\(["'`])/g, "$1").replace(/\$\{[^}]*\}|\{\w+\}/g, "\u0000"), line).filter((o) => o.do === "use"));
  }
  return out;
}

function count(text: string, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

// ------------------------------------------------------------------ Prisma

export interface PrismaModel {
  line: number;
  fields: Map<string, number>;
}

export function readPrisma(text: string): Map<string, PrismaModel> {
  const out = new Map<string, PrismaModel>();
  let now: PrismaModel | null = null;
  text.split("\n").forEach((l, i) => {
    const start = l.match(/^\s*(?:model|view)\s+(\w+)\s*\{/);
    if (start) out.set(start[1]!, (now = { line: i + 1, fields: new Map() }));
    else if (/^\s*\}/.test(l)) now = null;
    else if (now) {
      const f = l.match(/^\s*(\w+)\s+\w/);
      if (f && !/^\s*(@@|\/\/)/.test(l)) now.fields.set(f[1]!, i + 1);
      // `@@unique([a, b])` and `@@id` give a name for both together.
      const both = l.match(/^\s*@@(?:unique|id)\(\s*(?:fields:\s*)?\[([^\]]+)\](?:.*\bname:\s*"(\w+)")?/);
      if (both) now.fields.set(both[2] ?? both[1]!.split(",").map((x) => x.trim()).join("_"), i + 1);
    }
  });
  return out;
}

const QUERY = /^(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)$/;
const PARTS = new Set(["where", "select", "data", "include", "orderBy", "create", "update", "by", "distinct", "omit"]);
const ALWAYS = /^(AND|OR|NOT|_count|_sum|_avg|_min|_max|_relevance)$/;

/** `prisma.user.findMany({ select: { name: true } })` against schema.prisma. */
export function prismaUses(facts: Facts, tree: Tree, files: string[]): Found[] {
  const schema = facts.prisma(tree);
  if (!schema) return [];
  const out: Found[] = [];
  const byName = new Map([...schema.models].map(([name, m]) => [name[0]!.toLowerCase() + name.slice(1), { name, m }]));
  for (const file of files) {
    if (!CODE_FILE.test(file)) continue;
    const text = tree.text(file);
    if (text === null || !/\.(find|create|update|upsert|delete|count|aggregate|groupBy)/.test(text)) continue;
    const ast = facts.parsed(tree, file, text).ast;
    const had = (user: Tree, model: string, field: string | null) => ((x) => (field === null ? x !== undefined : x?.fields.has(field) === true))(facts.prisma(user)?.models.get(model));
    const put = (n: Node, model: string, field: string | null, at: string) =>
      out.push({
        level: "break", kind: "gone-from-database", file, line: lineOf(n), key: `prisma ${file} ${model} ${field}`, thing: `prisma ${model} ${field}`, message: field === null ? `asks for the model ${model}, which ${at} does not have.` : `asks for "${field}" of ${model}, which ${at} does not have.`,
        holds: (user) => had(user, model, field),
        cause: (user) => ((m) => `took ${field === null ? model : `"${field}"`} out of ${at}${m ? ` (it was at line ${field === null ? m.line : m.fields.get(field)})` : ""}`)(facts.prisma(user)?.models.get(model)),
      });
    const look = (n: Node): void => {
      const c = n.type === "CallExpression" && n.callee.type === "MemberExpression" ? (n.callee as Node) : null;
      const of = c && !c.computed && QUERY.test(c.property.name) && c.object.type === "MemberExpression" && !c.object.computed ? (c.object as Node) : null;
      const client = of && dotted(of.object);
      if (of && client && /(^|\.)(\w*prisma\w*|db|tx|trx|client|database)$/i.test(client)) {
        const model = byName.get(of.property.name);
        if (!model) put(of.property, of.property.name[0].toUpperCase() + of.property.name.slice(1), null, schema.file);
        else for (const p of (n.arguments[0]?.properties ?? []) as Node[]) {
          if (p.type !== "ObjectProperty" || !PARTS.has(keyOf(p) ?? "")) continue;
          for (const o of p.value.type === "ArrayExpression" ? (p.value.elements as Node[]) : [p.value as Node]) {
            if (o?.type === "StringLiteral" && !model.m.fields.has(o.value)) put(o, model.name, o.value, schema.file);
            for (const x of (o?.type === "ObjectExpression" ? o.properties : []) as Node[]) {
              const key = x.type === "ObjectProperty" ? keyOf(x) : null;
              if (key && !model.m.fields.has(key) && !ALWAYS.test(key)) put(x, model.name, key, schema.file);
            }
          }
        }
      }
      for (const x of kids(n)) look(x);
    };
    if (ast) look(ast.program);
  }
  return out;
}
