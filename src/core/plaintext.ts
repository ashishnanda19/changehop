/**
 * Text written by agents, or found in the repository, is only ever text.
 * Terminal control codes in it could erase or hide what an approval prompt
 * shows, and direction marks can make a line read differently from what it
 * is. They are taken out when text comes in (`cleanText`) and again before
 * anything is printed (`cleanForTerminal`), which also covers old databases,
 * file names and code from the repository.
 */

// C0 except tab and newline, DEL and C1; then the characters that reorder text.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
/** The colours changehop itself prints (src/cli/format.ts). */
const OWN_STYLE = /(\u001b\[(?:1|2|22|31|32|33|39)m)/;

export function cleanText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL, "");
}

export function cleanForTerminal(text: string): string {
  return text
    .split(OWN_STYLE)
    .map((piece, i) => (i % 2 ? piece : cleanText(piece)))
    .join("");
}

/** `cleanText` for every string in a tool's arguments or a hook's input. */
export function cleanDeep(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map(cleanDeep);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanDeep(v)]));
  return value;
}
