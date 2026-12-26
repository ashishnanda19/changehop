/**
 * Read an OpenAPI file (OpenAPI 3, Swagger 2; YAML or JSON): its paths with
 * their fields, its named schemas, and what it points to. Only what the
 * file says; an address on the internet is not fetched.
 */
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, type Document, type Node as YamlNode, type Pair } from "yaml";
import type { Endpoint } from "./backend.js";
import type { Method } from "./changes.js";

/** Specs are long: 4 MB is about 100,000 lines. */
export const MAX_SPEC_BYTES = 4 * 1024 * 1024;
const FILE = /\.(ya?ml|json)$/i;
/** Without a telling name a YAML or JSON file is not opened to find out. */
const NAMED = /(open-?api|swagger|api|spec|schema|contract)/i;
const NOT = /(^|\/)(node_modules|vendor|\.github|\.changehop|\.bridge)\/|(^|\/)(package(-lock)?|tsconfig[^/]*|composer|project)\.json$|(^|\/)(pnpm-lock|docker-compose[^/]*)\.ya?ml$/i;

export const maybeSpec = (file: string): boolean => FILE.test(file) && NAMED.test(file) && !NOT.test(file);
/** Does this text begin as an OpenAPI file? Its keys may be in any order. */
export const isSpec = (text: string): boolean => /^["']?(openapi|swagger)["']?\s*:\s*["']?[23]\b/m.test(text) || /^\s*\{[\s\S]*"(openapi|swagger)"\s*:\s*"[23]\./.test(text);
export const isDataFile = (file: string): boolean => FILE.test(file);

export interface SpecRef {
  /** As written: "#/components/schemas/Pet", "./pet.yaml#/Pet". */
  to: string;
  line: number;
}

export interface Spec {
  /** Why it could not be read. */
  error: { text: string; line: number } | null;
  endpoints: Endpoint[];
  refs: SpecRef[];
  /** A key that stands twice in one place: only one of them counts. */
  twice: Array<{ name: string; line: number; first: number }>;
  /** The operationIds, with their lines. */
  operations: Map<string, number[]>;
  /** Named schemas: name to line. */
  schemas: Map<string, number>;
  unread: Array<{ line?: number; reason: string }>;
  /** Is there something at this pointer ("/components/schemas/Pet")? */
  has(pointer: string): boolean;
  /** The fields of a named schema; null when it is not an object or not readable to the end. */
  fields(name: string): SpecFields | null;
}

export interface SpecFields {
  members: Map<string, { optional: boolean; line: number; /** A named schema, or a list of one. */ ref: string | null; list: boolean; words: string[] | null }>;
  open: string | null;
}

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

export function readSpec(file: string, text: string): Spec {
  const lines = new LineCounter();
  // Twice the same key is something to report, not a reason to stop.
  const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: false, logLevel: "silent" });
  return new Reader(file, doc, lines).read();
}

type N = YamlNode | null | undefined;

class Reader {
  private refs: SpecRef[] = [];
  private twice: Spec["twice"] = [];
  private unread: Spec["unread"] = [];

  constructor(private file: string, private doc: Document, private lines: LineCounter) {}

  private lineAt = (n: { range?: readonly [number, number, number] | null } | null | undefined): number => (n?.range ? this.lines.linePos(n.range[0]).line : 1);

  private pairs(n: N): Array<{ key: string; node: YamlNode; value: N }> {
    const at = this.plain(n);
    if (!isMap(at)) return [];
    return (at.items as Pair<YamlNode, YamlNode>[]).flatMap((p) => (isScalar(p.key) ? [{ key: String(p.key.value), node: p.key, value: p.value }] : []));
  }

  private plain(n: N): N {
    return isAlias(n) ? (n.resolve(this.doc) as N) : n;
  }

  private get(n: N, ...path: string[]): N {
    let at = n;
    // Of a key that stands twice, the last one counts, as most readers have it.
    for (const key of path) at = isSeq(this.plain(at)) ? (this.plain(at) as unknown as { items: YamlNode[] }).items[Number(key)] : this.pairs(at).findLast((p) => p.key === key)?.value;
    return this.plain(at);
  }

  private text(n: N, ...path: string[]): string | null {
    const v = this.get(n, ...path);
    return isScalar(v) && v.value !== null ? String(v.value) : null;
  }

  private list(n: N): N[] {
    const at = this.plain(n);
    return isSeq(at) ? (at.items as YamlNode[]) : [];
  }

  read(): Spec {
    const root = this.doc.contents as N;
    const error = this.doc.errors[0];
    const none: Spec = { error: null, endpoints: [], refs: [], twice: [], operations: new Map(), schemas: new Map(), unread: [], has: () => false, fields: () => null };
    if (error || !isMap(root)) return { ...none, error: { text: error ? error.message.split("\n")[0]!.replace(/ at line \d+.*$/, "") : "it holds no names and values", line: error?.linePos?.[0].line ?? 1 } };
    this.look(root);
    const schemas = new Map([...this.pairs(this.get(root, "components", "schemas")), ...this.pairs(this.get(root, "definitions"))].map((p) => [p.key, this.lineAt(p.node)] as const));
    const operations = new Map<string, number[]>();
    return {
      error: null,
      endpoints: this.endpoints(root, operations),
      refs: this.refs,
      twice: this.twice,
      operations,
      schemas,
      unread: this.unread,
      has: (pointer) => pointer === "" || pointer === "/" || this.get(root, ...pointer.replace(/^\//, "").split("/").map(unescape1)) !== undefined,
      fields: (name) => {
        const at = this.get(root, "components", "schemas", name) ?? this.get(root, "definitions", name);
        return at ? this.fieldsOf(at, 0) : null;
      },
    };
  }

  /** Every `$ref`, and every key that stands twice. */
  private look(n: N): void {
    if (isMap(n)) {
      const seen = new Map<string, number>();
      for (const p of n.items as Pair<YamlNode, YamlNode>[]) {
        if (isScalar(p.key)) {
          const key = String(p.key.value);
          const line = this.lineAt(p.key);
          if (key === "$ref" && isScalar(p.value) && typeof p.value.value === "string") this.refs.push({ to: p.value.value, line: this.lineAt(p.value) });
          else if (key !== "<<" && seen.has(key)) this.twice.push({ name: key, line, first: seen.get(key)! });
          else seen.set(key, line);
          // Text of an example is not part of the description.
          if (/^examples?$/.test(key)) continue;
        }
        this.look(p.value);
      }
    } else if (isSeq(n)) for (const x of n.items) this.look(x as YamlNode);
  }

  /** The part of the servers' address that belongs to the path: "/api/v1". */
  private prefix(root: N): string {
    const base = this.text(root, "basePath") ?? this.text(root, "servers", "0", "url") ?? "";
    const path = base.replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/\/+$/, "");
    return path.startsWith("/") && !path.includes("{") ? path : "";
  }

  private endpoints(root: N, operations: Map<string, number[]>): Endpoint[] {
    const out: Endpoint[] = [];
    const prefix = this.prefix(root);
    for (const path of this.pairs(this.get(root, "paths"))) {
      if (!path.key.startsWith("/")) continue;
      const item = this.target(path.value);
      if (!item) {
        this.unread.push({ line: this.lineAt(path.node), reason: `the path ${path.key} stands in another file, which changehop did not follow` });
        continue;
      }
      for (const op of this.pairs(item)) {
        if (!METHODS.includes(op.key.toLowerCase())) continue;
        const id = this.text(op.value, "operationId");
        const line = this.lineAt(op.node);
        if (id) operations.set(id, [...(operations.get(id) ?? []), line]);
        const reader = this;
        let response: { shape: string | null; why: string | null } | null = null;
        let request: string | null | undefined;
        out.push({
          method: op.key.toUpperCase() as Method,
          path: prefix + path.key,
          file: this.file,
          line,
          endLine: line,
          deps: [this.file],
          // Worked out when asked for: a file can have a thousand paths.
          get response() {
            return (response ??= reader.response(op.value)).shape;
          },
          get why() {
            return (response ??= reader.response(op.value)).why;
          },
          get request() {
            return request === undefined ? (request = reader.request(op.value, item)) : request;
          },
        });
      }
    }
    return out;
  }

  /** What a `$ref` of this file points to; the node itself when it is none. */
  private target(n: N, depth = 0): N {
    const at = this.plain(n);
    const ref = isMap(at) ? this.text(at, "$ref") : null;
    if (ref === null) return at;
    if (!ref.startsWith("#") || depth > 8) return null;
    return this.target(this.get(this.doc.contents as N, ...ref.slice(1).replace(/^\//, "").split("/").map(unescape1)), depth + 1);
  }

  private json(content: N): N {
    const types = this.pairs(content);
    const hit = types.find((t) => /^application\/(.+\+)?json\b/.test(t.key)) ?? types.find((t) => t.key === "*/*");
    return hit ? this.get(hit.value, "schema") : null;
  }

  private response(op: N): { shape: string | null; why: string | null } {
    const all = this.pairs(this.get(op, "responses"));
    const ok = all.find((r) => /^2\d\d$/.test(r.key)) ?? all.find((r) => /^2XX$/i.test(r.key)) ?? all.find((r) => r.key === "default");
    if (!ok) return { shape: null, why: "the file names no answer for when it works" };
    const at = this.target(ok.value);
    if (!at) return { shape: null, why: "the answer stands in another file" };
    const schema = this.json(this.get(at, "content")) ?? this.get(at, "schema");
    if (!schema) return this.pairs(this.get(at, "content")).length ? { shape: null, why: "the answer is not JSON" } : { shape: "none", why: null };
    const shape = this.shape(schema, 0);
    return /^\{|\[\]$|^Array</.test(shape) ? { shape, why: null } : { shape: null, why: `the file gives the answer as ${shape === "unknown" ? "something it does not describe" : shape}` };
  }

  private request(op: N, item: N): string | null {
    const body = this.target(this.get(op, "requestBody"));
    const params = [...this.list(this.get(item, "parameters")), ...this.list(this.get(op, "parameters"))].map((p) => this.target(p));
    const old = params.find((p) => this.text(p, "in") === "body");
    const schema = body ? this.json(this.get(body, "content")) : old ? this.get(old, "schema") : null;
    if (!schema) return this.get(op, "requestBody") || old || params.some((p) => this.text(p, "in") === "formData") ? null : "none";
    const shape = this.shape(schema, 0);
    return shape.startsWith("{") ? shape : null;
  }

  /** A schema as a type in the words of TypeScript, as the readers of code give it. */
  private shape(schema: N, depth: number): string {
    const ref = this.text(schema, "$ref");
    const name = ref?.split("/").at(-1)?.replace(/\W/g, "_");
    if (depth > 4) return name ?? "unknown";
    const at = this.target(schema);
    if (!at) return name ?? "unknown";
    const items = this.get(at, "items");
    if (items) return `Array<${this.shape(items, depth + 1)}>`;
    const some = [...this.list(this.get(at, "oneOf")), ...this.list(this.get(at, "anyOf"))].filter((s) => this.text(s, "type") !== "null");
    if (some.length === 1) return this.shape(some[0], depth + 1);
    if (some.length) return "unknown";
    const f = this.fieldsOf(at, 0);
    if (f && f.members.size && !f.open) {
      const parts = [...f.members].map(([key, m]) => `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}${m.optional ? "?" : ""}: ${this.shape(this.schemaOf(at, key), depth + 1)}`);
      return `{ ${parts.join("; ")} }`;
    }
    const type = this.text(at, "type");
    return type === "integer" ? "number" : type === "string" || type === "number" || type === "boolean" ? type : (name ?? "unknown");
  }

  /** The schema of one field, through `allOf`. */
  private schemaOf(schema: N, key: string, depth = 0): N {
    const at = this.target(schema);
    const own = this.get(at, "properties", key);
    if (own || depth > 6) return own;
    for (const part of this.list(this.get(at, "allOf"))) {
      const hit = this.schemaOf(part, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  private fieldsOf(schema: N, depth: number): SpecFields | null {
    const at = this.target(schema);
    if (!at || depth > 6) return null;
    const members: SpecFields["members"] = new Map();
    let open: string | null = null;
    for (const part of this.list(this.get(at, "allOf"))) {
      const f = this.fieldsOf(part, depth + 1);
      if (!f) open = "a part of it stands in another file or is not an object";
      else {
        for (const [k, m] of f.members) members.set(k, m);
        open ??= f.open;
      }
    }
    const required = new Set(this.list(this.get(at, "required")).map((r) => (isScalar(r) ? String(r.value) : "")));
    for (const p of this.pairs(this.get(at, "properties"))) {
      const items = this.get(p.value, "items");
      const words = this.list(this.get(p.value, "enum")).flatMap((w) => (isScalar(w) && typeof w.value === "string" ? [JSON.stringify(w.value)] : []));
      members.set(p.key, { optional: true, line: this.lineAt(p.node), ref: refName(this.text(items ?? p.value, "$ref")), list: Boolean(items), words: words.length ? words : null });
    }
    for (const k of required) if (members.has(k)) members.set(k, { ...members.get(k)!, optional: false });
    // `additionalProperties: true` is what is meant when nothing is said, too; only a type for them says that others really come.
    if (isMap(this.get(at, "additionalProperties"))) open ??= "it takes any key";
    if (this.get(at, "oneOf") || this.get(at, "anyOf")) open ??= "it is one of several";
    return members.size ? { members, open } : null;
  }
}

/** "#/components/schemas/Pet" → "Pet". */
export const refName = (ref: string | null): string | null => ref?.match(/^#\/(?:components\/schemas|definitions)\/([^/]+)$/)?.[1] ?? null;
const unescape1 = (s: string) => decode(s.replace(/~1/g, "/").replace(/~0/g, "~"));
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
