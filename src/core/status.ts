/**
 * Phase 10: what each agent is doing now, what is unfinished and what is
 * blocked, from what changehop already records: hooks, runs, changes, notes.
 * What changehop cannot know, it says.
 */
import { basename } from "node:path";
import { listAgents } from "./agents.js";
import { acksFor, isBreaking, listChanges, listPending } from "./changes.js";
import { activeClaims, editWarnings } from "./claims.js";
import type { Db } from "./db.js";
import { routeTo, whyItWaits } from "./handover.js";
import { getMode } from "./auto.js";
import { listMemories } from "./memory.js";
import { listRuns, runAbout, type RunRecord } from "./runs.js";
import { notPickedUp } from "./updates.js";
import { captureEnabled, openRequests, quoteRequest, type Request } from "./work.js";
import { ago, andList } from "./words.js";

export interface AgentStatus {
  agentId: string;
  name: string;
  /** One sentence, without its full stop. */
  now: string;
  /** The same in a few words, for a small screen. */
  short: string;
  unfinished: string[];
  blocked: string[];
  /** How it gets an approved change. */
  gets: string;
}

interface Turn {
  worktree: string;
  last_at: string;
  turns: number;
  ended: string | null;
  ended_why: string | null;
}

const LISTED = 3;
const DAY = 86_400_000;

/** "a, b and 2 more" */
function some(items: string[]): string {
  return items.length <= LISTED ? andList(items) : `${items.slice(0, LISTED).join(", ")} and ${items.length - LISTED} more`;
}

function turnText(t: Turn): string {
  if (t.turns === 0) return `a session started ${ago(t.last_at)}`;
  const how = t.ended === "cut" ? `was cut short${t.ended_why ? ` (${t.ended_why})` : ""}` : t.ended === "cancelled" ? "was stopped by you" : "finished";
  return `its last turn ${how} ${ago(t.last_at)}`;
}

/** What went wrong in a run, in a few words; null when nothing did, or it is still going. */
export function runProblem(r: RunRecord): string | null {
  if (r.status === "running") return null;
  if (r.status === "timeout") return "ran out of time";
  if (r.status === "failed") return "the run failed";
  if (r.problem) return r.problem;
  return r.verifyExit === 1 ? "your commands failed" : r.verifyExit === 2 ? "your commands could not verify everything" : null;
}

/** Runs still on their branch that went wrong. `runs` newest first: a later run on the same change replaces an earlier one. */
export function runsWithProblems(runs: RunRecord[]): Array<{ run: RunRecord; wrong: string }> {
  const seen = new Set<string>();
  return runs.flatMap((run) => {
    const key = `${run.agentId} ${runAbout(run)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const wrong = run.cleanedAt ? null : runProblem(run);
    return wrong ? [{ run, wrong }] : [];
  });
}

export function agentStatus(db: Db, env: Readonly<Record<string, string | undefined>>): AgentStatus[] {
  const agents = listAgents(db);
  const name = (id: string) => agents.find((a) => a.id === id)?.displayName ?? id;
  const runs = listRuns(db, 100);
  const waitingFor = notPickedUp(db);
  const pending = listPending(db);
  const refused = listChanges(db, { status: "rejected" });
  const warnings = editWarnings(db, new Date(Date.now() - DAY).toISOString());
  const capture = captureEnabled(db);
  const automatic = getMode(db) === "automatic";

  return agents.map((agent): AgentStatus => {
    const id = agent.id;
    const turns = db.prepare("SELECT worktree, last_at, turns, ended, ended_why FROM sessions WHERE agent_id = ? ORDER BY last_at DESC").all(id) as unknown as Turn[];
    const last = turns[0];
    const claims = activeClaims(db, id);
    const running = runs.find((r) => r.agentId === id && r.status === "running");
    const asked = (worktree: string): Request | undefined => (capture ? openRequests(db, id, worktree, 1)[0] : undefined);
    const worktrees = capture ? (db.prepare("SELECT DISTINCT worktree FROM requests WHERE agent_id = ?").all(id) as Array<{ worktree: string }>).map((r) => r.worktree) : [];
    const request = claims[0] ? asked(claims[0].worktree) : worktrees.flatMap((w) => asked(w) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    // A request newer than its last finished turn is the one it is on.
    const current = request && (claims.length || !last || last.turns === 0 || request.createdAt > last.last_at) ? request : undefined;
    const on = current ? `on ${current.id} "${quoteRequest(current.text)}"` : "";

    const files = [...new Set(claims.map((c) => c.path))];
    const short = running ? `Working on ${runAbout(running)}`
      : files.length ? `Editing ${files.length === 1 ? basename(files[0]!) : `${files.length} files`}`
      : on ? "Working on your request"
      : last ? `${last.turns === 0 ? "Started" : last.ended === "cut" ? "Cut short" : last.ended === "cancelled" ? "Stopped by you" : "Last active"} ${ago(last.last_at)}`
      : agent.lastSeenAt ? `Last seen ${ago(agent.lastSeenAt)}`
      : "Not used yet";

    let now: string;
    if (running) now = `${running.stepSeq === null ? "applying" : "on"} ${runAbout(running)} on its own branch ${running.branch} (${running.id}, started ${ago(running.startedAt)})`;
    else if (claims.length) now = `editing ${some(files)}${on ? `, ${on}` : ""}`;
    else if (on) now = `${on}, asked ${ago(current!.createdAt)}`;
    else if (last) now = `nothing changehop can see: ${turnText(last)}`;
    else if (agent.lastSeenAt) now = `changehop cannot tell: it last called changehop ${ago(agent.lastSeenAt)}, and its hooks have not run yet`;
    else now = "not seen here yet";

    const unfinished: string[] = [];
    if (last?.ended === "cut") unfinished.push(`${turnText(last)}: ask it to continue`);
    const notes = listMemories(db, { agents: [id], open: true });
    const steps = (goal: number | null) => notes.filter((m) => m.kind === "next" && m.goalSeq === goal).reverse().map((m) => m.text);
    for (const goal of notes.filter((m) => m.kind === "goal").slice(0, LISTED)) {
      const next = steps(goal.seq);
      unfinished.push(`${goal.text}${next.length ? `. Next: ${some(next)}` : ""}`);
    }
    if (steps(null).length) unfinished.push(`next: ${some(steps(null))}`);
    for (const u of waitingFor.find((w) => w.agentId === id)?.items.slice(0, LISTED) ?? []) unfinished.push(`has not applied ${u.id} (${u.breaking ? "breaking, " : ""}approved ${ago(u.approvedAt)})`);
    if (request && !current) unfinished.push(`${request.id} "${quoteRequest(request.text)}": it has not reported what it did`);

    const blocked: string[] = [];
    for (const c of pending.filter((x) => x.fromAgent === id)) blocked.push(`${c.id}${isBreaking(c) ? " (breaking)" : ""} waits for you: ${whyItWaits(db, c)}`);
    for (const q of notes.filter((m) => m.kind === "question").slice(0, LISTED)) blocked.push(`asks: ${q.text}`);
    for (const c of refused.filter((x) => x.fromAgent === id && !acksFor(db, x.seq).some((a) => a.agentId === id)).slice(0, LISTED)) blocked.push(`you refused ${c.id}, and it has not read that yet`);
    for (const { run, wrong } of runsWithProblems(runs).filter((x) => x.run.agentId === id)) blocked.push(`${run.id}: ${wrong} on ${run.branch}`);
    const told = new Set<string>();
    for (const w of warnings.filter((x) => x.agentId === id)) {
      const key = `${w.worktree}\n${w.path}\n${w.otherAgent}`;
      // It made the edit after all: no longer blocked.
      const wentOn = db.prepare("SELECT 1 FROM file_claims WHERE agent_id = ? AND worktree = ? AND path = ? AND at > ?").get(id, w.worktree, w.path, w.at);
      if (told.has(key) || wentOn) continue;
      told.add(key);
      blocked.push(`was stopped before editing ${w.path}, which ${name(w.otherAgent)} ${w.worktree === w.otherWorktree ? "was editing" : "changed on another branch"} (${ago(w.at)})`);
    }
    return { agentId: id, name: agent.displayName, now, short, unfinished, blocked, gets: routeTo(db, id, env, { automatic }).text };
  });
}
