/**
 * What the Mac app shows, as plain data (SPEC.md, Phase 13). Everything comes
 * from the functions the command line and the dashboard use, with their
 * wording, so the three never disagree.
 *
 * Calls marked `locked: true` work before a person has unlocked the app. They
 * return only what the command line tells an agent's shell: counts, settings
 * and runs, never what a waiting change says.
 */
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { ADAPTERS, inAdapterOrder } from "../adapters/index.js";
import { dryRun } from "../adapters/write.js";
import { listAgents } from "../core/agents.js";
import { pairingOf } from "../core/appkey.js";
import { approvalKey, untrustedApprovals } from "../core/approval.js";
import { getMode, listDecisions as autoDecisions, RULES, undoable } from "../core/auto.js";
import { AUTO_LIMITS, automaticPlan } from "../core/autoplan.js";
import { listPending, parseId, type Change, type Endpoint } from "../core/changes.js";
import { handoffBrief } from "../core/context.js";
import type { Db } from "../core/db.js";
import { listDecisions, type DecisionRecord } from "../core/decisions.js";
import { doctor } from "../core/doctor.js";
import { BridgeError } from "../core/errors.js";
import { currentBranch, currentCommit, tryGit } from "../core/git.js";
import { routeTo } from "../core/handover.js";
import { dataFolders, openRuns, removeSetup } from "../core/install.js";
import { itemLine } from "../core/itemtext.js";
import { listMemories, memorySearchAvailable, refreshOutdated, searchMemories, soloEnabled, type Memory } from "../core/memory.js";
import { listPast, type PastLine } from "../core/past.js";
import { projectStory, searchStory, type StoryLine } from "../core/projectstory.js";
import { needsYou } from "../core/needs.js";
import { lastNotification, notifyEnabled } from "../core/notify.js";
import { inShort, listReceipts, receiptNow, receiptsOn, type Receipt } from "../core/receipt.js";
import { codeTree, commandLabel, coverageOf, detectCommands, latestRunOn, listCommands, resultText, type CommandResult } from "../core/projectcmds.js";
import { hashOf, reviewHash } from "../core/review.js";
import { listRuns, loadRun, runAbout, type RunRecord } from "../core/runs.js";
import { isSecretFile, readEnvValues, redactSecrets } from "../core/secrets.js";
import { fieldRows } from "../core/shapes.js";
import { agentStatus, runProblem, runsWithProblems } from "../core/status.js";
import { timeline } from "../core/timeline.js";
import { findUnpublishedAll } from "../core/unpublished.js";
import { notPickedUp } from "../core/updates.js";
import { sizeText } from "../core/words.js";
import { captureEnabled } from "../core/work.js";
import { netLine } from "../cli/format.js";
import * as model from "../dashboard/model.js";
import { askedView } from "./asked.js";

type Env = Readonly<Record<string, string | undefined>>;
export type Params = Readonly<Record<string, unknown>>;

export interface Scope {
  db: Db;
  root: string;
  /** Every folder of this project changehop is set up in (its worktrees too). */
  worktrees: string[];
  env: Env;
  unlocked: boolean;
}

export interface Read {
  /** May be called before the app is unlocked. */
  locked: boolean;
  run: (s: Scope, p: Params) => unknown;
}

export function text(p: Params, key: string, what: string): string {
  const v = p[key];
  if (typeof v !== "string" || !v.trim()) throw new BridgeError(`The app did not say ${what}.`, "Fill it in and try again.");
  return v.trim();
}

export function optionalText(p: Params, key: string): string | null {
  const v = p[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function changeId(p: Params): number {
  return parseId(p.id as string, "the app", "Go back to Changes and open one from the list.");
}

const DIFF_MAX = 60_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function agentRow(names: model.Names, id: string) {
  return { id, name: names(id) };
}

/** One line of a list of changes. */
function card(d: model.Declaration, names: model.Names) {
  const c = d.change;
  const status = model.statusLabel(c);
  const route = c.endpoints[0];
  return {
    id: c.id,
    from: agentRow(names, c.fromAgent),
    summary: c.summary,
    breaking: d.breaking,
    status: c.status,
    statusText: status.text,
    link: status.link,
    createdAt: c.createdAt,
    decidedAt: c.decidedAt,
    about: route ? `${route.method} ${route.path}` : c.items[0] ? itemLine(c.items[0]) : null,
    waits: d.waits,
    contradicts: [...new Set(d.against.map((x) => x.other.id))],
  };
}

function endpointRow(e: Endpoint, base: Pick<Endpoint, "requestShape" | "responseShape"> | null) {
  return {
    method: e.method,
    path: e.path,
    breaking: e.breaking,
    request: { text: e.requestShape, fields: fieldRows(base?.requestShape ?? null, e.requestShape) },
    response: { text: e.responseShape, fields: fieldRows(base?.responseShape ?? null, e.responseShape) },
  };
}

function runRow(run: RunRecord, names: model.Names) {
  return {
    id: run.id,
    change: runAbout(run),
    agent: agentRow(names, run.agentId),
    mode: run.mode,
    status: run.status,
    problem: run.status === "running" ? null : runProblem(run),
    branch: run.branch,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    cleaned: run.cleanedAt !== null,
  };
}

function commandRow(r: CommandResult) {
  return { label: commandLabel(r), command: r.command, ok: r.ok, exitCode: r.exitCode, timedOut: r.timedOut, error: r.error, ms: r.ms, tail: r.tail };
}

/** A receipt (core/receipt.ts) for the Asked screen; for one that is not done, what is known so far. */
function receiptRow(db: Db, r: Receipt, names: ReturnType<typeof model.names>) {
  const d = receiptNow(db, r);
  const why = new Map(d.commands.filter((c) => !c.ok).map((c) => [resultText(c), c.why?.length ? c.why : c.tail.split("\n").filter((l) => l.trim()).slice(-6)]));
  return {
    seq: r.seq,
    agent: agentRow(names, r.agentId),
    createdAt: r.createdAt,
    running: r.status === "waiting" || r.status === "running",
    requests: d.asked.map((q) => q.id),
    message: d.message,
    short: inShort(d),
    look: d.look.map((text) => ({ text, lines: why.get(text) ?? [] })),
    proven: d.proven,
    notProven: d.notProven,
  };
}

/** Counts only: safe before a person has unlocked the app. */
export function counts(db: Db) {
  const runs = listRuns(db, 1000);
  return {
    mode: getMode(db),
    waiting: listPending(db).length,
    running: runs.filter((r) => r.status === "running").length,
    /** Runs that failed, or did not finish, and nobody has dealt with. */
    failed: runsWithProblems(runs).length,
  };
}

function summary(s: Scope) {
  const { db, root } = s;
  const base = { ...counts(db), locked: !s.unlocked };
  if (!s.unlocked) return base;
  const names = model.names(db);
  const waiting = model.waiting(db, root);
  return {
    ...base,
    needs: needsYou(db, root),
    changes: waiting.map((d) => ({ ...card(d, names), goesTo: d.targets.length ? d.targets.filter((t) => t.sent).map((t) => agentRow(names, t.agentId)) : d.receivers.map((a) => agentRow(names, a.id)) })),
    agents: agentStatus(db, s.env),
    runs: listRuns(db, 100).filter((r) => r.status === "running").map((r) => runRow(r, names)),
    latest: timeline(db, { limit: 5 }).events.map((e) => ({ at: e.at, kind: e.kind, text: e.text, changes: e.changes })),
    capture: captureEnabled(db),
  };
}

function canUndo(db: Db, seq: number): boolean {
  try {
    return Boolean(undoable(db, seq));
  } catch {
    // Not an automatic approval, or undone already.
    return false;
  }
}

function change(s: Scope, p: Params) {
  const { db, root } = s;
  const seq = changeId(p);
  const d = model.findDeclaration(db, seq, root);
  if (!d) throw new BridgeError(`There is no change c${seq}.`, "Go back to Changes and open one from the list.");
  const c = d.change;
  const names = model.names(db);
  const pending = c.status === "pending";
  const untrusted = untrustedApprovals(db).find((u) => u.seq === seq);
  const checked = model.scanned(db, root, root);
  const breaks = pending ? (model.breaksFor(db, [d], root, root).get(seq) ?? []) : [];
  const tree = c.gitSnapshot ? tryGit(root, ["rev-parse", "--verify", "--quiet", `${c.gitSnapshot}^{tree}`]) : null;
  const run = latestRunOn(db, tree?.trim() || null);
  const coverage = coverageOf(db, d.files);
  return {
    ...card(d, names),
    /** Sent back with a decision: it is about exactly this. */
    seen: reviewHash(db, root, seq),
    reason: c.reason,
    branch: c.gitBranch,
    commit: c.gitCommit,
    uncommitted: c.gitDirty,
    endpoints: d.net
      ? d.net.map((e) => ({ ...endpointRow(e, e.base), note: netLine(e, true), comparedWith: e.base?.id ?? null }))
      : c.endpoints.map((e) => ({ ...endpointRow(e, null), note: null, comparedWith: null })),
    items: c.items.map((i) => ({ text: itemLine(i), breaking: i.breaking })),
    decisions: c.decisions,
    files: d.files,
    drafts: d.drafts.map((x) => ({ id: x.id, summary: x.summary })),
    replaces: d.replaces.map((x) => ({ id: x.id, summary: x.summary })),
    contradictions: d.against.map((x) => ({ id: x.other.id, from: agentRow(names, x.other.fromAgent), status: x.other.status, what: x.what, mine: x.mine, theirs: x.theirs, plain: x.plain.replaceAll("{mine}", c.id).replaceAll("{theirs}", x.other.id) })),
    targets: (d.targets.length ? d.targets : d.receivers.map((a) => ({ agentId: a.id, sent: true, why: "every other agent gets it" }))).map((t) => ({ ...agentRow(names, t.agentId), sent: t.sent, why: t.why, how: t.sent ? routeTo(db, t.agentId, s.env, { id: c.id }).text : null })),
    applied: d.acks.map((a) => ({ ...agentRow(names, a.agentId), at: a.ackedAt, note: a.autoReason })),
    /** Lines of code that approving it would break; null when changehop could not check, with the reason. */
    breaks: pending && checked.error === null ? breaks.map((f) => ({ file: f.file, line: f.line, message: f.message, endpoint: f.endpoint })) : null,
    breaksNote: pending ? (checked.error !== null ? checked.error : c.endpoints.length ? null : "It changes no API route, so there are no calls to compare.") : null,
    gitNotes: d.warnings.map((w) => ({ change: w.changeId, kind: w.kind, text: w.message })),
    tests: run ? { ok: run.ok, at: run.finishedAt, commands: run.results.map(commandRow) } : null,
    testsNote: run ? null : listCommands(db).length ? "Your commands have not run on exactly the code this was published from." : "No test command is set, so nothing was run.",
    unreadFolders: coverage?.uncoveredFolders ?? [],
    rejectReason: c.rejectReason,
    approvalProblem: untrusted ? `It is marked approved, but ${untrusted.reason}, so no agent gets it.` : null,
    canUndo: canUndo(db, seq),
  };
}

/** "Show code": what git says changed in the change's files, without secrets. */
function code(s: Scope, p: Params) {
  const { db, root } = s;
  const seq = changeId(p);
  const d = model.findDeclaration(db, seq, root);
  if (!d) throw new BridgeError(`There is no change c${seq}.`, "Go back to Changes and open one from the list.");
  const first: Change = d.drafts[0] ?? d.change;
  const to = d.change.gitSnapshot ?? d.change.gitCommit;
  if (!first.gitCommit || !to) return { from: null, files: [], note: "This was published before the project had a commit, so git has nothing to compare." };
  const parent = first.gitDirty ? first.gitCommit : (tryGit(root, ["rev-parse", "--verify", "--quiet", `${first.gitCommit}^`])?.trim() ?? EMPTY_TREE);
  if (tryGit(root, ["cat-file", "-e", `${to}^{commit}`]) === null) return { from: null, files: [], note: "git no longer has the code this was published from (it removes old snapshots)." };
  const env = readEnvValues([root]);
  let left = DIFF_MAX * 3;
  const files = d.files.map((path) => {
    if (isSecretFile(path)) return { path, diff: null, note: "changehop does not show files that hold secrets." };
    const raw = tryGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", parent, to, "--", path]);
    if (raw === null) return { path, diff: null, note: "git could not compare this file." };
    if (!raw.trim()) return { path, diff: null, note: tryGit(root, ["cat-file", "-e", `${to}:${path}`]) === null ? "This file was not in git when the change was published, so git has nothing to compare it with." : "git shows no difference in this file." };
    const max = Math.max(Math.min(DIFF_MAX, left), 0);
    left -= Math.min(raw.length, max);
    const clean = redactSecrets(raw, env);
    const notes = [clean.text.length > max ? "Only the first part is shown." : "", clean.removed.length ? "Something that looked like a secret was removed." : ""].filter(Boolean);
    return { path, diff: clean.text.slice(0, max), note: notes.join(" ") || null };
  });
  return { from: parent === EMPTY_TREE ? "the start of the project" : `commit ${parent.slice(0, 7)}`, files, note: null };
}

function run(s: Scope, p: Params) {
  const { db, root } = s;
  const raw = text(p, "id", "which run to show");
  const r = loadRun(db, Number(raw.match(/^r?(\d+)$/)?.[1] ?? NaN));
  if (!r) throw new BridgeError(`There is no run ${raw}.`, "Open a run from Home or Mode.");
  const names = model.names(db);
  const verify = r.verifyRunId === null ? undefined : (db.prepare("SELECT results FROM verify_runs WHERE id = ?").get(r.verifyRunId) as { results: string } | undefined);
  const end = r.commitHash ?? (tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}`])?.trim() || null);
  const files = end ? tryGit(root, ["diff", "--name-only", r.baseCommit, end]) : null;
  const merged = end ? tryGit(root, ["merge-base", "--is-ancestor", end, "HEAD"]) !== null && end !== r.baseCommit : null;
  return {
    ...runRow(r, names),
    says: r.summary,
    costUsd: r.costUsd,
    base: r.baseCommit,
    commit: r.commitHash,
    commitNote: r.commitNote,
    files: files === null ? null : files.split("\n").filter(Boolean),
    filesNote: files === null ? "git cannot show this run's files: its branch is gone, or nothing was committed." : null,
    checks: verify ? (JSON.parse(verify.results) as CommandResult[]).map(commandRow) : null,
    checksNote: r.verifyExit === null ? "Your commands did not run." : r.verifyExit === 0 ? "Your commands passed." : r.verifyExit === 1 ? "Your commands failed." : "Your commands could not verify everything.",
    merged,
    mergedNote: merged === null ? null : merged ? `Its work is in ${currentBranch(root)}.` : "Nothing was merged. Its work is on its own branch.",
  };
}

export function decisionRow(d: DecisionRecord) {
  return { id: d.id, ref: `d${d.seq}`, byYou: d.by === "person", change: d.by === "person" ? null : d.by, text: d.decision, why: d.why, files: d.files, createdAt: d.createdAt, seen: decisionHash(d) };
}

export const decisionHash = (d: DecisionRecord) => hashOf([d.seq, d.by, d.decision, d.why, d.files]);
export const memoryHash = (m: Memory) => hashOf([m.seq, m.kind, m.text, m.why, m.files.map((f) => f.path), m.agentId]);

export const pastHash = (l: PastLine) => hashOf([l.seq, l.kind, l.text, l.why, l.source, l.unsure]);

/** A line of the project's story. `seen` is null for a change, which stays as it was approved, and for what changehop saw of a session. */
function storyRow(s: Scope, names: model.Names) {
  const decisions = new Map(listDecisions(s.db).map((d) => [`d${d.seq}`, d]));
  const notes = new Map(listMemories(s.db).map((m) => [m.id, m]));
  const past = new Map(listPast(s.db, "approved").map((l) => [l.id, l]));
  return (l: StoryLine) => {
    const d = decisions.get(l.id);
    const m = notes.get(l.id);
    const p = past.get(l.id);
    return {
      id: l.id,
      part: l.part,
      kind: m && !l.note?.finished ? m.kind : l.note?.finished ? "finished" : l.part,
      text: l.text,
      why: l.why,
      source: l.source,
      unsure: l.unsure,
      mark: l.mark,
      files: l.files,
      pinned: l.pinned,
      byYou: l.from === "person",
      agent: l.agent ? agentRow(names, l.agent) : null,
      change: d && d.by !== "person" ? d.by : l.id.startsWith("c") ? l.id : null,
      seen: d ? decisionHash(d) : m ? memoryHash(m) : p ? pastHash(p) : null,
    };
  };
}

function memory(s: Scope, p: Params) {
  const { db } = s;
  const names = model.names(db);
  const query = (optionalText(p, "query") ?? "").slice(0, 200);
  refreshOutdated(db);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const notes = query ? searchMemories(db, query) : listMemories(db, p.all === true ? {} : { open: true });
  const decisions = listDecisions(db).filter((d) => {
    const all = `${d.decision} ${d.why ?? ""} ${d.files.join(" ")}`.toLowerCase();
    return words.every((w) => all.includes(w));
  });
  const story = projectStory({ db, worktree: s.root });
  return {
    query,
    /** Everything in one list, part by part (Phase 18). `decisions` and `notes` are for an app from before it. */
    story: (query ? searchStory(story, query) : story).map(storyRow(s, names)),
    /** Lines about the past that wait: `changehop learn approve`. */
    waiting: listPast(db, "waiting").length,
    fullText: memorySearchAvailable(db),
    solo: soloEnabled(db),
    decisions: decisions.map(decisionRow),
    notes: notes.slice(0, 300).map((m) => ({ id: m.id, kind: m.kind, agent: agentRow(names, m.agentId), text: m.text, why: m.why, files: m.files.map((f) => f.path), createdAt: m.createdAt, closed: m.closedAt !== null, corrected: m.edited, outdated: m.outdated, seen: memoryHash(m) })),
    more: Math.max(notes.length - 300, 0),
  };
}

function modeView(s: Scope) {
  const { db } = s;
  return {
    mode: getMode(db),
    rules: RULES.map((r) => r.text),
    limits: AUTO_LIMITS,
    decisions: autoDecisions(db, 50).map((d) => ({ at: d.at, action: d.action, change: d.changeSeq === null ? null : `c${d.changeSeq}`, run: d.runSeq === null ? null : `r${d.runSeq}`, reason: s.unlocked ? d.reason : null, canUndo: d.action === "approved" && d.changeSeq !== null && canUndo(db, d.changeSeq) })),
    commands: listCommands(db).map((c) => ({ label: commandLabel(c), kind: c.kind, folder: c.folder, command: c.command })),
    passphrase: approvalKey(db) !== null,
  };
}

/** What turning automatic mode on would do; throws with the reason when it cannot be turned on. */
export function modePlan(s: Scope) {
  const plan = automaticPlan(s.db, s.env);
  const agents = plan.agents.map((a) => ({ id: a.id, name: a.name, canStart: a.ready.ok, note: a.note, why: a.ready.ok ? null : a.ready.why }));
  const tests = plan.tests.map((c) => ({ label: commandLabel(c), command: c.command }));
  const view = { agents, tests, rules: RULES.map((r) => r.text), limits: AUTO_LIMITS };
  return { view, plan, seen: hashOf(view) };
}

/** What taking changehop out of this project would remove. */
export function removalPlan(s: Scope) {
  const files = s.worktrees.filter((w) => existsSync(w)).flatMap((w) => dryRun(() => removeSetup(w)).result.files.map((f) => ({ path: f.path, action: f.action })));
  const view = { files, runs: openRuns(s.root).map((r) => ({ id: r.id, branch: r.branch, worktree: r.worktree })), data: dataFolders(s.root) };
  return { view, seen: hashOf(view) };
}

export const READS: Readonly<Record<string, Read>> = {
  summary: { locked: true, run: summary },
  changes: {
    locked: false,
    run: (s, p) => {
      const names = model.names(s.db);
      const filter = (["all", "waiting", "cleared", "refused", "other"] as const).find((f) => f === p.show) ?? "all";
      return {
        waiting: model.waiting(s.db, s.root).map((d) => card(d, names)),
        history: model.history(s.db, filter).map((h) => ({ id: h.change.id, from: agentRow(names, h.change.fromAgent), summary: h.change.summary, breaking: h.breaking, status: h.change.status, statusText: h.status.text, link: h.status.link, createdAt: h.change.createdAt, decidedAt: h.change.decidedAt })),
        notApplied: notPickedUp(s.db).map((w) => ({ ...agentRow(names, w.agentId), changes: w.items.map((i) => ({ id: i.id, breaking: i.breaking, approvedAt: i.approvedAt })) })),
        unpublished: findUnpublishedAll(s.db, s.root).filter((w) => w.error || w.items.length).map((w) => ({ branch: w.branch, error: w.error, items: w.items.map((i) => i.endpoint) })),
      };
    },
  },
  change: { locked: false, run: change },
  code: { locked: false, run: code },
  mode: { locked: true, run: modeView },
  "mode.plan": { locked: false, run: (s) => { const { view, seen } = modePlan(s); return { ...view, seen }; } },
  runs: { locked: true, run: (s) => { const names = model.names(s.db); return { runs: listRuns(s.db, 100).map((r) => runRow(r, names)) }; } },
  run: { locked: false, run },
  requests: {
    locked: false,
    run: (s) => ({
      capture: captureEnabled(s.db),
      receipts: listReceipts(s.db, undefined, 50).map((r) => receiptRow(s.db, r, model.names(s.db))),
      ...askedView(s.db, s.worktrees.filter((w) => existsSync(w))),
    }),
  },
  memory: { locked: false, run: memory },
  doctor: { locked: true, run: (s) => doctor({ cwd: s.root, env: s.env }) },
  commands: { locked: true, run: (s) => ({ commands: listCommands(s.db).map((c) => ({ label: commandLabel(c), kind: c.kind, folder: c.folder, command: c.command, afterAgent: c.afterAgent })), suggestions: detectCommands(s.root), lastRun: latestRunOn(s.db, codeTree(s.root)) }) },
  "project.removal": { locked: false, run: (s) => { const { view, seen } = removalPlan(s); return { ...view, seen }; } },
  settings: {
    locked: true,
    run: (s) => ({
      pairing: pairingOf(s.db, s.env),
      passphrase: approvalKey(s.db) !== null,
      capture: captureEnabled(s.db),
      notifications: { waiting: notifyEnabled(s.db, "waiting"), runs: notifyEnabled(s.db, "runs"), late: notifyEnabled(s.db, "late"), receipts: notifyEnabled(s.db, "receipts") },
      receipts: receiptsOn(s.db),
      lastNotification: lastNotification(s.db),
      solo: soloEnabled(s.db),
    }),
  },
};

/** A handoff's brief, exactly as it would be saved. */
export function brief(s: Scope, p: Params) {
  const names = model.names(s.db);
  const to = text(p, "to", "which agent takes over");
  const from = optionalText(p, "from") ?? undefined;
  const task = optionalText(p, "task") ?? undefined;
  const body = handoffBrief({ db: s.db, root: s.root, worktree: s.root, to, from, task });
  const reveals = listPending(s.db).filter((c) => c.fromAgent !== to && body.includes(`${c.id} ${c.summary.slice(0, 40)}`));
  return {
    to: agentRow(names, to),
    from: from ? agentRow(names, from) : null,
    task: task ?? null,
    text: body,
    size: sizeText(body.length),
    /** Waiting changes the brief names: the other agent would learn of them. */
    reveals: reveals.map((c) => ({ id: c.id, summary: c.summary })),
    includesRequests: from !== undefined,
    say: 'Call the changehop get_context tool and continue from the handoff.',
    seen: hashOf([to, from ?? null, task ?? null, body]),
  };
}

export interface ProjectRow {
  path: string;
  name: string;
  worktrees: string[];
  found: boolean;
  /** Why it cannot be opened, and what to do. */
  problem: { problem: string; next: string } | null;
}

/** A project's line in the list, once its database is open. */
export function projectView(s: Scope) {
  const { db, root } = s;
  return {
    ...counts(db),
    branch: currentBranch(root),
    commit: currentCommit(root),
    agents: inAdapterOrder(listAgents(db).map((a) => a.id)).map((id) => agentRow(model.names(db), id)),
    pairing: pairingOf(db, s.env),
    passphrase: approvalKey(db) !== null,
  };
}

/** The agents the person can choose for a new project. */
export function agentChoices() {
  return ADAPTERS.map((a) => ({ id: a.id, name: a.displayName, untested: Boolean(a.untested), chosen: !a.optIn }));
}

export const projectName = (root: string) => basename(root);
