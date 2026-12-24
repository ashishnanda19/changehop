/**
 * `changehop dashboard`: a local web page for reviewing changes, bound to
 * 127.0.0.1 only.
 *
 * Who may act: the person who started it. The terminal prints a link with a
 * one-time key; the first browser to open it gets a session cookie and the
 * key is spent. Every page needs that session, and is under a secret path. Actions (approve, reject,
 * link) also need the page's own origin, a per-session form token and, to
 * decide, the "I have read this change" box. So another website cannot post
 * to it, and an agent cannot drive it with plain HTTP without the key. Like
 * the CLI's checks, this keeps honest agents and other sites out; it is not
 * a boundary against a hostile program running as you (see README).
 */
import { getMode } from "../core/auto.js";
import { checkoutChanges, recordRequest, workView } from "../core/work.js";
import { approvalKey, unlock, untrustedApprovals, type Signer } from "../core/approval.js";
import { findUnpublished, findUnpublishedAll } from "../core/unpublished.js";
import { notPickedUp } from "../core/updates.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { affected, chosenTargets } from "../core/affects.js";
import { contradictions } from "../core/contradictions.js";
import { agentStatus } from "../core/status.js";
import { contradicted, formatId, loadChange, parseId, approveChange, rejectChange, listChanges } from "../core/changes.js";
import { now as timestamp, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { tryGit } from "../core/git.js";
import { loadLanes, uncommittedByWorktree } from "../core/lanes.js";
import { andList } from "../core/words.js";
import { skillsOnDisk, skillsUsed } from "../core/skills.js";
import { skillDirs } from "../adapters/index.js";
import { addRequirement, linkChange, parseRequirementId, setRequirementDone, unlinkChange, listRequirements, requirementsFor } from "../core/requirements.js";
import * as model from "./model.js";
import { approvedShapes, checkContract, scanWorktree, segmentsOf, type Finding, type Scanned, type ShapeVersion } from "../core/contract/check.js";
import { homeBody, sessionsBody, timelineBody, SESSIONS_PER_PAGE, EVENTS_PER_PAGE, HOME_STORIES } from "./story.js";
import { needsYou } from "../core/needs.js";
import { lastLooked, markLooked } from "../core/seen.js";
import { stories } from "../core/story.js";
import { timeline, type TimelineKind } from "../core/timeline.js";
import { agentsBody, changeBody, checkBody, errorPage, historyBody, livePage, page, rail, requirementsBody, requestsBody, waitingBody, type Flash, type PageContext } from "./render.js";

export const SESSION_COOKIE = "changehop_session";
const MAX_BODY = 16 * 1024;
const ASSETS = fileURLToPath(new URL("../../assets/dashboard/", import.meta.url));

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; frame-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

/** Only the live strip may be framed, and only by the dashboard itself. */
const LIVE_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; font-src 'self'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'",
  "X-Frame-Options": "SAMEORIGIN",
};

const ASSET_TYPES: Record<string, string> = { ".css": "text/css; charset=utf-8", ".woff2": "font/woff2" };

export interface DashboardOptions {
  db: Db;
  /** Main checkout (for the top bar and the .env secret check). */
  root: string;
  /** Worktree the dashboard was started from (for the branch). */
  worktree: string;
  /** 0 picks a free port. */
  port?: number;
  /** For tests. */
  now?: () => number;
}

export interface Dashboard {
  /** The one-time link to print. */
  url: string;
  origin: string;
  /** The secret path every page is under. */
  base: string;
  port: number;
  server: Server;
  close: () => Promise<void>;
}

interface Session {
  id: string;
  csrf: string;
  flash: Flash | null;
}

function token(): string {
  return randomBytes(24).toString("base64url");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookies(req: IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return out;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly next: string,
  ) {
    super(title);
  }
}

function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/x-www-form-urlencoded") {
      reject(new HttpError(415, "This page only accepts its own forms.", "Use the buttons on the page."));
      req.resume();
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "That form was too large.", "Shorten the text and try again."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
    req.on("error", reject);
  });
}

/** Only paths on this page, so a form cannot redirect elsewhere. */
function safeBack(value: string | null, fallback: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  return value;
}

function where(root: string, worktree: string): string {
  const home = homedir();
  const rel = relative(home, root);
  const path = rel && !rel.startsWith("..") ? join("~", rel) : root;
  const branch = tryGit(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  return branch ? `${path} · ${branch}` : path;
}

export function startDashboard(opts: DashboardOptions): Promise<Dashboard> {
  const { db } = opts;
  const clock = opts.now ?? Date.now;
  let key: string | null = token();
  let session: Session | null = null;
  let port = 0;
  // A browser sends a cookie to every port of 127.0.0.1, so any other local
  // server the person opens (an app an agent is building, say) would get it.
  // The pages live under a path only this browser knows, and the cookie is
  // limited to that path (Phase 12).
  const base = `/d/${token()}`;

  const allowedHosts = () => [`127.0.0.1:${port}`, `localhost:${port}`];
  const origins = () => allowedHosts().map((h) => `http://${h}`);

  /** Replies to requests under the secret path. Only they may name it. */
  const inside = new WeakSet<ServerResponse>();

  function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, ...extra });
    // Pages are written with plain paths ("/waiting"); values in them are escaped, so only real attributes match.
    res.end(typeof body === "string" && inside.has(res) ? body.replace(/\b(href|action|src)="\/(?!assets\/)/g, `$1="${base}/`) : body);
  }

  function redirect(res: ServerResponse, to: string, extra: Record<string, string> = {}) {
    res.writeHead(303, { ...SECURITY_HEADERS, Location: base + to, ...extra });
    res.end();
  }

  function sessionOf(req: IncomingMessage): Session | null {
    const sid = cookies(req).get(SESSION_COOKIE);
    return session && sid && same(sid, session.id) ? session : null;
  }

  function context(s: Session): PageContext {
    const flash = s.flash;
    s.flash = null;
    return {
      names: model.names(db),
      csrf: s.csrf,
      pendingCount: (db.prepare("SELECT count(*) AS n FROM changes WHERE status = 'pending'").get() as { n: number }).n,
      where: where(opts.root, opts.worktree),
      flash,
      now: clock(),
      passphrase: approvalKey(db) !== null,
      automatic: getMode(db) === "automatic",
    };
  }

  function skillsInfo() {
    try {
      return { onDisk: skillsOnDisk(db, opts.worktree, skillDirs(model.agentIds(db))), used: skillsUsed(db) };
    } catch (e) {
      // A page must never fail because a skill folder is odd, but it says so.
      return { onDisk: new Map(), used: new Map(), error: (e as Error).message.split("\n")[0]! };
    }
  }

  function lanesInfo(ctx: PageContext) {
    const loaded = loadLanes(opts.root, model.agentIds(db));
    return { loaded, edits: loaded.config ? uncommittedByWorktree(db, opts.root, loaded.config, ctx.names) : [] };
  }

  function sideRail(ctx: PageContext) {
    const stamped = listChanges(db, { limit: 50 })
      .filter((c) => (c.status === "approved" || c.status === "rejected") && c.decidedAt && c.approvalHolds !== false)
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!))
      .slice(0, 5);
    return rail(model.activity(db, 3), stamped, ctx);
  }

  function changeSeq(raw: string): number {
    try {
      return parseId(raw, "dashboard");
    } catch {
      throw new HttpError(404, `There is no change ${raw}.`, "Open a change from the Waiting or Timeline page.");
    }
  }

  /** Read the worktree for the contract check; null (with the reason) if it cannot run. */
  function scanned(): { scan: Scanned | null; error: string | null } {
    try {
      return { scan: scanWorktree(opts.worktree, { lanes: loadLanes(opts.root, model.agentIds(db)).config }), error: null };
    } catch (e) {
      return { scan: null, error: e instanceof BridgeError ? `${e.message} ${e.next}` : (e as Error).message };
    }
  }

  /** For each pending change: frontend lines that approving it would break (new problems only). */
  function breaksFor(items: model.Declaration[]): Map<number, Finding[]> {
    const out = new Map<number, Finding[]>();
    const pending = items.filter((d) => d.change.status === "pending" && d.change.endpoints.length);
    if (pending.length === 0) return out;
    const { scan } = scanned();
    if (!scan) return out;
    const approved = approvedShapes(db);
    const key = (f: Finding) => `${f.kind}|${f.file}|${f.line}|${f.field ?? ""}`;
    const before = new Set(checkContract({ ...scan, shapes: approved }).problems.map(key));
    for (const d of pending) {
      const c = d.change;
      const mine: ShapeVersion[] = c.endpoints.map((e) => ({
        id: c.id,
        seq: c.seq,
        method: e.method,
        path: e.path,
        segments: segmentsOf(e.path),
        request: e.requestShape,
        response: e.responseShape,
      }));
      const after = checkContract({ ...scan, shapes: [...mine, ...approved] }).problems.filter((f) => !before.has(key(f)));
      if (after.length) out.set(c.seq, after);
    }
    return out;
  }

  /** An agent this project has, or none: an unknown one shows everything. */
  function agentParam(url: URL): string | undefined {
    return model.agentIds(db).find((id) => id === url.searchParams.get("agent"));
  }

  /** Pages count from 1 in the address, from 0 here. */
  function pageParam(url: URL): number {
    const n = Number(url.searchParams.get("page") ?? "1");
    return Number.isInteger(n) && n > 1 && n < 100_000 ? n - 1 : 0;
  }

  function getPage(req: IncomingMessage, res: ServerResponse, url: URL, s: Session) {
    const path = url.pathname;
    if (path === "/live") {
      const back = safeBack(url.searchParams.get("page"), "/");
      const news = model.whatChanged(url.searchParams.get("since") ?? "", model.stateToken(db));
      const at = new Date(clock());
      const checked = [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
      return send(res, 200, livePage(news, checked, back), undefined, LIVE_HEADERS);
    }
    const ctx = context(s);
    ctx.live = { token: model.stateToken(db), path: path + url.search };
    const open = listRequirements(db).filter((r) => !r.doneAt);
    if (path === "/") {
      // Taken before anything is read: what arrives later is still new after the button.
      const at = timestamp();
      const looked = lastLooked(db);
      const since = looked ?? new Date(Date.parse(at) - 7 * 86_400_000).toISOString();
      const needs = needsYou(db, opts.root);
      const did = stories(db, { since, limit: HOME_STORIES + 1, root: opts.root });
      const body = homeBody({ needs, stories: did, events: timeline(db, { since }).events, looked, at }, ctx);
      return send(res, 200, page(ctx, { title: needs.length ? `${needs.length} need${needs.length === 1 ? "s" : ""} you` : "Nothing needs you", section: "home", body, still: true }));
    }
    if (path === "/sessions") {
      const agent = agentParam(url);
      const from = pageParam(url);
      const list = stories(db, { agentId: agent, offset: from * SESSIONS_PER_PAGE, limit: SESSIONS_PER_PAGE + 1, root: opts.root });
      return send(res, 200, page(ctx, { title: "Sessions", section: "sessions", body: sessionsBody(list, { agent, page: from, agentIds: model.agentIds(db) }, ctx), still: true }));
    }
    if (path === "/timeline") {
      const agent = agentParam(url);
      const from = pageParam(url);
      const kind = (["change", "decision", "handoff"] as const).find((k) => k === url.searchParams.get("kind")) as TimelineKind | undefined;
      const query = (url.searchParams.get("q") ?? "").slice(0, 200).trim();
      const found = timeline(db, { query, kind, agentId: agent, offset: from * EVENTS_PER_PAGE, limit: EVENTS_PER_PAGE });
      return send(res, 200, page(ctx, { title: "Timeline", section: "timeline", body: timelineBody(found, { query, kind, agent, page: from, agentIds: model.agentIds(db) }, ctx), still: true }));
    }
    if (path === "/waiting") {
      const items = model.waiting(db, opts.root);
      ctx.breaks = breaksFor(items);
      const body = waitingBody(items, ctx, open, findUnpublishedAll(db, opts.root), notPickedUp(db), untrustedApprovals(db), workView(db));
      return send(res, 200, page(ctx, { title: items.length ? `${items.length} waiting` : "Nothing waiting", section: "waiting", body, rail: sideRail(ctx), }));
    }
    const m = path.match(/^\/c\/([A-Za-z]?\d+)$/);
    if (m) {
      const d = model.findDeclaration(db, changeSeq(m[1]!), opts.root);
      if (!d) throw new HttpError(404, `There is no change ${m[1]}.`, "Open a change from the Waiting or Timeline page.");
      ctx.breaks = breaksFor([d]);
      return send(res, 200, page(ctx, { title: `${d.change.id}: ${d.change.summary}`, section: "change", body: changeBody(d, ctx, open), rail: sideRail(ctx) }));
    }
    if (path === "/history") {
      const show = url.searchParams.get("show") ?? "all";
      const filter = (["all", "waiting", "cleared", "refused", "other"].includes(show) ? show : "all") as model.HistoryFilter;
      return send(res, 200, page(ctx, { title: "History", section: "timeline", body: historyBody(model.history(db, filter), filter, ctx) }));
    }
    if (path === "/agents") {
      const reqOf = (id: string) => requirementsFor(db, [parseId(id, "dashboard")]);
      return send(res, 200, page(ctx, { title: "Agents", section: "agents", body: agentsBody(model.activity(db, 50), reqOf, ctx, lanesInfo(ctx), skillsInfo(), notPickedUp(db), agentStatus(db, process.env)) }));
    }
    if (path === "/check") {
      const { scan, error } = scanned();
      const report = scan ? checkContract({ ...scan, shapes: approvedShapes(db) }) : null;
      return send(res, 200, page(ctx, { title: report ? (report.problems.length ? `${report.problems.length} problems` : "Contract check") : "Contract check", section: "check", body: checkBody(report, error, [findUnpublished(db, opts.root, opts.worktree)]) }));
    }
    if (path === "/asked") {
      const view = workView(db);
      const worktrees = [...new Set(view.flatMap((a) => a.requests.map((q) => q.worktree)))];
      const unattributed = new Map(worktrees.map((w) => [w, checkoutChanges(db, w).unattributed]));
      return send(res, 200, page(ctx, { title: "Asked", section: "sessions", body: requestsBody(view, ctx, unattributed, model.agentIds(db)) }));
    }
    if (path === "/requirements") {
      return send(res, 200, page(ctx, { title: "Requirements", section: "requirements", body: requirementsBody(model.requirements(db), ctx) }));
    }
    throw new HttpError(404, "There is no such page.", "Use the links at the top of the page.");
  }

  async function postAction(req: IncomingMessage, res: ServerResponse, url: URL, s: Session) {
    const origin = req.headers.origin;
    if (!origin || !origins().includes(origin)) {
      throw new HttpError(403, "This action did not come from the dashboard page, so it was refused.", "Use the buttons on the page opened from your terminal's link.");
    }
    const form = await readBody(req);
    if (!same(form.get("csrf") ?? "", s.csrf)) {
      throw new HttpError(403, "This form is out of date, so the action was refused.", "Reload the page and try again.");
    }
    const path = url.pathname;
    const ok = (text: string, to: string) => {
      s.flash = { kind: "ok", text };
      redirect(res, to);
    };
    const fail = (text: string, to: string) => {
      s.flash = { kind: "error", text };
      redirect(res, to);
    };

    let m = path.match(/^\/c\/([A-Za-z]?\d+)\/(decide|link|unlink)$/);
    if (m) {
      const seq = changeSeq(m[1]!);
      const id = formatId(seq);
      const back = safeBack(form.get("back"), `/c/${id}`);
      try {
        if (m[2] === "decide") {
          const decision = form.get("decision");
          if (decision !== "approve" && decision !== "reject") return fail("Choose Approve or Reject. Nothing was sent.", back);
          if (form.get("confirm") !== "yes") {
            return fail(`Tick "I have read this change" first. ${id} is still waiting; nothing was sent.`, back);
          }
          const change = loadChange(db, seq);
          if (!change) throw new HttpError(404, `There is no change ${id}.`, "Open a change from the Waiting or Timeline page.");
          const names = model.names(db);
          const everyone = form.get("everyone") === "yes";
          const found = change.status === "pending" ? affected(db, opts.root, change) : [];
          const targets = everyone ? chosenTargets(found, "all") : found;
          const others = targets.filter((t) => t.sent).map((t) => names(t.agentId));
          const to = others.length ? andList(others) : "the other agents";
          if (decision === "approve") {
            let signer: Signer | undefined;
            if (approvalKey(db)) {
              const typed = form.get("passphrase") ?? "";
              if (!typed) return fail(`Type your approval passphrase to approve. ${id} is still waiting; nothing was sent.`, back);
              signer = unlock(db, typed);
            }
            // The contradictions the page showed: one that arrived since is refused, not decided by this answer.
            const over = (form.get("over") ?? "").split(",").filter(Boolean).map((x) => parseId(x, "dashboard"));
            const rivals = change.status === "pending" ? contradicted(contradictions(db, change)).filter((x) => x.status === "pending" && over.includes(x.seq)).map((x) => x.id) : [];
            const replaced = approveChange(db, seq, signer, { over, targets });
            return ok(
              `Cleared ${id}. ${others.length ? `${to} get${others.length === 1 ? "s" : ""} it the next time ${others.length === 1 ? "it calls" : "they call"} get_updates.` : "No agent is sent it."}` +
                (rivals.length ? ` Refused ${andList(rivals)}, which it contradicted.` : "") +
                (replaced.length ? ` It replaces ${replaced.join(", ")}.` : ""),
              `/c/${id}`,
            );
          }
          const note = (form.get("note") ?? "").trim() || null;
          const rejected = rejectChange(db, seq, note);
          return ok(
            `Refused ${id}. ${to} will never see it. ${names(rejected.fromAgent)} sees the refusal${note ? " and your note" : ""} the next time it calls get_updates.`,
            `/c/${id}`,
          );
        }
        if (m[2] === "link") {
          const title = (form.get("title") ?? "").trim();
          if (title) {
            const r = addRequirement(db, { title }, [opts.root, opts.worktree]);
            linkChange(db, seq, r.seq);
            return ok(`Recorded ${r.id} and linked ${id} to it.`, back);
          }
          const r = parseRequirementId(form.get("requirement"));
          linkChange(db, seq, r);
          return ok(`Linked ${id} to r${r}.`, back);
        }
        const r = parseRequirementId(form.get("requirement"));
        unlinkChange(db, seq, r);
        return ok(`Unlinked ${id} from r${r}.`, back);
      } catch (e) {
        if (e instanceof BridgeError) return fail(`${e.message} ${e.next}`, back);
        throw e;
      }
    }

    if (path === "/seen") {
      try {
        markLooked(db, form.get("at") ?? "");
        return ok("Marked as seen. Only what happens from here on is shown as new.", "/");
      } catch (e) {
        if (e instanceof BridgeError) return fail(`${e.message} ${e.next}`, "/");
        throw e;
      }
    }
    if (path === "/asked") {
      try {
        const agent = form.get("agent") ?? "";
        if (!model.agentIds(db).includes(agent)) return fail("Choose an agent. Nothing was recorded.", "/asked");
        const text = (form.get("text") ?? "").trim();
        if (!text) return fail("Type what you asked. Nothing was recorded.", "/asked");
        const q = recordRequest(db, { agentId: agent, worktree: opts.worktree, text, source: "typed" })!;
        return ok(`Recorded ${q.id} for ${model.names(db)(agent)}${q.redacted ? " (something that looked like a secret was removed)" : ""}.`, "/asked");
      } catch (e) {
        if (e instanceof BridgeError) return fail(`${e.message} ${e.next}`, "/asked");
        throw e;
      }
    }
    if (path === "/requirements") {
      try {
        const r = addRequirement(db, { title: form.get("title") ?? "", details: form.get("details") ?? "" }, [opts.root, opts.worktree]);
        return ok(`Recorded ${r.id}. Link changes to it from their pages.`, "/requirements");
      } catch (e) {
        if (e instanceof BridgeError) return fail(`${e.message} ${e.next}`, "/requirements");
        throw e;
      }
    }
    m = path.match(/^\/requirements\/(r?\d+)\/done$/i);
    if (m) {
      try {
        const r = setRequirementDone(db, parseRequirementId(m[1]), form.get("done") === "yes");
        return ok(r.doneAt ? `Marked ${r.id} as met.` : `Reopened ${r.id}.`, "/requirements");
      } catch (e) {
        if (e instanceof BridgeError) return fail(`${e.message} ${e.next}`, "/requirements");
        throw e;
      }
    }
    throw new HttpError(404, "There is no such action.", "Use the buttons on the page.");
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Only this machine's names for this port: refuses DNS-rebinding pages.
    const host = req.headers.host ?? "";
    if (!allowedHosts().includes(host)) {
      throw new HttpError(421, "This address is not the dashboard's.", `Open the link printed in your terminal (it starts with http://127.0.0.1:${port}/).`);
    }
    const url = new URL(req.url ?? "/", `http://${host}`);

    if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
      const name = url.pathname === "/assets/style.css" ? "style.css" : url.pathname.match(/^\/assets\/fonts\/([a-z0-9-]+\.woff2)$/)?.[1];
      if (!name) throw new HttpError(404, "There is no such file.", "Reload the page.");
      const file = name === "style.css" ? join(ASSETS, name) : join(ASSETS, "fonts", name);
      let body: Buffer;
      try {
        body = readFileSync(file);
      } catch {
        throw new HttpError(404, "There is no such file.", "Reload the page.");
      }
      return send(res, 200, body, ASSET_TYPES[name.slice(name.lastIndexOf("."))]!, { "Cache-Control": "private, max-age=3600" });
    }

    const under = url.pathname.startsWith(`${base}/`);
    if (under) {
      inside.add(res);
      url.pathname = url.pathname.slice(base.length);
    }

    // The one-time key: exchanged for the session cookie, then spent.
    const offered = url.searchParams.get("key");
    if (under && req.method === "GET" && url.pathname === "/" && offered !== null) {
      if (key && same(offered, key)) {
        key = null;
        session = { id: token(), csrf: token(), flash: null };
        const next = safeBack(url.searchParams.get("next"), "/");
        return redirect(res, next, { "Set-Cookie": `${SESSION_COOKIE}=${session.id}; HttpOnly; SameSite=Strict; Path=${base}/` });
      }
      if (sessionOf(req)) return redirect(res, safeBack(url.searchParams.get("next"), "/"));
    }

    const s = under ? sessionOf(req) : null;
    if (!s) {
      throw new HttpError(
        403,
        "This dashboard only opens from the link printed in your terminal.",
        "That link works once, in one browser. If you already used it elsewhere, stop the dashboard (Ctrl+C) and run `changehop dashboard` again.",
      );
    }
    if (req.method === "GET" || req.method === "HEAD") return getPage(req, res, url, s);
    if (req.method === "POST") return postAction(req, res, url, s);
    throw new HttpError(405, "That kind of request is not supported.", "Use the links and buttons on the page.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) {
        send(res, e.status, errorPage(e.status, e.title, e.next));
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      send(res, 500, errorPage(500, `Something went wrong: ${message}`, "Reload the page. If it keeps happening, check the terminal running `changehop dashboard`."));
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      reject(
        e.code === "EADDRINUSE"
          ? new BridgeError(`Port ${opts.port} is already in use.`, "Run `changehop dashboard` without --port to pick a free one, or choose another port.")
          : e,
      );
    });
    server.listen(opts.port ?? 0, "127.0.0.1", () => {
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : 0;
      const origin = `http://127.0.0.1:${port}`;
      resolve({
        url: `${origin}${base}/?key=${key}`,
        origin,
        base,
        port,
        server,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
