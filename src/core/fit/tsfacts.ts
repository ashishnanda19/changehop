/**
 * The types and values one TypeScript file declares at its top, as data
 * without the syntax tree. What a name stands for in another file is worked
 * out later (types.ts), for each branch anew.
 */
import type { Spec } from "../openapi.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = { type: string; loc?: { start: { line: number } } | null; [key: string]: any };

export interface Member {
  ty: Ty;
  optional: boolean;
  line: number;
}

export type Ty =
  | { k: "obj"; members: Map<string, Member>; open: string | null; parents: Ty[] }
  | { k: "ref"; name: string; args: Ty[] }
  | { k: "array"; of: Ty }
  | { k: "tuple"; of: Ty[] }
  | { k: "union" | "inter"; of: Ty[] }
  | { k: "lit"; value: string }
  | { k: "fn"; params: Param[]; ret: Ty; own: string[] }
  | { k: "index"; of: Ty; key: string }
  | { k: "query"; name: string }
  | { k: "enum"; members: Map<string, number> }
  | { k: "nil" | "prim" }
  | { k: "unknown"; why: string };

export interface Param {
  ty: Ty;
  optional: boolean;
  rest: boolean;
}

export interface TypeDef {
  ty: Ty;
  line: number;
  /** Its own type parameters: `Page<T>`. */
  own: string[];
}

export interface TsFacts {
  types: Map<string, TypeDef>;
  /** Functions, constants, classes and enums, by name. */
  values: Map<string, TypeDef>;
}

export const unknown = (why: string): Ty => ({ k: "unknown", why });
const COMPUTED = "it is a computed type";
const PRIM: Ty = { k: "prim" };
const NIL: Ty = { k: "nil" };

export const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";
export const lineOf = (n: Node): number => n.loc?.start.line ?? 0;
export const keyOf = (n: Node): string | null => (n.computed && n.key?.type !== "StringLiteral" ? null : n.key?.type === "Identifier" ? n.key.name : n.key?.type === "StringLiteral" || n.key?.type === "NumericLiteral" ? String(n.key.value) : null);
const typeArgs = (n: Node): Ty[] => (((n.typeParameters ?? n.typeArguments)?.params ?? []) as Node[]).map(tyOf);
const ownParams = (n: Node): string[] => ((n.typeParameters?.params ?? []) as Node[]).map((p) => (typeof p.name === "string" ? p.name : p.name.name));

/** "Order", "api.Order", "React.FC". */
export function dotted(n: Node | null | undefined): string | null {
  if (n?.type === "Identifier") return n.name;
  if (n?.type === "TSQualifiedName") return dotted(n.left) && `${dotted(n.left)}.${n.right.name}`;
  if (n?.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") return dotted(n.object) && `${dotted(n.object)}.${n.property.name}`;
  if (n?.type === "JSXIdentifier") return n.name;
  if (n?.type === "JSXMemberExpression") return dotted(n.object) && `${dotted(n.object)}.${n.property.name}`;
  return null;
}

/** The type written behind a name: `x: Order`. */
export const written = (n: Node | null | undefined): Ty | null => (n?.typeAnnotation?.typeAnnotation ? tyOf(n.typeAnnotation.typeAnnotation) : null);

function membersOf(list: Node[]): Ty & { k: "obj" } {
  const members = new Map<string, Member>();
  let open: string | null = null;
  for (const m of list) {
    if (m.type === "TSIndexSignature") open = "it takes any key";
    if (m.type !== "TSPropertySignature" && m.type !== "TSMethodSignature") continue;
    const name = keyOf(m);
    if (name === null) open = "a key of it is computed";
    else members.set(name, { ty: m.type === "TSMethodSignature" ? { k: "fn", params: paramsOf(m.parameters ?? m.params ?? []), ret: retOf(m), own: ownParams(m) } : (written(m) ?? unknown("no type is written")), optional: m.optional === true, line: lineOf(m) });
  }
  return { k: "obj", members, open, parents: [] };
}

const retOf = (n: Node): Ty => {
  const t = n.typeAnnotation?.typeAnnotation ?? n.returnType?.typeAnnotation;
  return t ? tyOf(t) : unknown("no result type is written");
};

function paramsOf(params: Node[]): Param[] {
  return params
    .filter((p) => !(p.type === "Identifier" && p.name === "this"))
    .map((p) => {
      const inner = p.type === "TSParameterProperty" ? p.parameter : p;
      const target = inner.type === "AssignmentPattern" ? inner.left : inner;
      return { ty: written(target) ?? unknown("no type is written"), optional: inner.type === "AssignmentPattern" || target.optional === true || p.type === "RestElement", rest: p.type === "RestElement" };
    });
}

export function tyOf(n: Node): Ty {
  switch (n.type) {
    case "TSParenthesizedType":
      return tyOf(n.typeAnnotation);
    case "TSTypeLiteral":
      return membersOf(n.members);
    case "TSTypeReference":
      return { k: "ref", name: dotted(n.typeName) ?? "", args: typeArgs(n) };
    case "TSExpressionWithTypeArguments":
    case "TSInterfaceHeritage":
    case "TSClassImplements":
      return { k: "ref", name: dotted(n.expression) ?? "", args: typeArgs(n) };
    case "TSArrayType":
      return { k: "array", of: tyOf(n.elementType) };
    case "TSTupleType":
      return { k: "tuple", of: (n.elementTypes as Node[]).map((e) => tyOf(e.type === "TSNamedTupleMember" ? e.elementType : e)) };
    case "TSOptionalType":
      return tyOf(n.typeAnnotation);
    case "TSTypeOperator":
      return n.operator === "readonly" ? tyOf(n.typeAnnotation) : unknown(COMPUTED);
    case "TSUnionType":
      return { k: "union", of: (n.types as Node[]).map(tyOf) };
    case "TSIntersectionType":
      return { k: "inter", of: (n.types as Node[]).map(tyOf) };
    case "TSLiteralType":
      return n.literal.type === "StringLiteral" || n.literal.type === "NumericLiteral" ? { k: "lit", value: JSON.stringify(n.literal.value) } : n.literal.type === "BooleanLiteral" ? PRIM : unknown(COMPUTED);
    case "TSFunctionType":
      return { k: "fn", params: paramsOf(n.parameters ?? n.params ?? []), ret: retOf(n), own: ownParams(n) };
    case "TSIndexedAccessType":
      return n.indexType.type === "TSLiteralType" && n.indexType.literal.type === "StringLiteral" ? { k: "index", of: tyOf(n.objectType), key: n.indexType.literal.value } : n.indexType.type === "TSNumberKeyword" ? { k: "index", of: tyOf(n.objectType), key: "[]" } : unknown(COMPUTED);
    case "TSTypeQuery":
      return n.exprName && dotted(n.exprName) ? { k: "query", name: dotted(n.exprName)! } : unknown(COMPUTED);
    case "TSNullKeyword":
    case "TSUndefinedKeyword":
    case "TSVoidKeyword":
      return NIL;
    case "TSStringKeyword":
    case "TSNumberKeyword":
    case "TSBooleanKeyword":
    case "TSBigIntKeyword":
    case "TSSymbolKeyword":
    case "TSNeverKeyword":
      return PRIM;
    case "TSAnyKeyword":
    case "TSUnknownKeyword":
    case "TSObjectKeyword":
      return unknown("it says any");
    default:
      return unknown(COMPUTED);
  }
}

export const isFunction = (n: Node | null | undefined): boolean => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|TSDeclareFunction|ObjectMethod|ClassMethod|ClassPrivateMethod|TSDeclareMethod)$/.test(n?.type ?? "");
export const fnTy = (n: Node): Ty & { k: "fn" } => ({ k: "fn", params: paramsOf(n.params), ret: retOf(n), own: ownParams(n) });

/** A class: its fields, methods and what its constructor declares. */
export function classTy(n: Node): Ty & { k: "obj" } {
  const members = new Map<string, Member>();
  let open: string | null = null;
  for (const m of n.body.body as Node[]) {
    if (m.type === "TSIndexSignature") open = "it takes any key";
    if (m.type === "ClassMethod" && m.kind === "constructor") for (const p of m.params as Node[]) if (p.type === "TSParameterProperty") {
      const id = p.parameter.type === "AssignmentPattern" ? p.parameter.left : p.parameter;
      if (id.type === "Identifier") members.set(id.name, { ty: written(id) ?? unknown("no type is written"), optional: false, line: lineOf(p) });
    }
    if (!/^(ClassProperty|ClassMethod|TSDeclareMethod|ClassAccessorProperty)$/.test(m.type) || m.static || (m.type === "ClassMethod" && m.kind === "constructor")) continue;
    const name = keyOf(m);
    if (name === null) open = "a key of it is computed";
    else if (m.type === "ClassMethod" && (m.kind === "get" || m.kind === "set")) members.set(name, { ty: m.kind === "get" ? retOf(m) : (members.get(name)?.ty ?? unknown("no type is written")), optional: false, line: lineOf(m) });
    else if (!(m.type === "ClassMethod" && members.has(name))) members.set(name, { ty: m.type === "ClassMethod" || m.type === "TSDeclareMethod" ? fnTy(m) : (written(m) ?? unknown("no type is written")), optional: m.optional === true, line: lineOf(m) });
  }
  const parents: Ty[] = n.superClass ? [dotted(n.superClass) ? { k: "ref", name: dotted(n.superClass)!, args: ((n.superTypeParameters?.params ?? n.superTypeArguments?.params ?? []) as Node[]).map(tyOf) } : unknown("its parent is computed")] : [];
  return { k: "obj", members, open, parents };
}

/** An object as written: `{ a: 1, ...b }`. */
export function literalTy(n: Node): Ty & { k: "obj" } {
  const members = new Map<string, Member>();
  let open: string | null = null;
  for (const p of n.properties as Node[]) {
    const name = p.type === "SpreadElement" ? null : keyOf(p);
    if (name === null) open = "part of it comes from elsewhere";
    else members.set(name, { ty: p.type === "ObjectMethod" ? fnTy(p) : valueTy(p.value), optional: false, line: lineOf(p) });
  }
  return { k: "obj", members, open, parents: [] };
}

const plain = (n: Node): Node => (/^(TSAsExpression|TSSatisfiesExpression|ParenthesizedExpression|TSNonNullExpression)$/.test(n.type) && (n.type !== "TSAsExpression" || (n.typeAnnotation.type === "TSTypeReference" && dotted(n.typeAnnotation.typeName) === "const")) ? plain(n.expression) : n);

/** The type of a constant's value, where it is plain to see. */
export function valueTy(node: Node | null | undefined): Ty {
  if (!node) return unknown("no type is written");
  const n = plain(node);
  if (n.type === "TSAsExpression") return tyOf(n.typeAnnotation);
  if (n.type === "ObjectExpression") return literalTy(n);
  if (isFunction(n)) return fnTy(n);
  if (n.type === "NewExpression" && dotted(n.callee)) return { k: "ref", name: dotted(n.callee)!, args: typeArgs(n) };
  if (/^(String|Numeric|Boolean|BigInt|Template)Literal$/.test(n.type)) return PRIM;
  if (n.type === "CallExpression") {
    // memo(Price), forwardRef<HTMLElement, Props>((props, ref) => …)
    const callee = dotted(n.callee) ?? "";
    if (/^(React\.)?memo$/.test(callee) && n.arguments[0]) return n.arguments[0].type === "Identifier" ? { k: "query", name: n.arguments[0].name } : valueTy(n.arguments[0]);
    if (/^(React\.)?forwardRef$/.test(callee)) {
      const props = typeArgs(n)[1];
      if (props) return { k: "fn", params: [{ ty: props, optional: false, rest: false }], ret: unknown("no result type is written"), own: [] };
      if (isFunction(n.arguments[0])) return fnTy(n.arguments[0]);
    }
    if (/^(Object\.)freeze$/.test(callee) && n.arguments[0]) return valueTy(n.arguments[0]);
  }
  return unknown("no type is written");
}

const own = (ty: Ty, line: number, params: string[] = []): TypeDef => ({ ty, line, own: params });

export function readTypes(program: Node): TsFacts {
  const f: TsFacts = { types: new Map(), values: new Map() };
  const twice = new Set<string>();
  const statement = (s: Node): void => {
    switch (s.type) {
      case "ExportNamedDeclaration":
        if (s.declaration) statement(s.declaration);
        break;
      case "ExportDefaultDeclaration": {
        const d = s.declaration as Node;
        if (isFunction(d) || d.type === "ClassDeclaration") {
          if (d.id) statement(d);
          else f.values.set("default", own(isFunction(d) ? fnTy(d) : classTy(d), lineOf(d)));
        } else if (d.type === "TSInterfaceDeclaration") statement(d);
        else if (d.type !== "Identifier") f.values.set("default", own(valueTy(d), lineOf(d)));
        break;
      }
      case "TSInterfaceDeclaration": {
        const ty = membersOf(s.body.body);
        ty.parents = ((s.extends ?? []) as Node[]).map(tyOf);
        const before = f.types.get(s.id.name);
        if (before?.ty.k === "obj") {
          for (const [name, m] of ty.members) before.ty.members.set(name, m);
          before.ty.parents.push(...ty.parents);
          before.ty.open ??= ty.open;
        } else f.types.set(s.id.name, own(ty, lineOf(s), ownParams(s)));
        break;
      }
      case "TSTypeAliasDeclaration":
        f.types.set(s.id.name, own(tyOf(s.typeAnnotation), lineOf(s), ownParams(s)));
        break;
      case "TSEnumDeclaration": {
        const members = new Map(((s.members ?? s.body?.members ?? []) as Node[]).map((m) => [m.id.name ?? m.id.value, lineOf(m)] as const));
        for (const at of [f.types, f.values]) at.set(s.id.name, own({ k: "enum", members }, lineOf(s)));
        break;
      }
      case "ClassDeclaration":
        if (!s.id) break;
        f.types.set(s.id.name, own(classTy(s), lineOf(s), ownParams(s)));
        break;
      case "FunctionDeclaration":
      case "TSDeclareFunction":
        if (!s.id) break;
        // Several ways to call it: which one is meant is not worked out.
        if (f.values.has(s.id.name) || twice.has(s.id.name)) {
          twice.add(s.id.name);
          f.values.set(s.id.name, own(unknown("it can be called in several ways"), lineOf(s)));
        } else f.values.set(s.id.name, own(fnTy(s), lineOf(s)));
        break;
      case "VariableDeclaration":
        for (const d of s.declarations as Node[]) if (d.id.type === "Identifier") f.values.set(d.id.name, own(written(d.id) ?? (s.kind === "const" ? valueTy(d.init) : unknown("no type is written")), lineOf(d)));
        break;
    }
  };
  for (const s of program.body as Node[]) statement(s);
  return f;
}

/** The named schemas of an OpenAPI file, as types. */
export function specTypes(spec: Spec): TsFacts {
  const types = new Map<string, TypeDef>();
  for (const [name, line] of spec.schemas) {
    const f = spec.fields(name);
    if (!f) {
      types.set(name, own(unknown("the file gives it as something else than an object"), line));
      continue;
    }
    const members = new Map<string, Member>();
    for (const [key, m] of f.members) {
      const one: Ty = m.ref ? { k: "ref", name: m.ref, args: [] } : m.words ? { k: "union", of: m.words.map((value) => ({ k: "lit", value })) } : unknown("changehop does not follow it further");
      members.set(key, { ty: m.list ? { k: "array", of: one } : one, optional: m.optional, line: m.line });
    }
    types.set(name, own({ k: "obj", members, open: f.open, parents: [] }, line));
  }
  return { types, values: new Map() };
}
