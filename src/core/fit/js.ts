/**
 * What one JavaScript or TypeScript file brings in, gives out, declares,
 * uses and calls: enough to see that two branches do not fit. It knows no
 * scopes (a name declared anywhere in the file counts as declared), so it
 * misses some breaks rather than inventing them.
 */
import { parse } from "@babel/parser";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = { type: string; loc?: { start: { line: number } } | null; [key: string]: any };

export interface Import {
  source: string;
  line: number;
  /** The names asked for; "default" for the default one. */
  names: Array<{ name: string; local: string; line: number }>;
  /** The name that holds the whole module, if any: `import * as m`, `const m = require()`. */
  whole: string | null;
  /** require() gives undefined for a missing name, import stops the program. */
  cjs: boolean;
}

export interface Signature {
  min: number;
  max: number;
  line: number;
}

export interface JsFacts {
  /** Why the file could not be read at all. */
  error: { text: string; line: number } | null;
  imports: Import[];
  /** Imports whose name is computed. */
  computed: number;
  exports: Map<string, number>;
  /** Exported name → the name it has inside. */
  inside: Map<string, string>;
  /** `export * from`. */
  stars: string[];
  /** It gives out more than can be read here. */
  open: boolean;
  signatures: Map<string, Signature>;
  calls: Array<{ name: string; of: string | null; line: number; args: number }>;
  /** `m.x` for names that hold a whole module. */
  members: Array<{ of: string; name: string; line: number }>;
  declared: Map<string, number>;
  used: Map<string, number>;
  twice: Array<{ name: string; line: number }>;
}

const SKIP = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "range", "errors", "tokens"]);

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";
const lineOf = (n: Node) => n.loc?.start.line ?? 0;
const nameOf = (n: Node | null | undefined): string | null => (n?.type === "Identifier" ? n.name : n?.type === "StringLiteral" ? n.value : null);
const text = (n: Node | null | undefined): string | null => (n?.type === "StringLiteral" ? n.value : n?.type === "TemplateLiteral" && n.quasis.length === 1 ? n.quasis[0].value.cooked : null);
const isFunction = (n: Node | null | undefined): n is Node => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|TSDeclareFunction)$/.test(n?.type ?? "");

function signature(fn: Node): Signature {
  const params = (fn.params as Node[]).filter((p) => !(p.type === "Identifier" && p.name === "this"));
  const optional = (p: Node) => p.type === "AssignmentPattern" || p.type === "RestElement" || p.optional === true;
  let min = params.length;
  while (min > 0 && optional(params[min - 1]!)) min--;
  // `arguments` takes what is given.
  return { min, max: params.some((p) => p.type === "RestElement") ? Infinity : params.length, line: lineOf(fn) };
}

export type Parsed = { ast: Node; error: null } | { ast: null; error: { text: string; line: number } };

export function parseJs(file: string, source: string): Parsed {
  try {
    const ts = /\.(m|c)?tsx?$/.test(file);
    const ast = parse(source, {
      sourceType: "unambiguous",
      errorRecovery: true,
      allowReturnOutsideFunction: true,
      allowUndeclaredExports: true,
      plugins: ["decorators", ...(ts ? (["typescript"] as const) : (["flow"] as const)), ...(/\.(m|c)?ts$/.test(file) ? [] : (["jsx"] as const))],
    }) as unknown as Node;
    return { ast, error: null };
  } catch (e) {
    const err = e as { message: string; loc?: { line: number } };
    return { ast: null, error: { text: err.message.split("\n")[0]!.replace(/ \(\d+:\d+\)$/, ""), line: err.loc?.line ?? 1 } };
  }
}

export function readJs({ ast, error }: Parsed): JsFacts {
  const facts: JsFacts = { error: null, imports: [], computed: 0, exports: new Map(), inside: new Map(), stars: [], open: false, signatures: new Map(), calls: [], members: [], declared: new Map(), used: new Map(), twice: [] };
  if (!ast) return { ...facts, error, open: true };
  for (const e of (ast.errors ?? []) as Array<{ reasonCode?: string; message: string; loc?: { line: number } }>) {
    const name = e.message.match(/Identifier '([^']+)' has already been declared/)?.[1];
    if (name) facts.twice.push({ name, line: e.loc?.line ?? 0 });
    else if (e.reasonCode === "DuplicateExport") facts.twice.push({ name: e.message.match(/`([^`]+)`/)?.[1] ?? "default", line: e.loc?.line ?? 0 });
  }
  new Walker(facts).run(ast.program as Node);
  return facts;
}

class Walker {
  private esm = false;
  private wholes = new Set<string>();

  constructor(private f: JsFacts) {}

  run(program: Node): void {
    for (const s of program.body as Node[]) this.statement(s);
    this.visit(program, null, "");
    this.f.members = this.f.members.filter((m) => this.wholes.has(m.of));
    this.f.calls = this.f.calls.filter((c) => c.of === null || this.wholes.has(c.of));
  }

  /** The top of the file: exports and functions. */
  private statement(s: Node): void {
    const f = this.f;
    if (isFunction(s) && s.id) this.sign(s.id.name, s);
    else if (s.type === "VariableDeclaration") {
      for (const d of s.declarations as Node[]) if (d.id.type === "Identifier" && isFunction(d.init)) this.sign(d.id.name, d.init);
    } else if (s.type === "ExportNamedDeclaration") {
      this.esm = true;
      const d = s.declaration as Node | null;
      if (d) {
        this.statement(d);
        if (d.type === "VariableDeclaration") for (const v of d.declarations as Node[]) for (const id of bound(v.id)) this.give(id.name, id.name, lineOf(id));
        else if (nameOf(d.id)) this.give(nameOf(d.id)!, nameOf(d.id)!, lineOf(d));
      }
      for (const x of (s.specifiers ?? []) as Node[]) {
        const out = nameOf(x.exported);
        if (out) this.give(out, s.source ? "" : (nameOf(x.local) ?? out), lineOf(x));
      }
    } else if (s.type === "ExportDefaultDeclaration") {
      this.esm = true;
      this.give("default", nameOf(s.declaration.id) ?? nameOf(s.declaration) ?? "default", lineOf(s));
      if (isFunction(s.declaration)) this.sign(nameOf(s.declaration.id) ?? "default", s.declaration);
    } else if (s.type === "ExportAllDeclaration") {
      this.esm = true;
      f.stars.push(s.source.value);
    } else if (s.type === "TSExportAssignment" || s.type === "TSNamespaceExportDeclaration") f.open = true;
    else if (s.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression") this.cjs(s.expression);
  }

  private sign(name: string, fn: Node): void {
    const now = signature(fn);
    const before = this.f.signatures.get(name);
    this.f.signatures.set(name, before ? { min: Math.min(before.min, now.min), max: Math.max(before.max, now.max), line: before.line } : now);
  }

  private give(out: string, inner: string, line: number): void {
    this.f.exports.set(out, line);
    if (inner) this.f.inside.set(out, inner);
  }

  /** `module.exports = {…}`, `module.exports.x = …`, `exports.x = …`. */
  private cjs(e: Node): void {
    const isExports = (n: Node): boolean => (n.type === "Identifier" && n.name === "exports") || (n.type === "MemberExpression" && !n.computed && nameOf(n.object) === "module" && nameOf(n.property) === "exports");
    const left = e.left as Node;
    if (left.type === "MemberExpression" && isExports(left.object) && !(nameOf(left.object) === "module")) {
      const name = left.computed ? text(left.property) : nameOf(left.property);
      if (!name) this.f.open = true;
      else {
        this.give(name, nameOf(e.right) ?? name, lineOf(left));
        if (isFunction(e.right)) this.sign(name, e.right);
      }
      return;
    }
    if (!isExports(left)) return;
    if (e.right.type !== "ObjectExpression") {
      this.f.open = true;
      return;
    }
    for (const p of e.right.properties as Node[]) {
      const name = p.type === "SpreadElement" || p.computed ? null : nameOf(p.key);
      if (!name) this.f.open = true;
      else {
        this.give(name, nameOf(p.value) ?? name, lineOf(p));
        if (p.type === "ObjectMethod" || isFunction(p.value)) this.sign(name, p.type === "ObjectMethod" ? p : p.value);
      }
    }
  }

  private declare(n: Node | null | undefined): void {
    if (n) for (const id of bound(n)) if (!this.f.declared.has(id.name)) this.f.declared.set(id.name, lineOf(id));
  }

  private use(name: string, line: number): void {
    if (!this.f.used.has(name)) this.f.used.set(name, line);
  }

  private visit(n: Node, parent: Node | null, key: string): void {
    const f = this.f;
    switch (n.type) {
      case "ImportDeclaration": {
        this.esm = true;
        const imp: Import = { source: n.source.value, line: lineOf(n.source), names: [], whole: null, cjs: false };
        for (const s of n.specifiers as Node[]) {
          this.declare(s.local);
          if (s.type === "ImportNamespaceSpecifier") this.wholes.add((imp.whole = s.local.name));
          else imp.names.push({ name: s.type === "ImportDefaultSpecifier" ? "default" : nameOf(s.imported)!, local: s.local.name, line: lineOf(s) });
        }
        f.imports.push(imp);
        return;
      }
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
        if (n.source) {
          f.imports.push({ source: n.source.value, line: lineOf(n.source), names: ((n.specifiers ?? []) as Node[]).filter((s) => s.type === "ExportSpecifier").map((s) => ({ name: nameOf(s.local)!, local: "", line: lineOf(s) })), whole: null, cjs: false });
          return;
        }
        for (const s of (n.specifiers ?? []) as Node[]) if (s.type === "ExportSpecifier" && s.local.type === "Identifier") this.use(s.local.name, lineOf(s));
        if (n.declaration) this.visit(n.declaration, n, "declaration");
        return;
      case "TSImportEqualsDeclaration":
        this.declare(n.id);
        if (n.moduleReference.type === "TSExternalModuleReference") f.imports.push({ source: n.moduleReference.expression.value, line: lineOf(n), names: [], whole: null, cjs: true });
        return;
      case "ImportExpression":
        this.dynamic(n.source, n, parent, false);
        break;
      case "CallExpression":
      case "OptionalCallExpression":
      case "NewExpression": {
        const c = n.callee as Node;
        const spread = (n.arguments as Node[]).some((a) => a.type === "SpreadElement");
        if (c.type === "Import" || (c.type === "Identifier" && c.name === "require" && n.arguments.length === 1 && n.type === "CallExpression")) this.dynamic(n.arguments[0], n, parent, c.type !== "Import");
        else if (n.type !== "NewExpression" && !spread) {
          if (c.type === "Identifier") f.calls.push({ name: c.name, of: null, line: lineOf(n), args: n.arguments.length });
          else if (/^(Optional)?MemberExpression$/.test(c.type) && !c.computed && c.object.type === "Identifier" && c.property.type === "Identifier") f.calls.push({ name: c.property.name, of: c.object.name, line: lineOf(c.property), args: n.arguments.length });
        }
        // jest.mock("./x"), vi.importActual("./x"): the file must be there.
        const first = text(n.arguments?.[0]);
        if (first?.startsWith(".") && c.type === "MemberExpression" && /^(jest|vi|vitest)$/.test(nameOf(c.object) ?? "") && /mock|require|import/i.test(nameOf(c.property) ?? "")) f.imports.push({ source: first, line: lineOf(n), names: [], whole: null, cjs: true });
        break;
      }
      case "VariableDeclarator":
        this.declare(n.id);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "TSDeclareFunction":
      case "ObjectMethod":
      case "ClassMethod":
      case "ClassPrivateMethod":
      case "TSDeclareMethod":
        if (n.id) this.declare(n.id);
        for (const p of n.params as Node[]) this.declare(p);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
      case "TSInterfaceDeclaration":
      case "TSTypeAliasDeclaration":
      case "TSEnumDeclaration":
      case "TSModuleDeclaration":
      case "TypeAlias":
      case "OpaqueType":
      case "InterfaceDeclaration":
        if (n.id?.type === "Identifier") this.declare(n.id);
        break;
      case "CatchClause":
        this.declare(n.param);
        break;
      case "TSTypeParameter":
      case "TypeParameter": {
        const name = typeof n.name === "string" ? n.name : nameOf(n.name);
        if (name && !f.declared.has(name)) f.declared.set(name, lineOf(n));
        break;
      }
      case "TSFunctionType":
      case "TSConstructorType":
      case "TSCallSignatureDeclaration":
      case "TSConstructSignatureDeclaration":
      case "TSMethodSignature":
        for (const p of (n.parameters ?? n.params ?? []) as Node[]) this.declare(p);
        break;
      case "TSIndexSignature":
        for (const p of (n.parameters ?? []) as Node[]) this.declare(p);
        break;
      case "MemberExpression":
      case "OptionalMemberExpression":
        if (!n.computed && n.object.type === "Identifier" && n.property.type === "Identifier") f.members.push({ of: n.object.name, name: n.property.name, line: lineOf(n.property) });
        break;
      case "TSQualifiedName":
        if (n.left.type === "Identifier") f.members.push({ of: n.left.name, name: n.right.name, line: lineOf(n.right) });
        break;
      case "JSXIdentifier":
        if (((key === "name" && /^JSX(Opening|Closing)Element$/.test(parent!.type)) || (key === "object" && parent!.type === "JSXMemberExpression")) && /^[A-Z_$]/.test(n.name)) this.use(n.name, lineOf(n));
        return;
      case "Identifier":
        if (!isName(parent!, key)) this.use(n.name, lineOf(n));
        break;
    }
    for (const k of Object.keys(n)) {
      if (SKIP.has(k)) continue;
      const v = n[k];
      if (Array.isArray(v)) for (const x of v) isNode(x) && this.visit(x, n, k);
      else if (isNode(v)) this.visit(v, n, k);
    }
  }

  /** require("./x") and import("./x"), with the names taken from it. */
  private dynamic(arg: Node | undefined, call: Node, parent: Node | null, cjs: boolean): void {
    const source = text(arg);
    if (source === null) {
      this.f.computed++;
      return;
    }
    const imp: Import = { source, line: lineOf(call), names: [], whole: null, cjs: true };
    const direct = parent?.type === "VariableDeclarator" && (cjs || parent.init === call);
    const id = direct ? (parent!.id as Node) : null;
    if (id?.type === "Identifier" && cjs) this.wholes.add((imp.whole = id.name));
    else if (id?.type === "ObjectPattern") {
      for (const p of id.properties as Node[]) {
        const name = p.type === "ObjectProperty" && !p.computed ? nameOf(p.key) : null;
        if (name) imp.names.push({ name, local: "", line: lineOf(p) });
      }
    } else if (parent?.type === "MemberExpression" && !parent.computed && cjs && nameOf(parent.property)) imp.names.push({ name: nameOf(parent.property)!, local: "", line: lineOf(parent.property) });
    this.f.imports.push(imp);
  }
}

/** Identifiers that are only a name: a key, a property, a label. */
function isName(parent: Node, key: string): boolean {
  switch (parent.type) {
    case "MemberExpression":
    case "OptionalMemberExpression":
      return key === "property" && !parent.computed;
    case "ObjectProperty":
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassProperty":
    case "ClassAccessorProperty":
    case "TSPropertySignature":
    case "TSMethodSignature":
    case "TSDeclareMethod":
    case "ObjectTypeProperty":
      return key === "key" && !parent.computed;
    case "TSQualifiedName":
      return key === "right";
    case "TSEnumMember":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "MetaProperty":
    case "PrivateName":
    case "TSNamedTupleMember":
    case "TSTypePredicate":
    case "FunctionTypeParam":
    case "ImportAttribute":
      return key !== "initializer" && key !== "typeAnnotation" && key !== "elementType";
    case "ExportSpecifier":
      return true;
    default:
      return false;
  }
}

/** Every identifier a pattern gives a name to. */
function bound(n: Node | null): Node[] {
  switch (n?.type) {
    case "Identifier":
      return [n];
    case "ObjectPattern":
      return (n.properties as Node[]).flatMap((p) => bound(p.type === "RestElement" ? p.argument : p.value));
    case "ArrayPattern":
      return (n.elements as Array<Node | null>).flatMap(bound);
    case "AssignmentPattern":
      return bound(n.left);
    case "RestElement":
      return bound(n.argument);
    case "TSParameterProperty":
      return bound(n.parameter);
    default:
      return [];
  }
}
