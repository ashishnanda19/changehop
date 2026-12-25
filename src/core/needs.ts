/**
 * Phase 11: what needs the person now, one plain sentence each, most
 * important first. Only things they can act on; the rest is in the sessions
 * and the timeline.
 */
import { listAgents } from "./agents.js";
import { untrustedApprovals } from "./approval.js";
import { contradicted, isBreaking, listPending, type Change } from "./changes.js";
import { contradictions } from "./contradictions.js";
import type { Db } from "./db.js";
import { deliveryEnabled } from "./delivery.js";
import { whyItWaits } from "./handover.js";
import { listMemories } from "./memory.js";
import { listRuns, runAbout } from "./runs.js";
import { runsWithProblems } from "./status.js";
import { findUnpublishedAll, worktreesOf } from "./unpublished.js";
import { notPickedUp } from "./updates.js";
import { ago, andList } from "./words.js";

export type NeedKind = "approval" | "contradiction" | "change" | "run" | "cut" | "question" | "not-applied" | "unpublished" | "hook";

export interface Need {
  kind: NeedKind;
  text: string;
  /** A second sentence: why, or what to do. */
  more: string | null;
  /** Changes it is about. */
  ids: string[];
}

const CUT_DAYS = 7;
const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** Waiting changes that contradict each other, directly or through a third, are one question. */
function questions(db: Db, pending: Change[]): { groups: Array<{ changes: Change[]; about: string[] }>; rest: Change[] } {
  const groups: Array<{ changes: Map<string, Change>; about: Set<string> }> = [];
  const rest: Change[] = [];
  for (const c of pending) {
    const against = contradictions(db, c);
    if (!against.length) {
      rest.push(c);
      continue;
    }
    const mine = { changes: new Map([c, ...contradicted(against)].map((x) => [x.id, x])), about: new Set(against.map((x) => x.what)) };
    for (const g of groups.filter((x) => [...x.changes.keys()].some((id) => mine.changes.has(id)))) {
      for (const [id, x] of g.changes) mine.changes.set(id, x);
      for (const a of g.about) mine.about.add(a);
      groups.splice(groups.indexOf(g), 1);
    }
    groups.push(mine);
  }
  return { groups: groups.map((g) => ({ changes: [...g.changes.values()].sort((a, b) => a.seq - b.seq), about: [...g.about] })), rest };
}

export function needsYou(db: Db, root: string, now = Date.now()): Need[] {
  const names = new Map(listAgents(db).map((a) => [a.id, a.displayName]));
  const name = (id: string) => names.get(id) ?? id;
  const out: Need[] = [];
  const add = (kind: NeedKind, text: string, more: string | null = null, ids: string[] = []) => out.push({ kind, text, more, ids });

  for (const u of untrustedApprovals(db)) add("approval", `${u.id} is marked approved, but ${u.reason}, so no agent gets it.`, "If you did not do this, something wrote to changehop's database directly.", [u.id]);

  const { groups, rest } = questions(db, listPending(db));
  for (const g of groups) {
    add("contradiction", `${andList(g.changes.map((c) => `${c.id} from ${name(c.fromAgent)}`))} contradict each other about ${andList(g.about)}. Which one is right?`, "No agent gets either until you choose.", g.changes.map((c) => c.id));
  }
  for (const c of [...rest].sort((a, b) => Number(isBreaking(b)) - Number(isBreaking(a)))) {
    const why = whyItWaits(db, c, []);
    add("change", `${c.id} from ${name(c.fromAgent)}${isBreaking(c) ? " (breaking)" : ""} waits for your yes: ${sentence(c.summary)}`, `${why.charAt(0).toUpperCase()}${why.slice(1)}`, [c.id]);
  }

  for (const { run, wrong } of runsWithProblems(listRuns(db, 1000))) add("run", `changehop ran ${name(run.agentId)} on ${runAbout(run)}, and ${wrong}.`, `Its work is on the branch ${run.branch}. Nothing was merged.`, run.changeSeq === null ? [] : [`c${run.changeSeq}`]);

  const here = new Set(worktreesOf(root).map((w) => w.path));
  const latest = db.prepare("SELECT agent_id, worktree, max(last_at) AS last_at, ended, ended_why FROM sessions GROUP BY agent_id, worktree").all() as Array<{ agent_id: string; worktree: string; last_at: string; ended: string | null; ended_why: string | null }>;
  for (const s of latest) {
    if (s.ended !== "cut" || !here.has(s.worktree) || Date.parse(s.last_at) < now - CUT_DAYS * 86_400_000) continue;
    add("cut", `${name(s.agent_id)} was cut off ${ago(s.last_at, now)}${s.ended_why ? ` (${s.ended_why.replaceAll("_", " ")})` : ""}, before it finished.`, "Open it again and type “continue”.");
  }

  for (const m of listMemories(db, { kinds: ["question"], open: true })) if (here.has(m.worktree)) add("question", `${name(m.agentId)} asks: ${sentence(m.text)}`);

  for (const w of notPickedUp(db)) {
    const ids = w.items.map((i) => i.id);
    const them = ids.length === 1 ? "it" : "them";
    add(
      "not-applied",
      `${name(w.agentId)} has not applied ${andList(w.items.map((i) => `${i.id}${i.breaking ? " (breaking)" : ""}`))}, which you approved.`,
      w.deliveredAt ? `changehop handed ${them} over ${ago(w.deliveredAt, now)}, and it has not confirmed.` : deliveryEnabled(db) ? `It gets ${them} the next time you use it.` : `Delivery is off, so it gets ${them} only when it calls get_updates.`,
      ids,
    );
  }

  for (const w of findUnpublishedAll(db, root)) {
    if (w.error) add("unpublished", `changehop could not check the branch ${w.branch} for backend changes nobody published.`, sentence(w.error));
    else if (w.items.length) add("unpublished", `The backend changed on the branch ${w.branch} and no agent published it (${w.items.length} ${w.items.length === 1 ? "difference" : "differences"}).`, "Other agents do not know about it.");
  }

  const failed = db.prepare("SELECT agent_id, event, worktree FROM hook_runs WHERE last_outcome = 'failed' AND ran_in = '' ORDER BY agent_id, event").all() as Array<{ agent_id: string; event: string; worktree: string }>;
  const broken = new Map<string, Set<string>>();
  for (const h of failed) if (here.has(h.worktree)) broken.set(h.agent_id, (broken.get(h.agent_id) ?? new Set()).add(h.event));
  for (const [agent, hooks] of broken) {
    add("hook", `changehop's ${andList([...hooks])} hook${hooks.size === 1 ? "" : "s"} failed the last time in ${name(agent)}, so changehop may have missed something it did.`, "Run changehop doctor in your terminal to see why.");
  }
  return out;
}
