/**
 * Compare two request or response shapes field by field, so an update can
 * say "removed name; added fullName: string" instead of repeating both
 * shapes. Shapes are free text, so this is best effort: it reads the first
 * top-level `{ ... }` as TypeScript-style fields and gives up (returns
 * null) on anything it cannot read, rather than guessing.
 */

/** Shapes compare equal if they differ only in spacing or a trailing semicolon. */
export function sameShape(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .replace(/\s+/g, " ")
      .replace(/\s*([{}[\]();:,|<>?])\s*/g, "$1")
      .replace(/;([}\]])/g, "$1")
      .replace(/;$/, "")
      .trim();
  return norm(a) === norm(b);
}

export interface Field {
  type: string;
  optional: boolean;
}

export interface ShapeDiff {
  added: Array<[string, Field]>;
  removed: string[];
  changed: Array<[string, Field, Field]>;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if ("{[(<".includes(ch)) {
      depth++;
    } else if ("}])>".includes(ch)) {
      depth--;
    } else if ((ch === ";" || ch === ",") && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

const NONE = /^\s*(none|-|n\/a|empty)\s*$/i;

/** Where the first `{ ... }` in the shape starts and ends, or null. */
function objectSpan(text: string): [number, number] | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return [start, i];
  }
  return null;
}

/** The shape with its first object's fields taken out: `Array<{}>`, `{} | null`. */
function outline(shape: string): string {
  const span = objectSpan(shape);
  return span ? shape.slice(0, span[0] + 1) + shape.slice(span[1]) : shape;
}

/** Fields of the first object in `shape`; an empty map for "none"; null if unreadable. */
export function parseFields(shape: string): Map<string, Field> | null {
  const text = shape.trim();
  if (NONE.test(text)) return new Map();
  const span = objectSpan(text);
  if (!span) return null;
  const fields = new Map<string, Field>();
  for (const part of splitTopLevel(text.slice(span[0] + 1, span[1]))) {
    const m = part.match(/^(?:readonly\s+)?["']?([A-Za-z_$][\w$-]*)["']?\s*(\?)?\s*:\s*([\s\S]+)$/);
    if (!m) return null;
    fields.set(m[1]!, { type: m[3]!.replace(/\s+/g, " ").trim(), optional: m[2] === "?" });
  }
  return fields;
}

/**
 * Field-by-field difference, or null when it cannot be told that way: a
 * shape changehop cannot read, or a change outside the fields (an object
 * that became an array, `| null` added, ...).
 */
export function diffShapes(before: string, after: string): ShapeDiff | null {
  const a = parseFields(before);
  const b = parseFields(after);
  if (!a || !b) return null;
  const noneBefore = NONE.test(before);
  const noneAfter = NONE.test(after);
  if (!noneBefore && !noneAfter && !sameShape(outline(before), outline(after))) return null;
  // "none" to fields (or back) reads as fields added (or removed) only for a plain object.
  if (noneBefore !== noneAfter && outline(noneBefore ? after : before).replace(/\s+/g, "") !== "{}") return null;
  const diff: ShapeDiff = { added: [], removed: [], changed: [] };
  for (const [name, field] of b) {
    const old = a.get(name);
    if (!old) diff.added.push([name, field]);
    else if (old.type !== field.type || old.optional !== field.optional) diff.changed.push([name, old, field]);
  }
  for (const name of a.keys()) if (!b.has(name)) diff.removed.push(name);
  return diff;
}

export interface FieldRow {
  name: string;
  type: string;
  state: "same" | "added" | "removed" | "changed";
  /** The type before, when it changed. */
  was: string | null;
}

/** A shape as rows to show: in the new shape's order, with what was removed in its old place. `before` null: nothing to compare with. Null when a shape cannot be read. */
export function fieldRows(before: string | null, after: string): FieldRow[] | null {
  const now = parseFields(after);
  if (!now) return null;
  const type = (f: Field) => `${f.type}${f.optional ? " (optional)" : ""}`;
  if (before === null) return [...now].map(([name, f]) => ({ name, type: type(f), state: "same", was: null }));
  const old = parseFields(before);
  const diff = diffShapes(before, after);
  if (!old || !diff) return null;
  const changed = new Set(diff.changed.map(([name]) => name));
  const row = (name: string, f: Field): FieldRow => {
    const was = old.get(name);
    return { name, type: type(f), state: !was ? "added" : changed.has(name) ? "changed" : "same", was: was && changed.has(name) ? type(was) : null };
  };
  // New fields where the new shape has them, so a renamed one stands next to its old name.
  const left = [...now];
  const rows: FieldRow[] = [];
  for (const [name, f] of old) {
    if (!now.has(name)) rows.push({ name, type: type(f), state: "removed", was: null });
    else while (left.length && !rows.some((r) => r.name === name)) rows.push(row(...left.shift()!));
  }
  return [...rows, ...left.map(([name, f]) => row(name, f))];
}

export function isEmptyDiff(d: ShapeDiff): boolean {
  return d.added.length === 0 && d.removed.length === 0 && d.changed.length === 0;
}

const typed = (name: string, f: Field) => `${name}${f.optional ? "?" : ""}: ${f.type}`;

/** For agents: "removed name; added fullName: string; email: string → string | null". */
export function describeDiff(d: ShapeDiff): string {
  const parts: string[] = [];
  if (d.removed.length) parts.push(`removed ${d.removed.join(", ")}`);
  if (d.added.length) parts.push(`added ${d.added.map(([n, f]) => typed(n, f)).join(", ")}`);
  for (const [name, from, to] of d.changed) parts.push(`${name}: ${typed("", from).slice(2)} → ${typed("", to).slice(2)}`);
  return parts.join("; ") || "no field changes";
}

/** For the human: field names only, no types. */
export function describeDiffPlain(d: ShapeDiff): string {
  const parts: string[] = [];
  if (d.removed.length) parts.push(`removes ${d.removed.join(", ")}`);
  if (d.added.length) parts.push(`adds ${d.added.map(([n]) => n).join(", ")}`);
  if (d.changed.length) parts.push(`changes the type of ${d.changed.map(([n]) => n).join(", ")}`);
  return parts.join("; ") || "no field changes";
}

/** What a type string describes, as far as changehop can tell. */
export type ShapeNode =
  | { kind: "object"; fields: Map<string, Field> }
  | { kind: "array"; element: string }
  | { kind: "other" };

function splitUnion(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if ("{[(<".includes(ch)) depth++;
    else if ("}])>".includes(ch)) depth--;
    else if (ch === "|" && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts.filter((p) => p !== "");
}

/**
 * Read a type string as an object with fields, a list, or something else
 * (a named type such as `User`, a primitive, a union). `| null` and
 * `| undefined` are ignored. Never guesses: anything unclear is "other".
 */
export function shapeNode(type: string): ShapeNode {
  let t = type.trim();
  while (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
  const parts = splitUnion(t).filter((p) => !/^(null|undefined)$/.test(p));
  if (parts.length !== 1) return { kind: "other" };
  t = parts[0]!;
  if (t.endsWith("[]")) return { kind: "array", element: t.slice(0, -2) };
  const generic = t.match(/^(?:Readonly)?Array\s*<([\s\S]*)>$/);
  if (generic) return { kind: "array", element: generic[1]! };
  if (t.startsWith("{")) {
    const span = objectSpan(t);
    const fields = span && span[1] === t.length - 1 ? parseFields(t) : null;
    if (fields) return { kind: "object", fields };
  }
  return { kind: "other" };
}
