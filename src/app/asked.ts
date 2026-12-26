/**
 * The Mac app's Asked and done screen (SPEC.md, Phase 13, step 13d): each
 * request with what the agent says it did, what git shows for it, and what
 * nobody asked for. Built from the same view as `changehop requests`; it says
 * what git shows and never that something is done, which changehop cannot know.
 */
import { listChanges, type Change } from "../core/changes.js";
import type { Db } from "../core/db.js";
import { andList } from "../core/words.js";
import { checkoutChanges, workView, type AgentWork, type RequestView, type WorkItem } from "../core/work.js";

export const MAX_ASKED = 100;

export interface AskedResult {
  /** said: reported for this request. extra: reported as nobody's request. unsaid: changed, and the agent did not say why. */
  kind: "said" | "extra" | "unsaid";
  text: string;
  tag: string;
  files: Array<{ path: string; confirmed: boolean | null }>;
  /** The agent's change that names one of the same files. */
  change: string | null;
  /** Words to paste to the agent, for work nobody asked for. */
  undo: string | null;
}

export interface Asked {
  id: string;
  agent: { id: string; name: string };
  text: string;
  /** changehop: it started this agent itself. */
  by: "person" | "changehop";
  source: "hook" | "typed";
  redacted: boolean;
  createdAt: string;
  state: "reported" | "extra" | "unsaid" | "open" | "nothing";
  tag: string;
  results: AskedResult[];
}

function gitTag(item: WorkItem): string {
  if (!item.files.length) return "No files named";
  if (item.files.some((f) => f.confirmed === null)) return "Git cannot tell";
  if (item.files.every((f) => f.confirmed)) return "Git shows the change";
  return item.files.some((f) => f.confirmed) ? "Git shows only part of it" : "Git shows no change";
}

/** The newest change this agent published for this request that names one of the files. */
function changeFor(changes: Change[], q: RequestView, until: string | null, paths: string[]): string | null {
  const found = changes.filter((c) => c.fromAgent === q.agentId && c.createdAt >= q.createdAt && (until === null || c.createdAt < until) && c.files.some((f) => paths.includes(f)));
  return found.sort((a, b) => b.seq - a.seq)[0]?.id ?? null;
}

function undoMessage(item: WorkItem, change: string | null): string {
  const files = item.files.map((f) => f.path);
  return [
    `Please undo this, I did not ask for it: ${item.did.replace(/\.$/, "")}${files.length ? ` (${andList(files)})` : ""}.`,
    "Undo only that, keep the work I did ask for, and tell me what you changed.",
    ...(change ? [`You published it with changehop as ${change}: if other agents may already have it, publish the change back too.`] : []),
  ].join(" ");
}

function rows(work: AgentWork, changes: Change[]): Asked[] {
  // Newest first, as workView gives them.
  return work.requests.map((q, i) => {
    const until = work.requests[i - 1]?.createdAt ?? null;
    const extra = work.unasked.filter((u) => u.reportedAt >= q.createdAt && (until === null || u.reportedAt < until));
    const unsaid = work.flags.filter((f) => f.kind === "unreported" && f.request === q.id).map((f) => f.file!);
    const results: AskedResult[] = [
      ...q.items.map((it) => ({ kind: "said" as const, text: it.did, tag: gitTag(it), files: it.files, change: changeFor(changes, q, until, it.files.map((f) => f.path)), undo: null })),
      ...extra.map((it) => {
        const change = changeFor(changes, q, until, it.files.map((f) => f.path));
        return { kind: "extra" as const, text: it.did, tag: "Not asked for", files: it.files, change, undo: undoMessage(it, change) };
      }),
      ...(unsaid.length ? [{ kind: "unsaid" as const, text: `${work.name} did not explain ${unsaid.length === 1 ? "this file" : `these ${unsaid.length} files`}`, tag: "Not explained", files: unsaid.map((path) => ({ path, confirmed: true })), change: changeFor(changes, q, until, unsaid), undo: null }] : []),
    ];
    const nothing = work.flags.some((f) => f.kind === "no-work" && f.request === q.id);
    const [state, tag]: [Asked["state"], string] = extra.length
      ? ["extra", `${extra.length} extra`]
      : q.items.length
        ? unsaid.length ? ["unsaid", `${unsaid.length} unexplained`] : ["reported", "Reported"]
        : unsaid.length
          ? ["unsaid", "Not explained"]
          : nothing ? ["nothing", "No work"] : ["open", "Not reported yet"];
    return { id: q.id, agent: { id: work.agentId, name: work.name }, text: q.text, by: q.by, source: q.source, redacted: q.redacted, createdAt: q.createdAt, state, tag, results };
  });
}

/** Every agent's requests together, newest first; and files that changed in a checkout agents share, which none of them reported. */
export function askedView(db: Db, worktrees: string[]): { asked: Asked[]; older: number; unattributed: Array<{ worktree: string; files: string[] }> } {
  const changes = listChanges(db);
  const work = workView(db);
  const reported = new Set(work.flatMap((w) => [...w.unasked, ...w.requests.flatMap((q) => q.items)]).flatMap((i) => i.files.map((f) => f.path)));
  const unattributed = worktrees.map((worktree) => ({ worktree, files: checkoutChanges(db, worktree).unattributed.filter((f) => !reported.has(f)) })).filter((w) => w.files.length);
  const all = work.flatMap((w) => rows(w, changes)).sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)));
  return { asked: all.slice(0, MAX_ASKED), older: Math.max(all.length - MAX_ASKED, 0), unattributed };
}
