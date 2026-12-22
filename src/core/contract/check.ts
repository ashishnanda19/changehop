/**
 * `bridge check`: do the frontend's API calls match the backend?
 *
 * Paths and methods are checked against the routes found in the backend
 * code. Field names are checked against the shapes in approved bridge
 * changes, the contract the human signed off. Whatever cannot be checked
 * is reported as such, never guessed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { formatId } from "../changes.js";
import type { Db } from "../db.js";
import { BridgeError } from "../errors.js";
import { CODE_FILE, extractRoutes, looksLikeServerCode, normalizePath } from "../routes.js";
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
}

export interface Route {
  method: string;
  path: string;
  segments: string[];
  file: string;
  line: number;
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
}

export const LIMITS_NOTE =
  "bridge follows a response through variables, loops, array callbacks and functions in the same file. It does not follow it into other files, and it does not check behaviour, only paths, methods and field names.";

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
  skipped: NotChecked[];
}

/** Code files git knows about (tracked or new, not ignored), split into frontend and backend. */
export function sourceFiles(worktree: string, opts: CheckOptions = {}): SourceFiles {
  let listed: string[];
  try {
    listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: worktree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean);
  } catch (e) {
    throw new BridgeError(`bridge could not list the files in ${worktree} (${(e as Error).message.split("\n")[0]}).`, "Run `bridge check` inside the git repository.");
  }
  const frontend: string[] = [];
  const backend: string[] = [];
  const skipped: NotChecked[] = [];
  const candidates: string[] = [];
  for (const file of [...new Set(listed)].sort()) {
    if (!CODE_FILE.test(file) || TEST_FILE.test(file) || CONFIG_FILE.test(file) || file.startsWith(".bridge/")) continue;
    if (!under(file, opts.frontend) && !under(file, opts.backend)) continue;
    let size: number;
    try {
      size = statSync(join(worktree, file)).size;
    } catch {
      continue; // deleted but still in the index
    }
    if (size > MAX_FILE_BYTES) {
      skipped.push({ file, reason: `${file} is larger than 512 KB (probably generated), so it was not read.` });
      continue;
    }
    if (opts.frontend && under(file, opts.frontend) && !(opts.backend && under(file, opts.backend))) frontend.push(file);
    else if (opts.backend && under(file, opts.backend)) backend.push(file);
    else if (looksLikeServerCode(readFileSync(join(worktree, file), "utf8"))) backend.push(file);
    else if (!opts.frontend) candidates.push(file);
  }
  // A file next to (or below) server code is backend too: helpers, the store, the entry point.
  const serverDirs = opts.backend ? [] : [...new Set(backend.map((f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "")))];
  for (const file of candidates) {
    if (serverDirs.some((d) => d !== "" && under(file, d))) backend.push(file);
    else frontend.push(file);
  }
  backend.sort();
  return { frontend, backend, skipped };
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

export function backendRoutes(worktree: string, files: string[]): { routes: Route[]; mounts: Array<{ prefix: string; file: string; line: number }> } {
  const routes: Route[] = [];
  const mounts: Array<{ prefix: string; file: string; line: number }> = [];
  for (const file of files) {
    const text = readFileSync(join(worktree, file), "utf8");
    for (const r of extractRoutes(text)) routes.push({ method: r.method, path: r.path, segments: segmentsOf(r.path), file, line: r.start });
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/\.\s*use\s*\(\s*(['"`])(\/[^'"`]*)\1\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
        mounts.push({ prefix: m[2]!, file, line: i + 1 });
      }
    });
  }
  return { routes, mounts };
}

/** Every approved version of every endpoint, newest first. */
export function approvedShapes(db: Db): ShapeVersion[] {
  const rows = db
    .prepare(
      `SELECT c.seq, ce.method, ce.path, ce.request_shape, ce.response_shape FROM changes c
       JOIN change_endpoints ce ON ce.change_seq = c.seq
       WHERE c.approved_at IS NOT NULL ORDER BY c.seq DESC, ce.position`,
    )
    .all() as Array<{ seq: number; method: string; path: string; request_shape: string | null; response_shape: string | null }>;
  return rows.map((r) => ({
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
  if (call.prefixUnknown ? c.length > segs.length : c.length !== segs.length) return false;
  const offset = segs.length - c.length;
  return c.every((s, i) => {
    const r = segs[i + offset]!;
    if (r === ":") return true;
    if (s === ":") return loose;
    return r === s;
  });
}

function matching<T extends { segments: string[] }>(call: ApiCall, items: T[]): T[] {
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

// ------------------------------------------------------------------ the check

export interface CheckInput {
  scans: Array<{ file: string; scan: FileScan; lines: string[] }>;
  routes: Route[];
  mounts: Array<{ prefix: string; file: string; line: number }>;
  shapes: ShapeVersion[];
  frontendFiles: string[];
  backendFiles: string[];
  skipped: NotChecked[];
}

export function checkContract(input: CheckInput): ContractReport {
  const problems: Finding[] = [];
  const notChecked: NotChecked[] = [...input.skipped];
  const { routes } = input;
  const firstSegments = new Set(routes.map((r) => r.segments[0]).filter((s) => s && s !== ":"));
  const offScope: string[] = [];
  const noShape = new Map<string, number>();
  const unreadableShape = new Map<string, { shape: string; reads: number }>();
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

  for (const { file, scan, lines } of input.scans) {
    for (const p of scan.problems) notChecked.push({ file: p.file, ...(p.line ? { line: p.line } : {}), reason: `${p.file}${p.line ? ` line ${p.line}` : ""}: ${p.reason}.` });
    const code = (line: number) => (lines[line - 1] ?? "").trim();
    for (const call of scan.calls) {
      if (call.external || !call.segments) continue;
      const where = shown(call.segments);
      const method = call.method ?? "?";
      const mount = input.mounts.find((m) => normalizePath(`/${call.segments!.join("/")}`).startsWith(normalizePath(m.prefix)));
      const routeHits = matching(call, routes);
      const inScope = routeHits.length > 0 || firstSegments.has(call.segments[0]!) || Boolean(mount);
      if (!inScope) {
        offScope.push(`${where} (${file} line ${call.line})`);
        continue;
      }
      calls++;

      // Path and method.
      let endpoint = `${method} ${where}`;
      if (routeHits.length === 0) {
        if (mount) {
          notChecked.push({ file, line: call.line, reason: `${file} line ${call.line}: ${where} is under ${mount.prefix}, which ${mount.file} line ${mount.line} hands to a router; bridge does not follow routers, so the path was not checked.` });
        } else if (routes.length) {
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
        endpoint = `${routeHits[0]!.method} ${routeHits[0]!.path}`;
      } else if (!["HEAD", "OPTIONS"].includes(call.method)) {
        const withMethod = routeHits.filter((r) => r.method === call.method);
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
        endpoint = `${call.method} ${withMethod[0]!.path}`;
      }

      // Fields, against the approved shapes.
      const versions = matching(call, input.shapes.filter((s) => call.method === null || s.method === call.method));
      const named = versions[0] ? `${versions[0].method} ${versions[0].path}` : endpoint;
      const sameEndpoint = versions.filter((v) => v.method === versions[0]?.method && normalizePath(v.path) === normalizePath(versions[0]!.path));
      if (sameEndpoint.length === 0) {
        const fieldReads = call.reads.filter((r) => r.path.at(-1) !== "[]").length;
        if (fieldReads || call.body) noShape.set(named, (noShape.get(named) ?? 0) + fieldReads + (call.body ? call.body.keys.length : 0));
        continue;
      }
      const current = sameEndpoint[0]!;
      let checkedSomething = false;
      for (const read of call.reads) {
        const w = walk(current.response, read.path);
        if (w.ok) {
          checkedSomething = true;
          continue;
        }
        if (w.kind === "unreadable") {
          const u = unreadableShape.get(named) ?? { shape: current.response, reads: 0 };
          u.reads++;
          unreadableShape.set(named, u);
          continue;
        }
        checkedSomething = true;
        const prefix = read.path.slice(0, w.at);
        const where2 = prefix.length && prefix.some((s) => s !== "[]") ? ` inside "${fieldText(prefix)}"` : read.path[0] === "[]" ? " of each item" : "";
        if (w.kind === "not-a-list") {
          add({ kind: "not-a-list", file, line: read.line, endpoint: named, field: fieldText(prefix) || "(the response)", message: `treats ${prefix.length ? `"${fieldText(prefix)}" from ` : ""}${named} as a list, but ${current.id} says it is a single object.`, code: code(read.line) });
          continue;
        }
        const field = read.path[w.at]!;
        add({
          kind: "unknown-field",
          file,
          line: read.line,
          endpoint: named,
          field: fieldText(read.path.slice(0, w.at + 1)),
          message: `reads "${field}"${where2} from ${named}, but the backend does not send it${removalHint(sameEndpoint, prefix, field)}. It sends: ${quoteList(w.fields)} (as of ${current.id}).`,
          code: code(read.line),
        });
      }
      if (call.body) {
        const req = shapeNode(current.request);
        if (req.kind === "object") {
          checkedSomething = true;
          const fields = [...req.fields.keys()];
          for (const k of call.body.keys.filter((k) => !req.fields.has(k))) {
            add({ kind: "unknown-request-field", file, line: call.body.line, endpoint: named, field: k, message: `sends "${k}" to ${named}, which does not take it. It takes: ${quoteList(fields)} (as of ${current.id}).`, code: code(call.body.line) });
          }
          if (call.body.complete) {
            for (const [k, f] of req.fields) {
              if (!f.optional && !call.body.keys.includes(k)) {
                add({ kind: "missing-request-field", file, line: call.body.line, endpoint: named, field: k, message: `does not send "${k}", which ${named} requires (as of ${current.id}).`, code: code(call.body.line) });
              }
            }
          }
        }
      }
      if (checkedSomething) withShapes++;
    }
  }

  if (routes.length === 0) {
    notChecked.unshift({
      reason:
        input.backendFiles.length === 0
          ? "bridge found no backend files (code that uses express, fastify, hono or koa-router), so no paths or methods were checked. Use --backend <folder> to point at it."
          : `bridge found no route definitions like app.get("/path", ...) in ${input.backendFiles.join(", ")}, so no paths or methods were checked. Routes written across several lines or in file-based routing are not understood yet.`,
    });
  }
  for (const [endpoint, n] of noShape) {
    notChecked.push({ reason: `${endpoint}: no approved bridge change describes it, so ${n === 1 ? "the field it uses was" : `the ${n} fields it uses were`} not checked.` });
  }
  for (const [endpoint, u] of unreadableShape) {
    notChecked.push({ reason: `${endpoint}: its approved shape (${u.shape}) does not list fields, so ${u.reads === 1 ? "1 field read was" : `${u.reads} field reads were`} not checked.` });
  }
  if (unknownMethod) notChecked.push({ reason: `${unknownMethod === 1 ? "1 call does" : `${unknownMethod} calls do`} not say the method in a way bridge can read, so only the path was checked.` });
  if (offScope.length) {
    notChecked.push({ reason: `${offScope.length === 1 ? "1 call goes" : `${offScope.length} calls go`} to paths no backend route starts with, probably static files or another server: ${offScope.slice(0, 3).join(", ")}${offScope.length > 3 ? ", ..." : ""}.` });
  }

  problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { problems, notChecked, frontendFiles: input.frontendFiles, backendFiles: input.backendFiles, routes: routes.length, calls, callsWithShapes: withShapes };
}

export type Scanned = Omit<CheckInput, "shapes">;

/** Read the worktree's files once; check against any set of shapes. */
export function scanWorktree(worktree: string, opts: CheckOptions = {}): Scanned {
  const files = sourceFiles(worktree, opts);
  const { routes, mounts } = backendRoutes(worktree, files.backend);
  const scans = files.frontend.map((file) => ({ file, scan: scanFile(worktree, file), lines: readFileSync(join(worktree, file), "utf8").split("\n") }));
  return { scans, routes, mounts, frontendFiles: files.frontend, backendFiles: files.backend, skipped: files.skipped };
}

export function runCheck(db: Db, worktree: string, opts: CheckOptions = {}): ContractReport {
  return checkContract({ ...scanWorktree(worktree, opts), shapes: approvedShapes(db) });
}
