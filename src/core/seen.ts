/**
 * Phase 11: when the person last looked. Only their own "I have seen this"
 * moves it: a page left open, or refreshing by itself, is not looking.
 */
import { now, type Db } from "./db.js";
import { BridgeError } from "./errors.js";

export function lastLooked(db: Db): string | null {
  return (db.prepare("SELECT value FROM settings WHERE key = 'last_looked'").get() as { value: string } | undefined)?.value ?? null;
}

/** Everything up to `at` has been seen. Never moves back, or into the future. */
export function markLooked(db: Db, at: string): void {
  const time = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(at) ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) throw new BridgeError(`"${at}" is not a time changehop wrote.`, "Reload the page and press the button again.");
  const current = now();
  const value = at > current ? current : new Date(time).toISOString();
  const before = lastLooked(db);
  if (before !== null && before >= value) return;
  db.prepare("INSERT INTO settings (key, value) VALUES ('last_looked', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(value);
}
