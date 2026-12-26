/**
 * The receipt (Phase 20): when an agent says it is done, what the person
 * asked, what the agent says, and what is proven. The stop hook writes a row
 * and starts `changehop receipt-run` as a process of its own, which runs the
 * commands the person allowed. No agent's word counts as a fact here, and
 * nothing says that the work is what the person wanted.
 */
import { basename } from "node:path";
import { listAgents } from "./agents.js";
import { startInBackground, withoutOwn } from "./background.js";
import { now, transaction, type Db } from "./db.js";
import { changedBetween, worktreeTree } from "./git.js";
import { isTestFile, languageOf } from "./languages.js";
import { isContinuation, type SessionRow } from "./memory.js";
import { notifyEnabled, sendNotification } from "./notify.js";
import { alertPhone } from "./phone.js";
import { decideFix, fixing } from "./fix.js";
import { stepIsReady } from "./steps.js";
import { reportedIn, turnIsOpen } from "./observed.js";
import { codeTree, commandLabel, covers, latestRunOn, listCommands, resultText, runVerify, type CommandResult } from "./projectcmds.js";
import { outside } from "./scope.js";
import { andList } from "./words.js";
import { formatRequestId } from "./work.js";
import { askedText } from "./told.js";

type Env = Readonly<Record<string, string | undefined>>;

/** Set for the commands a receipt runs: an agent they start gets no receipt of its own. */
const INSIDE = "CHANGEHOP_RECEIPT";
/** Older ones go when a new one is made. */
const KEPT = 200;
const DOCUMENT = /\.(md|mdx|txt|rst|adoc)$/i;
const NAMED = 5;

export interface ReceiptData {
  /** What the person asked since the agent last finished; empty when changehop has no record of it. */
  asked: Array<{ id: string; text: string }>;
  says: Array<{ did: string; files: string[]; request: string | null }>;
  /** The agent's last message, when it reported nothing. */
  message: string | null;
  /** Files git shows changed, that are this agent's as far as changehop can tell. */
  changed: string[];
  commands: CommandResult[];
  /** Files the agent named that git shows unchanged. */
  notShown: string[];
  /** Files nothing in the request points to. seen: a hook saw the agent edit it. */
  outside: Array<{ file: string; seen: boolean }>;
  /** Sentences for the person, in this order everywhere. The last `lookAtFiles` of them are about `outside`. */
  look: string[];
  lookAtFiles: number;
  proven: string[];
  notProven: string[];
}

export interface Receipt {
  seq: number;
  agentId: string;
  agentName: string;
  session: string;
  worktree: string;
  createdAt: string;
  finishedAt: string | null;
  /** stopped: its process died before the commands finished. */
  status: "waiting" | "running" | "done" | "stopped";
  /** Null until it is done; `receiptNow` says what is known so far. */
  data: ReceiptData | null;
}

interface Row {
  seq: number;
  agent_id: string;
  session: string;
  worktree: string;
  since: string;
  created_at: string;
  from_tree: string;
  to_tree: string;
  background: number;
  status: "waiting" | "running" | "done";
  pid: number | null;
  started_at: string | null;
  finished_at: string | null;
  data: string | null;
}

/** Why the commands say nothing, or that they ran. */
type Ran = "ran" | "running" | "stopped" | "went-on" | "nothing-changed";

// ---------------------------------------------------------------- on and off

export function receiptsOn(db: Db): boolean {
  return (db.prepare("SELECT value FROM settings WHERE key = 'receipt'").get() as { value: string } | undefined)?.value !== "off";
}

export function setReceipts(db: Db, on: boolean): void {
  if (on) db.prepare("DELETE FROM settings WHERE key = 'receipt'").run();
  else db.prepare("INSERT INTO settings (key, value) VALUES ('receipt', 'off') ON CONFLICT (key) DO UPDATE SET value = 'off'").run();
}

// ---------------------------------------------------------------- the hook's part

export interface Finished {
  agentId: string;
  worktree: string;
  session: string | null;
  /** The agent's own tasks still run in the background. */
  background: boolean;
  env: Env;
}

/**
 * An agent finished a turn by itself and changehop has nothing more to ask
 * it. Writes the receipt's row, or returns null when there is nothing to say.
 * recordTurn ran before, so the session's last tree is the code as it is now.
 */
export function openReceipt(db: Db, { agentId, worktree, session, background, env }: Finished): number | null {
  if (env[INSIDE]) return null;
  const key = session ?? "";
  const s = db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, key, worktree) as SessionRow | undefined;
  if (!s?.last_tree) return null;
  const since = s.done_at ?? "";
  // From the first thing the person asked: what they edited themselves before it is not the agent's.
  const first = db.prepare("SELECT git_tree FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ? AND created_at > ? ORDER BY seq LIMIT 1").get(agentId, worktree, key, since) as { git_tree: string | null } | undefined;
  const from = first?.git_tree ?? s.done_tree ?? s.start_tree;
  db.prepare("UPDATE sessions SET done_at = ?, done_tree = ? WHERE agent_id = ? AND session = ? AND worktree = ?").run(s.last_at, s.last_tree, agentId, key, worktree);
  if (!receiptsOn(db) || !from) return null;
  if (db.prepare("SELECT 1 FROM agent_runs WHERE worktree = ? AND status = 'running'").get(worktree)) return null;
  const changed = changedBetween(worktree, from, s.last_tree);
  if (!changed?.length && !reportedIn(db, s, since).some((r) => r.files.length) && !fixing(db, { agentId, worktree, session: key })) return null;
  return transaction(db, () => {
    const r = db
      .prepare("INSERT INTO receipts (agent_id, session, worktree, since, created_at, from_tree, to_tree, background, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting')")
      .run(agentId, key, worktree, since, now(), from, s.last_tree, background ? 1 : 0);
    const seq = Number(r.lastInsertRowid);
    db.prepare("DELETE FROM receipts WHERE seq <= ? AND status = 'done'").run(seq - KEPT);
    return seq;
  });
}

/** Start `changehop receipt-run <seq>`; the agent does not wait for it. */
export function startReceipt(root: string, worktree: string, seq: number, env: Env): void {
  startInBackground({ args: ["receipt-run", String(seq)], cwd: worktree, root, env, extra: { [INSIDE]: "1" }, log: "receipt.log" });
}

// ---------------------------------------------------------------- what it says

const sessionOf = (db: Db, r: Row) => db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(r.agent_id, r.session, r.worktree) as SessionRow | undefined;

const named = (files: string[]) => (files.length > NAMED ? `${files.slice(0, NAMED).join(", ")} and ${files.length - NAMED} more` : andList(files));

/** Files that say what a command does: when one changed, the command may not check what it did before. */
const SAYS_WHAT_RUNS = /^(package\.json|Makefile|pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini|conftest\.py|tsconfig[\w.]*\.json|(jest|vitest|vite|playwright|karma|babel)\.config\.\w+|\.mocharc\.\w+|build\.gradle(\.kts)?|pom\.xml|Rakefile|justfile)$/;

interface Asked {
  id: string;
  text: string;
}

/** What was asked in this turn, and the words to judge the files by: more of the conversation when this turn's say too little. */
function requestsOf(db: Db, r: Row): { asked: Asked[]; words: string[] } {
  const all = (
    db.prepare("SELECT seq, text, created_at AS at FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ? AND created_at <= ? ORDER BY seq").all(r.agent_id, r.worktree, r.session, r.created_at) as Array<{ seq: number; text: string; at: string }>
  )
    .map((q) => ({ ...q, text: askedText(db, { agentId: r.agent_id, worktree: r.worktree, text: q.text, at: q.at }) }))
    .filter((q) => !isContinuation(q.text));
  const turn = all.filter((q) => q.at > r.since);
  const shown = turn.length ? turn : all.slice(-1);
  const short = shown.reduce((n, q) => n + q.text.length, 0) < 25;
  return { asked: shown.map((q) => ({ id: formatRequestId(q.seq), text: q.text })), words: (short ? all.slice(-NAMED) : shown).map((q) => q.text) };
}

interface Split {
  mine: string[];
  /** Files another agent's hooks saw it edit in the same folder at the same time. */
  theirs: Array<{ name: string; files: string[] }>;
  /** Changed while others worked there too, and no hook saw by whom. */
  unclear: string[];
  others: string[];
  seen: Set<string>;
}

function split(db: Db, r: Row, changed: string[], reported: string[], nameOf: (id: string) => string): Split {
  const start = (db.prepare("SELECT min(created_at) AS at FROM requests WHERE agent_id = ? AND worktree = ? AND conversation = ? AND created_at > ?").get(r.agent_id, r.worktree, r.session, r.since) as { at: string | null }).at ?? r.since;
  const claims = db
    .prepare(
      `SELECT agent_id, session, path FROM file_claims WHERE worktree = :w AND at >= :from AND at <= :to
       UNION SELECT e.agent_id, coalesce(q.conversation, ''), e.path FROM file_edits e LEFT JOIN requests q ON q.seq = e.request_seq WHERE e.worktree = :w AND e.at >= :from AND e.at <= :to`,
    )
    .all({ w: r.worktree, from: start, to: r.created_at }) as Array<{ agent_id: string; session: string; path: string }>;
  const own = (c: { agent_id: string; session: string }) => c.agent_id === r.agent_id && c.session === r.session;
  const seen = new Set(claims.filter(own).map((c) => c.path));
  const busy = (db.prepare("SELECT * FROM sessions WHERE worktree = ? AND NOT (agent_id = ? AND session = ?)").all(r.worktree, r.agent_id, r.session) as unknown as SessionRow[]).filter(
    (s) => start !== "" && s.started_at <= r.created_at && ((s.last_at > start && s.turns > 0) || (s.turn_began_at !== null && s.turn_began_at > start && s.turn_began_at <= r.created_at && turnIsOpen(db, s))),
  );
  const others = new Set([...busy.map((s) => s.agent_id), ...claims.filter((c) => !own(c)).map((c) => c.agent_id)]);
  if (!others.size) return { mine: changed, theirs: [], unclear: [], others: [], seen };
  const said = new Set([...seen, ...reported]);
  const mine = changed.filter((f) => said.has(f));
  const rest = changed.filter((f) => !said.has(f));
  const theirs = [...others].map((id) => ({ name: nameOf(id), files: rest.filter((f) => claims.some((c) => !own(c) && c.agent_id === id && c.path === f)) })).filter((t) => t.files.length);
  const taken = new Set(theirs.flatMap((t) => t.files));
  return { mine, theirs, unclear: rest.filter((f) => !taken.has(f)), others: [...others].map(nameOf), seen };
}

/** Everything the receipt says. `movedOn`: code files that changed after the agent stopped. */
function write(db: Db, r: Row, ran: Ran, results: CommandResult[], movedOn: string[]): ReceiptData {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const name = nameOf(r.agent_id);
  const s = sessionOf(db, r);
  const { asked, words } = requestsOf(db, r);
  const reports = s ? reportedIn(db, s, r.since).filter((x) => x.at <= r.created_at) : [];
  const says = reports.map(({ did, files, request }) => ({ did, files, request }));
  const all = changedBetween(r.worktree, r.from_tree, r.to_tree);
  const reported = [...new Set(says.flatMap((x) => x.files))];
  const { mine, theirs, unclear, others, seen } = split(db, r, all ?? [], reported, nameOf);
  const newer = db.prepare("SELECT 1 FROM receipts WHERE agent_id = ? AND session = ? AND worktree = ? AND seq > ?").get(r.agent_id, r.session, r.worktree, r.seq);
  const look: string[] = [];
  const proven: string[] = [];
  const notProven: string[] = [];

  // What the commands say
  const commands = listCommands(db);
  const passed = results.filter((c) => c.ok);
  for (const c of results) {
    if (c.ok) proven.push(resultText(c));
    else if (c.couldNotRun) notProven.push(`${commandLabel(c)} could not run${c.error ? ` (${c.error})` : c.exitCode === 127 ? " (a program it needs was not found)" : ""}: that says nothing about the code.`);
    else look.push(resultText(c));
  }
  const waitingForYes = commands.filter((c) => !c.afterAgent);
  if (!commands.length) notProven.push("Nothing was run: you have set no commands. `changehop commands detect` suggests some.");
  else if (waitingForYes.length) notProven.push(`${andList(waitingForYes.map(commandLabel))} did not run: you allowed ${waitingForYes.length === 1 ? "it" : "them"} for \`changehop verify\` only. \`changehop receipt on\` lets changehop run ${waitingForYes.length === 1 ? "it" : "them"} here too.`);
  if (commands.length > waitingForYes.length) {
    if (ran === "running") notProven.push("Your commands are still running.");
    if (ran === "stopped") notProven.push("Your commands did not finish: changehop was stopped before. `changehop verify` runs them.");
    if (ran === "went-on") notProven.push(`Your commands did not run on this: ${name} went on before their turn came. The next receipt has them.`);
  }

  // What git says about what the agent says
  const notShown = all === null ? [] : reported.filter((f) => !all.includes(f));
  if (notShown.length) look.push(`${name} says it changed ${named(notShown)}, but git shows no change.`);
  if (all === null) notProven.push("Which files changed: git could not compare the code.");
  else if (mine.length) proven.push(`git shows ${mine.length === 1 ? "1 changed file" : `${mine.length} changed files`}: ${named(mine)}.`);
  for (const x of says) if (x.request === null && asked.length) look.push(`${name} says that nobody asked for this: ${x.did.replace(/\.$/, "")}.`);

  // Files outside the request
  let extra: ReceiptData["outside"] = [];
  if (mine.length) {
    if (!asked.length) notProven.push("Whether a file is outside what you asked: changehop has no record of what you asked here. `changehop capture on` keeps it.");
    else {
      const scope = outside({ worktree: r.worktree, from: r.from_tree, to: r.to_tree, files: mine, requests: words });
      extra = scope.asks.map((file) => ({ file, seen: seen.has(file) }));
      if (!scope.known) notProven.push("Whether a file is outside what you asked: changehop cannot tell from the words of your request.");
    }
  }
  const before = look.length;
  for (const [list, how] of [[extra.filter((x) => x.seen || !seen.size), ""], [extra.filter((x) => !x.seen && seen.size > 0), ` (changehop did not see ${name} edit ${extra.filter((x) => !x.seen).length === 1 ? "it" : "them"}: a command may have, or you)`]] as const) {
    if (list.length) look.push(`${named(list.map((x) => x.file))} changed${how}, and nothing you asked points to ${list.length === 1 ? "it" : "them"}. Did you want this?`);
  }

  // What the commands do not cover
  const code = mine.filter((f) => languageOf(f) !== null);
  const could = results.filter((c) => !c.couldNotRun);
  const uncovered = could.length ? code.filter((f) => !could.some((c) => covers(c.folder, f))) : [];
  if (uncovered.length) notProven.push(`${named(uncovered)}: none of your commands covers ${uncovered.length === 1 ? "it" : "them"}.`);
  if (passed.length) {
    const tests = mine.filter(isTestFile);
    if (tests.length) notProven.push(`${named(tests)} changed in the same turn, so a pass says less: look at ${tests.length === 1 ? "it" : "them"} if you rely on it.`);
    const says = mine.filter((f) => SAYS_WHAT_RUNS.test(basename(f)));
    if (says.length) notProven.push(`${named(says)} changed in the same turn, and may say what your commands check.`);
    if (passed.some((c) => c.kind === "test")) notProven.push("Whether your tests test the new work.");
  }
  if (movedOn.length && results.length) notProven.push(`${named(movedOn)} changed while your commands ran${newer ? "" : " or after the agent stopped"}, so the result is not about exactly this code.`);
  if (r.background) notProven.push(`What ${name} still had running in the background when it stopped.`);
  for (const t of theirs) notProven.push(`${named(t.files)} changed too: ${t.name} edited ${t.files.length === 1 ? "it" : "them"} in the same folder at the same time.`);
  if (unclear.length) notProven.push(`Who changed ${named(unclear)}: ${andList(others)} worked in the same folder at the same time.`);
  notProven.push("That this is what you wanted. Only you can say.");

  return { asked, says, message: says.length ? null : (s && !newer ? s.last_message : null), changed: mine, commands: results, notShown, outside: extra, look, lookAtFiles: look.length - before, proven, notProven };
}

// ---------------------------------------------------------------- running

const alive = (pid: number | null) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Does its process still run? The system may have given a dead one's number to another program, so not for ever. */
function isRunning(db: Db, r: Row): boolean {
  const longest = listCommands(db).reduce((n, c) => n + c.timeoutSec * 1000, 600_000);
  return r.status === "running" && alive(r.pid) && Date.now() - Date.parse(r.started_at ?? r.created_at) < longest;
}

function finish(db: Db, r: Row, data: ReceiptData): void {
  db.prepare("UPDATE receipts SET status = 'done', pid = NULL, finished_at = ?, data = ? WHERE seq = ?").run(now(), JSON.stringify(data), r.seq);
}

/** The next one to do in this worktree, now ours; null when another process is at it, or nothing waits. */
function take(db: Db, worktree: string): Row | null {
  const dead: Row[] = [];
  const next = transaction(db, () => {
    for (const r of db.prepare("SELECT * FROM receipts WHERE worktree = ? AND status = 'running'").all(worktree) as unknown as Row[]) {
      if (isRunning(db, r)) return null;
      dead.push(r);
    }
    const row = db.prepare("SELECT * FROM receipts WHERE worktree = ? AND status = 'waiting' ORDER BY seq LIMIT 1").get(worktree) as Row | undefined;
    if (row) db.prepare("UPDATE receipts SET status = 'running', pid = ?, started_at = ? WHERE seq = ?").run(process.pid, now(), row.seq);
    return row ?? null;
  });
  for (const r of dead) finish(db, r, write(db, r, "stopped", [], []));
  return next;
}

/** The commands' results for this receipt: from a run on exactly this code since then, or by running them. */
function results(db: Db, r: Row, env: Env): { results: CommandResult[]; movedOn: string[] } {
  const allowed = listCommands(db).filter((c) => c.afterAgent);
  if (!allowed.length) return { results: [], movedOn: [] };
  const last = latestRunOn(db, codeTree(r.worktree));
  const same = last && last.finishedAt > r.created_at && last.results.length === allowed.length && allowed.every((c) => last.results.some((x) => x.kind === c.kind && x.folder === c.folder && x.command === c.command));
  const found = same ? last.results : runVerify(db, r.worktree, { afterAgent: true, env: { ...withoutOwn(env), [INSIDE]: "1" } }).commands;
  const after = worktreeTree(r.worktree);
  const moved = after ? (changedBetween(r.worktree, r.to_tree, after) ?? []) : [];
  return { results: found, movedOn: moved.filter((f) => languageOf(f) !== null) };
}

/** The same session made a newer one: it went on. */
const later = (db: Db, r: Row) => db.prepare("SELECT 1 FROM receipts WHERE agent_id = ? AND session = ? AND worktree = ? AND seq > ?").get(r.agent_id, r.session, r.worktree, r.seq);
const nameIn = (db: Db, id: string) => listAgents(db).find((a) => a.id === id)?.displayName ?? id;

/** `changehop receipt-run`: finish what waits in this worktree, one after the other. */
export function runReceipts(db: Db, worktree: string, env: Env, say: (line: string) => void = () => {}): void {
  for (let r = take(db, worktree); r; r = take(db, worktree)) {
    let data: ReceiptData;
    try {
      if (later(db, r)) data = write(db, r, "went-on", [], []);
      else if (r.from_tree === r.to_tree) data = write(db, r, "nothing-changed", [], []);
      else {
        const { results: found, movedOn } = results(db, r, env);
        data = write(db, r, "ran", found, movedOn);
      }
    } catch (e) {
      say(`${now()} receipt ${r.seq}: ${(e as Error).message}\n`);
      data = write(db, r, "stopped", [], []);
    }
    const s = sessionOf(db, r);
    const wentOn = Boolean(later(db, r)) || (s !== undefined && turnIsOpen(db, s));
    let fix: ReturnType<typeof decideFix> = null;
    try {
      fix = decideFix(db, { receiptSeq: r.seq, agentId: r.agent_id, worktree, session: r.session, agentName: nameIn(db, r.agent_id), fromTree: r.from_tree, toTree: r.to_tree, results: data.commands, wentOn });
    } catch (e) {
      say(`${now()} receipt ${r.seq}, sending the failure back: ${(e as Error).message}\n`);
    }
    if (fix && "stop" in fix) data.look.unshift(fix.stop);
    finish(db, r, data);
    // The agent goes on by itself: one word at the end is enough.
    if (fix && "sent" in fix) continue;
    tell(db, r, data, env, fix && "stop" in fix ? fix.short : null, later(db, r) || (r.from_tree === r.to_tree && !fix) ? null : stepIsReady(db, { worktree, agentId: r.agent_id, receiptSeq: r.seq }));
  }
}

/** "test failed", "1 file nothing you asked points to": the receipt in a few words, without the request. */
export function inShort(data: ReceiptData): string {
  const failed = data.commands.filter((c) => !c.ok && !c.couldNotRun).map((c) => `${commandLabel(c)} failed`);
  const n = data.outside.length;
  return [
    ...failed,
    ...(data.notShown.length ? [`it names ${data.notShown.length === 1 ? "a file" : `${data.notShown.length} files`} that did not change`] : []),
    ...(n ? [`${n === 1 ? "1 file" : `${n} files`} nothing you asked points to`] : []),
    ...(data.look.length && !failed.length && !data.notShown.length && !n ? ["it did something nobody asked for"] : []),
  ].join(", ");
}

/** `ended`: why it stopped repairing, when it was (core/fix.ts). `next`: the agent that can go on from here, when the person named one (core/next.ts). One notification for both. */
function tell(db: Db, r: Row, data: ReceiptData, env: Env, ended: string | null, next: string | null): void {
  // A document alone is worth a line in the receipt, not an interruption.
  const documentsOnly = data.outside.length > 0 && data.look.length === data.lookAtFiles && data.outside.every((x) => DOCUMENT.test(x.file));
  const lookFirst = data.look.length > 0 && !documentsOnly;
  if (next) alertPhone(db, "waiting");
  if ((!lookFirst && !next) || !notifyEnabled(db, "receipts")) return;
  const name = nameIn(db, r.agent_id);
  try {
    const text = [...(next ? [`${nameIn(db, next)} can go on from there.`] : []), ...(lookFirst ? [`Look at this first: ${[ended, inShort(data)].filter(Boolean).join(", ")}.`] : [])].join(" ");
    sendNotification(db, `changehop: ${name} says it is done`, text, env, { receiptSeq: r.seq, terminal: next ? "See it and say yes with changehop next." : `See it with changehop receipt ${r.seq}.` });
  } catch {
    // The receipt is there either way.
  }
}

// ---------------------------------------------------------------- reading

function toReceipt(db: Db, r: Row, names: Map<string, string>): Receipt {
  const status = r.status === "running" && !isRunning(db, r) ? "stopped" : r.status;
  return {
    seq: r.seq, agentId: r.agent_id, agentName: names.get(r.agent_id) ?? r.agent_id, session: r.session, worktree: r.worktree,
    createdAt: r.created_at, finishedAt: r.finished_at, status, data: r.data === null ? null : (JSON.parse(r.data) as ReceiptData),
  };
}

const namesOf = (db: Db) => new Map(listAgents(db).map((a) => [a.id, a.displayName]));

/** Newest first. */
export function listReceipts(db: Db, worktree?: string, limit = KEPT): Receipt[] {
  const rows = (worktree ? db.prepare("SELECT * FROM receipts WHERE worktree = ? ORDER BY seq DESC LIMIT ?").all(worktree, limit) : db.prepare("SELECT * FROM receipts ORDER BY seq DESC LIMIT ?").all(limit)) as unknown as Row[];
  const names = namesOf(db);
  return rows.map((r) => toReceipt(db, r, names));
}

export function loadReceipt(db: Db, seq: number): Receipt | null {
  const row = db.prepare("SELECT * FROM receipts WHERE seq = ?").get(seq) as Row | undefined;
  return row ? toReceipt(db, row, namesOf(db)) : null;
}

/** What it says now: for one that is not done yet, everything but the commands. */
export function receiptNow(db: Db, receipt: Receipt): ReceiptData {
  if (receipt.data) return receipt.data;
  const row = db.prepare("SELECT * FROM receipts WHERE seq = ?").get(receipt.seq) as unknown as Row;
  return write(db, row, receipt.status === "stopped" ? "stopped" : "running", [], []);
}
