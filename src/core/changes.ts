import { execFileSync } from "node:child_process";
import { isAbsolute, posix, relative } from "node:path";
import { z } from "zod";
import { now, transaction, type Db } from "./db.js";
import { checkGit, snapshot, type Warning } from "./diffcheck.js";
import { laneWarnings, loadLanes } from "./lanes.js";
import { sameShape } from "./shapes.js";
import { BridgeError } from "./errors.js";
import { fileHash, hashesOf } from "./filehash.js";
import { askingGitOnceSync, currentBranch, currentCommit } from "./git.js";
import { findSecret, readEnvFiles, type TextField } from "./secrets.js";
import { routeKey } from "./routes.js";
import { takeSnapshot } from "./unpublished.js";
import { approvalKey, signChange, trustFilter, type Signer } from "./approval.js";
import { unlistedWarnings } from "./unlisted.js";
import { notifyWaiting } from "./notify.js";
import { contradictions, recordOverrules, type Contradiction } from "./contradictions.js";
import { storeTargets, type Target } from "./affects.js";
import { andList } from "./words.js";

/**
 * Nothing reaches another agent without human approval: publish_change
 * stores changes as pending until a person runs `changehop approve`. (Step 2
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
  endpoints: "the API endpoints this change touches; for a change with no API endpoints, list schema, types, dependencies or env items instead",
  files: "the files you changed, relative to the repo root",
  method: "the HTTP method, e.g. GET",
  path: "the route path, e.g. /api/users/:id",
  request_shape: 'the full request body or query after the change, or "none"',
  response_shape: "the full response body after the change",
  breaking: "true if existing callers stop working (renamed or removed fields, changed types, removed routes)",
  reverts: "ids of your own earlier changes that this change undoes",
  skills_used: "names of the Agent Skills you used for this change",
  table: "the database table",
  change: "what changed, in plain English",
  name: "the name",
  file: "the file that defines it, relative to the repo root",
  shape: "the full type after the change",
  action: "what happened to it",
  decision: "the decision, in a sentence",
  why: "why",
  renamed_from: "the old name",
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

const text = (max: number) => z.string().trim().min(1, "must not be empty").max(max, `must be at most ${max} characters`);

/** An environment variable name. Never a value. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const envName = z.string().trim().regex(ENV_NAME, "must be a variable name like STRIPE_SECRET_KEY (letters, digits and underscores), never its value");

const schemaItemSchema = z
  .object({
    table: text(200).describe("The table (or collection) that changed, e.g. payments."),
    change: text(1000).describe('What changed, in plain English, e.g. "New table: id, order_id, amount_cents, paid_at."'),
    breaking: z.boolean().describe("true if code that uses the old schema stops working (renamed or removed columns, changed types)."),
  })
  .strict();

const typeItemSchema = z
  .object({
    name: text(200).describe("The shared type, e.g. Payment."),
    file: text(500).describe("The file that defines it, relative to the repo root."),
    shape: text(2000).describe('The full type AFTER the change, e.g. "{ id: number; amountCents: number }".'),
    breaking: z.boolean().describe("true if code that uses the old type stops working."),
  })
  .strict();

const dependencySchema = z
  .object({
    name: z.string().trim().regex(/^[A-Za-z0-9@][A-Za-z0-9@._/~:+-]{0,213}$/, 'must be a package name like "stripe" or "@scope/name"').describe("The package name."),
    action: z.enum(["added", "removed", "changed"], { error: "must be added, removed or changed" }),
    version: text(100).optional().describe('Optional. The version range, e.g. "^14.0.0".'),
    why: text(500).optional().describe("Optional. Why it is needed."),
  })
  .strict();

const envItemSchema = z
  .object({
    name: envName.describe("The variable NAME only, e.g. STRIPE_SECRET_KEY. Never its value: changehop refuses values."),
    action: z.enum(["added", "removed", "renamed"], { error: "must be added, removed or renamed" }),
    renamed_from: envName.optional().describe("For renamed: the old name."),
    why: text(500).optional().describe("Optional. What it is for (never its value)."),
  })
  .strict()
  .refine((e) => e.action !== "renamed" || e.renamed_from !== undefined, { message: "must be given when action is renamed", path: ["renamed_from"] });

const decisionSchema = z
  .object({
    decision: text(300).describe('The decision, e.g. "Money is stored as integer cents".'),
    why: text(500).describe("Why it was decided."),
  })
  .strict();

/** An Agent Skill name, per the open standard: lowercase letters, digits and single hyphens, at most 64 characters. */
export const SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;

export const publishInputSchema = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(400, "must be at most 400 characters (one or two sentences)")
      .describe('One short line in plain English, under 80 characters: a person decides from it. Leave the details to the other fields. E.g. "GET /api/users/:id now returns fullName instead of name."'),
    reason: z
      .string()
      .trim()
      .min(1, "must not be empty")
      .max(1000, "must be at most 1000 characters")
      .describe("Why the change was made, in a sentence or two."),
    endpoints: z
      .array(endpointSchema)
      .max(20, "must list at most 20 endpoints; publish separate changes instead")
      .default([])
      .describe("Every API endpoint this change touches. May be left out (or empty) only when the change lists schema, types, dependencies or env items."),
    files: z
      .array(z.string().trim().min(1, "must not be empty").max(500))
      .min(1, "must list at least one file")
      .max(100, "must list at most 100 files")
      .describe("Files you changed, relative to the repo root, e.g. backend/app.js."),
    reverts: z
      .array(z.string().trim().regex(/^c?\d+$/i, 'must be a change id like "c4"'))
      .max(20, "must list at most 20 ids")
      .optional()
      .describe(
        'Optional. Ids of your own earlier changes that this change undoes, e.g. ["c4"]. Agents that never applied those get neither, so they are not bothered with a change and its undo.',
      ),
    skills_used: z
      .array(z.string().trim().regex(SKILL_NAME, 'must be a skill name like "api-design" (lowercase letters, digits and hyphens)'))
      .max(20, "must list at most 20 skills")
      .optional()
      .describe('Optional. Names of the Agent Skills you used for this change (the "name" in their SKILL.md), e.g. ["api-design"]. Leave it out if you used none.'),
    schema: z.array(schemaItemSchema).max(20, "must list at most 20 items").optional().describe("Optional. Database schema changes: tables or columns added, renamed or removed, and migrations."),
    types: z.array(typeItemSchema).max(20, "must list at most 20 items").optional().describe("Optional. Shared types other agents use (for example in a shared/ folder) that this change added or changed."),
    dependencies: z.array(dependencySchema).max(30, "must list at most 30 items").optional().describe("Optional. Packages this change added, removed or changed."),
    env: z
      .array(envItemSchema)
      .max(30, "must list at most 30 items")
      .optional()
      .describe("Optional. Environment variables this change added, removed or renamed: NAMES only. Never put a value here; changehop refuses values."),
    decisions: z
      .array(decisionSchema)
      .max(10, "must list at most 10 decisions")
      .optional()
      .describe("Optional. Decisions you made in this change that the next agent should keep, each with its reason. Other agents see them together with the change."),
  })
  .strict();

const NO_ENDPOINTS = "must list at least one endpoint, or at least one schema, types, dependencies or env item";

/** endpoints may be empty only when the change lists other items. Checked even when other fields are wrong, so every problem is listed at once. */
function endpointsIssue(raw: unknown): z.core.$ZodIssue | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const count = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).length : 0);
  if (count("endpoints") > 0 || count("schema") + count("types") + count("dependencies") + count("env") > 0) return null;
  if (r.endpoints !== undefined && !Array.isArray(r.endpoints)) return null; // zod already says it must be a list
  return { code: "custom", path: ["endpoints"], message: NO_ENDPOINTS, input: r.endpoints } as z.core.$ZodIssue;
}

const FIELD_ORDER = Object.keys(publishInputSchema.shape);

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
  const missing = endpointsIssue(raw ?? {});
  if (!parsed.success || missing) {
    const at = (i: z.core.$ZodIssue) => {
      const n = FIELD_ORDER.indexOf(String(i.path[0]));
      return n === -1 ? FIELD_ORDER.length : n;
    };
    const issues = [...(parsed.success ? [] : parsed.error.issues), ...(missing ? [missing] : [])].sort((a, b) => at(a) - at(b));
    throw refuse("publish_change", describeIssues(raw ?? {}, issues), "call publish_change again with these fields fixed. Nothing was stored.");
  }
  const input = parsed.data;
  const problems: string[] = [];

  const files: string[] = [];
  input.files.forEach((file, i) => {
    const normalized = normalizeFile(file, worktree);
    if (normalized === null) problems.push(`Invalid field files[${i}]: "${file}" is outside the repository; use a path relative to the repo root.`);
    else if (!files.includes(normalized)) files.push(normalized);
  });

  const types = (input.types ?? []).map((t, i) => {
    const file = normalizeFile(t.file, worktree);
    if (file === null) problems.push(`Invalid field types[${i}].file: "${t.file}" is outside the repository; use a path relative to the repo root.`);
    return { ...t, file: file ?? t.file };
  });

  const seen = new Map<string, string>();
  input.endpoints.forEach((e, i) => {
    const key = routeKey(e.method, e.path);
    const first = seen.get(key);
    const shown = `${e.method} ${e.path}`;
    if (first !== undefined) {
      problems.push(
        first === shown
          ? `Invalid field endpoints[${i}]: ${shown} is listed twice; list each endpoint once.`
          : `Invalid field endpoints[${i}]: ${shown} is the same endpoint as ${first} (only the parameter is spelled differently); list it once.`,
      );
    }
    seen.set(key, shown);
  });

  if (problems.length) {
    throw refuse("publish_change", problems, "call publish_change again with these fields fixed. Nothing was stored.");
  }
  return { ...input, files, ...(input.types ? { types } : {}) };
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
    ...(input.schema ?? []).flatMap((x, i) => [
      { field: `schema[${i}].table`, value: x.table },
      { field: `schema[${i}].change`, value: x.change },
    ]),
    ...(input.types ?? []).flatMap((x, i) => [
      { field: `types[${i}].name`, value: x.name },
      { field: `types[${i}].file`, value: x.file },
      { field: `types[${i}].shape`, value: x.shape },
    ]),
    ...(input.dependencies ?? []).flatMap((x, i) => [
      { field: `dependencies[${i}].name`, value: x.name },
      ...(x.version ? [{ field: `dependencies[${i}].version`, value: x.version }] : []),
      ...(x.why ? [{ field: `dependencies[${i}].why`, value: x.why }] : []),
    ]),
    ...(input.env ?? []).flatMap((x, i) => (x.why ? [{ field: `env[${i}].why`, value: x.why }] : [])),
    ...(input.decisions ?? []).flatMap((x, i) => [
      { field: `decisions[${i}].decision`, value: x.decision },
      { field: `decisions[${i}].why`, value: x.why },
    ]),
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

export type ItemKind = "schema" | "type" | "dependency" | "env";
export const ITEM_KINDS: readonly ItemKind[] = ["schema", "type", "dependency", "env"];

/** Something beyond an API endpoint that a change tells other agents about. */
export interface ChangeItem {
  kind: ItemKind;
  /** The table, type, package or variable name. */
  name: string;
  /** dependency: added|removed|changed; env: added|removed|renamed; null otherwise. */
  action: string | null;
  /** schema: what changed; type: the shape. */
  detail: string | null;
  /** type: the file that defines it. */
  file: string | null;
  /** dependency: the version range. */
  version: string | null;
  /** env: the old name when renamed. */
  renamedFrom: string | null;
  why: string | null;
  breaking: boolean;
}

/** A decision and its reason. */
export interface Decision {
  decision: string;
  why: string | null;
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
  /** Working-tree snapshot taken at publish (`git stash create`), or the commit. */
  gitSnapshot: string | null;
  status: Status;
  decidedAt: string | null;
  /** Set once the change was approved; stays set if it is later superseded. */
  approvedAt: string | null;
  rejectReason: string | null;
  supersededBy: number | null;
  /** Set when this pending change was merged into a newer pending one (its seq). */
  draftOf: number | null;
  /** Set when changehop closed it because it changed nothing for the other agents. */
  droppedReason: "no-net-change" | null;
  endpoints: Endpoint[];
  files: string[];
  /** Earlier changes (by seq) that this one undoes. */
  reverts: number[];
  /** What the git-diff check found when this was published. */
  warnings: Warning[];
  /** Agent Skills the publisher said it used. */
  skillsUsed: string[];
  /** Database, type, dependency and environment-variable items (names only). */
  items: ChangeItem[];
  /** Decisions the publisher recorded with the change. */
  decisions: Decision[];
  /** False when it is marked approved but the approval does not hold under the approval passphrase (approval.ts). */
  approvalHolds?: boolean;
}

export interface ChangeRow {
  seq: number;
  from_agent: string;
  created_at: string;
  summary: string;
  reason: string;
  git_branch: string;
  git_commit: string | null;
  git_dirty: number;
  git_snapshot: string | null;
  status: Status;
  decided_at: string | null;
  approved_at: string | null;
  reject_reason: string | null;
  superseded_by: number | null;
  draft_of: number | null;
  dropped_reason: "no-net-change" | null;
}

interface EndpointRow {
  method: Method;
  path: string;
  request_shape: string | null;
  response_shape: string | null;
  breaking: number;
}

interface ItemRow {
  kind: ItemKind;
  name: string;
  action: string | null;
  detail: string | null;
  file: string | null;
  version: string | null;
  renamed_from: string | null;
  why: string | null;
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

/**
 * Accept one id ("c3") or a merged update id ("c1+c3", as get_updates
 * shows it). Returns the seqs, oldest first, without duplicates.
 */
export function parseIds(value: unknown, tool: string, next?: string): number[] {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const parts = text.split("+");
  if (text.trim() === "" || parts.some((p) => !/^\s*c?\d+\s*$/i.test(p))) {
    parseId(value, tool, next); // throws the usual message
  }
  return [...new Set(parts.map((p) => parseId(p, tool, next)))].sort((a, b) => a - b);
}

/**
 * Load changes in full: their endpoints, files, reverts, warnings and
 * skills, with one query per kind for all of them (not five per change).
 */
export function hydrateMany(db: Db, rows: ChangeRow[]): Change[] {
  if (rows.length === 0) return [];
  const seqs = JSON.stringify(rows.map((r) => r.seq));
  const IN = "change_seq IN (SELECT value FROM json_each(?))";
  const byChange = <T extends { change_seq: number }>(list: T[]) => {
    const map = new Map<number, T[]>();
    for (const x of list) {
      const at = map.get(x.change_seq);
      if (at) at.push(x);
      else map.set(x.change_seq, [x]);
    }
    return map;
  };
  const endpoints = byChange(
    db.prepare(`SELECT change_seq, method, path, request_shape, response_shape, breaking FROM change_endpoints WHERE ${IN} ORDER BY change_seq, position`).all(seqs) as unknown as Array<EndpointRow & { change_seq: number }>,
  );
  const files = byChange(db.prepare(`SELECT change_seq, path FROM change_files WHERE ${IN} ORDER BY change_seq, path`).all(seqs) as Array<{ change_seq: number; path: string }>);
  const reverts = byChange(
    db.prepare(`SELECT change_seq, reverts_seq FROM change_reverts WHERE ${IN} ORDER BY change_seq, reverts_seq`).all(seqs) as Array<{ change_seq: number; reverts_seq: number }>,
  );
  const warnings = byChange(
    db.prepare(`SELECT change_seq, kind, message FROM change_warnings WHERE ${IN} ORDER BY change_seq, position`).all(seqs) as unknown as Array<Warning & { change_seq: number }>,
  );
  const skills = byChange(db.prepare(`SELECT change_seq, skill FROM change_skills WHERE ${IN} ORDER BY change_seq, skill`).all(seqs) as Array<{ change_seq: number; skill: string }>);
  const items = byChange(db.prepare(`SELECT * FROM change_items WHERE ${IN} ORDER BY change_seq, position`).all(seqs) as unknown as Array<ItemRow & { change_seq: number }>);
  const decisions = byChange(
    db.prepare(`SELECT change_seq, decision, why FROM decisions WHERE ${IN} ORDER BY change_seq, seq`).all(seqs) as Array<{ change_seq: number; decision: string; why: string | null }>,
  );
  const trusted = rows.some((r) => r.approved_at !== null) ? trustFilter(db) : () => true;
  return rows.map((row) => ({
    seq: row.seq,
    id: formatId(row.seq),
    fromAgent: row.from_agent,
    createdAt: row.created_at,
    summary: row.summary,
    reason: row.reason,
    gitBranch: row.git_branch,
    gitCommit: row.git_commit,
    gitDirty: row.git_dirty === 1,
    gitSnapshot: row.git_snapshot,
    status: row.status,
    decidedAt: row.decided_at,
    approvedAt: row.approved_at,
    rejectReason: row.reject_reason,
    supersededBy: row.superseded_by,
    draftOf: row.draft_of,
    droppedReason: row.dropped_reason,
    endpoints: (endpoints.get(row.seq) ?? []).map((e) => ({
      method: e.method,
      path: e.path,
      requestShape: e.request_shape ?? "none",
      responseShape: e.response_shape ?? "",
      breaking: e.breaking === 1,
    })),
    files: (files.get(row.seq) ?? []).map((f) => f.path),
    reverts: (reverts.get(row.seq) ?? []).map((r) => r.reverts_seq),
    warnings: (warnings.get(row.seq) ?? []).map((w) => ({ kind: w.kind, message: w.message })),
    skillsUsed: (skills.get(row.seq) ?? []).map((k) => k.skill),
    items: (items.get(row.seq) ?? []).map((x) => ({
      kind: x.kind,
      name: x.name,
      action: x.action,
      detail: x.detail,
      file: x.file,
      version: x.version,
      renamedFrom: x.renamed_from,
      why: x.why,
      breaking: x.breaking === 1,
    })),
    decisions: (decisions.get(row.seq) ?? []).map((d) => ({ decision: d.decision, why: d.why })),
    ...(row.approved_at !== null && !trusted(row.seq) ? { approvalHolds: false } : {}),
  }));
}

export function hydrate(db: Db, row: ChangeRow): Change {
  return hydrateMany(db, [row])[0]!;
}

export function loadChange(db: Db, seq: number): Change | null {
  const row = db.prepare("SELECT * FROM changes WHERE seq = ?").get(seq) as ChangeRow | undefined;
  return row ? hydrate(db, row) : null;
}

export function isBreaking(change: Change): boolean {
  return change.endpoints.some((e) => e.breaking) || change.items.some((i) => i.breaking);
}

/** The items of a publish input, in the order they are stored and shown. */
export function inputItems(input: PublishInput): ChangeItem[] {
  const base = { action: null, detail: null, file: null, version: null, renamedFrom: null, why: null, breaking: false };
  return [
    ...(input.schema ?? []).map((x) => ({ ...base, kind: "schema" as const, name: x.table, detail: x.change, breaking: x.breaking })),
    ...(input.types ?? []).map((x) => ({ ...base, kind: "type" as const, name: x.name, file: x.file, detail: x.shape, breaking: x.breaking })),
    ...(input.dependencies ?? []).map((x) => ({ ...base, kind: "dependency" as const, name: x.name, action: x.action, version: x.version ?? null, why: x.why ?? null })),
    ...(input.env ?? []).map((x) => ({ ...base, kind: "env" as const, name: x.name, action: x.action, renamedFrom: x.renamed_from ?? null, why: x.why ?? null })),
  ];
}

// ---------------------------------------------------------------------------
// Publish and approve
// ---------------------------------------------------------------------------

export interface PublishContext {
  db: Db;
  agentId: string;
  worktree: string;
  root: string;
  /**
   * Automatic mode (auto.ts), given by the MCP server: decide a pending
   * change right after it is stored. Returns null in manual mode.
   */
  decide?: (change: Change) => AutoOutcome | null;
}

/** What automatic mode did with a published change. */
export interface AutoOutcome {
  action: "approved" | "asked";
  /** Why it waits for the person (asked), in words that follow "because it". */
  reasons: string[];
  /** Changes the automatic approval replaced. */
  superseded: string[];
}

export interface PublishResult {
  change: Change;
  superseded: string[];
  /** Your earlier pending changes now merged into this one, oldest first. */
  drafts: string[];
  /** Set when changehop dropped the change: with its drafts it ended where the other agents already are. */
  dropped: { since: string | null } | null;
  /** Set in automatic mode. */
  auto?: AutoOutcome;
  /** What it says differently from another agent's change: the person decides which is right. */
  contradicts?: string[];
}

/** reverts must name this agent's own earlier changes that were not rejected. */
function checkReverts(db: Db, agentId: string, reverts: string[] | undefined): number[] {
  if (!reverts?.length) return [];
  const problems: string[] = [];
  const seqs: number[] = [];
  reverts.forEach((raw, i) => {
    const seq = Number(raw.replace(/^c/i, ""));
    const target = loadChange(db, seq);
    if (!target) problems.push(`Invalid field reverts[${i}]: there is no change ${formatId(seq)}.`);
    else if (target.fromAgent !== agentId) problems.push(`Invalid field reverts[${i}]: ${target.id} is not yours; you can only revert your own changes.`);
    else if (target.status === "rejected") problems.push(`Invalid field reverts[${i}]: ${target.id} was rejected, so nobody received it and there is nothing to undo.`);
    else if (!seqs.includes(seq)) seqs.push(seq);
  });
  if (problems.length) throw refuse("publish_change", problems, "fix reverts (or leave it out), then call publish_change again. Nothing was stored.");
  return seqs;
}

/** Were any of the listed files modified but not committed? */
function hasUncommitted(worktree: string, files: string[]): boolean {
  // If git cannot tell, say "uncommitted": readers are then told not to rely on the commit.
  try {
    const out = execFileSync("git", ["status", "--porcelain", "--", ...files], {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim() !== "";
  } catch {
    return true;
  }
}

/** Lane warnings for a publish; nothing when no lanes are configured. A broken config, or a check that fails, says so. */
function checkLanes(ctx: PublishContext, branch: string, listed: string[], git: ReturnType<typeof checkGit>): Warning[] {
  try {
    const agents = ctx.db.prepare("SELECT id, display_name FROM agents").all() as Array<{ id: string; display_name: string }>;
    const { config, error } = loadLanes(ctx.root, agents.map((a) => a.id));
    if (error) {
      const what = error.split(" Lanes are not checked")[0]!;
      return [{ kind: "not-checked", message: `${what} Lanes were not checked for this change.` }];
    }
    if (!config) return [];
    const names = (id: string) => agents.find((a) => a.id === id)?.display_name ?? id;
    return laneWarnings({ db: ctx.db, config, publisher: ctx.agentId, names, branch, listed, gitChanged: git.changed, baseLabel: git.baseLabel, baseSeq: git.baseSeq });
  } catch (e) {
    // Advisory: never let it break publishing, but say it did not run.
    return [{ kind: "not-checked", message: `changehop could not check lanes (${(e as Error).message.split("\n")[0]}). Lanes were not checked for this change.` }];
  }
}

export function publishChange(ctx: PublishContext, raw: unknown): PublishResult {
  const published = askingGitOnceSync(() => publishOnly(ctx, raw));
  if (published.dropped || published.change.status !== "pending") return published;
  const against = [...new Set(contradictions(ctx.db, published.change).map((x) => x.what))];
  const result = against.length ? { ...published, contradicts: against } : published;
  const auto = ctx.decide?.(result.change) ?? null;
  if (!auto) {
    notifyWaiting(ctx.db, result.change);
    return result;
  }
  // Automatic mode tells the person itself, whether it approved the change or it waits.
  return { ...result, change: loadChange(ctx.db, result.change.seq)!, superseded: [...result.superseded, ...auto.superseded], auto };
}

function publishOnly(ctx: PublishContext, raw: unknown): PublishResult {
  const input = validatePublishInput(raw, ctx.worktree);

  const env = readEnvFiles([ctx.worktree, ctx.root]);
  const secret = findSecret(textFields(input), env.values);
  if (secret) {
    throw new BridgeError(
      `publish_change was not saved: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`,
      `describe ${secret.field} with types or placeholders instead of real values (for example "apiKey: string"), then call publish_change again. Nothing was stored.`,
    );
  }

  const reverts = checkReverts(ctx.db, ctx.agentId, input.reverts);
  const branch = currentBranch(ctx.worktree);
  const commit = currentCommit(ctx.worktree);
  const dirty = hasUncommitted(ctx.worktree, input.files);
  const git = checkGit({ db: ctx.db, agentId: ctx.agentId, worktree: ctx.worktree, files: input.files, endpoints: input.endpoints });
  const warnings = [...git.warnings, ...unlistedWarnings(ctx.worktree, git, input), ...checkLanes(ctx, branch, input.files, git)];
  if (env.unreadable.length) {
    const names = env.unreadable.join(", ");
    warnings.push({ kind: "not-checked", message: `changehop could not read ${names}, so this change was not checked against the values in ${env.unreadable.length === 1 ? "it" : "them"}.` });
  }
  const gitSnapshot = snapshot(ctx.worktree);

  const published = transaction(ctx.db, () => {
    const result = ctx.db
      .prepare(
        `INSERT INTO changes (from_agent, created_at, summary, reason, git_branch, git_commit, git_dirty, git_snapshot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ctx.agentId, now(), input.summary, input.reason, branch, commit, dirty ? 1 : 0, gitSnapshot);
    const seq = Number(result.lastInsertRowid);

    const addEndpoint = ctx.db.prepare(
      `INSERT INTO change_endpoints (change_seq, position, method, path, request_shape, response_shape, breaking, route_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.endpoints.forEach((e, i) => addEndpoint.run(seq, i, e.method, e.path, e.request_shape, e.response_shape, e.breaking ? 1 : 0, routeKey(e.method, e.path)));
    const addFile = ctx.db.prepare("INSERT INTO change_files (change_seq, path, hash) VALUES (?, ?, ?)");
    for (const file of input.files) addFile.run(seq, file, fileHash(ctx.worktree, file));
    const addRevert = ctx.db.prepare("INSERT INTO change_reverts (change_seq, reverts_seq) VALUES (?, ?)");
    for (const old of reverts) addRevert.run(seq, old);
    const addWarning = ctx.db.prepare("INSERT INTO change_warnings (change_seq, position, kind, message) VALUES (?, ?, ?, ?)");
    warnings.forEach((w, i) => addWarning.run(seq, i, w.kind, w.message));
    const addSkill = ctx.db.prepare("INSERT OR IGNORE INTO change_skills (change_seq, skill) VALUES (?, ?)");
    for (const skill of input.skills_used ?? []) addSkill.run(seq, skill);
    const addItem = ctx.db.prepare(
      `INSERT INTO change_items (change_seq, position, kind, name, action, detail, file, version, renamed_from, why, breaking)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    inputItems(input).forEach((x, i) => addItem.run(seq, i, x.kind, x.name, x.action, x.detail, x.file, x.version, x.renamedFrom, x.why, x.breaking ? 1 : 0));
    const addDecision = ctx.db.prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at, hashes) VALUES (?, ?, ?, ?, ?, ?)");
    for (const d of input.decisions ?? []) addDecision.run(seq, d.decision, d.why, JSON.stringify(input.files), now(), hashesOf(ctx.worktree, input.files));

    const drafts = absorbDrafts(ctx.db, seq);
    const dropped = dropIfNoNetChange(ctx.db, seq);
    const superseded = AUTO_APPROVE && !dropped ? approveWithin(ctx.db, seq) : [];
    return { change: loadChange(ctx.db, seq)!, superseded, drafts: drafts.map((d) => d.id), dropped };
  });
  // The API as the code has it at this publish: its endpoints count as published from here on.
  const snap = takeSnapshot(ctx.db, ctx.worktree, "publish", published.change.seq);
  if (snap !== true) {
    const seq = published.change.seq;
    const position = (ctx.db.prepare("SELECT count(*) AS n FROM change_warnings WHERE change_seq = ?").get(seq) as { n: number }).n;
    ctx.db.prepare("INSERT INTO change_warnings (change_seq, position, kind, message) VALUES (?, ?, 'not-checked', ?)").run(
      seq,
      position,
      `changehop could not read the backend code (${snap}) to record the API at this publish, so \`changehop pending\` and \`changehop check\` may still list these endpoints as unpublished.`,
    );
    return { ...published, change: loadChange(ctx.db, seq)! };
  }
  return published;
}

/** Endpoint identity: method plus normalized path (see routeKey). */
export const endpointKey = (e: { method: string; path: string }) => routeKey(e.method, e.path);

function rowsOf(db: Db, sql: string, ...params: Array<string | number>): Change[] {
  return hydrateMany(db, db.prepare(sql).all(...params) as unknown as ChangeRow[]);
}

/**
 * Merge older pending changes into a new one, so the human reviews one
 * change per endpoint. An older pending change from the same agent becomes
 * a draft of the new one when the new one covers all of its endpoints, or
 * undoes it. Drafts keep their own summary, reason and breaking flags, and
 * are approved together with the change they were merged into.
 */
function absorbDrafts(db: Db, seq: number): Change[] {
  const change = loadChange(db, seq)!;
  const covered = new Set(change.endpoints.map(endpointKey));
  const drafts = rowsOf(db, "SELECT * FROM changes WHERE seq < ? AND from_agent = ? AND status = 'pending' ORDER BY seq", seq, change.fromAgent).filter(
    (old) => change.reverts.includes(old.seq) || (old.endpoints.length > 0 && old.items.length === 0 && old.endpoints.every((e) => covered.has(endpointKey(e)))),
  );
  const mark = db.prepare("UPDATE changes SET status = 'superseded', superseded_by = ?, draft_of = ? WHERE seq = ?");
  for (const d of drafts) mark.run(seq, seq, d.seq);
  return draftsOf(db, seq);
}

/** Every change merged into this one, directly or through another draft, oldest first. */
export function draftsOf(db: Db, seq: number): Change[] {
  const direct = rowsOf(db, "SELECT * FROM changes WHERE draft_of = ? ORDER BY seq", seq);
  return direct.flatMap((d) => [...draftsOf(db, d.seq), d]).sort((a, b) => a.seq - b.seq);
}

/** The drafts that approving `seq` delivers: not the ones it (or a draft in between) undoes. */
function deliveredDrafts(db: Db, seq: number): Change[] {
  const undone = new Set(loadChange(db, seq)?.reverts ?? []);
  return rowsOf(db, "SELECT * FROM changes WHERE draft_of = ? ORDER BY seq", seq)
    .filter((d) => !undone.has(d.seq))
    .flatMap((d) => [...deliveredDrafts(db, d.seq), d]);
}

export interface NetEndpoint extends Endpoint {
  /** The version in force, which the other agents last received: the newest approved one, from any agent. */
  base: { id: string; requestShape: string; responseShape: string } | null;
  /** True when the shapes are exactly what the other agents already have. */
  same: boolean;
}

/** The last approved version of an endpoint from `agent`, published before `beforeSeq`. */
export function baselineFor(db: Db, agent: string, e: { method: string; path: string }, beforeSeq: number): NetEndpoint["base"] {
  const rows = db
    .prepare(
      `SELECT c.seq, ce.request_shape, ce.response_shape FROM changes c JOIN change_endpoints ce ON ce.change_seq = c.seq
       WHERE c.from_agent = ? AND c.seq < ? AND c.approved_at IS NOT NULL AND ce.route_key = ?
       ORDER BY c.seq DESC`,
    )
    .all(agent, beforeSeq, endpointKey(e)) as Array<{ seq: number; request_shape: string | null; response_shape: string | null }>;
  const trusted = trustFilter(db);
  const row = rows.find((r) => trusted(r.seq));
  return row ? { id: formatId(row.seq), requestShape: row.request_shape ?? "none", responseShape: row.response_shape ?? "" } : null;
}

/** The version of an endpoint in force before `change`, whoever published it: the newest approval. */
function inForce(db: Db, e: { method: string; path: string }, change: Change): NetEndpoint["base"] {
  const at = change.approvedAt ?? "9999";
  const rows = db
    .prepare(
      `SELECT c.seq, ce.request_shape, ce.response_shape FROM changes c JOIN change_endpoints ce ON ce.change_seq = c.seq
       WHERE c.seq != ? AND c.approved_at IS NOT NULL AND (c.approved_at < ? OR (c.approved_at = ? AND c.seq < ?)) AND ce.route_key = ?
       ORDER BY c.approved_at DESC, c.seq DESC`,
    )
    .all(change.seq, at, at, change.seq, endpointKey(e)) as Array<{ seq: number; request_shape: string | null; response_shape: string | null }>;
  const trusted = trustFilter(db);
  const row = rows.find((r) => trusted(r.seq));
  return row ? { id: formatId(row.seq), requestShape: row.request_shape ?? "none", responseShape: row.response_shape ?? "" } : null;
}

/**
 * A pending change as the human reviews it: its endpoints compared with
 * what the other agents last received. An endpoint is breaking if the
 * change or any of its drafts broke it.
 */
export function netEndpoints(db: Db, change: Change): NetEndpoint[] {
  const drafts = draftsOf(db, change.seq);
  return change.endpoints.map((e) => {
    const base = inForce(db, e, change);
    const breaking = e.breaking || drafts.some((d) => d.endpoints.some((x) => endpointKey(x) === endpointKey(e) && x.breaking));
    const same = base !== null && sameShape(base.requestShape, e.requestShape) && sameShape(base.responseShape, e.responseShape);
    return { ...e, breaking, base, same };
  });
}

/**
 * Close a just-published change that, together with its drafts, leaves
 * every endpoint exactly as the other agents already have it. Only when
 * the drafts really changed shapes (or the change says it undoes them), so
 * a change that alters behaviour but not shapes is never dropped.
 */
function dropIfNoNetChange(db: Db, seq: number): PublishResult["dropped"] {
  const change = loadChange(db, seq)!;
  const drafts = draftsOf(db, seq);
  if (drafts.length === 0 && change.reverts.length === 0) return null;
  // Endpoint shapes say nothing about database, type, dependency or env items: never drop those.
  if (change.endpoints.length === 0 || change.items.length > 0 || drafts.some((d) => d.items.length > 0)) return null;
  const net = netEndpoints(db, change);
  // An endpoint nobody ever received that the change undoes counts as unchanged too.
  const undoneOnly = new Set(drafts.filter((d) => change.reverts.includes(d.seq)).flatMap((d) => d.endpoints.map(endpointKey)));
  const unchanged = net.every((e) => e.same || (e.base === null && undoneOnly.has(endpointKey(e))));
  if (!unchanged) return null;
  const draftsMoved = drafts.every((d) =>
    d.endpoints.some((x) => {
      const base = baselineFor(db, change.fromAgent, x, seq);
      return base === null || !sameShape(base.requestShape, x.requestShape) || !sameShape(base.responseShape, x.responseShape);
    }),
  );
  if (change.reverts.length === 0 && !draftsMoved) return null;
  db.prepare("UPDATE changes SET status = 'superseded', decided_at = ?, dropped_reason = 'no-net-change' WHERE seq = ?").run(now(), seq);
  const bases = [...new Set(net.flatMap((e) => (e.base ? [e.base.id] : [])))];
  return { since: bases.length ? bases.join(", ") : null };
}

/**
 * Which older changes approving `change` would replace. An older pending
 * or approved change from the same agent is replaced only when the new
 * change covers every one of its endpoints, and never when that would turn
 * a breaking endpoint into a non-breaking one: a reader who skipped the old
 * change must still learn that something broke.
 */
export function wouldSupersede(db: Db, change: Change): Change[] {
  const newer = new Map(change.endpoints.map((e) => [endpointKey(e), e.breaking]));
  const older = db
    .prepare("SELECT * FROM changes WHERE seq < ? AND from_agent = ? AND status IN ('pending', 'approved') ORDER BY seq")
    .all(change.seq, change.fromAgent) as unknown as ChangeRow[];
  return hydrateMany(db, older)
    .filter(
      (old) =>
        // A change it undoes is replaced too (a pending one is withdrawn).
        change.reverts.includes(old.seq) ||
        (old.endpoints.length > 0 &&
          old.items.length === 0 &&
          old.endpoints.every((e) => {
            const key = endpointKey(e);
            return newer.has(key) && !(e.breaking && !newer.get(key));
          })),
    );
}

export function requirePending(db: Db, seq: number, action: "approved" | "rejected"): Change {
  const change = loadChange(db, seq);
  if (!change) {
    throw new BridgeError(`There is no change ${formatId(seq)}.`, "Run `changehop pending` to see the changes waiting for you.");
  }
  if (change.draftOf !== null && change.status === "superseded") {
    let top = loadChange(db, change.draftOf)!;
    while (top.draftOf !== null) top = loadChange(db, top.draftOf)!;
    throw new BridgeError(
      `${change.id} was merged into the newer change ${top.id}, so it cannot be ${action} on its own.`,
      `Review ${top.id} instead: \`changehop show ${top.id}\` lists ${change.id} as one of its drafts.`,
    );
  }
  if (change.droppedReason) {
    throw new BridgeError(
      `${change.id} was dropped automatically: with its drafts it changed nothing for the other agents, so there is nothing to ${action === "approved" ? "approve" : "reject"}.`,
      "Run `changehop pending` to see the changes waiting for you.",
    );
  }
  if (change.status !== "pending") {
    const when = change.decidedAt ? ` on ${change.decidedAt}` : "";
    throw new BridgeError(
      `${change.id} is already ${change.status}${when}, so it cannot be ${action}.`,
      change.status === "approved" && action === "rejected"
        ? "Other agents may already have it. Ask the publishing agent to publish a correcting change, then approve that."
        : "Run `changehop pending` to see the changes waiting for you.",
    );
  }
  return change;
}

export interface ApproveOptions {
  /** Changes (by seq) the person chose this one over, for every contradiction it has. */
  over?: readonly number[];
  /** Which agents it goes to (affects.ts). Left out, every other agent gets it. */
  targets?: readonly Target[];
}

/** The changes a contradiction names, each once: "c1 and c3". */
export function contradicted(list: readonly Contradiction[]): Change[] {
  return [...new Map(list.map((x) => [x.other.seq, x.other])).values()].sort((a, b) => a.seq - b.seq);
}

/** The person chose `change`: refuse the waiting changes it contradicts. Approved ones are overruled by recordOverrules. */
function refuseLosers(db: Db, change: Change, against: readonly Contradiction[]): void {
  const name = (db.prepare("SELECT display_name FROM agents WHERE id = ?").get(change.fromAgent) as { display_name: string } | undefined)?.display_name ?? change.fromAgent;
  for (const loser of contradicted(against)) {
    if (loser.status !== "pending") continue;
    const about = andList([...new Set(against.filter((x) => x.other.seq === loser.seq).map((x) => x.what))]);
    db.prepare("UPDATE changes SET status = 'rejected', decided_at = ?, reject_reason = ? WHERE seq = ?").run(
      now(),
      `The two changes contradict each other about ${about}, and the person chose ${change.id} from ${name}. Match it; publish the rest of this change again if it is still needed.`,
      loser.seq,
    );
  }
}

/** approveChange inside a transaction the caller holds. */
export function approveWithin(db: Db, seq: number, signer?: Signer, opts: ApproveOptions = {}): string[] {
  const change = requirePending(db, seq, "approved");
  const against = contradictions(db, change);
  const open = contradicted(against.filter((x) => !opts.over?.includes(x.other.seq)));
  if (open.length) {
    const ids = open.map((c) => c.id);
    throw new BridgeError(
      `${change.id} contradicts ${andList(ids)} about ${andList([...new Set(against.map((x) => x.what))])}, so changehop did not approve it: it never picks a side.`,
      `Look at both with \`changehop pending\`. To use ${change.id}: \`changehop approve ${change.id} --over ${ids.join(",")}\`. To keep the other: \`changehop reject ${change.id}\`.`,
    );
  }
  if (!signer && approvalKey(db)) {
    throw new BridgeError("An approval passphrase is set, so an approval needs it.", "Approve with `changehop approve` in your terminal, or from the dashboard, and give the passphrase when asked.");
  }
  const at = now();
  db.prepare("UPDATE changes SET status = 'approved', decided_at = ?, approved_at = ? WHERE seq = ?").run(at, at, seq);
  // Its drafts were reviewed as part of it, so they are delivered with it.
  const approveDraft = db.prepare("UPDATE changes SET approved_at = ? WHERE seq = ?");
  const drafts = deliveredDrafts(db, seq);
  for (const d of drafts) approveDraft.run(at, d.seq);
  if (signer) for (const s of [seq, ...drafts.map((d) => d.seq)]) signChange(db, s, signer);
  refuseLosers(db, change, against);
  recordOverrules(db, change, against);
  if (opts.targets) storeTargets(db, change, drafts.map((d) => d.seq), opts.targets);
  const replaced = wouldSupersede(db, change);
  const mark = db.prepare("UPDATE changes SET status = 'superseded', superseded_by = ? WHERE seq = ?");
  for (const old of replaced) mark.run(seq, old.seq);
  return replaced.map((c) => c.id);
}

/**
 * Approve a pending change; returns the ids of the changes it replaced.
 * With an approval passphrase set, `signer` (unlocked with it) is required.
 * Only the CLI and the dashboard call this.
 */
export function approveChange(db: Db, seq: number, signer?: Signer, opts: ApproveOptions = {}): string[] {
  return transaction(db, () => approveWithin(db, seq, signer, opts));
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
  return hydrateMany(db, rows);
}

export function listPending(db: Db): Change[] {
  const rows = db.prepare("SELECT * FROM changes WHERE status = 'pending' ORDER BY seq").all() as unknown as ChangeRow[];
  return hydrateMany(db, rows);
}

/** Which agents have acknowledged a change, and when. */
export function acksFor(db: Db, seq: number): Array<{ agentId: string; ackedAt: string; autoReason: string | null }> {
  return (
    db.prepare("SELECT agent_id, acked_at, auto_reason FROM acks WHERE change_seq = ? ORDER BY acked_at").all(seq) as Array<{
      agent_id: string;
      acked_at: string;
      auto_reason: string | null;
    }>
  ).map((r) => ({ agentId: r.agent_id, ackedAt: r.acked_at, autoReason: r.auto_reason }));
}
