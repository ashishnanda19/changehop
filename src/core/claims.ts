/**
 * Phase 10: warn before two agents edit the same file. An agent's guard
 * hook says which file it is about to edit; changehop notes the path (never
 * the text) until the agent's turn ends, and stops the edit once when
 * another agent is on the same file. The agent may repeat it: this is a
 * warning, not a lock.
 */
import { existsSync } from "node:fs";
import { now, type Db } from "./db.js";
import { currentBranch, currentCommit, tryGit } from "./git.js";
import { isDataPath } from "./location.js";
import { fileHash } from "./filehash.js";
import { notifyEnabled, sendNotification } from "./notify.js";
import { firstTime } from "./stophook.js";
import { ago, andList } from "./words.js";
import { insideWorktree } from "./work.js";

/** A turn that never reported its end (a crash) stops counting after this. */
const ACTIVE_MINUTES = 60;
/** An edit in another worktree is compared for this long. */
const OTHER_WORKTREE_DAYS = 14;

export interface Claim {
  agentId: string;
  worktree: string;
  path: string;
  session: string;
  at: string;
  releasedAt: string | null;
}

interface ClaimRow {
  agent_id: string;
  worktree: string;
  path: string;
  session: string;
  at: string;
  released_at: string | null;
}

const toClaim = (r: ClaimRow): Claim => ({ agentId: r.agent_id, worktree: r.worktree, path: r.path, session: r.session, at: r.at, releasedAt: r.released_at });
const since = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Files agents are editing now: claimed in a turn that has not ended. */
export function activeClaims(db: Db, agentId?: string): Claim[] {
  const rows = db.prepare("SELECT * FROM file_claims WHERE released_at IS NULL AND at > ? AND (? IS NULL OR agent_id = ?) ORDER BY at DESC").all(since(ACTIVE_MINUTES * 60_000), agentId ?? null, agentId ?? null) as unknown as ClaimRow[];
  return rows.map(toClaim);
}

/** The agent's turn ended: it is no longer editing. */
export function releaseClaims(db: Db, agentId: string, worktree: string, session: string | null): void {
  db.prepare("UPDATE file_claims SET released_at = ? WHERE agent_id = ? AND worktree = ? AND session = ? AND released_at IS NULL").run(now(), agentId, worktree, session ?? "");
}

/** Did the other worktree change this file in a way this one does not have? */
function divergedIn(other: string, mine: string, path: string): boolean {
  if (!existsSync(other)) return false;
  const theirs = fileHash(other, path);
  if (theirs === fileHash(mine, path)) return false;
  const head = currentCommit(mine);
  const base = head ? tryGit(other, ["merge-base", "HEAD", head]) : null;
  if (!base) return true;
  // The same as where the branches parted: only this side changed it.
  return theirs !== (tryGit(other, ["rev-parse", "--verify", "--quiet", `${base}:${path}`]) ?? "missing");
}

interface Conflict {
  claim: Claim;
  sameCheckout: boolean;
}

function conflictsOn(db: Db, agentId: string, worktree: string, path: string): Conflict[] {
  const rows = (db.prepare("SELECT * FROM file_claims WHERE path = ? AND agent_id != ? AND at > ? ORDER BY at DESC").all(path, agentId, since(OTHER_WORKTREE_DAYS * 86_400_000)) as unknown as ClaimRow[]).map(toClaim);
  const active = since(ACTIVE_MINUTES * 60_000);
  return rows.flatMap((claim): Conflict[] => {
    if (claim.worktree === worktree) return claim.releasedAt === null && claim.at > active ? [{ claim, sameCheckout: true }] : [];
    return divergedIn(claim.worktree, worktree, path) ? [{ claim, sameCheckout: false }] : [];
  });
}

export interface GuardInput {
  agentId: string;
  worktree: string;
  session: string | null;
  /** The files the agent is about to edit, absolute or relative to the worktree. */
  paths: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
}

/** Before an edit: null to let it go ahead, or why it is stopped (once per file, session and other agent). */
export function guardEdit(db: Db, input: GuardInput): string | null {
  const { agentId, worktree } = input;
  const session = input.session ?? "";
  const names = new Map((db.prepare("SELECT id, display_name FROM agents").all() as Array<{ id: string; display_name: string }>).map((a) => [a.id, a.display_name]));
  const name = (id: string) => names.get(id) ?? id;
  const paths = [...new Set(input.paths.flatMap((p) => insideWorktree(worktree, p) ?? []))].filter((p) => !isDataPath(p));
  db.prepare("DELETE FROM file_claims WHERE at < ?").run(since(OTHER_WORKTREE_DAYS * 86_400_000));
  const claim = db.prepare(
    `INSERT INTO file_claims (agent_id, worktree, path, session, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (agent_id, worktree, path, session) DO UPDATE SET at = excluded.at, released_at = NULL`,
  );
  const previous = db.prepare("SELECT * FROM file_claims WHERE agent_id = ? AND worktree = ? AND path = ? AND session = ?");
  const lines: string[] = [];
  const stopped: Array<{ path: string; before: ClaimRow | undefined; conflicts: Conflict[] }> = [];
  for (const path of paths) {
    const before = previous.get(agentId, worktree, path, session) as ClaimRow | undefined;
    // Claimed first, then checked, so of two agents starting together at least one sees the other.
    claim.run(agentId, worktree, path, session, now());
    const fresh = conflictsOn(db, agentId, worktree, path).filter(({ claim: c }) => firstTime(db, agentId, worktree, `guard:${session}:${path}:${c.agentId}:${c.worktree}`));
    if (!fresh.length) continue;
    stopped.push({ path, before, conflicts: fresh });
    for (const { claim: c, sameCheckout } of fresh) {
      lines.push(
        sameCheckout
          ? `${name(c.agentId)} is editing ${path} in this checkout (its last edit there started ${ago(c.at)}, and its turn has not ended).`
          : `${name(c.agentId)} changed ${path} on the branch ${currentBranch(c.worktree)} (${c.worktree}), and that is not merged into your checkout.`,
      );
    }
  }
  if (!stopped.length) return null;
  const at = now();
  const warn = db.prepare("INSERT INTO edit_warnings (at, agent_id, worktree, path, other_agent, other_worktree) VALUES (?, ?, ?, ?, ?, ?)");
  for (const s of stopped) {
    // The edit did not happen, so it must not stop the other agent in turn.
    if (s.before) db.prepare("UPDATE file_claims SET at = ?, released_at = ? WHERE agent_id = ? AND worktree = ? AND path = ? AND session = ?").run(s.before.at, s.before.released_at, agentId, worktree, s.path, session);
    else db.prepare("DELETE FROM file_claims WHERE agent_id = ? AND worktree = ? AND path = ? AND session = ?").run(agentId, worktree, s.path, session);
    for (const c of s.conflicts) warn.run(at, agentId, worktree, s.path, c.claim.agentId, c.claim.worktree);
  }
  if (notifyEnabled(db)) {
    const files = andList(stopped.map((s) => s.path));
    const others = andList([...new Set(stopped.flatMap((s) => s.conflicts.map((c) => name(c.claim.agentId))))]);
    try {
      sendNotification(db, "changehop: two agents, one file", `${name(agentId)} was about to edit ${files}, which ${others} also changed. changehop stopped it once.`, input.env ?? process.env, { terminal: "See changehop status." });
    } catch {
      // The warning itself matters more.
    }
  }
  return [
    `changehop stopped this edit once: another agent is on the same file.`,
    ...lines.map((l) => `- ${l}`),
    "If you both change it, one of you may overwrite the other. Read the file again and keep the other agent's changes, or leave this file and tell the person. If the edit is still right, make it again: changehop will not stop it again.",
  ].join("\n");
}

export interface EditWarning {
  at: string;
  agentId: string;
  worktree: string;
  path: string;
  otherAgent: string;
  otherWorktree: string;
}

/** Edits changehop stopped, newest first. */
export function editWarnings(db: Db, sinceIso: string): EditWarning[] {
  return (db.prepare("SELECT * FROM edit_warnings WHERE at > ? ORDER BY id DESC").all(sinceIso) as Array<Record<string, string>>).map((r) => ({
    at: r.at!,
    agentId: r.agent_id!,
    worktree: r.worktree!,
    path: r.path!,
    otherAgent: r.other_agent!,
    otherWorktree: r.other_worktree!,
  }));
}
