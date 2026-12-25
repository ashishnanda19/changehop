/**
 * What the person said that settles something: sentences they typed to an
 * agent that make a rule or a choice. Fixed rules, no model. Used on earlier
 * conversations (core/learn.ts) and on requests nobody noted (core/observed.ts).
 */
import { cleanText } from "./plaintext.js";

export const TEXT_MAX = 240;
export const oneLine = (text: string) => cleanText(text).replace(/\s+/g, " ").trim();
export const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}]{2}/u.test(w)).length;

/** "Replace A with B", "switch from A to B", "use B instead of A": what was chosen, and what it replaced. */
export function choice(text: string): { from: string | null } | null {
  const tidy = (s: string | undefined) => {
    const phrase = (s ?? "").replace(/^(?:the|a|an|our|using)\s+/i, "").replace(/\s+(?:for|in|on|because|so|and|everywhere)\b.*$/i, "").replace(/[.,;:!"'`]+/g, "").trim();
    return /[a-z]{2}/i.test(phrase) && phrase.length >= 3 && phrase.split(/\s+/).length <= 4 ? phrase : null;
  };
  let m = /\breplac(?:e|es|ed|ing)\s+(.+?)\s+(?:with|by)\s+(.+)/i.exec(text) ?? /\b(?:switch(?:es|ed)?|migrat(?:e|es|ed)|mov(?:e|es|ed))\b.*?\bfrom\s+(.+?)\s+to\s+(.+)/i.exec(text) ?? /\bdrop(?:s|ped)?\s+(.+?)\s+in favou?r of\s+(.+)/i.exec(text);
  if (m) return tidy(m[2]) ? { from: tidy(m[1]) } : null;
  m = /\bus(?:e|es|ed|ing)\s+(.+?)\s+(?:instead of|rather than)\s+(.+)/i.exec(text);
  if (m) return tidy(m[1]) ? { from: tidy(m[2]) } : null;
  if (/\b(?:switch(?:es|ed)?|migrat(?:e|es|ed))\s+(?:\w+\s+){0,3}to\s+[\w"'`]/i.test(text) || /\bdecid(?:e|es|ed)\s+(?:to|on|that|against)\b/i.test(text)) return { from: null };
  return null;
}

/** Only the person's own words: no pasted blocks, code, quotes or what the app added. */
function ownWords(text: string): string {
  let out = cleanText(text).replace(/(```|~~~)[\s\S]*?(\1|$)/g, "\n");
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");
  }
  return out.replace(/^\s*>.*$/gm, "");
}

const RULE = /^(?:please\s+|also\s+|and\s+|but\s+)?(?:never|always|from now on|do not|don'?t(?!\s+(?:worry|know|think|understand|see|get|have|want|mind|like)\b))\s+\S/i;
const SETTLES = /\b(?:let'?s|we(?:'ll| will| should| must)?|i(?:'d like| want| would like| decided| prefer)(?: to| you to)?)\s+(?:use|go with|switch to|stick with|keep|drop|replace)\b|^(?:use|go with|switch to|stick with|keep)\s+\S/i;
const QUESTION = /\?\s*$|^(?:should|can|could|would|what|which|why|how|is|are|do|does|did|if|when)\b/i;

export function saidLines(typed: string): Array<{ kind: "decision" | "rule"; text: string }> {
  const own = ownWords(typed);
  if (own.length > 6000) return []; // Nobody types that much: it is pasted.
  return own.split("\n").flatMap((l) => l.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").split(/(?<=[.!?])\s+/)).flatMap((s): Array<{ kind: "decision" | "rule"; text: string }> => {
    const text = oneLine(s);
    if (text.length < 12 || text.length > TEXT_MAX || wordCount(text) < 4 || QUESTION.test(text)) return [];
    if (RULE.test(text)) return [{ kind: "rule", text }];
    return SETTLES.test(text) || choice(text) ? [{ kind: "decision", text }] : [];
  });
}
