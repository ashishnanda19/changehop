import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

/**
 * changehop never stores secrets. Published text is checked against known
 * token formats, credential assignments, long random strings and the values
 * in the repo's .env files. A hit refuses the whole change; nothing is
 * silently redacted. The secret itself is never repeated in the message.
 */

export interface TextField {
  /** Field name as the agent wrote it, e.g. endpoints[0].response_shape */
  field: string;
  value: string;
}

export interface SecretFinding {
  field: string;
  kind: string;
}

const TOKEN_PATTERNS: Array<[string, RegExp]> = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["a Stripe key", /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["an API key (sk-...)", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}/],
  ["a JSON Web Token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["a password inside a URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/i],
];

const ASSIGNMENT =
  /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token|bearer|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"',;})\]]{6,})/gi;

/** Values that describe a type or a placeholder, not a real secret. */
function isPlaceholder(value: string): boolean {
  const v = value.replace(/[?|].*$/, "");
  return (
    /^(string|number|boolean|null|undefined|any|unknown|object|true|false|never)(\[\])?$/i.test(v) ||
    /^[<${*.]/.test(v) ||
    /^process\.env\./.test(v) ||
    /(example|placeholder|redacted|your[_-]?|changeme|dummy|<)/i.test(v) ||
    /^(.)\1+$/.test(v)
  );
}

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * A long token that mixes upper case, lower case and several digits with
 * high entropy. Paths (with "/") and lower-case hex such as git hashes are
 * deliberately not matched.
 */
function looksRandom(token: string): boolean {
  if (token.length < 32) return false;
  const digits = (token.match(/[0-9]/g) ?? []).length;
  const upper = (token.match(/[A-Z]/g) ?? []).length;
  const lower = (token.match(/[a-z]/g) ?? []).length;
  return digits >= 4 && upper >= 3 && lower >= 3 && entropy(token) >= 4.3;
}

/** Values from .env files that are worth protecting (not "development", not "3000"). */
function isSensitiveEnvValue(value: string): boolean {
  if (value.length < 8) return false;
  if (/^\d+$/.test(value) || /^(true|false|null)$/i.test(value)) return false;
  return value.length >= 16 || /[0-9]/.test(value) || /[^A-Za-z0-9]/.test(value);
}

const ENV_FILE = /^\.env(\..+)?$/;
const ENV_TEMPLATE = /\.(example|sample|template|dist)$/;

/** Private keys, keystores and direnv files, by name. */
const KEY_FILE = /^\.envrc$|\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)$/i;

/** A file whose contents changehop must never copy anywhere: .env files (not their templates) and keys. */
export function isSecretFile(path: string): boolean {
  const name = basename(path);
  return (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name)) || KEY_FILE.test(name);
}

/** Read secret-looking values from .env files at the top of each folder given. */
export function readEnvValues(dirs: string[]): string[] {
  return readEnvFiles(dirs).values;
}

/**
 * The same, plus the .env files that could not be read (relative to the
 * first folder), so a caller can say they were not checked.
 */
export function readEnvFiles(dirs: string[]): { values: string[]; unreadable: string[] } {
  const values = new Set<string>();
  const unreadable: string[] = [];
  for (const dir of new Set(dirs)) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!ENV_FILE.test(name) || ENV_TEMPLATE.test(name)) continue;
      const path = join(dir, name);
      let text: string;
      try {
        if (!statSync(path).isFile()) continue; // a folder, such as a Python virtualenv named .env
        text = readFileSync(path, "utf8");
      } catch {
        unreadable.push(relative(dirs[0]!, path) || name);
        continue;
      }
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=\s*(.*)$/);
        if (!m) continue;
        let value = m[1]!.trim();
        const quote = value[0];
        if (quote === '"' || quote === "'") {
          const end = value.indexOf(quote, 1);
          value = end > 0 ? value.slice(1, end) : value.slice(1);
        } else {
          value = value.replace(/\s+#.*$/, "");
        }
        if (isSensitiveEnvValue(value)) values.add(value);
      }
    }
  }
  return { values: [...values], unreadable };
}

/**
 * For text the person typed (a request), where refusing would lose it:
 * replace each secret-looking part with "[removed: looked like …]" and say
 * what was removed. Same patterns as findSecret.
 */
export function redactSecrets(text: string, envValues: string[] = []): { text: string; removed: string[] } {
  const removed: string[] = [];
  const mark = (kind: string) => {
    removed.push(kind);
    return `[removed: looked like ${kind}]`;
  };
  let out = text;
  for (const envValue of [...envValues].sort((a, b) => b.length - a.length)) {
    if (out.includes(envValue)) out = out.split(envValue).join(mark("a value from a .env file"));
  }
  for (const [kind, pattern] of TOKEN_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"), () => mark(kind));
  }
  out = out.replace(new RegExp(ASSIGNMENT.source, ASSIGNMENT.flags), (whole: string, name: string, value: string) =>
    isPlaceholder(value) ? whole : whole.slice(0, whole.length - value.length) + mark(`a value for "${name}"`),
  );
  out = out.replace(/[A-Za-z0-9_\-+=]{32,}/g, (token) => (looksRandom(token) ? mark("a long random string that looks like a key or token") : token));
  return { text: out, removed: [...new Set(removed)] };
}

export function findSecret(fields: TextField[], envValues: string[] = []): SecretFinding | null {
  for (const { field, value } of fields) {
    for (const [kind, pattern] of TOKEN_PATTERNS) {
      if (pattern.test(value)) return { field, kind };
    }
    for (const m of value.matchAll(ASSIGNMENT)) {
      if (!isPlaceholder(m[2]!)) return { field, kind: `a value for "${m[1]}"` };
    }
    for (const token of value.match(/[A-Za-z0-9_\-+=]{32,}/g) ?? []) {
      if (looksRandom(token)) return { field, kind: "a long random string that looks like a key or token" };
    }
    for (const envValue of envValues) {
      if (value.includes(envValue)) return { field, kind: "a value from a .env file" };
    }
  }
  return null;
}
