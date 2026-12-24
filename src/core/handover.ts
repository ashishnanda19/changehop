/**
 * Phase 10: how an approved change reaches each agent, and why a change
 * still waits for the person, each in one plain sentence.
 */
import { ADAPTERS, typedName } from "../adapters/index.js";
import { getMode, listDecisions } from "./auto.js";
import { contradicted, type Change } from "./changes.js";
import { contradictions, type Contradiction } from "./contradictions.js";
import type { Db } from "./db.js";
import { deliveryEnabled } from "./delivery.js";
import { runnerReady, termsAccepted, type Readiness } from "./runs.js";
import { andList } from "./words.js";

type Env = Readonly<Record<string, string | undefined>>;

const readiness = new Map<string, { at: number; ready: Readiness }>();
const READY_MS = 60_000;

/** runnerReady, asked at most once a minute: it starts the agent's CLI to see how it is signed in. */
function readyNow(db: Db, agentId: string, env: Env): Readiness | null {
  const adapter = ADAPTERS.find((a) => a.id === agentId);
  if (!adapter) return null;
  const key = [agentId, env.PATH, env.HOME].join("\n");
  const hit = readiness.get(key);
  if (hit && Date.now() - hit.at < READY_MS) return hit.ready;
  const ready = runnerReady(adapter, env, db);
  readiness.set(key, { at: Date.now(), ready });
  return ready;
}

export interface Route {
  /** automatic: changehop starts it; run: the person can; waits: neither, so it gets the change when next used. */
  how: "automatic" | "run" | "waits";
  /** Follows the agent's name: "you can start it on its own branch: ...". */
  text: string;
}

/** How `agentId` gets a change (one change, or changes in general without an id). `automatic`: approved by automatic mode. */
export function routeTo(db: Db, agentId: string, env: Env, opts: { id?: string; automatic?: boolean } = {}): Route {
  const it = opts.id ?? "a change";
  const adapter = ADAPTERS.find((a) => a.id === agentId);
  const hooks = Boolean(adapter?.deliver) && deliveryEnabled(db);
  const next = hooks ? `its hook hands ${it} over the next time you use it` : `it gets ${it} when it calls get_updates`;
  const ready = readyNow(db, agentId, env);
  if (!adapter || !ready) return { how: "waits", text: `changehop cannot start it (it was connected by hand); ${next}.` };
  if (!ready.ok) return { how: "waits", text: `changehop cannot start it (${ready.short}); ${next}.` };
  if (opts.automatic && termsAccepted(db, agentId)) return { how: "automatic", text: "changehop starts it on its own branch and runs your commands." };
  return { how: "run", text: `you can start it on its own branch with \`changehop run ${typedName(adapter)}${opts.id ? ` ${opts.id}` : ""}\`; otherwise ${next}.` };
}

const agentName = (db: Db, id: string) => (db.prepare("SELECT display_name FROM agents WHERE id = ?").get(id) as { display_name: string } | undefined)?.display_name ?? id;

/** "c1 from <agent> about GET /api/users/:id": what a change contradicts. */
export function contradictsText(db: Db, list: readonly Contradiction[]): string {
  return andList(
    contradicted(list).map((c) => `${c.id} from ${agentName(db, c.fromAgent)} about ${andList([...new Set(list.filter((x) => x.other.seq === c.seq).map((x) => x.what))])}`),
  );
}

/** Why this pending change waits for the person: one sentence that follows "Why it waits: ". */
export function whyItWaits(db: Db, change: Change, against: readonly Contradiction[] = contradictions(db, change)): string {
  if (against.length) return `it contradicts ${contradictsText(db, against)}, so you have to choose.`;
  const asked = listDecisions(db, 20, change.seq).find((d) => d.action === "asked");
  if (asked) {
    const rules = (asked.detail?.rules as string[] | undefined) ?? [];
    const all = asked.reason.replace(/\.$/, "").split(/; it (?=[a-z])/).map((r, i) => (i ? r : r.replace(/^It /, "")));
    // A contradiction that is settled by now is no longer a reason.
    const left = rules[0] === "contradiction" ? all.slice(1) : all;
    if (!left.length) return "automatic mode left it for you because it contradicted another change, which is settled now.";
    const more = Math.max(rules.length - (rules[0] === "contradiction" ? 1 : 0), 1) - 1;
    return `automatic mode left it for you: it ${left[0]}${more ? `, and ${more} more reason${more === 1 ? "" : "s"}` : ""}.`;
  }
  if (getMode(db) === "automatic") return "it was published before automatic mode was turned on, so changehop did not decide it.";
  return "the project is in manual mode, so every change waits for your yes.";
}
