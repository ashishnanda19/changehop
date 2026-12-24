/** The decision log: the person's decisions, and those recorded with approved changes (Phase 3). */
import { z } from "zod";
import { trustFilter } from "./approval.js";
import { formatId } from "./changes.js";
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { findSecret, readEnvValues } from "./secrets.js";

export interface DecisionRecord {
  /** "d3" for the person's decisions, the change id for a change's. */
  id: string;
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

/** Record one of the person's decisions. Only the CLI calls this. */
export function addDecision(db: Db, raw: { decision: string; why?: string | null; files?: string[] }, worktree?: string): DecisionRecord {
  const input = decisionInputSchema.parse(raw);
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
  const result = db
    .prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at) VALUES (NULL, ?, ?, ?, ?)")
    .run(input.decision, input.why ?? null, JSON.stringify(input.files ?? []), now());
  return listDecisions(db).find((d) => d.id === `d${Number(result.lastInsertRowid)}`)!;
}

/**
 * The decision log, newest first: the person's decisions, and decisions
 * recorded with changes once those are approved (and the approval holds).
 */
export function listDecisions(db: Db): DecisionRecord[] {
  const rows = db
    .prepare(
      `SELECT d.seq, d.change_seq, d.decision, d.why, d.files, d.created_at, c.approved_at FROM decisions d
       LEFT JOIN changes c ON c.seq = d.change_seq ORDER BY d.seq DESC`,
    )
    .all() as Array<{ seq: number; change_seq: number | null; decision: string; why: string | null; files: string; created_at: string; approved_at: string | null }>;
  const trusted = trustFilter(db);
  return rows
    .filter((r) => r.change_seq === null || (r.approved_at !== null && trusted(r.change_seq)))
    .map((r) => ({
      id: r.change_seq === null ? `d${r.seq}` : formatId(r.change_seq),
      by: r.change_seq === null ? "person" : formatId(r.change_seq),
      decision: r.decision,
      why: r.why,
      files: JSON.parse(r.files) as string[],
      createdAt: r.change_seq === null ? r.created_at : r.approved_at!,
    }));
}
