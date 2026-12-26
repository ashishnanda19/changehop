import { isDataPath } from "../location.js";
/**
 * `changehop check`: do the frontend's API calls match the backend?
 *
 * Paths and methods are checked against the routes found in the backend
 * code. Field names are checked against the shapes in approved changehop
 * changes, the contract the human signed off. Whatever cannot be checked
 * is reported as such, never guessed.
 */
import { laneOf, type Lane, type LanesConfig } from "../lanes.js";
import { listFiles } from "../git.js";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { trustFilter } from "../approval.js";
import { formatId } from "../changes.js";
import { overrules } from "../contradictions.js";
import type { Db } from "../db.js";
import { BridgeError } from "../errors.js";
import { readFastApi, usesFastApi } from "../fastapi.js";
import { readBackend, type Endpoint, type SourceFile, type Unread } from "../backend.js";
import { isTestFile } from "../languages.js";
import { isSpec, MAX_SPEC_BYTES, maybeSpec, readSpec } from "../openapi.js";
import { CODE_FILE, looksLikeServerCode, normalizePath, routeKey } from "../routes.js";
import { shapeNode, type ShapeNode } from "../shapes.js";
import { scanSource, type ApiCall, type FileScan, type Step } from "./frontend.js";

export type FindingKind = "wrong-path" | "wrong-method" | "unknown-field" | "not-a-list" | "unknown-request-field" | "missing-request-field";

export interface Finding {
  kind: FindingKind;
  file: string;
  line: number;
  /** "GET /api/users", as the backend names it (or as the frontend wrote it, when there is no such route). */
  endpoint: string;
  /** Plain English, without the location. */
  message: string;
  /** The line of frontend code, for "Show code". */
  code: string;
  /** For field findings: the field, e.g. "name" or "items[].product". */
  field?: string;
}

export interface NotChecked {
  /** Plain English. */
  reason: string;
  file?: string;
  line?: number;
}

export interface ContractReport {
  problems: Finding[];
  notChecked: NotChecked[];
  frontendFiles: string[];
  backendFiles: string[];
  routes: number;
  calls: number;
  /** Calls whose field reads were compared with a published shape. */
  callsWithShapes: number;
  byLanes?: LaneSort | null;
}

export interface Route {
  /** "GET", ..., or "ANY" for a handler of every method. */
  method: string;
  path: string;
  segments: string[];
  file: string;
  line: number;
  /** The response shape read from the backend code; "none" for no body; null when it could not be read. */
  response: string | null;
  /** The request fields the code reads, as a shape; null when it could not be told. */
  request: string | null;
  /** Why the response could not be read from the code. */
  why: string | null;
  /** An OpenAPI file says so, not code. It also says which request fields are required. */
  spec?: boolean;
  /** The backend refuses a request without a required field before its code runs (FastAPI). */
  typed?: boolean;
}

/** Something in the backend changehop could not read. `paths`: some route paths are unknown because of it. */
export interface BackendUnread extends Unread {
  affects: "paths" | "methods" | "other";
}

export interface ShapeVersion {
  /** "c4" */
  id: string;
  seq: number;
  method: string;
  path: string;
  segments: string[];
  request: string;
  response: string;
}

export interface CheckOptions {
  /** Only files under this folder are frontend (relative to the worktree). */
  frontend?: string | undefined;
  /** Only files under this folder are backend. */
  backend?: string | undefined;
  /** Lanes from changehop.config.json: used to sort files when neither folder is given. */
  lanes?: LanesConfig | null | undefined;
}

/** How files were sorted into backend and frontend by lanes; null when lanes did not decide. */
export interface LaneSort {
  backend: Lane[];
  frontend: Lane[];
  /** Lanes are configured but do not split backend from frontend. */
  unused?: boolean;
}

export const LIMITS_NOTE =
  "In the frontend, changehop follows a response through variables, loops, array callbacks and functions in the same file, but not into other files. In the backend, it follows handlers through variables, functions and imports until it reaches something it cannot read. It checks paths, methods and field names, not behaviour.";

const MAX_FILE_BYTES = 512 * 1024;
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|__mocks__|e2e)\//;
const CONFIG_FILE = /(^|\/)[^/]+\.config\.[cm]?[jt]s$|\.d\.ts$|\.min\.js$/;

// ------------------------------------------------------------------ files

function under(file: string, dir: string | undefined): boolean {
  if (!dir) return true;
  const d = dir.replace(/^\.\/+/, "").replace(/\/+$/, "");
  return d === "" || d === "." || file === d || file.startsWith(`${d}/`);
}

export interface SourceFiles {
  frontend: string[];
  backend: string[];
  /** OpenAPI files: the backend's routes where its code cannot be read. */
  specs: string[];
  skipped: NotChecked[];
  byLanes?: LaneSort | null;
  /** The text of files that were read to sort them, so they need not be read twice. */
  texts?: Map<string, string>;
}

/** Where files come from: a folder, or a commit nobody checked out (fit/repo.ts). */
export interface FileSource {
  list(): string[];
  /** Bytes, or null when the file is not there. */
  size(file: string): number | null;
  read(file: string): string;
}

function onDisk(worktree: string): FileSource {
  return {
    list: () => listFiles(worktree),
    size: (file) => {
      try {
        return statSync(join(worktree, file)).size;
      } catch {
        return null; // deleted but still in the index
      }
    },
    read: (file) => readFileSync(join(worktree, file), "utf8"),
  };
}

/** Code files git knows about (tracked or new, not ignored), split into frontend and backend. */
export function sourceFiles(worktree: string, opts: CheckOptions = {}, source: FileSource = onDisk(worktree)): SourceFiles {
  let listed: string[];
  try {
    listed = source.list();
  } catch (e) {
    throw new BridgeError(`changehop could not list the files in ${worktree} (${(e as Error).message.split("\n")[0]}).`, "Run `changehop check` inside the git repository.");
  }
  const frontend: string[] = [];
  const backend: string[] = [];
  const skipped: NotChecked[] = [];
  const candidates: string[] = [];
  const specs: string[] = [];
  const python: string[] = [];
  const pythonBackend: string[] = [];
  const texts = new Map<string, string>();
  const readKept = (file: string) => {
    const text = source.read(file);
    texts.set(file, text);
    return text;
  };
  for (const file of [...listed].sort()) {
    if (maybeSpec(file) && !isTestFile(file) && !isDataPath(file)) {
      const size = source.size(file);
      if (size !== null && size <= MAX_SPEC_BYTES && isSpec(readKept(file))) specs.push(file);
      else texts.delete(file);
      continue;
    }
    if (file.endsWith(".py") && !isTestFile(file) && !isDataPath(file) && under(file, opts.backend) && !(opts.frontend && !opts.backend && under(file, opts.frontend))) {
      const size = source.size(file);
      if (size !== null && size <= MAX_FILE_BYTES) python.push(file);
      continue;
    }
    if (!CODE_FILE.test(file) || TEST_FILE.test(file) || CONFIG_FILE.test(file) || isDataPath(file)) continue;
    if (!under(file, opts.frontend) && !under(file, opts.backend)) continue;
    const size = source.size(file);
    if (size === null) continue;
    if (size > MAX_FILE_BYTES) {
      skipped.push({ file, reason: `${file} is larger than 512 KB (probably generated), so it was not read.` });
      continue;
    }
    if (opts.frontend && under(file, opts.frontend) && !(opts.backend && under(file, opts.backend))) frontend.push(file);
    else if (opts.backend && under(file, opts.backend)) backend.push(file);
    else if (looksLikeServerCode(readKept(file))) backend.push(file);
    else if (!opts.frontend) candidates.push(file);
  }
  // Of Python, only what a FastAPI route needs: its own file, the ones that join routers, and the classes of its fields.
  if (python.length) {
    const all = python.map((file) => ({ file, text: readKept(file) }));
    const read = new Set(all.some((f) => usesFastApi(f.text)) ? readFastApi(all).files : []);
    for (const file of python) read.has(file) ? pythonBackend.push(file) : texts.delete(file);
  }
  // A file next to (or below) server code is backend too: helpers, the store, the entry point.
  const serverDirs = opts.backend ? [] : [...new Set(backend.map((f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "")))];
  const serverDirSet = new Set(serverDirs.filter((d) => d !== ""));
  const nextToServer = (file: string) => {
    for (let i = file.lastIndexOf("/"); i > 0; i = file.lastIndexOf("/", i - 1)) if (serverDirSet.has(file.slice(0, i))) return true;
    return false;
  };
  for (const file of candidates) {
    if (nextToServer(file)) backend.push(file);
    else frontend.push(file);
  }
  backend.push(...pythonBackend);
  backend.sort();
  if (!opts.frontend && !opts.backend && opts.lanes?.lanes.length) return sortByLanes(worktree, opts.lanes, { frontend, backend, specs, skipped, texts });
  return { frontend, backend, specs, skipped, texts };
}

/**
 * With lanes: a lane is backend when more of its code files look like a
 * server than make API calls; every code file in it is then backend, and
 * every code file in the other lanes is frontend (a mock server in the
 * frontend's lane stays frontend). Files in no lane keep the sorting by
 * code. Lanes decide only when they split backend from frontend.
 */
function sortByLanes(worktree: string, config: LanesConfig, found: SourceFiles): SourceFiles {
  const all = [...found.backend, ...found.frontend];
  // Lanes belong to agents: an agent's folders are backend or frontend together.
  const agents = new Map<string, { server: number; calls: number }>();
  for (const file of all) {
    const lane = laneOf(config, file);
    if (!lane) continue;
    const at = agents.get(lane.agent) ?? { server: 0, calls: 0 };
    if (found.backend.includes(file) && looksLikeServerCode(readFileSync(join(worktree, file), "utf8"))) at.server++;
    try {
      if (scanFile(worktree, file).calls.some((c) => !c.external)) at.calls++;
    } catch {
      // A file that does not parse makes no calls.
    }
    agents.set(lane.agent, at);
  }
  const backendAgents = [...agents].filter(([, v]) => v.server > v.calls).map(([a]) => a);
  const frontendAgents = [...agents.keys()].filter((a) => !backendAgents.includes(a));
  if (!backendAgents.length || !frontendAgents.length) return { ...found, byLanes: { backend: [], frontend: [], unused: true } };
  const isBackend = (file: string) => {
    if (file.endsWith(".py")) return true;
    const lane = laneOf(config, file);
    return lane ? backendAgents.includes(lane.agent) : found.backend.includes(file);
  };
  return {
    backend: all.filter(isBackend).sort(),
    frontend: all.filter((f) => !isBackend(f)).sort(),
    specs: found.specs,
    skipped: found.skipped,
    ...(found.texts ? { texts: found.texts } : {}),
    byLanes: { backend: config.lanes.filter((l) => backendAgents.includes(l.agent)), frontend: config.lanes.filter((l) => frontendAgents.includes(l.agent)) },
  };
}

const scanCache = new Map<string, { stamp: string; scan: FileScan }>();

export function scanFile(worktree: string, file: string): FileScan {
  const full = join(worktree, file);
  const st = statSync(full);
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = scanCache.get(full);
  if (hit && hit.stamp === stamp) return hit.scan;
  const scan = scanSource(file, readFileSync(full, "utf8"));
  if (scanCache.size > 2000) scanCache.clear();
  scanCache.set(full, { stamp, scan });
  return scan;
}

// ------------------------------------------------------------------ backend

export function segmentsOf(path: string): string[] {
  return normalizePath(path)
    .split("/")
    .filter((s) => s !== "");
}

/** What an unread item means for the check: unknown paths, unknown methods, or neither. */
export function unreadEffect(reason: string): BackendUnread["affects"] {
  if (/handles every method|more than the methods/.test(reason)) return "methods";
  if (/computed|never mounted|passed in from somewhere|could not parse|decorators/.test(reason)) return "paths";
  return "other";
}

/** The backend's routes, with the shapes read from its code, and what could not be read. */
export function backendRoutes(worktree: string, files: string[], specs: string[] = []): { routes: Route[]; unread: BackendUnread[] } {
  const read = (file: string) => ({ file, text: readFileSync(join(worktree, file), "utf8") });
  return routesOf(files.map(read), specs.map(read));
}

export function routesOf(files: SourceFile[], specs: SourceFile[] = []): { routes: Route[]; unread: BackendUnread[] } {
  const api = readBackend(files);
  const routes = api.endpoints.map((e) => routeOf(e, false));
  const unread: BackendUnread[] = api.unread.map((u) => ({ ...u, affects: unreadEffect(u.reason) }));
  // The code is what answers. An OpenAPI file stands in where the code has no route changehop can read.
  if (routes.length && !unread.some((u) => u.affects === "paths")) return { routes, unread };
  const known = new Set(routes.map((r) => routeKey(r.method, r.path)));
  for (const { file, text } of specs) {
    const spec = readSpec(file, text);
    if (spec.error) unread.push({ file, line: spec.error.line, reason: `changehop could not read this OpenAPI file (${spec.error.text})`, affects: "paths" });
    for (const u of spec.unread) unread.push({ file, ...u, affects: "paths" });
    for (const e of spec.endpoints) {
      const key = routeKey(e.method, e.path);
      if (known.has(key)) continue;
      known.add(key);
      routes.push(routeOf(e, true));
    }
  }
  return { routes, unread };
}

/** The shapes are worked out when they are asked for: an OpenAPI file can have a thousand paths. */
function routeOf(e: Endpoint, spec: boolean): Route {
  return {
    method: e.method, path: e.path, segments: segmentsOf(e.path), file: e.file, line: e.line, spec, ...(e.typed ? { typed: true } : {}),
    get response() {
      return e.response;
    },
    get request() {
      return e.request;
    },
    get why() {
      return e.why;
    },
  };
}

/** Every approved version of every endpoint, newest first. */
export function approvedShapes(db: Db): ShapeVersion[] {
  const rows = db
    .prepare(
      `SELECT c.seq, c.from_agent, ce.route_key, ce.method, ce.path, ce.request_shape, ce.response_shape FROM changes c
       JOIN change_endpoints ce ON ce.change_seq = c.seq
       WHERE c.approved_at IS NOT NULL ORDER BY c.seq DESC, ce.position`,
    )
    .all() as Array<{ seq: number; from_agent: string; route_key: string; method: string; path: string; request_shape: string | null; response_shape: string | null }>;
  // With an approval passphrase, only approvals whose signature holds are the contract.
  const trusted = trustFilter(db);
  // A version another agent's approved change replaced is no longer the contract (contradictions.ts).
  const overruled = overrules(db);
  return rows.filter((r) => trusted(r.seq) && overruled({ fromAgent: r.from_agent, seq: r.seq }, r.route_key) === null).map((r) => ({
    id: formatId(r.seq),
    seq: r.seq,
    method: r.method,
    path: r.path,
    segments: segmentsOf(r.path),
    request: r.request_shape ?? "none",
    response: r.response_shape ?? "",
  }));
}

// ------------------------------------------------------------------ matching

/** Does a call's path fit a route's? Computed parts of the call match only route parameters, unless `loose`. */
function fits(call: ApiCall, segs: string[], loose: boolean): boolean {
  const c = call.segments!;
  // `/files/{path:path}` takes any number of words. A route that takes everything says nothing about a call.
  if (segs.at(-1)?.startsWith("*")) {
    const rest = segs.length - 1;
    return rest > 0 && c.length > rest && !call.prefixUnknown && fits({ ...call, segments: c.slice(0, rest) }, segs.slice(0, rest), loose);
  }
  if (call.prefixUnknown ? c.length > segs.length : c.length !== segs.length) return false;
  const offset = segs.length - c.length;
  // When the beginning is not known, `/teams` would fit every route that ends with a parameter: its first word has to stand in the route.
  const first = c.findIndex((s) => s !== ":");
  if (call.prefixUnknown && first >= 0 && segs[first + offset] !== c[first]) return false;
  return c.every((s, i) => {
    const r = segs[i + offset]!;
    if (r === ":") return true;
    if (s === ":") return loose;
    return r === s;
  });
}

function matching<T extends { segments: string[]; method?: string }>(call: ApiCall, items: T[]): T[] {
  if (call.tail) {
    const start = call.segments!.slice(0, -1);
    const { tail, ...rest } = call;
    const all = [[...start, tail], [...start, tail, ":"], [...start, ":"]].map((segments, i) => (i < 2 ? matching({ ...rest, segments }, items) : items.filter((r) => fits(rest, r.segments, false))));
    return all.find((hits) => hits.some((r) => !call.method || !r.method || r.method === call.method || r.method === "ANY")) ?? all.find((hits) => hits.length) ?? [];
  }
  const strict = items.filter((r) => fits(call, r.segments, false));
  return strict.length ? strict : items.filter((r) => fits(call, r.segments, true));
}

function shown(segments: string[]): string {
  return "/" + segments.map((s) => (s === ":" ? "…" : s)).join("/");
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

function fieldText(path: Step[]): string {
  const p = path[0] === "[]" ? path.slice(1) : path;
  return p.join(".").replace(/\.\[\]/g, "[]");
}

function quoteList(names: string[]): string {
  return names.length ? names.join(", ") : "no fields";
}

type Walk = { ok: true } | { ok: false; kind: "unknown-field"; at: number; fields: string[] } | { ok: false; kind: "not-a-list"; at: number } | { ok: false; kind: "unreadable" };

/** Follow a read path through a shape. Stops, without a claim, where the shape is not spelled out. */
function walk(shape: string, path: Step[]): Walk {
  let node: ShapeNode = shapeNode(shape);
  // Until one field has been found in the shape, a type name (`Order`) means it was not checked at all.
  let verified = false;
  for (let i = 0; i < path.length; i++) {
    const step = path[i]!;
    if (node.kind === "other") return verified ? { ok: true } : { ok: false, kind: "unreadable" };
    if (step === "[]") {
      if (node.kind === "object") return { ok: false, kind: "not-a-list", at: i };
      node = shapeNode(node.element);
      continue;
    }
    if (node.kind === "array") return { ok: true };
    const f = node.fields.get(step);
    if (!f) return { ok: false, kind: "unknown-field", at: i, fields: [...node.fields.keys()] };
    verified = true;
    node = shapeNode(f.type);
  }
  return { ok: true };
}

/** The fields of the object a path prefix leads to, in a given shape, or null. */
function fieldsAt(shape: string, prefix: Step[]): string[] | null {
  let node = shapeNode(shape);
  for (const step of prefix) {
    if (node.kind === "array" && step === "[]") node = shapeNode(node.element);
    else if (node.kind === "object" && step !== "[]" && node.fields.has(step)) node = shapeNode(node.fields.get(step)!.type);
    else return null;
  }
  return node.kind === "object" ? [...node.fields.keys()] : null;
}

/** "(c4 removed it and added "fullName")", from the approved history of the endpoint. */
function removalHint(versions: ShapeVersion[], prefix: Step[], field: string): string {
  for (let j = 1; j < versions.length; j++) {
    const older = fieldsAt(versions[j]!.response, prefix);
    if (older?.includes(field)) {
      const remover = versions[j - 1]!;
      const now = fieldsAt(remover.response, prefix) ?? [];
      const added = now.filter((f) => !older.includes(f));
      const also = added.length === 1 ? ` and added "${added[0]}"` : added.length > 1 && added.length <= 3 ? ` and added ${added.map((a) => `"${a}"`).join(", ")}` : "";
      return ` (${remover.id} removed it${also})`;
    }
  }
  return "";
}

/**
 * What `API_URL` in `${API_URL}/users` stands for, from all calls that begin
 * with it: "api/v1" when most of them fit the routes only then. Null: they
 * fit no route, so it is another server. A name that is not in the answer is not known.
 */
function basesOf(calls: ApiCall[], routes: Route[]): Map<string, string[] | null> {
  const byBase = new Map<string, ApiCall[]>();
  for (const c of calls) if (c.prefixUnknown && c.base && c.segments?.some((s) => s !== ":")) byBase.set(c.base, [...(byBase.get(c.base) ?? []), c]);
  const byLast = new Map<string, Route[]>();
  for (const r of routes) byLast.set(r.segments.at(-1) ?? "", [...(byLast.get(r.segments.at(-1) ?? "") ?? []), r]);
  const out = new Map<string, string[] | null>();
  for (const [base, all] of byBase) {
    const votes = new Map<string, number>();
    for (const c of all) {
      const segs = c.segments!;
      // A word that only fits a route's parameter proves nothing.
      const hits = (byLast.get(segs.at(-1)!) ?? []).filter((r) => r.segments.length >= segs.length && (c.method === null || r.method === "ANY" || r.method === c.method) && segs.every((s, i) => r.segments[i + r.segments.length - segs.length] === s));
      for (const p of new Set(hits.map((r) => r.segments.slice(0, r.segments.length - segs.length).join("/")))) if (!p.includes("*")) votes.set(p, (votes.get(p) ?? 0) + 1);
    }
    const [first, second] = [...votes].sort((a, b) => b[1] - a[1]);
    if (first && first[1] >= 2 && first[1] >= all.length * 0.6 && first[1] > (second?.[1] ?? 0)) out.set(base, first[0].split("/").filter(Boolean));
    else if (all.length >= 5 && (first?.[1] ?? 0) < all.length * 0.3) out.set(base, null);
  }
  return out;
}

// ------------------------------------------------------------------ the check

export interface CheckInput {
  scans: Array<{ file: string; scan: FileScan; lines: string[] }>;
  routes: Route[];
  /** What the backend reader could not read. */
  unread?: BackendUnread[];
  shapes: ShapeVersion[];
  /** Routes the backend had before: a call of one of them is meant for this backend. */
  had?: Route[];
  /** Other calls of the project that begin with the same words (`API_URL`): they show what those stand for. */
  around?: ApiCall[];
  frontendFiles: string[];
  backendFiles: string[];
  skipped: NotChecked[];
  byLanes?: LaneSort | null;
}

export function checkContract(input: CheckInput): ContractReport {
  const problems: Finding[] = [];
  const notChecked: NotChecked[] = [...input.skipped];
  const { routes } = input;
  const unread = input.unread ?? [];
  const pathsUnknown = unread.some((u) => u.affects === "paths");
  for (const u of unread) notChecked.push({ file: u.file, ...(u.line ? { line: u.line } : {}), reason: `${u.file}${u.line ? ` line ${u.line}` : ""}: ${u.reason}` });
  const firstSegments = new Set(routes.map((r) => r.segments[0]).filter((s) => s && s !== ":"));
  const offScope: string[] = [];
  const bases = basesOf([...input.scans.flatMap((s) => s.scan.calls), ...(input.around ?? [])], [...routes, ...(input.had ?? [])]);
  /** Per endpoint: field reads and body fields that could be checked against neither the code nor an approved change. */
  const unverified = new Map<string, { n: number; why: string }>();
  let unknownMethod = 0;
  let calls = 0;
  let withShapes = 0;
  const seen = new Set<string>();
  const add = (f: Finding) => {
    const key = `${f.kind}|${f.file}|${f.line}|${f.endpoint}|${f.field ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      problems.push(f);
    }
  };
  const miss = (endpoint: string, n: number, why: string) => {
    const u = unverified.get(endpoint) ?? { n: 0, why };
    u.n += n;
    unverified.set(endpoint, u);
  };

  for (const { file, scan, lines } of input.scans) {
    for (const p of scan.problems) notChecked.push({ file: p.file, ...(p.line ? { line: p.line } : {}), reason: `${p.file}${p.line ? ` line ${p.line}` : ""}: ${p.reason}.` });
    const code = (line: number) => (lines[line - 1] ?? "").trim();
    for (const written of scan.calls) {
      if (written.external || !written.segments) continue;
      const base = written.prefixUnknown && written.base ? bases.get(written.base) : undefined;
      if (base === null) {
        offScope.push(`${shown(written.segments)} (${file} line ${written.line})`);
        continue;
      }
      const call: ApiCall & { segments: string[] } = { ...written, segments: base ? [...base, ...written.segments] : written.segments, prefixUnknown: written.prefixUnknown && !base };
      const where = shown(call.segments);
      const method = call.method ?? "?";
      const routeHits = matching(call, routes);
      const meant = !routeHits.length && call.segments.some((s) => s !== ":") && matching(call, input.had ?? []).length > 0;
      const inScope = meant || routeHits.length > 0 || firstSegments.has(call.segments[0]!) || pathsUnknown;
      if (!inScope) {
        offScope.push(`${where} (${file} line ${call.line})`);
        continue;
      }
      calls++;

      // Path and method.
      let endpoint = `${method} ${where}`;
      let route: Route | undefined;
      if (routeHits.length === 0) {
        if (pathsUnknown && !meant) {
          notChecked.push({ file, line: call.line, reason: `${file} line ${call.line}: could not verify ${method === "?" ? "" : `${method} `}${where}: no route changehop read has that path, but some routes could not be read (above).` });
          continue;
        }
        if (routes.length) {
          const same = routes.filter((r) => r.segments[0] === call.segments![0]);
          const target = normalizePath(`/${call.segments.join("/")}`);
          const best = same.sort((a, b) => distance(normalizePath(a.path), target) - distance(normalizePath(b.path), target))[0];
          add({
            kind: "wrong-path",
            file,
            line: call.line,
            endpoint,
            message: `calls ${method === "?" ? "" : `${method} `}${where}, but the backend has no route for that path.${best ? ` Closest: ${best.method} ${best.path} (${best.file} line ${best.line}).` : ""}`,
            code: code(call.line),
          });
          continue;
        }
      } else if (call.method === null) {
        unknownMethod++;
        route = routeHits[0]!;
        endpoint = `${route.method} ${route.path}`;
      } else if (!["HEAD", "OPTIONS"].includes(call.method)) {
        const withMethod = routeHits.filter((r) => r.method === call.method || r.method === "ANY");
        if (withMethod.length === 0) {
          const has = [...new Set(routeHits.map((r) => r.method))].join(", ");
          add({
            kind: "wrong-method",
            file,
            line: call.line,
            endpoint: `${call.method} ${routeHits[0]!.path}`,
            message: `calls ${call.method} ${routeHits[0]!.path}, but the backend only has ${has} for that path (${routeHits[0]!.file} line ${routeHits[0]!.line}).`,
            code: code(call.line),
          });
          continue;
        }
        route = withMethod.find((r) => r.method === call.method) ?? withMethod[0]!;
        endpoint = `${call.method} ${route.path}`;
      } else {
        route = routeHits[0];
      }

      // Fields, against the approved shapes and the shapes read from the code.
      const versions = matching(call, input.shapes.filter((s) => call.method === null || s.method === call.method));
      const named = versions[0] ? `${versions[0].method} ${versions[0].path}` : endpoint;
      const sameEndpoint = versions.filter((v) => v.method === versions[0]?.method && normalizePath(v.path) === normalizePath(versions[0]!.path));
      const current = sameEndpoint[0];
      const codeShape = route?.response && route.response !== "none" ? route.response : null;
      const teller = route?.spec ? route.file : "the backend code";
      const where3 = route ? `${route.file} line ${route.line}` : "";
      const fromCodeText = !route
        ? "no route changehop read matches it in the backend code"
        : route.response === "none"
          ? `${teller} sends no body there`
          : codeShape
            ? `the shape read from ${teller} (${codeShape}) does not list those fields`
            : `changehop could not read its response from ${teller} (${route.why ?? "no reason given"})`;
      const notReadable = () =>
        current ? `Its approved shape (${current.response}) does not list fields, and ${fromCodeText}.` : `${fromCodeText[0]!.toUpperCase()}${fromCodeText.slice(1)}, and no approved change describes it.`;
      let checkedSomething = false;
      for (const read of call.reads) {
        const fromApproved = current ? walk(current.response, read.path) : null;
        const fromCode = codeShape ? walk(codeShape, read.path) : null;
        const okOrMiss = (w: Walk | null) => w !== null && (w.ok || w.kind !== "unreadable");
        if (okOrMiss(fromApproved) || okOrMiss(fromCode)) checkedSomething = true;
        else {
          if (read.path.at(-1) !== "[]") miss(named, 1, notReadable());
          continue;
        }
        const wrongApproved = fromApproved && !fromApproved.ok && fromApproved.kind !== "unreadable" ? fromApproved : null;
        const wrongCode = fromCode && !fromCode.ok && fromCode.kind !== "unreadable" ? fromCode : null;
        const either = wrongApproved ?? wrongCode;
        if (!either) continue;
        const prefix = read.path.slice(0, either.at);
        const where2 = prefix.length && prefix.some((s) => s !== "[]") ? ` inside "${fieldText(prefix)}"` : read.path[0] === "[]" ? " of each item" : "";
        const alsoCode = wrongApproved && wrongCode && wrongCode.kind === wrongApproved.kind && wrongCode.at === wrongApproved.at ? ` ${teller[0]!.toUpperCase()}${teller.slice(1)} does not ${route?.spec ? "list" : "send"} it either.` : "";
        if (either.kind === "not-a-list") {
          const what = `treats ${prefix.length ? `"${fieldText(prefix)}" from ` : ""}${named} as a list, but `;
          add({
            kind: "not-a-list",
            file,
            line: read.line,
            endpoint: named,
            field: fieldText(prefix) || "(the response)",
            message: wrongApproved ? `${what}${current!.id} says it is a single object.${alsoCode}` : `${what}${teller} sends a single object (${where3}).`,
            code: code(read.line),
          });
          continue;
        }
        const field = read.path[either.at]!;
        // Code asks for `error` to see whether the answer failed, and a failed answer has its own shape.
        if (either.kind === "unknown-field" && either.at === 0 && /^errors?$/.test(field) && !removalHint(sameEndpoint, prefix, field)) continue;
        const sends = (w: Walk | null) => (w && !w.ok && w.kind === "unknown-field" ? w.fields : []);
        const message = wrongApproved
          ? `reads "${field}"${where2} from ${named}, but the backend does not send it${removalHint(sameEndpoint, prefix, field)}. It sends: ${quoteList(sends(wrongApproved))} (as of ${current!.id}).${alsoCode}`
          : `reads "${field}"${where2} from ${named}, but ${teller} does not ${route?.spec ? "list" : "send"} it. It sends: ${quoteList(sends(wrongCode))} (${where3}).`;
        add({ kind: "unknown-field", file, line: read.line, endpoint: named, field: fieldText(read.path.slice(0, either.at + 1)), message, code: code(read.line) });
      }
      if (call.body) {
        const req = current ? shapeNode(current.request) : null;
        const codeReq = route?.request && route.request !== "none" ? shapeNode(route.request) : null;
        const approvedFields = req?.kind === "object" ? req.fields : null;
        const codeFields = codeReq?.kind === "object" ? codeReq.fields : null;
        if (approvedFields || codeFields) checkedSomething = true;
        else miss(named, call.body.keys.length, current ? `changehop could not read the request it takes from its approved shape (${current.request}) or from the backend code.` : "changehop could not tell from the backend code which request fields it reads, and no approved change describes it.");
        for (const k of call.body.keys) {
          const notApproved = approvedFields && !approvedFields.has(k);
          const notRead = codeFields && !codeFields.has(k);
          if (notApproved) {
            add({ kind: "unknown-request-field", file, line: call.body.line, endpoint: named, field: k, message: `sends "${k}" to ${named}, which does not take it. It takes: ${quoteList([...approvedFields.keys()])} (as of ${current!.id}).${notRead ? ` ${teller[0]!.toUpperCase()}${teller.slice(1)} does not ${route?.spec ? "list" : "read"} it either.` : ""}`, code: code(call.body.line) });
          } else if (notRead) {
            add({ kind: "unknown-request-field", file, line: call.body.line, endpoint: named, field: k, message: `sends "${k}" to ${named}, but ${teller} does not ${route?.spec ? "list" : "read"} it. It ${route?.spec ? "takes" : "reads"}: ${quoteList([...codeFields.keys()])} (${where3}).`, code: code(call.body.line) });
          }
        }
        if (!approvedFields && codeFields && (route?.spec || route?.typed) && call.body.complete) {
          for (const [k, f] of codeFields) if (!f.optional && !call.body.keys.includes(k)) add({ kind: "missing-request-field", file, line: call.body.line, endpoint: named, field: k, message: `does not send "${k}", which ${named} requires (${where3}).`, code: code(call.body.line) });
        }
        if (approvedFields && call.body.complete) {
          for (const [k, f] of approvedFields) {
            if (!f.optional && !call.body.keys.includes(k)) {
              add({ kind: "missing-request-field", file, line: call.body.line, endpoint: named, field: k, message: `does not send "${k}", which ${named} requires (as of ${current!.id}).`, code: code(call.body.line) });
            }
          }
        }
      }
      if (checkedSomething) withShapes++;
    }
  }

  if (input.frontendFiles.length === 0) {
    notChecked.unshift({ reason: "changehop found no frontend code (code files that are not backend), so there were no calls to check. Use --frontend <folder> to point at it." });
  }
  if (routes.length === 0) {
    notChecked.unshift({
      reason:
        input.backendFiles.length === 0
          ? "changehop found no backend files (code that uses express, fastify, hono or koa-router, Next.js route files, or Python with FastAPI), so no paths or methods were checked. Use --backend <folder> to point at it."
          : `changehop found no route definitions it can read in ${input.backendFiles.join(", ")}, so no paths or methods were checked.`,
    });
  }
  for (const [endpoint, u] of unverified) {
    const what = u.why.startsWith("Its approved") ? `could not verify ${u.n === 1 ? "1 field read" : `${u.n} field reads`}.` : `could not verify ${u.n === 1 ? "the field it uses" : `the ${u.n} fields it uses`}.`;
    notChecked.push({ reason: `${endpoint}: ${what} ${u.why}` });
  }
  if (unknownMethod) notChecked.push({ reason: `${unknownMethod === 1 ? "1 call does" : `${unknownMethod} calls do`} not say the method in a way changehop can read, so only the path was checked.` });
  if (offScope.length) {
    notChecked.push({ reason: `${offScope.length === 1 ? "1 call goes" : `${offScope.length} calls go`} to paths no backend route starts with, probably static files or another server: ${offScope.slice(0, 3).join(", ")}${offScope.length > 3 ? ", ..." : ""}.` });
  }

  problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { problems, notChecked, frontendFiles: input.frontendFiles, backendFiles: input.backendFiles, routes: routes.length, calls, callsWithShapes: withShapes, byLanes: input.byLanes ?? null };
}

/** 0: everything verified and clean. 1: problems. 2: no problems, but something could not be verified. */
export function checkExitCode(r: Pick<ContractReport, "problems" | "notChecked">): 0 | 1 | 2 {
  return r.problems.length ? 1 : r.notChecked.length ? 2 : 0;
}

export type Scanned = Omit<CheckInput, "shapes">;

/** Read the worktree's files once; check against any set of shapes. */
export function scanWorktree(worktree: string, opts: CheckOptions = {}): Scanned {
  const files = sourceFiles(worktree, opts);
  const { routes, unread } = backendRoutes(worktree, files.backend, files.specs);
  const scans = files.frontend.map((file) => ({ file, scan: scanFile(worktree, file), lines: readFileSync(join(worktree, file), "utf8").split("\n") }));
  return { scans, routes, unread, frontendFiles: files.frontend, backendFiles: files.backend, skipped: files.skipped, byLanes: files.byLanes ?? null };
}

export function runCheck(db: Db, worktree: string, opts: CheckOptions = {}): ContractReport {
  return checkContract({ ...scanWorktree(worktree, opts), shapes: approvedShapes(db) });
}
