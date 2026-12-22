import { execFileSync } from "node:child_process";
import { isAbsolute, posix, relative } from "node:path";
import { z } from "zod";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { currentBranch, currentCommit } from "./git.js";
import { findSecret, readEnvValues, type TextField } from "./secrets.js";

/**
 * Nothing reaches another agent without human approval: publish_change
 * stores changes as pending until a person runs `bridge approve`. (Step 2
 * of the plan approved changes straight away; that switch is now off.)
 */
export const AUTO_APPROVE = false;

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type Method = (typeof METHODS)[number];
export const STATUSES = ["pending", "approved", "rejected", "superseded"] as const;
export type Status = (typeof STATUSES)[number];

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const FIELD_HELP: Record<string, string> = {
  summary: "one or two plain-English sentences saying what changed",
  reason: "why the change was made",
  endpoints: "the API endpoints this change touches",
  files: "the files you changed, relative to the repo root",
  method: "the HTTP method, e.g. GET",
  path: "the route path, e.g. /api/users/:id",
  request_shape: 'the full request body or query after the change, or "none"',
  response_shape: "the full response body after the change",
  breaking: "true if existing callers stop working (renamed or removed fields, changed types, removed routes)",
};

const LIKELY_MEANT: Record<string, string> = {
  request: "request_shape",
  request_body: "request_shape",
  requestShape: "request_shape",
  response: "response_shape",
  response_body: "response_shape",
  responseShape: "response_shape",
  is_breaking: "breaking",
  breaking_change: "breaking",
  isBreaking: "breaking",
  route: "path",
  url: "path",
  description: "summary",
  why: "reason",
  changed_files: "files",
  endpoint: "endpoints",
};

const endpointSchema = z
  .object({
    method: z.enum(METHODS, { error: `must be one of ${METHODS.join(", ")}` }).describe("HTTP method in capitals, e.g. GET."),
    path: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(300, "must be at most 300 characters")
      .regex(/^\//, 'must start with "/", e.g. /api/users/:id')
      .describe("Route path as the server defines it, e.g. /api/users/:id."),
    request_shape: z
      .string()
      .trim()
      .min(1, 'must not be empty (write "none" if there is no body or query)')
      .max(2000, "must be at most 2000 characters")
      .describe(
        'Full request body and query AFTER the change, as a TypeScript-style type, e.g. "{ name: string; email: string }". Write "none" if there is none.',
      ),
    response_shape: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(2000, "must be at most 2000 characters")
      .describe(
        'Full response body AFTER the change, as a TypeScript-style type, e.g. "{ id: number; fullName: string; email: string }". Write the whole shape, not just what changed: the reader may not have your files.',
      ),
    breaking: z
      .boolean()
      .describe("true if code that uses the old version stops working (renamed or removed fields, changed types, removed routes)."),
  })
  .strict();

export const publishInputSchema = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(400, "must be at most 400 characters (one or two sentences)")
      .describe('One or two plain-English sentences, e.g. "GET /api/users/:id now returns fullName instead of name."'),
    reason: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(1000, "must be at most 1000 characters")
      .describe("Why the change was made, in a sentence or two."),
    endpoints: z
      .array(endpointSchema)
      .min(1, "must list at least one endpoint")
      .max(20, "must list at most 20 endpoints; publish separate changes instead")
      .describe("Every API endpoint this change touches."),
    files: z
      .array(z.string().trim().min(1, "must not be empty").max(500))
      .min(1, "must list at least one file")
      .max(100, "must list at most 100 files")
      .describe("Files you changed, relative to the repo root, e.g. backend/app.js."),
  })
  .strict();

export type PublishInput = z.infer<typeof publishInputSchema>;

function fieldName(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>(
    (name, key) => (typeof key === "number" ? `${name}[${key}]` : name ? `${name}.${String(key)}` : String(key)),
    "",
  );
}

function valueAt(raw: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let value = raw;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/** Turn zod issues into lines that name the field and say what it needs. */
export function describeIssues(raw: unknown, issues: z.core.$ZodIssue[]): string[] {
  const lines: string[] = [];
  for (const issue of issues) {
    const name = fieldName(issue.path);
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        const meant = LIKELY_MEANT[key];
        const full = name ? `${name}.${key}` : key;
        lines.push(`Unknown field ${full}${meant ? `: did you mean ${meant}?` : ": remove it."}`);
      }
    } else if (issue.path.length === 0) {
      lines.push("The input must be an object with summary, reason, endpoints and files.");
    } else if (valueAt(raw, issue.path) === undefined) {
      const last = String(issue.path[issue.path.length - 1]);
      const help = FIELD_HELP[last];
      lines.push(`Missing field: ${name}${help ? ` (${help})` : ""}.`);
    } else {
      lines.push(`Invalid field ${name}: ${issue.message}.`);
    }
  }
  return lines;
}

function normalizeFile(file: string, worktree: string): string | null {
  let path = file.replace(/\\/g, "/");
  if (isAbsolute(path)) {
    const rel = relative(worktree, path);
    if (rel.startsWith("..") || isAbsolute(rel)) return null;
    path = rel.replace(/\\/g, "/");
  }
  path = posix.normalize(path).replace(/^\.\//, "");
  if (path === "." || path === ".." || path.startsWith("../")) return null;
  return path;
}

function refuse(tool: string, problems: string[], next: string): BridgeError {
  const header =
    problems.length === 1 ? `${tool} was not saved: ${problems[0]}` : `${tool} was not saved. ${problems.length} problems:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  return new BridgeError(header, next);
}

/** Validate publish_change input. Throws a BridgeError naming every bad field. */
export function validatePublishInput(raw: unknown, worktree: string): PublishInput {
  const parsed = publishInputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw refuse(
      "publish_change",
      describeIssues(raw ?? {}, parsed.error.issues),
      "call publish_change again with these fields fixed. Nothing was stored.",
    );
  }
  const input = parsed.data;
  const problems: string[] = [];

  const files: string[] = [];
  input.files.forEach((file, i) => {
    const normalized = normalizeFile(file, worktree);
    if (normalized === null) problems.push(`Invalid field files[${i}]: "${file}" is outside the repository; use a path relative to the repo root.`);
    else if (!files.includes(normalized)) files.push(normalized);
  });

  const seen = new Set<string>();
  input.endpoints.forEach((e, i) => {
    const key = `${e.method} ${e.path}`;
    if (seen.has(key)) problems.push(`Invalid field endpoints[${i}]: ${key} is listed twice; list each endpoint once.`);
    seen.add(key);
  });

  if (problems.length) {
    throw refuse("publish_change", problems, "call publish_change again with these fields fixed. Nothing was stored.");
  }
  return { ...input, files };
}

function textFields(input: PublishInput): TextField[] {
  return [
    { field: "summary", value: input.summary },
    { field: "reason", value: input.reason },
    ...input.endpoints.flatMap((e, i) => [
      { field: `endpoints[${i}].path`, value: e.path },
      { field: `endpoints[${i}].request_shape`, value: e.request_shape },
      { field: `endpoints[${i}].response_shape`, value: e.response_shape },
    ]),
    ...input.files.map((f, i) => ({ field: `files[${i}]`, value: f })),
  ];
}

// ---------------------------------------------------------------------------
// Stored changes
// ---------------------------------------------------------------------------

export interface Endpoint {
  method: Method;
  path: string;
  requestShape: string;
  responseShape: string;
  breaking: boolean;
}

export interface Change {
  seq: number;
  id: string;
  fromAgent: string;
  createdAt: string;
  summary: string;
  reason: string;
  gitBranch: string;
  gitCommit: string | null;
  gitDirty: boolean;
  status: Status;
  decidedAt: string | null;
  rejectReason: string | null;
  supersededBy: number | null;
  endpoints: Endpoint[];
  files: string[];
}

interface ChangeRow {
  seq: number;
  from_agent: string;
  created_at: string;
  summary: string;
  reason: string;
  git_branch: string;
  git_commit: string | null;
  git_dirty: number;
  status: Status;
  decided_at: string | null;
  reject_reason: string | null;
  superseded_by: number | null;
}

interface EndpointRow {
  method: Method;
  path: string;
  request_shape: string | null;
  response_shape: string | null;
  breaking: number;
}

export function formatId(seq: number): string {
  return `c${seq}`;
}

/** Accept "c12", "C12" or "12". */
export function parseId(
  value: unknown,
  tool: string,
  next = "Call get_updates to see the ids of your updates, then try again with one of them.",
): number {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const m = text.match(/^\s*c?(\d+)\s*$/i);
  if (!m) {
    const shown = value === undefined ? "nothing" : JSON.stringify(value);
    throw new BridgeError(`${tool} needs a change id like "c12", but got ${shown}.`, next);
  }
  return Number(m[1]);
}

function hydrate(db: Db, row: ChangeRow): Change {
  const endpoints = (
    db
      .prepare("SELECT method, path, request_shape, response_shape, breaking FROM change_endpoints WHERE change_seq = ? ORDER BY position")
      .all(row.seq) as unknown as EndpointRow[]
  ).map((e) => ({
    method: e.method,
    path: e.path,
    requestShape: e.request_shape ?? "none",
    responseShape: e.response_shape ?? "",
    breaking: e.breaking === 1,
  }));
  const files = (db.prepare("SELECT path FROM change_files WHERE change_seq = ? ORDER BY path").all(row.seq) as Array<{ path: string }>).map(
    (f) => f.path,
  );
  return {
    seq: row.seq,
    id: formatId(row.seq),
    fromAgent: row.from_agent,
    createdAt: row.created_at,
    summary: row.summary,
    reason: row.reason,
    gitBranch: row.git_branch,
    gitCommit: row.git_commit,
    gitDirty: row.git_dirty === 1,
    status: row.status,
    decidedAt: row.decided_at,
    rejectReason: row.reject_reason,
    supersededBy: row.superseded_by,
    endpoints,
    files,
  };
}

export function loadChange(db: Db, seq: number): Change | null {
  const row = db.prepare("SELECT * FROM changes WHERE seq = ?").get(seq) as ChangeRow | undefined;
  return row ? hydrate(db, row) : null;
}

export function isBreaking(change: Change): boolean {
  return change.endpoints.some((e) => e.breaking);
}

// ---------------------------------------------------------------------------
// Publish and approve
// ---------------------------------------------------------------------------

export interface PublishContext {
  db: Db;
  agentId: string;
  worktree: string;
  root: string;
}

export interface PublishResult {
  change: Change;
  superseded: string[];
}

/** Were any of the listed files modified but not committed? */
function hasUncommitted(worktree: string, files: string[]): boolean {
  try {
    const out = execFileSync("git", ["status", "--porcelain", "--", ...files], {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim() !== "";
  } catch {
    return false;
  }
}

export function publishChange(ctx: PublishContext, raw: unknown): PublishResult {
  const input = validatePublishInput(raw, ctx.worktree);

  const secret = findSecret(textFields(input), readEnvValues([ctx.worktree, ctx.root]));
  if (secret) {
    throw new BridgeError(
      `publish_change was not saved: ${secret.field} looks like it contains ${secret.kind}. bridge never stores secrets or .env values.`,
      `describe ${secret.field} with types or placeholders instead of real values (for example "apiKey: string"), then call publish_change again. Nothing was stored.`,
    );
  }

  const branch = currentBranch(ctx.worktree);
  const commit = currentCommit(ctx.worktree);
  const dirty = hasUncommitted(ctx.worktree, input.files);

  return transaction(ctx.db, () => {
    const result = ctx.db
      .prepare(
        `INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, git_commit, git_dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ctx.agentId, now(), input.summary, input.reason, branch, commit, dirty ? 1 : 0);
    const seq = Number(result.lastInsertRowid);

    const addEndpoint = ctx.db.prepare(
      `INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    input.endpoints.forEach((e, i) => addEndpoint.run(seq, i, e.method, e.path, e.request_shape, e.response_shape, e.breaking ? 1 : 0));
    const addFile = ctx.db.prepare("INSERT INTO change_files (change_seq, path) VALUES (?, ?)");
    for (const file of input.files) addFile.run(seq, file);

    const superseded = AUTO_APPROVE ? approveWithin(ctx.db, seq) : [];
    return { change: loadChange(ctx.db, seq)!, superseded };
  });
}

/**
 * Which older changes approving `change` would replace. An older pending
 * or approved change from the same agent is replaced only when the new
 * change covers every one of its endpoints, and never when that would turn
 * a breaking endpoint into a non-breaking one: a reader who skipped the old
 * change must still learn that something broke.
 */
export function wouldSupersede(db: Db, change: Change): Change[] {
  const newer = new Map(change.endpoints.map((e) => [`${e.method} ${e.path}`, e.breaking]));
  const older = db
    .prepare("SELECT * FROM changes WHERE seq < ? AND from_agent = ? AND status IN ('pending', 'approved') ORDER BY seq")
    .all(change.seq, change.fromAgent) as unknown as ChangeRow[];
  return older
    .map((row) => hydrate(db, row))
    .filter(
      (old) =>
        old.endpoints.length > 0 &&
        old.endpoints.every((e) => {
          const key = `${e.method} ${e.path}`;
          return newer.has(key) && !(e.breaking && !newer.get(key));
        }),
    );
}

function requirePending(db: Db, seq: number, action: "approved" | "rejected"): Change {
  const change = loadChange(db, seq);
  if (!change) {
    throw new BridgeError(`There is no change ${formatId(seq)}.`, "Run `bridge pending` to see the changes waiting for you.");
  }
  if (change.status !== "pending") {
    const when = change.decidedAt ? ` on ${change.decidedAt}` : "";
    throw new BridgeError(
      `${change.id} is already ${change.status}${when}, so it cannot be ${action}.`,
      change.status === "approved" && action === "rejected"
        ? "Other agents may already have it. Ask the publishing agent to publish a correcting change, then approve that."
        : "Run `bridge pending` to see the changes waiting for you.",
    );
  }
  return change;
}

function approveWithin(db: Db, seq: number): string[] {
  const change = requirePending(db, seq, "approved");
  db.prepare("UPDATE changes SET status = 'approved', decided_at = ? WHERE seq = ?").run(now(), seq);
  const replaced = wouldSupersede(db, change);
  const mark = db.prepare("UPDATE changes SET status = 'superseded', superseded_by = ? WHERE seq = ?");
  for (const old of replaced) mark.run(seq, old.seq);
  return replaced.map((c) => c.id);
}

/** Approve a pending change; returns the ids of the changes it replaced. Only the CLI calls this. */
export function approveChange(db: Db, seq: number): string[] {
  return transaction(db, () => approveWithin(db, seq));
}

/** Reject a pending change. Only the publisher will see it again, with the note. Only the CLI calls this. */
export function rejectChange(db: Db, seq: number, note: string | null): Change {
  return transaction(db, () => {
    requirePending(db, seq, "rejected");
    db.prepare("UPDATE changes SET status = 'rejected', decided_at = ?, reject_reason = ? WHERE seq = ?").run(
      now(),
      note && note.trim() !== "" ? note.trim() : null,
      seq,
    );
    return loadChange(db, seq)!;
  });
}

export interface LogFilter {
  status?: Status | undefined;
  agent?: string | undefined;
  limit?: number | undefined;
}

/** All changes, newest first, optionally filtered. */
export function listChanges(db: Db, filter: LogFilter = {}): Change[] {
  const rows = db
    .prepare(
      `SELECT * FROM changes
       WHERE (:status IS NULL OR status = :status) AND (:agent IS NULL OR from_agent = :agent)
       ORDER BY seq DESC LIMIT :limit`,
    )
    .all({ status: filter.status ?? null, agent: filter.agent ?? null, limit: filter.limit ?? -1 }) as unknown as ChangeRow[];
  return rows.map((r) => hydrate(db, r));
}

export function listPending(db: Db): Change[] {
  const rows = db.prepare("SELECT * FROM changes WHERE status = 'pending' ORDER BY seq").all() as unknown as ChangeRow[];
  return rows.map((r) => hydrate(db, r));
}

/** Which agents have acknowledged a change, and when. */
export function acksFor(db: Db, seq: number): Array<{ agentId: string; ackedAt: string }> {
  return (
    db.prepare("SELECT agent_id, acked_at FROM acks WHERE change_seq = ? ORDER BY acked_at").all(seq) as Array<{
      agent_id: string;
      acked_at: string;
    }>
  ).map((r) => ({ agentId: r.agent_id, ackedAt: r.acked_at }));
}

// ---------------------------------------------------------------------------
// Read side
// ---------------------------------------------------------------------------

/**
 * What `agentId` still has to handle: approved changes from other agents,
 * plus its own rejected changes, minus anything it has acknowledged.
 * Breaking changes first, then oldest first.
 */
export function listUpdates(db: Db, agentId: string): Change[] {
  const rows = db
    .prepare(
      `SELECT c.* FROM changes c
       WHERE ((c.from_agent != :me AND c.status = 'approved')
           OR (c.from_agent = :me AND c.status = 'rejected'))
         AND NOT EXISTS (SELECT 1 FROM acks a WHERE a.agent_id = :me AND a.change_seq = c.seq)
       ORDER BY c.seq`,
    )
    .all({ me: agentId }) as unknown as ChangeRow[];
  const changes = rows.map((r) => hydrate(db, r));
  return [...changes.filter(isBreaking), ...changes.filter((c) => !isBreaking(c))];
}

/** Can this agent see this change? Nothing unapproved reaches another agent. */
function visibility(change: Change, agentId: string): string | null {
  if (change.fromAgent === agentId) return null;
  if (change.status === "approved" || change.status === "superseded") return null;
  return change.status === "pending"
    ? `${change.id} is waiting for human approval, so it is not available to you yet.`
    : `${change.id} was rejected by the human, so it is not available to you.`;
}

function findVisible(db: Db, agentId: string, rawId: unknown, tool: string): Change {
  const seq = parseId(rawId, tool);
  const change = loadChange(db, seq);
  const hidden = change ? visibility(change, agentId) : `There is no change ${formatId(seq)}.`;
  if (!change || hidden) {
    throw new BridgeError(hidden!, "Call get_updates to see the updates you can work on.");
  }
  return change;
}

export function isAcked(db: Db, agentId: string, seq: number): string | null {
  const row = db.prepare("SELECT acked_at FROM acks WHERE agent_id = ? AND change_seq = ?").get(agentId, seq) as
    | { acked_at: string }
    | undefined;
  return row?.acked_at ?? null;
}

export function getDetails(db: Db, agentId: string, rawId: unknown): Change {
  return findVisible(db, agentId, rawId, "get_details");
}

export type AckResult = { change: Change; alreadyAt: string | null; remaining: number };

export function ackUpdate(db: Db, agentId: string, rawId: unknown): AckResult {
  return transaction(db, () => {
    const change = findVisible(db, agentId, rawId, "ack_update");
    if (change.fromAgent === agentId && change.status !== "rejected") {
      throw new BridgeError(
        `${change.id} is your own change; only the other agents acknowledge it.`,
        "Nothing to do. Call get_updates to see the updates meant for you.",
      );
    }
    const alreadyAt = isAcked(db, agentId, change.seq);
    if (!alreadyAt) {
      db.prepare("INSERT INTO acks (agent_id, change_seq, acked_at) VALUES (?, ?, ?)").run(agentId, change.seq, now());
    }
    return { change, alreadyAt, remaining: listUpdates(db, agentId).length };
  });
}
