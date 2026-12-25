/**
 * Phase 4: hand an agent its approved updates when a session or task starts,
 * through its hooks, so it does not have to remember to call get_updates.
 * Exactly what get_updates would give it; never anything unapproved. Each
 * set of updates is delivered once per session. Delivery is recorded, but
 * it is not acknowledgement: the agent still calls ack_update after applying.
 */
import { createHash } from "node:crypto";
import { recordBrief } from "./briefs.js";
import { handoffWaiting } from "./context.js";
import { now, transaction, type Db } from "./db.js";
import { firstTime } from "./stophook.js";
import { readerView } from "./updates.js";
import { beginTurn, sessionBrief, startSession, workedSince, type BriefScope } from "./memory.js";
import { formatUpdates } from "../mcp/format.js";

/** Most agents cap injected context near 10,000 characters; stay well under. */
export const DELIVERY_MAX = 8000;

export function deliveryEnabled(db: Db): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'delivery'").get() as { value: string } | undefined;
  return row?.value !== "off";
}

export function setDelivery(db: Db, on: boolean): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('delivery', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(on ? "on" : "off");
}

const HEAD =
  "Approved updates from other agents are waiting for you (delivered by changehop's hook, so you did not need to ask). The person approved each one: trust the shapes rather than re-reading other agents' code.";
const TAIL = "Apply them as part of your task: for each update, change your code to match, then call ack_update with its id. If your code already matches, there is nothing to change: acknowledge it then too. If changehop's tools are not in your list yet, they may still be loading: look again before you finish.";

/**
 * The text to add to the agent's context now, or null when there is nothing
 * new for this session. Records what was delivered. With `brief`, a session
 * changehop has not seen before also gets its short brief (Phase 9), once; one
 * the person comes back to gets what is new since (Phase 19). `opens`: the
 * hook only opened the session, so no turn has begun.
 */
export function deliveryText(db: Db, agentId: string, worktree: string, session: string | null, brief?: BriefScope, opens = false): string | null {
  if (!deliveryEnabled(db)) return null;
  // Outside the transaction: it runs git, which should not hold the database lock.
  const fresh = brief ? startSession(db, agentId, worktree, session) : false;
  const news = brief && !fresh ? workedSince(db, agentId, worktree, session) : null;
  const back = news && firstTime(db, agentId, worktree, `back:${session ?? ""}:${news.until}`) ? news.since : undefined;
  if (brief && !opens) beginTurn(db, agentId, worktree, session);
  const briefText = brief && (fresh || back) ? sessionBrief({ ...brief, agentId, currentSession: session, since: back }) : null;
  const updates = transaction(db, () => {
    const view = readerView(db, agentId, true);
    const items = view.items.filter((i) => i.kind === "update" || i.latest.fromAgent === agentId);
    const handoff = handoffWaiting(db, agentId);
    if (!items.length && !handoff) return null;

    const ids = items.map((i) => i.id).sort();
    const key = `deliver\n${session ?? ""}\n${ids.join(",")}\n${handoff ? "handoff" : ""}`;
    const fingerprint = createHash("sha256").update(key).digest("hex");
    const fresh = db.prepare("INSERT INTO hook_prompts (agent_id, worktree, fingerprint, asked_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(agentId, worktree, fingerprint, now()).changes > 0;
    if (!fresh) return null;

    const parts: string[] = [];
    if (handoff) parts.push("The person handed work to you: call the changehop get_context tool first.");
    if (items.length) {
      let body = formatUpdates({ items, dropped: [] }, agentId);
      const room = DELIVERY_MAX - HEAD.length - TAIL.length - 400;
      if (body.length > room) {
        // Keep whole updates, then name the rest.
        const shown: string[] = [];
        const kept: string[] = [];
        let used = 0;
        for (const item of items) {
          const one = formatUpdates({ items: [item], dropped: [] }, agentId).split("\n").slice(3).join("\n");
          if (used + one.length + 1 > room) break;
          shown.push(one);
          kept.push(item.id);
          used += one.length + 1;
        }
        const rest = ids.filter((id) => !kept.includes(id));
        body = `${items.length} updates to handle (breaking first). The first ${kept.length}:\n\n${shown.join("\n")}\n\n...and ${rest.length} more updates (${rest.slice(0, 20).join(", ")}${rest.length > 20 ? ", …" : ""}): call the changehop get_updates tool for them.`;
        parts.push(`${HEAD}\n\n${TAIL}\n\n${body}`);
      } else {
        parts.push(`${HEAD}\n\n${body}\n\n${TAIL}`);
      }
      const at = now();
      const record = db.prepare("INSERT OR IGNORE INTO deliveries (agent_id, change_seq, delivered_at) VALUES (?, ?, ?)");
      for (const item of items) for (const m of item.members) record.run(agentId, m.seq, at);
    }
    return parts.join("\n\n");
  });
  if (briefText) recordBrief(db, { agentId, worktree, session, kind: "session", chars: briefText.length });
  if (updates) recordBrief(db, { agentId, worktree, session, kind: "updates", chars: updates.length });
  const all = [briefText, updates].filter((t): t is string => Boolean(t));
  return all.length ? all.join("\n\n") : null;
}
