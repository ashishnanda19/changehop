/**
 * Find HTTP route definitions in server code, so changehop can tell which
 * routes a git diff touched. Routes are read from the syntax tree
 * (src/core/backend.ts), so a definition written across several lines
 * counts. Paths are as written in the file, without mount prefixes. It
 * only looks at files that look like server code, so a frontend
 * `axios.get("/api")` is not mistaken for a route.
 */
import { routesInFile } from "./backend.js";
import type { Method } from "./changes.js";

export interface RouteDef {
  method: Method;
  path: string;
  /** First line of the definition (1-based). */
  start: number;
  /** Last line that belongs to it: the line before the next route, or the end of the file. */
  end: number;
}

const ROUTE = /\b[A-Za-z_$][\w$]*\s*\.\s*(get|post|put|patch|delete|head|options)\s*\(\s*(['"`])(\/[^'"`]*)\2/gi;
const SERVER_HINT = /\b(express|fastify|hono|koa-router|@koa\/router)\b|\bRouter\s*\(|^\s*(?:from|import)\s+fastapi\b/m;
export const CODE_FILE = /\.(m|c)?[jt]sx?$/;

export function looksLikeServerCode(text: string): boolean {
  return SERVER_HINT.test(text);
}

export function extractRoutes(text: string, file = "server.ts"): RouteDef[] {
  const lines = text.split("\n");
  const parsed = routesInFile(file, text);
  if (parsed) {
    // "ANY" (app.all, Next pages) has no single method; the git check works per method.
    const found = parsed.filter((r) => r.method !== "ANY").map((r) => ({ method: r.method as Method, path: r.path, start: r.line }));
    return withEnds(found, lines.length);
  }
  // The file does not parse: fall back to one-line definitions.
  const found: Array<Omit<RouteDef, "end">> = [];
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments
    for (const m of line.matchAll(ROUTE)) {
      found.push({ method: m[1]!.toUpperCase() as Method, path: m[3]!, start: i + 1 });
    }
  });
  return withEnds(found, lines.length);
}

function withEnds(found: Array<Omit<RouteDef, "end">>, lineCount: number): RouteDef[] {
  return found.map((r, i) => ({ ...r, end: i + 1 < found.length ? Math.max(r.start, found[i + 1]!.start - 1) : lineCount }));
}

/** "/api/users/{id}" and "/api/users/:userId" both become "/api/users/:". */
export function normalizePath(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return trimmed.replace(/:[A-Za-z_][\w]*\??|\{[^}]+\}|\[[^\]]+\]/g, ":");
}

/**
 * What makes two endpoints the same endpoint: the method and the path with
 * its parameters normalized, so "GET /api/users/:id", "GET /api/users/{id}"
 * and "GET /api/users/:userId/" are one endpoint.
 */
export function routeKey(method: string, path: string): string {
  return `${method} ${normalizePath(path)}`;
}

/**
 * Does a published endpoint describe this route? Exact match after
 * normalizing parameters, or the published path ends with the route path
 * (a router mounted under a prefix, e.g. "/:id" under "/api/users").
 */
export function sameRoute(endpoint: { method: string; path: string }, route: { method: string; path: string }): boolean {
  if (endpoint.method !== route.method) return false;
  const e = normalizePath(endpoint.path);
  const r = normalizePath(route.path);
  return e === r || (r !== "/" && r.length > 2 && e.endsWith(r));
}
