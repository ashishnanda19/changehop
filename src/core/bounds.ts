/**
 * What a job's one yes did not allow (Phase 24), read from the diff by code.
 * It errs on the side of a question, but words that ordinary code is full of
 * (role, token, session, delete) do not count by themselves.
 */
import { basename } from "node:path";
import { fileAt, tryGit } from "./git.js";
import { isTestFile } from "./languages.js";
import { isSecretFile } from "./secrets.js";
import { andList } from "./words.js";

export const OFF = {
  packages: "new packages",
  database: "changes to the database's structure",
  deleting: "deleting data",
  login: "login and permissions",
  payments: "payments",
  secrets: "secrets and .env files",
} as const;
export type Allowed = keyof typeof OFF;
export const ALLOWABLE = Object.keys(OFF) as Allowed[];

const LOCKFILE = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|pipfile\.lock|go\.sum|cargo\.lock|gemfile\.lock|composer\.lock|mix\.lock)$/i;
const MANIFEST = /^(requirements[\w.-]*\.txt|pipfile|pyproject\.toml|setup\.py|go\.mod|cargo\.toml|gemfile|pom\.xml|build\.gradle(\.kts)?|composer\.json|mix\.exs|packages\.config|[\w.-]+\.csproj)$/i;
const DEPENDENCIES = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions"];
const SCHEMA_FILE = /(^|\/)(migrations?|migrate|alembic)\/|\.sql$|\.prisma$|(^|\/)db\/schema\.rb$/i;
/** Not code or data that runs: words in them do nothing. */
const PROSE = /\.(md|mdx|txt|rst|adoc|svg|png|jpe?g|gif|webp|ico)$/i;

const LINES: Array<[Allowed, RegExp]> = [
  ["database", /\b(create|alter|drop)\s+(table|index|database|schema)\b/i],
  ["deleting", /\bdelete\s+from\b|\btruncate\s+(table\s+)?\w+|\bdrop\s+(table|database)\b|\.delete(Many|One|All)\b|\.destroy(_all|All)?\(|\.delete\(\s*["'`]\/|\bmethod:\s*["'`]DELETE|\bDELETE\s+\/|\brm\s+-\w*r|\brmSync\(|\bunlink(Sync)?\(|\brmtree\(/i],
  ["login", /\b(passw(or)?d|passphrase|oauth2?|jwt|saml|bcrypt|argon2|authenticat\w*|authori[sz](e|ed|es|ation)|log ?in|logout|log ?out|sign ?in|sign ?up|rbac)\b/],
  ["payments", /\b(stripe|paypal|braintree|billing|payment intents?|payment methods?|credit cards?|card numbers?|cvv|cvc|iban|refunds?)\b/],
  ["secrets", /\b(api ?keys?|secret keys?|private keys?|client secrets?|credentials)\b/],
];
const PATHS: Array<[Allowed, RegExp]> = [
  ["login", /\b(auth|oauth|login|logout|log in|signin|sign in|signup|sign up|passwords?|permissions?)\b/],
  ["payments", /\b(payments?|billing|stripe|paypal|checkout)\b/],
  ["secrets", /\b(secrets?|credentials?)\b/],
];

/** `passwordHash` and `api_key` read as words. */
const words = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./]+/g, " ").toLowerCase();
/** Only code: a comment about logging in does nothing. */
const withoutComments = (line: string) => line.replace(/^\s*(\/\/|#|\*|\/\*|--|<!--).*$/, "").replace(/\s\/\/.*$/, "");

function addedLines(cwd: string, from: string, to: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let lines: string[] | null = null;
  for (const l of (tryGit(cwd, ["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-color", "--no-renames", "-U0", from, to]) ?? "").split("\n")) {
    if (l.startsWith("diff --git ")) lines = null;
    else if (!lines && l.startsWith("+++ b/")) out.set(l.slice(6).replace(/\t$/, ""), (lines = []));
    else if (lines && l.startsWith("+")) lines.push(l.slice(1));
  }
  return out;
}

function packagesChanged(cwd: string, from: string, to: string, file: string): string[] {
  const read = (at: string): Record<string, unknown> => {
    try {
      return JSON.parse(fileAt(cwd, at, file) ?? "{}") as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const [a, b] = [read(from), read(to)];
  return DEPENDENCIES.flatMap((k) => {
    const [x, y] = [(a[k] ?? {}) as Record<string, unknown>, (b[k] ?? {}) as Record<string, unknown>];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((n) => JSON.stringify(x[n]) !== JSON.stringify(y[n]));
  });
}

export interface Bounds {
  /** Folders the step may change; none means anywhere. */
  folders: string[];
  allow: Allowed[];
}

/** One sentence for each thing the work did that was not allowed. `leftOut`: files with secrets that were not committed. */
export function outOfBounds(cwd: string, from: string, to: string, files: string[], { folders, allow }: Bounds, leftOut: string[] = []): string[] {
  const outside = folders.length ? files.filter((f) => !folders.some((d) => f.startsWith(`${d}/`))) : [];
  const out = outside.length ? [`${andList(outside.slice(0, 5))}${outside.length > 5 ? ` and ${outside.length - 5} more` : ""} ${outside.length === 1 ? "is" : "are"} outside ${andList(folders.map((d) => `${d}/`))}, and the person did not allow that.`] : [];
  const found = new Map<Allowed, string>();
  const add = (kind: Allowed, where: string) => {
    if (!allow.includes(kind) && !found.has(kind)) found.set(kind, where);
  };
  for (const f of leftOut) add("secrets", f);
  const added = addedLines(cwd, from, to);
  for (const f of files) {
    const name = basename(f);
    if (name === "package.json") {
      const names = packagesChanged(cwd, from, to, f);
      if (names.length) add("packages", `${f} (${andList(names.slice(0, 4))})`);
    } else if (LOCKFILE.test(name) || MANIFEST.test(name)) add("packages", f);
    if (SCHEMA_FILE.test(f)) add("database", f);
    if (isSecretFile(f)) add("secrets", f);
    if (isTestFile(f) || PROSE.test(f) || LOCKFILE.test(name)) continue;
    for (const [kind, re] of PATHS) if (re.test(words(f))) add(kind, f);
    for (const raw of added.get(f) ?? []) {
      const line = withoutComments(raw);
      for (const [kind, re] of LINES) if (re.test(line) || (kind !== "deleting" && re.test(words(line)))) add(kind, `${f} ("${line.trim().slice(0, 80)}")`);
    }
  }
  return [...out, ...[...found].map(([kind, where]) => `${where}: this touches ${OFF[kind]}, and the person did not allow that for this job.`)];
}
