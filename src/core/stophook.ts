/**
 * What an agent's stop hook says when it stops: if the backend code in its
 * worktree changed and no published change says so, ask it to publish.
 * Asks once per set of changes, per agent and worktree, so it never loops.
 * The agent's input and output formats are in its adapter.
 */
import { createHash } from "node:crypto";
import { now, type Db } from "./db.js";
import type { GitCheck } from "./diffcheck.js";
import { BridgeError } from "./errors.js";
import { changedBetween, worktreeTree } from "./git.js";
import { notesThisSession, sessionChangedFiles, soloEnabled } from "./memory.js";
import { unlistedWarnings } from "./unlisted.js";
import { findUnpublished } from "./unpublished.js";
import { quoteRequest, workToReport } from "./work.js";

/** True the first time this agent is asked about this exact thing in this worktree. */
export function firstTime(db: Db, agentId: string, worktree: string, key: string): boolean {
  const fingerprint = createHash("sha256").update(key).digest("hex");
  return db.prepare("INSERT INTO hook_prompts (agent_id, worktree, fingerprint, asked_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(agentId, worktree, fingerprint, now()).changes > 0;
}

/**
 * New or removed packages, new variable names and schema files changed since
 * this session began, that no change published since then lists. Names only.
 */
function unlistedSince(db: Db, worktree: string, agentId: string, session: string | null): string[] {
  const s = db.prepare("SELECT started_at, start_tree FROM sessions WHERE agent_id = ? AND session = ? AND worktree = ?").get(agentId, session ?? "", worktree) as { started_at: string; start_tree: string | null } | undefined;
  const tree = s?.start_tree ? worktreeTree(worktree) : null;
  if (!s?.start_tree || !tree) return [];
  const changed = tree === s.start_tree ? [] : (changedBetween(worktree, s.start_tree, tree) ?? []);
  if (!changed.length) return [];
  const items = db
    .prepare("SELECT i.kind, i.name, i.renamed_from FROM change_items i JOIN changes c ON c.seq = i.change_seq WHERE c.created_at >= ? AND c.status != 'rejected'")
    .all(s.started_at) as Array<{ kind: string; name: string; renamed_from: string | null }>;
  const of = (kind: string) => items.filter((i) => i.kind === kind);
  const git: GitCheck = { warnings: [], baseCommit: s.start_tree, baseSeq: null, baseLabel: "this session began", changed, untracked: [] };
  return unlistedWarnings(worktree, git, {
    schema: of("schema"),
    dependencies: of("dependency"),
    env: of("env").map((i) => ({ name: i.name, ...(i.renamed_from ? { renamed_from: i.renamed_from } : {}) })),
  })
    .filter((w) => w.kind === "unlisted")
    .map((w) => w.message.replace(/, but the change .*$/, "."));
}

export function stopHookMessage(db: Db, root: string, worktree: string, agentId: string, session: string | null = null): string | null {
  const parts: string[] = [];
  // Solo mode: one agent at a time, so no other agent is waiting for a published change.
  const solo = soloEnabled(db);
  const found = solo ? { items: [], error: null, base: "" } : findUnpublished(db, root, worktree);
  if (found.error) throw new BridgeError(`changehop could not check for unpublished backend changes: ${found.error}`, "Run `changehop check` in a terminal to see the problem.");
  if (found.items.length) {
    const lines = found.items.map((i) => i.message);
    if (firstTime(db, agentId, worktree, lines.join("\n"))) {
      parts.push(
        [
          "changehop: The backend code changed, but no published change says so:",
          ...lines.map((l) => `- ${l}`),
          `(Compared with ${found.base}.)`,
          "",
          "If you made these changes, publish them now with the changehop publish_change tool: list each endpoint with its new request and response shapes, and the files you changed. The person approves it before other agents get it.",
          "If they need no publishing (nothing another agent uses changed), tell the person so; they can run `changehop accept`.",
        ].join("\n"),
      );
    }
  }
  const others = solo ? [] : unlistedSince(db, worktree, agentId, session);
  if (others.length && firstTime(db, agentId, worktree, others.join("\n"))) {
    parts.push(
      [
        "changehop: This session also changed things other agents may use, and no published change says so:",
        ...others.map((l) => `- ${l}`),
        "",
        "If you made these changes, publish them with publish_change: packages in dependencies, variables in env (the NAME only, never its value), tables in schema. If another agent does not need to know, leave it.",
      ].join("\n"),
    );
  }
  const work = workToReport(db, agentId, worktree);
  if (work && firstTime(db, agentId, worktree, `work:${work.request.id}:${work.files.join("\n")}`)) {
    parts.push(
      [
        `changehop: Files changed since the person's request ${work.request.id} ("${quoteRequest(work.request.text)}"), and you have not reported them: ${work.files.join(", ")}.`,
        `Before you stop, call the changehop report_work tool: say in plain English what you did, list the files, and give the request each change serves (${work.request.id}, or null for anything nobody asked for).`,
      ].join("\n"),
    );
  }
  // Memory (Phase 9): once per session, if it changed files and noted nothing.
  if (!notesThisSession(db, agentId, worktree, session)) {
    const changed = sessionChangedFiles(db, agentId, worktree, session);
    if (changed.length && firstTime(db, agentId, worktree, `progress:${session ?? ""}`)) {
      parts.push(
        [
          `changehop: This session changed ${changed.length === 1 ? "a file" : `${changed.length} files`} and saved no progress notes, so the next session would start without your reasons.`,
          "Before you stop, call the changehop save_progress tool once, briefly: the goal, what is done, what is left (next), decisions and why, approaches that failed, and open questions. Leave out what you do not know.",
        ].join("\n"),
      );
    }
  }
  if (!parts.length) return null;
  // Some programs load MCP servers in the background, after the first message is already being answered.
  parts.push("If changehop's tools are not in your list, they may have loaded after you began: look for them again now. If they are still missing, tell the person that this was not recorded.");
  return [...parts, "changehop will not ask again about these same changes."].join("\n\n");
}
