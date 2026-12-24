/**
 * Requirements: what the developer asked for, so a change can be read next
 * to the requirement it was meant to meet. Only the developer records and
 * links them (in the dashboard); no MCP tool reads or writes them.
 */
import { formatId, loadChange } from "./changes.js";
import { now, transaction, type Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { findSecret, readEnvValues } from "./secrets.js";

export interface Requirement {
  seq: number;
  /** "r3" */
  id: string;
  title: string;
  details: string;
  createdAt: string;
  doneAt: string | null;
  /** Linked change ids, oldest first. */
  changes: number[];
}

interface RequirementRow {
  seq: number;
  title: string;
  details: string;
  created_at: string;
  done_at: string | null;
}

export const TITLE_MAX = 200;
export const DETAILS_MAX = 2000;

export function formatRequirementId(seq: number): string {
  return `r${seq}`;
}

/** Accept "r3", "R3" or "3". */
export function parseRequirementId(value: unknown): number {
  const m = String(value ?? "").match(/^\s*r?(\d+)\s*$/i);
  if (!m) {
    throw new BridgeError(`"${String(value ?? "")}" is not a requirement id like r3.`, "Pick a requirement from the list on the Requirements page.");
  }
  return Number(m[1]);
}

function hydrate(db: Db, row: RequirementRow): Requirement {
  const changes = (
    db.prepare("SELECT change_seq FROM change_requirements WHERE requirement_seq = ? ORDER BY change_seq").all(row.seq) as Array<{
      change_seq: number;
    }>
  ).map((r) => r.change_seq);
  return {
    seq: row.seq,
    id: formatRequirementId(row.seq),
    title: row.title,
    details: row.details,
    createdAt: row.created_at,
    doneAt: row.done_at,
    changes,
  };
}

export function listRequirements(db: Db): Requirement[] {
  const rows = db.prepare("SELECT * FROM requirements ORDER BY done_at IS NOT NULL, seq").all() as unknown as RequirementRow[];
  return rows.map((r) => hydrate(db, r));
}

export function loadRequirement(db: Db, seq: number): Requirement | null {
  const row = db.prepare("SELECT * FROM requirements WHERE seq = ?").get(seq) as RequirementRow | undefined;
  return row ? hydrate(db, row) : null;
}

function requireRequirement(db: Db, seq: number): Requirement {
  const r = loadRequirement(db, seq);
  if (!r) throw new BridgeError(`There is no requirement ${formatRequirementId(seq)}.`, "Pick one from the list on the Requirements page.");
  return r;
}

/** Record a requirement. Refuses empty or overlong text, and secrets. */
export function addRequirement(db: Db, input: { title: string; details?: string }, envDirs: string[] = []): Requirement {
  const title = input.title.trim().replace(/\s+/g, " ");
  const details = (input.details ?? "").trim();
  if (title === "") throw new BridgeError("The requirement needs a title.", "Write what you asked for in a few words, for example \"Profile page shows each user's avatar\".");
  if (title.length > TITLE_MAX) throw new BridgeError(`The title is ${title.length} characters; the limit is ${TITLE_MAX}.`, "Shorten the title and put the rest in the details.");
  if (details.length > DETAILS_MAX) throw new BridgeError(`The details are ${details.length} characters; the limit is ${DETAILS_MAX}.`, "Shorten the details.");
  const secret = findSecret(
    [
      { field: "title", value: title },
      { field: "details", value: details },
    ],
    readEnvValues(envDirs),
  );
  if (secret) {
    throw new BridgeError(
      `The requirement was not saved: its ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets or .env values.`,
      `Describe it without the real value, then save it again.`,
    );
  }
  const result = db.prepare("INSERT INTO requirements (title, details, created_at) VALUES (?, ?, ?)").run(title, details, now());
  return loadRequirement(db, Number(result.lastInsertRowid))!;
}

export function setRequirementDone(db: Db, seq: number, done: boolean): Requirement {
  requireRequirement(db, seq);
  db.prepare("UPDATE requirements SET done_at = ? WHERE seq = ?").run(done ? now() : null, seq);
  return loadRequirement(db, seq)!;
}

export function linkChange(db: Db, changeSeq: number, requirementSeq: number): void {
  transaction(db, () => {
    if (!loadChange(db, changeSeq)) throw new BridgeError(`There is no change ${formatId(changeSeq)}.`, "Open the change from the Waiting or Timeline page.");
    requireRequirement(db, requirementSeq);
    db.prepare("INSERT OR IGNORE INTO change_requirements (change_seq, requirement_seq, linked_at) VALUES (?, ?, ?)").run(changeSeq, requirementSeq, now());
  });
}

export function unlinkChange(db: Db, changeSeq: number, requirementSeq: number): void {
  db.prepare("DELETE FROM change_requirements WHERE change_seq = ? AND requirement_seq = ?").run(changeSeq, requirementSeq);
}

/**
 * Requirements a change was meant to meet: those linked to it or to any of
 * its drafts (earlier pending versions merged into it).
 */
export function requirementsFor(db: Db, changeSeqs: number[]): Requirement[] {
  if (changeSeqs.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT r.* FROM requirements r JOIN change_requirements cr ON cr.requirement_seq = r.seq
       WHERE cr.change_seq IN (${changeSeqs.map(() => "?").join(",")}) ORDER BY r.seq`,
    )
    .all(...changeSeqs) as unknown as RequirementRow[];
  return rows.map((r) => hydrate(db, r));
}
