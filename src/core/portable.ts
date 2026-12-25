/**
 * Export and import of project memory (Phase 12): the agents' notes and the
 * decision log, as readable JSON, to keep a copy or move to another computer.
 *
 * Never in the file: prompts, sessions, changes, approvals or any setting. An
 * import can therefore not approve anything. What it brings in are notes like
 * any other, checked again for secrets, so the person is asked first.
 */
import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { z } from "zod";
import { listAgents } from "./agents.js";
import { now, transaction, type Db } from "./db.js";
import { listDecisions } from "./decisions.js";
import { BridgeError } from "./errors.js";
import { fileHash } from "./filehash.js";
import { listMemories, MEMORY_KINDS } from "./memory.js";
import { cleanDeep } from "./plaintext.js";
import { findSecret, readEnvValues } from "./secrets.js";
import { insideWorktree } from "./work.js";

export const EXPORT_FORMAT = "changehop-memory";
export const EXPORT_VERSION = 1;
const MAX_BYTES = 20 * 1024 * 1024;

const when = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "must be a date");
const path = z.string().trim().min(1).max(500);
const exportSchema = z
  .object({
    format: z.literal(EXPORT_FORMAT),
    version: z.number().int(),
    exportedAt: when,
    notes: z
      .array(
        z
          .object({
            id: z.string().regex(/^m\d+$/),
            kind: z.enum(MEMORY_KINDS),
            text: z.string().trim().min(1).max(500),
            why: z.string().trim().min(1).max(500).nullable(),
            files: z.array(z.object({ path, hash: z.string().max(100) }).strict()).max(50),
            agent: z.string().min(1).max(40),
            goal: z.string().regex(/^m\d+$/).nullable(),
            createdAt: when,
            updatedAt: when,
            closedAt: when.nullable(),
          })
          .strict(),
      )
      .max(20_000),
    decisions: z.array(z.object({ decision: z.string().trim().min(1).max(1000), why: z.string().trim().min(1).max(2000).nullable(), files: z.array(path).max(20), createdAt: when }).strict()).max(5_000),
  })
  .strict();

export type MemoryExport = z.infer<typeof exportSchema>;

export function exportMemory(db: Db): MemoryExport {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now(),
    notes: listMemories(db)
      .sort((a, b) => a.seq - b.seq)
      .map((m) => ({ id: m.id, kind: m.kind, text: m.text, why: m.why, files: m.files, agent: m.agentId, goal: m.goalSeq === null ? null : `m${m.goalSeq}`, createdAt: m.createdAt, updatedAt: m.updatedAt, closedAt: m.closedAt })),
    decisions: listDecisions(db)
      .reverse()
      .map((d) => ({ decision: d.decision, why: d.why, files: d.files, createdAt: d.createdAt })),
  };
}

/** Write it to a new file only this person can read. Never over an existing one. */
export function writeExport(file: string, data: MemoryExport): void {
  let fd: number;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new BridgeError(`${file} already exists, so nothing was exported.`, "Give another name, for example: changehop memory export memory-2.json");
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new BridgeError(`The folder for ${file} does not exist.`, "Create it first, or give a file name in a folder that exists.");
    throw e;
  }
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n");
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  } finally {
    closeSync(fd);
  }
}

export function readExport(file: string): MemoryExport {
  const again = "Give a file made by `changehop memory export`.";
  let text: string;
  try {
    if (statSync(file).size > MAX_BYTES) throw new BridgeError(`${file} is larger than 20 MB, so it is not a changehop export.`, again);
    text = readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new BridgeError(`There is no file ${file}.`, again);
    if (code === "EISDIR") throw new BridgeError(`${file} is a folder.`, again);
    throw e;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BridgeError(`${file} is not valid JSON, so nothing was imported.`, again);
  }
  const head = raw as { format?: unknown; version?: unknown } | null;
  if (head?.format !== EXPORT_FORMAT) throw new BridgeError(`${file} is not a changehop memory export, so nothing was imported.`, again);
  if (typeof head.version === "number" && head.version > EXPORT_VERSION) throw new BridgeError(`${file} was made by a newer changehop.`, "Update changehop (`npm install -g changehop`), then import it again.");
  const parsed = exportSchema.safeParse(cleanDeep(raw));
  if (!parsed.success) {
    const first = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new BridgeError(`${file} has something changehop does not accept (${first}), so nothing was imported.`, "Fix that in the file, or export it again.");
  }
  return parsed.data;
}

export interface ImportPlan {
  notes: MemoryExport["notes"];
  decisions: MemoryExport["decisions"];
  /** Already here. */
  known: number;
  /** Notes of agents not set up in this project: left out. */
  otherAgents: Map<string, number>;
}

const noteKey = (n: { kind: string; text: string; agent: string; createdAt: string }) => JSON.stringify([n.kind, n.text, n.agent, n.createdAt]);

/** What an import would add. Refuses the whole file when anything in it looks like a secret. */
export function planImport(db: Db, worktree: string, data: MemoryExport): ImportPlan {
  const secret = findSecret(
    [
      ...data.notes.flatMap((n) => [{ field: `note ${n.id}`, value: n.text }, ...(n.why ? [{ field: `the reason of note ${n.id}`, value: n.why }] : [])]),
      ...data.decisions.flatMap((d, i) => [{ field: `decision ${i + 1}`, value: d.decision }, ...(d.why ? [{ field: `the reason of decision ${i + 1}`, value: d.why }] : [])]),
    ],
    readEnvValues([worktree]),
  );
  if (secret) throw new BridgeError(`Nothing was imported: ${secret.field} looks like it contains ${secret.kind}. changehop never stores secrets.`, "Take it out of the file, then import it again.");
  for (const f of [...data.notes.flatMap((n) => n.files.map((x) => x.path)), ...data.decisions.flatMap((d) => d.files)]) {
    if (insideWorktree(worktree, f) === null) throw new BridgeError(`Nothing was imported: the file names "${f}", which is outside the project.`, "Paths must be relative to the repository root. Fix it in the file, then import it again.");
  }
  const agents = new Set(listAgents(db).map((a) => a.id));
  const have = new Set(listMemories(db).map((m) => noteKey({ kind: m.kind, text: m.text, agent: m.agentId, createdAt: m.createdAt })));
  const decided = new Set(listDecisions(db).map((d) => d.decision));
  const otherAgents = new Map<string, number>();
  let known = 0;
  const notes = data.notes.filter((n) => {
    if (!agents.has(n.agent)) otherAgents.set(n.agent, (otherAgents.get(n.agent) ?? 0) + 1);
    else if (have.has(noteKey(n))) known++;
    else return have.add(noteKey(n));
    return false;
  });
  const decisions = data.decisions.filter((d) => (decided.has(d.decision) ? (known++, false) : decided.add(d.decision)));
  return { notes, decisions, known, otherAgents };
}

/** Add them, in this checkout. A note whose file is different here is then marked as maybe outdated, like any other. */
export function importMemory(db: Db, worktree: string, plan: ImportPlan): void {
  transaction(db, () => {
    const note = db.prepare(
      "INSERT INTO memories (kind, text, why, files, agent_id, session, worktree, goal_seq, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?)",
    );
    const seqs = new Map<string, number>();
    for (const n of plan.notes) {
      // A size and time (used for very large files) mean nothing on another computer.
      const files = n.files.map((f) => ({ path: f.path, hash: f.hash.startsWith("unread:") ? fileHash(worktree, f.path) : f.hash }));
      seqs.set(n.id, Number(note.run(n.kind, n.text, n.why, JSON.stringify(files), n.agent, worktree, n.createdAt, n.updatedAt, n.closedAt).lastInsertRowid));
    }
    const goal = db.prepare("UPDATE memories SET goal_seq = ? WHERE seq = ?");
    for (const n of plan.notes) if (n.goal && seqs.has(n.goal)) goal.run(seqs.get(n.goal)!, seqs.get(n.id)!);
    const decision = db.prepare("INSERT INTO decisions (change_seq, decision, why, files, created_at) VALUES (NULL, ?, ?, ?, ?)");
    for (const d of plan.decisions) decision.run(d.decision, d.why, JSON.stringify(d.files), d.createdAt);
  });
}
