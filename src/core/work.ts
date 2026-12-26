/**
 * Phase 2: what the person asked each agent (requests), what each agent says
 * it did (work reports), and what git confirms changed. The agent's claims
 * and git's evidence are kept apart; the flags compare them.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { listAgents } from "./agents.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { changedBetween, worktreeTree } from "./git.js";
import { findSecret, readEnvValues, redactSecrets } from "./secrets.js";
import { toldByChangehop } from "./told.js";

export const REQUEST_MAX = 4000;
const SHOWN = 120;

export interface Request {
  seq: number;
  id: string;
  agentId: string;
  worktree: string;
  text: string;
  /** changehop: one line for what it told an agent it started (told.ts). */
  by: "person" | "changehop";
  source: "hook" | "typed";
  conversation: string | null;
  createdAt: string;
  gitTree: string | null;
  /** Something that looked like a secret was removed before it was stored. */
  redacted: boolean;
}

export interface ItemFile {
  path: string;
  /** Git shows it changed after the request: true, false, or null when git cannot tell. */
  confirmed: boolean | null;
}

export interface WorkItem {
  did: string;
  files: ItemFile[];
  request: string | null;
  reportedAt: string;
}

export interface RequestView extends Request {
  /** What the agent says it did for this request. */
  items: WorkItem[];
  /** What git shows changed in the worktree after this request (until the agent's next one, or now). Null when git cannot tell. */
  gitChanged: string[] | null;
  /** The part of gitChanged changehop gives to this agent (all of it, unless the checkout is shared). */
  attributed: string[];
  shared: boolean;
}

export type FlagKind = "unasked" | "unreported" | "no-work";

export interface Flag {
  kind: FlagKind;
  request: string | null;
  text: string;
  /** For unreported work: the file. */
  file?: string;
}

export interface AgentWork {
  agentId: string;
  name: string;
  requests: RequestView[];
  /** Items the agent said serve no request, where changehop had recorded what was asked. */
  unasked: WorkItem[];
  flags: Flag[];
}

export const formatRequestId = (seq: number) => `q${seq}`;

export function parseRequestId(raw: unknown): number {
  const m = String(raw ?? "").trim().match(/^q?(\d+)$/i);
  if (!m) throw new BridgeError(`"${String(raw)}" is not a request id.`, 'Request ids look like "q3". `get_updates` lists your open requests.');
  return Number(m[1]);
}

const quote = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN - 1)}…` : text);

// ---------------------------------------------------------------- consent

export function captureEnabled(db: Db): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'capture'").get() as { value: string } | undefined;
  return row?.value === "on";
}

export function setCapture(db: Db, on: boolean): void {
  if (on) db.prepare("INSERT INTO settings (key, value) VALUES ('capture', 'on') ON CONFLICT (key) DO UPDATE SET value = 'on'").run();
  else db.prepare("DELETE FROM settings WHERE key = 'capture'").run();
}

// ---------------------------------------------------------------- requests

interface RequestRow {
  seq: number;
  agent_id: string;
  worktree: string;
  text: string;
  source: "hook" | "typed";
  conversation: string | null;
  created_at: string;
  git_tree: string | null;
  redacted: number;
}

function toRequest(db: Db, r: RequestRow): Request {
  const told = toldByChangehop(db, { agentId: r.agent_id, worktree: r.worktree, text: r.text, at: r.created_at });
  return {
    seq: r.seq,
    id: formatRequestId(r.seq),
    agentId: r.agent_id,
    worktree: r.worktree,
    text: told ?? r.text,
    by: told === null ? "person" : "changehop",
    source: r.source,
    conversation: r.conversation,
    createdAt: r.created_at,
    gitTree: r.git_tree,
    redacted: r.redacted === 1,
  };
}

export interface NewRequest {
  agentId: string;
  worktree: string;
  text: string;
  source: "hook" | "typed";
  conversation?: string | null;
  /** Record it only if it differs from the last request recorded for this conversation (a hook that fires more than once per prompt). */
  onlyIfNew?: boolean;
}

/**
 * Record what the person asked. Secrets are removed first; the request is
 * marked when that happened. Returns null when there was nothing new.
 */
export function recordRequest(db: Db, input: NewRequest): Request | null {
  const raw = input.text.trim();
  if (!raw) return null;
  const cleaned = redactSecrets(raw, readEnvValues([input.worktree]));
  let text = cleaned.text;
  if (text.length > REQUEST_MAX) text = `${text.slice(0, REQUEST_MAX)}… [cut at ${REQUEST_MAX} characters]`;
  const conversation = input.conversation ?? null;
  if (input.onlyIfNew && conversation) {
    const last = db
      .prepare("SELECT text FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ? ORDER BY seq DESC LIMIT 1")
      .get(input.agentId, input.worktree, conversation) as { text: string } | undefined;
    if (last?.text === text) return null;
  }
  const result = db
    .prepare("INSERT INTO requests (agent_id, worktree, text, source, conversation, created_at, git_tree, redacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(input.agentId, input.worktree, text, input.source, conversation, now(), worktreeTree(input.worktree), cleaned.removed.length ? 1 : 0);
  return loadRequest(db, Number(result.lastInsertRowid))!;
}

export function loadRequest(db: Db, seq: number): Request | null {
  const row = db.prepare("SELECT * FROM requests WHERE seq = ?").get(seq) as RequestRow | undefined;
  return row ? toRequest(db, row) : null;
}

function requestsOf(db: Db, agentId: string, worktree?: string): Request[] {
  const rows = (worktree
    ? db.prepare("SELECT * FROM requests WHERE agent_id = ? AND worktree = ? ORDER BY seq").all(agentId, worktree)
    : db.prepare("SELECT * FROM requests WHERE agent_id = ? ORDER BY seq").all(agentId)) as unknown as RequestRow[];
  return rows.map((r) => toRequest(db, r));
}

/** Record a file an agent's edit hook saw it change, with that agent's latest request. Paths outside the worktree are ignored. */
export function recordEdit(db: Db, agentId: string, worktree: string, path: string): string | null {
  const rel = insideWorktree(worktree, path);
  if (rel === null) return null;
  const latest = db.prepare("SELECT seq FROM requests WHERE agent_id = ? AND worktree = ? ORDER BY seq DESC LIMIT 1").get(agentId, worktree) as { seq: number } | undefined;
  db.prepare("INSERT INTO file_edits (agent_id, worktree, path, at, request_seq) VALUES (?, ?, ?, ?, ?)").run(agentId, worktree, rel, now(), latest?.seq ?? null);
  return rel;
}

/** A path as git names it in this worktree, or null when it is outside. */
export function insideWorktree(worktree: string, path: string): string | null {
  const abs = isAbsolute(path) ? path : resolve(worktree, path);
  const rel = relative(worktree, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

// ---------------------------------------------------------------- reports

export const reportInputSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            did: z.string().min(1).max(500).describe("What you did, in one short plain-English line (under 80 characters) the person understands without reading code. No lists of fields or paths: the files go in `files`."),
            files: z.array(z.string().min(1)).max(200).describe("The files you changed for it, relative to the repository."),
            request: z.union([z.string(), z.number(), z.null()]).describe('The request id it serves, like "q3" (get_updates lists them), or null if nobody asked for it.'),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

export interface ReportContext {
  db: Db;
  agentId: string;
  worktree: string;
}

export interface ReportResult {
  seq: number;
  items: WorkItem[];
  /** False when changehop has no record of what the person asked, so "no request" says nothing. */
  askedKnown: boolean;
  /** Files git shows changed after one of your requests that no item of yours mentions. */
  notReported: Array<{ file: string; request: string }>;
}

/**
 * Did changehop have a record of what the person asked, when the agent
 * reported? Without one, an item with no request says nothing about whether
 * anyone asked for it. With capture off, a request counts only for the
 * session it was made in: later ones were not recorded.
 */
function knewWhatWasAsked(db: Db, agentId: string, worktree: string, at: string): boolean {
  const asked = db.prepare("SELECT MAX(created_at) AS t FROM requests WHERE agent_id = ? AND worktree = ? AND created_at <= ?").get(agentId, worktree, at) as { t: string | null };
  if (asked.t === null) return false;
  if (captureEnabled(db)) return true;
  const session = db.prepare("SELECT MAX(started_at) AS t FROM sessions WHERE agent_id = ? AND worktree = ? AND started_at <= ?").get(agentId, worktree, at) as { t: string | null };
  return session.t === null || asked.t >= session.t;
}

/** Store what an agent says it did. Nothing is stored if any item is wrong. */
export function reportWork(ctx: ReportContext, raw: unknown): ReportResult {
  const parsed = reportInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new BridgeError(`report_work was not saved: ${issues}.`, 'Send {"items": [{"did": "...", "files": ["..."], "request": "q3" or null}]}. Nothing was stored.');
  }
  const agents = listAgents(ctx.db);
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.displayName ?? id;
  const problems: string[] = [];
  const items = parsed.data.items.map((item, i) => {
    let request: Request | null = null;
    if (item.request !== null) {
      try {
        request = loadRequest(ctx.db, parseRequestId(item.request));
        if (!request) problems.push(`items[${i}].request: there is no request ${String(item.request)}`);
        else if (request.agentId !== ctx.agentId) problems.push(`items[${i}].request: ${request.id} is ${nameOf(request.agentId)}'s request, not yours`);
      } catch (e) {
        problems.push(`items[${i}].request: ${(e as Error).message}`);
      }
    }
    const files = item.files.map((f, j) => {
      const rel = insideWorktree(ctx.worktree, f);
      if (rel === null) problems.push(`items[${i}].files[${j}] "${f}" is not inside the repository`);
      return rel ?? f;
    });
    return { did: item.did.trim(), files: [...new Set(files)], request };
  });
  const secret = findSecret(
    items.map((it, i) => ({ field: `items[${i}].did`, value: it.did })),
    readEnvValues([ctx.worktree]),
  );
  if (secret) problems.push(`${secret.field} looks like it contains ${secret.kind}; changehop never stores secrets`);
  if (problems.length) throw new BridgeError(`report_work was not saved: ${problems.join("; ")}.`, "Fix these and call report_work again. Nothing was stored.");

  const tree = worktreeTree(ctx.worktree);
  const askedKnown = knewWhatWasAsked(ctx.db, ctx.agentId, ctx.worktree, now());
  const latest = askedKnown ? requestsOf(ctx.db, ctx.agentId, ctx.worktree).at(-1) ?? null : null;
  const seq = transaction(ctx.db, () => {
    const r = ctx.db.prepare("INSERT INTO work_reports (agent_id, worktree, created_at, git_tree) VALUES (?, ?, ?, ?)").run(ctx.agentId, ctx.worktree, now(), tree);
    const report = Number(r.lastInsertRowid);
    const add = ctx.db.prepare("INSERT INTO work_items (report_seq, position, did, request_seq, files) VALUES (?, ?, ?, ?, ?)");
    items.forEach((it, i) => add.run(report, i, it.did, it.request?.seq ?? null, JSON.stringify(it.files)));
    return report;
  });
  const at = now();
  const result: WorkItem[] = items.map((it) => {
    const base = it.request ?? latest;
    const changed = base?.gitTree && tree ? changedBetween(ctx.worktree, base.gitTree, tree) : null;
    return {
      did: it.did,
      request: it.request?.id ?? null,
      reportedAt: at,
      files: it.files.map((path) => ({ path, confirmed: changed ? changed.includes(path) : null })),
    };
  });
  const mine = agentWork(ctx.db, ctx.agentId);
  const notReported = (mine?.flags ?? [])
    .filter((f): f is Flag & { request: string } => f.kind === "unreported" && f.request !== null)
    .map((f) => ({ file: f.text.split(" changed after ")[0]!, request: f.request }));
  return { seq, items: result, askedKnown, notReported };
}

interface ItemRow {
  report_seq: number;
  did: string;
  request_seq: number | null;
  files: string;
  created_at: string;
  worktree: string;
  report_tree: string | null;
}

function itemsOf(db: Db, agentId: string): ItemRow[] {
  return db
    .prepare(
      `SELECT i.report_seq, i.did, i.request_seq, i.files, r.created_at, r.worktree, r.git_tree AS report_tree FROM work_items i
       JOIN work_reports r ON r.seq = i.report_seq WHERE r.agent_id = ? ORDER BY i.report_seq, i.position`,
    )
    .all(agentId) as unknown as ItemRow[];
}

// ---------------------------------------------------------------- views

/** The worktree's tree now, computed once per view. */
function treeNow(cache: Map<string, string | null>, worktree: string): string | null {
  if (!cache.has(worktree)) cache.set(worktree, worktreeTree(worktree));
  return cache.get(worktree)!;
}

interface Window {
  request: Request;
  endTree: string | null;
  endAt: string | null;
  changed: string[] | null;
}

function windowsOf(db: Db, agentId: string, trees: Map<string, string | null>): Window[] {
  const all = requestsOf(db, agentId);
  return all.map((q) => {
    const next = all.find((n) => n.seq > q.seq && n.worktree === q.worktree) ?? null;
    const endTree = next ? next.gitTree : treeNow(trees, q.worktree);
    const changed = q.gitTree && endTree ? changedBetween(q.worktree, q.gitTree, endTree) : null;
    return { request: q, endTree, endAt: next?.createdAt ?? null, changed };
  });
}

function overlaps(a: Window, b: Window): boolean {
  const end = (w: Window) => w.endAt ?? "9999";
  return a.request.worktree === b.request.worktree && a.request.createdAt < end(b) && b.request.createdAt < end(a);
}

function editedFor(db: Db, requestSeq: number): Set<string> {
  return new Set((db.prepare("SELECT DISTINCT path FROM file_edits WHERE request_seq = ?").all(requestSeq) as Array<{ path: string }>).map((r) => r.path));
}

function build(db: Db, agentId: string, name: string, windows: Map<string, Window[]>, trees: Map<string, string | null>): AgentWork {
  const mine = windows.get(agentId) ?? [];
  const others = [...windows.entries()].filter(([id]) => id !== agentId).flatMap(([, w]) => w);
  const rows = itemsOf(db, agentId);
  const items = rows.map((r) => {
    const files = JSON.parse(r.files) as string[];
    const q = r.request_seq !== null ? mine.find((w) => w.request.seq === r.request_seq)?.request ?? null : null;
    const changed = q?.gitTree && r.report_tree ? changedBetween(q.worktree, q.gitTree, r.report_tree) : null;
    return {
      row: r,
      item: {
        did: r.did,
        request: r.request_seq !== null ? formatRequestId(r.request_seq) : null,
        reportedAt: r.created_at,
        files: files.map((path) => ({ path, confirmed: q ? (changed ? changed.includes(path) : null) : null })),
      } satisfies WorkItem,
    };
  });
  void trees;
  const flags: Flag[] = [];
  const unasked = items.filter((x) => x.item.request === null && knewWhatWasAsked(db, agentId, x.row.worktree, x.row.created_at)).map((x) => x.item);
  for (const it of unasked) {
    flags.push({ kind: "unasked", request: null, text: `${name}: "${it.did}"${it.files.length ? ` (${it.files.map((f) => f.path).join(", ")})` : ""}. Not part of any request.` });
  }
  const views: RequestView[] = [];
  for (const w of mine) {
    const q = w.request;
    const shared = others.some((o) => overlaps(w, o));
    const changed = w.changed;
    const attributed = changed === null ? [] : shared ? changed.filter((f) => editedFor(db, q.seq).has(f)) : changed;
    const reportedAfter = items.filter((x) => x.row.created_at >= q.createdAt);
    const said = new Set(reportedAfter.flatMap((x) => x.item.files.map((f) => f.path)));
    const forThis = items.filter((x) => x.row.request_seq === q.seq).map((x) => x.item);
    for (const f of attributed) {
      if (!said.has(f)) flags.push({ kind: "unreported", request: q.id, text: `${f} changed after ${q.id}, but ${name} did not say why.`, file: f });
    }
    const movedOn = w.endAt !== null || reportedAfter.length > 0;
    if (!forThis.length && attributed.length === 0 && changed !== null && movedOn) {
      flags.push({ kind: "no-work", request: q.id, text: `${name} reported no work for ${q.id} ("${quote(q.text)}"), and git shows no change after it.` });
    }
    views.push({ ...q, items: forThis, gitChanged: changed, attributed, shared });
  }
  return { agentId, name, requests: views.reverse(), unasked, flags };
}

/** Every agent's requests, newest first, with what it said it did, what git shows, and the flags. */
export function workView(db: Db): AgentWork[] {
  const trees = new Map<string, string | null>();
  const agents = listAgents(db);
  const windows = new Map(agents.map((a) => [a.id, windowsOf(db, a.id, trees)]));
  return agents.map((a) => build(db, a.id, a.displayName, windows, trees));
}

export function agentWork(db: Db, agentId: string): AgentWork | null {
  return workView(db).find((a) => a.agentId === agentId) ?? null;
}

/** In a shared checkout: files changed during the agents' requests that no agent's edit hook recorded. */
export function checkoutChanges(db: Db, worktree: string): { unattributed: string[] } {
  const trees = new Map<string, string | null>();
  const agents = listAgents(db);
  const windows = agents.flatMap((a) => windowsOf(db, a.id, trees).filter((w) => w.request.worktree === worktree));
  const shared = windows.filter((w) => windows.some((o) => o.request.agentId !== w.request.agentId && overlaps(w, o)));
  const edited = new Set((db.prepare("SELECT DISTINCT path FROM file_edits WHERE worktree = ?").all(worktree) as Array<{ path: string }>).map((r) => r.path));
  const changed = new Set(shared.flatMap((w) => w.changed ?? []));
  return { unattributed: [...changed].filter((f) => !edited.has(f)).sort() };
}

/** The agent's requests with no work reported for them yet, newest last (for get_updates). */
export function openRequests(db: Db, agentId: string, worktree: string, limit = 5): Request[] {
  return (db
    .prepare(
      `SELECT * FROM requests q WHERE agent_id = ? AND worktree = ?
       AND NOT EXISTS (SELECT 1 FROM work_items i WHERE i.request_seq = q.seq)
       ORDER BY seq DESC LIMIT ?`,
    )
    .all(agentId, worktree, limit) as unknown as RequestRow[])
    .map((r) => toRequest(db, r))
    .reverse();
}

/**
 * For the stop hook: files changed since the agent's latest request that it
 * has not reported. Null when there is nothing to ask about.
 */
export function workToReport(db: Db, agentId: string, worktree: string): { request: Request; files: string[] } | null {
  const view = agentWork(db, agentId);
  const latest = view?.requests.find((q) => q.worktree === worktree);
  if (!view || !latest) return null;
  const files = view.flags.filter((f) => f.kind === "unreported" && f.request === latest.id).map((f) => f.file!);
  return files.length ? { request: latest, files } : null;
}

export { quote as quoteRequest };
