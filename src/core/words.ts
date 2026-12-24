/** "a", "a and b", "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "just now", "5 minutes ago", "3 hours ago", "4 days ago". */
export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

/** How long a brief is. Characters are exact; tokens depend on the model, so they are only an estimate. */
export function sizeText(chars: number): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const tokens = (perToken: number) => Math.max(10, Math.round(chars / perToken / 10) * 10);
  return `${n(chars)} characters, roughly ${n(tokens(4))} to ${n(tokens(3))} tokens`;
}

// Matching a task's words against file names, routes and text, loosely (stems, prefixes).
export const STOP = new Set(["the", "and", "for", "with", "add", "each", "new", "make", "from", "into", "this", "that", "page", "button", "feature", "api", "app", "use", "show", "list", "get", "set", "can", "should", "when"]);

export function stem(word: string): string {
  return word.length > 4 ? word.replace(/(ies)$/, "y").replace(/(es|s)$/, "") : word;
}

export function taskWords(task: string | null | undefined): string[] {
  if (!task) return [];
  return [...new Set(task.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem))];
}

export function matchesWords(text: string, words: string[]): boolean {
  const parts = text.toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length >= 3).map(stem);
  return words.some((w) => parts.some((p) => p === w || (w.length >= 4 && (p.startsWith(w) || w.startsWith(p)) && Math.min(p.length, w.length) >= 4)));
}
