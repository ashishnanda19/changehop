/**
 * The page's way to changehop (src/phone/server.ts). It decides nothing: every
 * answer, and every sentence the person confirms, comes from the core.
 */
import type { Begun, Trouble } from "./types.js";

export type * from "./types.js";

/** What went wrong and what to do, in changehop's own words. */
export class CoreError extends Error {
  constructor(readonly trouble: Trouble) {
    super(trouble.problem);
  }
}

const PROTOCOL = 1;
const GONE: Trouble = { problem: "changehop is not running any more.", next: "Run `changehop phone` on your computer to see why." };
let last = 0;

/** How this page's person got in. The phone's page (src/phone) sets its own. */
export const door: {
  /** What to say when nothing answers. */
  gone: Trouble;
  /** Proof for one yes, besides the sentence itself: the phone signs. */
  prove: ((begun: Begun) => Promise<Record<string, unknown>>) | null;
  /** The core says that this page may not see anything now. */
  locked: () => void;
} = { gone: GONE, prove: null, locked: () => undefined };
let token = "";

export async function call<T>(name: string, project: string | null = null, params: Record<string, unknown> = {}, isQuiet = false): Promise<T> {
  token ||= document.querySelector<HTMLMetaElement>('meta[name="changehop-token"]')?.content ?? "";
  let reply: Response;
  try {
    reply = await fetch("api", { method: "POST", headers: { "content-type": "application/json", "x-changehop-token": token }, body: JSON.stringify({ id: ++last, call: name, project, params, ...(isQuiet ? { quiet: true } : {}) }) });
  } catch {
    throw new CoreError(door.gone);
  }
  if (!reply.ok) throw new CoreError({ problem: await reply.text(), next: "" });
  const answer = (await reply.json()) as ({ ok: true; result: T } | { ok: false; error: Trouble }) & { locked?: boolean };
  if (answer.locked && !["hello", "begin", "confirm"].includes(name)) door.locked();
  if (!answer.ok) throw new CoreError(answer.error);
  return answer.result;
}

export const hello = () => call<{ core: string }>("hello", null, { protocol: PROTOCOL });

/** Calls back when something changed in a project, and when the connection comes or goes. */
export function listen(on: { changed: () => void; connected: (yes: boolean) => void }): () => void {
  const stream = new EventSource("events");
  stream.onopen = () => on.connected(true);
  stream.onerror = () => on.connected(false);
  stream.onmessage = () => on.changed();
  return () => stream.close();
}

export const troubleOf = (e: unknown): Trouble => (e instanceof CoreError ? e.trouble : { problem: "The page could not show this.", next: "Reload it." });
