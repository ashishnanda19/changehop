/**
 * Every decision is asked twice: once for the sentence on the page, and once
 * more when the person says yes, so that reading slowly does not use up the
 * core's two minutes. A different sentence by then means nothing is done.
 */
import type { Begun, Done } from "./types.js";

export type Call = <T>(name: string, project: string | null, params: Record<string, unknown>) => Promise<T>;

export interface Question {
  project: string;
  action: string;
  params: Record<string, unknown>;
  nonce: string;
  say: string;
  /** Whether the passphrase is needed. */
  passphrase: boolean;
  begun: Begun;
}

export async function ask(call: Call, project: string, action: string, params: Record<string, unknown>): Promise<Question> {
  const begun = await call<Begun>("begin", project, { action, params });
  return { project, action, params, nonce: begun.nonce, say: begun.say, passphrase: begun.passphrase, begun };
}

export async function answer(call: Call, shown: Question, passphrase: string, prove: ((begun: Begun) => Promise<Record<string, unknown>>) | null = null): Promise<{ done: Done } | { again: Question }> {
  const now = await ask(call, shown.project, shown.action, shown.params);
  if (now.say !== shown.say) return { again: now };
  const proof = prove ? await prove(now.begun) : {};
  return { done: await call<Done>("confirm", null, { ...proof, nonce: now.nonce, say: now.say, ...(passphrase ? { passphrase } : {}) }) };
}
