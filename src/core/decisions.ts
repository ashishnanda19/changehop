/** The decision log: the person's decisions, and those recorded with approved changes (Phase 3). */
import { z } from "zod";
import { trustFilter } from "./approval.js";
import { formatId } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { hashesOf } from "./filehash.js";
import { findSecret, readEnvValues } from "./secrets.js";

export interface DecisionRecord {
  /** "d3" for the person's decisions, the change id for a change's. */
  id: string;
  /** Its own number, also for a change's: `changehop decision edit d3`. */
  seq: number;
  by: "person" | string;
  decision: string;
  why: string | null;
  files: string[];
  createdAt: string;
}

export const decisionInputSchema = z
  .object({
    decision: z.string().trim().min(1, "must not be empty").max(300, "must be at most 300 characters"),
    why: z.string().trim().min(1, "must not be empty").max(500, "must be at most 500 characters").nullable().optional(),
    files: z.array(z.string().trim().min(1).max(500)).max(20, "must list at most 20 files").optional(),
  })
  .strict();

type DecisionInput = { decision: string; why?: string | null; files?: string[] };

/** The checked input: no secrets, and errors in plain words. */
function checked(raw: DecisionInput, worktree?: string) {
  const parsed = decisionInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new BridgeError(`The ${issue.path[0] === "why" ? "reason" : issue.path[0] === "files" ? "list of files" : "decision"} ${issue.message}.`, "Change it, then save it again.");
  }
  const input = parsed.data;
  const secret = findSecret(
    [
      { field: "the decision", value: input.decision },
      ...(input.why ? [{ field: "the reason", value: input.why }] : []),
    ],
    worktree ? readEnvValues([worktree]) : [],
  );
  if (secret) {
    throw new BridgeError(`The decision was not saved: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`, "Say it without the value, then run it again.");
  }
  return input;
}

/** Record one of the person's decisions. Only a person's interface calls this. */
export function addDecision(db: Db, raw: DecisionInput, worktree?: string): DecisionRecord {
  const input = checked(raw, worktree);
  const result = db
    .prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at, hashes) VALUES (NULL, ?, ?, ?, ?, ?)")
    .run(input.decision, input.why ?? null, JSON.stringify(input.files ?? []), now(), hashesOf(worktree, input.files ?? []));
  return listDecisions(db).find((d) => d.id === `d${Number(result.lastInsertRowid)}`)!;
}

/**
 * The decision log, newest first: the person's decisions, and decisions
 * recorded with changes once those are approved (and the approval holds).
 * Corrected and deleted ones are left out; the change's own page keeps them.
 */
export function listDecisions(db: Db): DecisionRecord[] {
  const rows = db
    .prepare(
      `SELECT d.seq, d.change_seq, d.decision, d.why, d.files, d.created_at, c.approved_at FROM decisions d
       LEFT JOIN changes c ON c.seq = d.change_seq
       WHERE d.hidden_at IS NULL AND d.replaced_by IS NULL ORDER BY d.seq DESC`,
    )
    .all() as Array<{ seq: number; change_seq: number | null; decision: string; why: string | null; files: string; created_at: string; approved_at: string | null }>;
  const trusted = trustFilter(db);
  return rows
    .filter((r) => r.change_seq === null || (r.approved_at !== null && trusted(r.change_seq)))
    .map((r) => ({
      id: r.change_seq === null ? `d${r.seq}` : formatId(r.change_seq),
      seq: r.seq,
      by: r.change_seq === null ? "person" : formatId(r.change_seq),
      decision: r.decision,
      why: r.why,
      files: JSON.parse(r.files) as string[],
      createdAt: r.change_seq === null ? r.created_at : r.approved_at!,
    }));
}

export function parseDecisionId(raw: string | undefined): number {
  const m = (raw ?? "").trim().match(/^d?(\d+)$/i);
  if (!m) throw new BridgeError(`"${raw ?? ""}" is not a decision id.`, "Decision ids look like d3. Run `changehop decisions` to see them.");
  return Number(m[1]);
}

/** A decision that is in the log now. */
export function findDecision(db: Db, seq: number): DecisionRecord {
  const found = listDecisions(db).find((d) => d.seq === seq);
  if (!found) throw new BridgeError(`There is no decision d${seq} in the log.`, "Run `changehop decisions` to see them.");
  return found;
}

/**
 * Correct a decision. The person's own is changed in place. One that came
 * with an approved change is part of what they approved (and may be signed),
 * so the change keeps it and a new entry takes its place in the log.
 */
export function editDecision(db: Db, seq: number, raw: { decision: string; why?: string | null | undefined }, worktree?: string): DecisionRecord {
  const old = findDecision(db, seq);
  const input = checked({ decision: raw.decision, why: raw.why === undefined ? old.why : raw.why, files: old.files }, worktree);
  if (old.by === "person") {
    db.prepare("UPDATE decisions SET decision = ?, why = ?, hashes = coalesce(?, hashes) WHERE seq = ?").run(input.decision, input.why ?? null, hashesOf(worktree, old.files), seq);
    return findDecision(db, seq);
  }
  return transaction(db, () => {
    const made = db.prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at, hashes) VALUES (NULL, ?, ?, ?, ?, ?)").run(input.decision, input.why ?? null, JSON.stringify(old.files), now(), hashesOf(worktree, old.files));
    db.prepare("UPDATE decisions SET replaced_by = ? WHERE seq = ?").run(Number(made.lastInsertRowid), seq);
    return findDecision(db, Number(made.lastInsertRowid));
  });
}

/** The person says it still holds: its files are compared with what they are now from here on. */
export function keepDecision(db: Db, seq: number, worktree: string): DecisionRecord {
  const d = findDecision(db, seq);
  db.prepare("UPDATE decisions SET hashes = ? WHERE seq = ?").run(hashesOf(worktree, d.files), seq);
  return d;
}

/** Take a decision out of the log: the person's own is deleted, a change's is hidden. Returns what it was. */
export function deleteDecision(db: Db, seq: number): DecisionRecord {
  const old = findDecision(db, seq);
  if (old.by === "person") {
    db.prepare("DELETE FROM decisions WHERE seq = ?").run(seq);
    // SQLite gives a deleted last number out again: a new decision must not be pinned by it.
    db.prepare("DELETE FROM story_marks WHERE line = ?").run(`d${seq}`);
  }
  else db.prepare("UPDATE decisions SET hidden_at = ? WHERE seq = ?").run(now(), seq);
  return old;
}
