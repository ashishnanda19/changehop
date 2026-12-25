/**
 * Which changed files belong to what the person asked, and which nothing in
 * the request points to (Phase 20). No model, and not the agent's word: the
 * request's words in a file's path or its changed lines, and what hangs
 * together with such a file through what changed. A rule of thumb, so the
 * rest is a question to the person and never called a fault.
 */
import { basename, dirname } from "node:path";
import { tryGit } from "./git.js";

/** Words that say nothing about which file is meant. */
const EVERYDAY = "the and for with into onto from this that these those then them they there here have has had are was were been being will would can could should shall may might must not but nor yet its our your you please now also just only more most less some any all every each both other another same such like want wants need needs make makes made making add adds added adding use uses used using get gets set sets let lets put new old good better best nice nicer clean cleaner tidy fix fixes fixed fixing change changes changed changing update updates updated updating create creates created write writes rewrite build builds built implement work works working thing things stuff way when where what which while who why how does did done doing show shows look looks looking still again sure okay yes continue next step code file files folder project app application page feature function functions class classes method variable line lines end";
/** Folders and endings half of every project shares. */
const COMMON_PATH = "src lib app apps pkg packages main index init mod js jsx ts tsx mjs cjs py go rs rb java kt cs php swift vue css scss html json yaml yml toml txt www public static";
/** Words every program is made of: they count in a path, not in changed lines. */
const IN_EVERY_CODE = "function return const value values type types name names string number boolean object array list item key data test tests import export default public private static async await null true false undefined void class interface struct error result response request index length console print self div span style text title label id props state render component module require include";
/** Names that turn up everywhere, so sharing one means nothing. */
const COMMON_NAME = /^(use(State|Effect|Memo|Ref|Callback|Context)|className|innerHTML|textContent|addEventListener|querySelector(All)?|getElementById|backgroundColor|fontSize|toString|forEach|statusCode|contentType|__init__|__name__|__main__)$/;

const words = (list: string) => new Set(list.split(" ").map(root));

/** "orders", "ordering" and "ordered" as "order". */
function root(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(x|ch|sh|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && /[^s]s$/.test(w)) w = w.slice(0, -1);
  if (w.length > 6 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 5 && w.endsWith("ed")) w = w.slice(0, -2);
  return w;
}

const EVERYDAY_WORDS = words(EVERYDAY);
const PATH_WORDS = words(COMMON_PATH);
const CODE_WORDS = words(IN_EVERY_CODE);

/** The words of a text, "itemCount" and "item_count" taken apart. */
function wordsOf(text: string): Set<string> {
  const parts = text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  return new Set(parts.filter((w) => w.length >= 3).map(root));
}

/** The same word, or one that starts with the other ("order", "orderline"). */
const alike = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

function shares(asked: Set<string>, found: Set<string>, ignore: Set<string>): boolean {
  for (const w of asked) {
    if (ignore.has(w)) continue;
    if (found.has(w)) return true;
    if (w.length >= 5) for (const f of found) if (alike(w, f)) return true;
  }
  return false;
}

/** The share of the project's files a word may be in and still say something. */
const RARE = 0.2;
const LINES_PER_FILE = 600;
const DIFF_MAX = 2 * 1024 * 1024;
/** More than this is not one piece of work: a pull, a checkout, generated code. */
const FILES_MAX = 400;

/** The added and removed lines of each file. */
function changedLines(worktree: string, from: string, to: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const diff = tryGit(worktree, ["diff-tree", "-r", "-p", "-U0", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, to])?.slice(0, DIFF_MAX) ?? "";
  let lines: string[] | null = null;
  let inHead = true;
  let old = "";
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) (lines = null), (inHead = true), (old = "");
    else if (inHead && l.startsWith("--- ")) old = l.slice(4).replace(/^a\//, "").replace(/\t$/, "");
    else if (inHead && l.startsWith("+++ ")) {
      const path = l === "+++ /dev/null" ? old : l.slice(4).replace(/^b\//, "").replace(/\t$/, "");
      out.set(path, (lines = []));
    } else if (l.startsWith("@@")) inHead = false;
    else if (!inHead && lines && lines.length < LINES_PER_FILE && /^[+-]/.test(l)) lines.push(l.slice(1));
  }
  return out;
}

const WORDS_MAX = 20;

/** The words that few of the project's files hold: one that is everywhere says nothing about a changed line. */
function rare(worktree: string, tree: string, asked: Set<string>): Set<string> {
  const total = tryGit(worktree, ["ls-tree", "-r", "--name-only", tree])?.split("\n").length ?? 0;
  const limit = Math.max(4, total * RARE);
  const held = (w: string) => tryGit(worktree, ["grep", "-l", "-i", "-I", "-F", "-e", w, tree])?.split("\n").length ?? 0;
  return new Set([...asked].filter((w) => !CODE_WORDS.has(w)).slice(0, WORDS_MAX).filter((w) => held(w) <= limit));
}

const DECLARES = /\b(?:function|class|interface|type|enum|struct|trait|const|let|var|def|fn|func|fun|record|table|module|protocol)\s+["'`]?([A-Za-z_$][\w$]{3,})/gi;
const KEY = /["']?\b([A-Za-z_]\w*(?:[a-z][A-Z]|_[a-z])\w*)["']?\s*\??:/g;
const ROUTE = /["'`](\/[\w\-/{}:$.]{3,})["'`]/g;
const NAME = /[A-Za-z_$][\w$]{3,}/g;
const IMPORT = /\b(?:from|import|require|include|use|using)\b/;
const QUOTED = /["'`<]([@\w][\w@./\-]*)["'`>]/g;
const PACKAGE = /^\s*["']?(@?[\w][\w./@\-]*)["']?\s*(?:[:=]|[<>~^]=?|v?\d|$)/;

const MANIFESTS: Record<string, string[]> = {
  "package.json": ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"],
  "pyproject.toml": ["poetry.lock", "uv.lock", "pdm.lock"],
  Pipfile: ["Pipfile.lock"],
  "Cargo.toml": ["Cargo.lock"],
  "go.mod": ["go.sum"],
  Gemfile: ["Gemfile.lock"],
  "composer.json": ["composer.lock"],
  "Package.swift": ["Package.resolved"],
  "requirements.txt": [],
};

/** "money" for src/money.ts and test/money.test.ts; null for names like index. */
function stemOf(file: string): string | null {
  const s = basename(file).split(".")[0]!.replace(/^test_|_(test|spec)$|(?<=[a-z])Tests?$/g, "");
  return s.length < 3 || PATH_WORDS.has(s.toLowerCase()) ? null : s;
}

interface Piece {
  file: string;
  stem: string | null;
  /** Names, keys and routes that a changed line brings or takes away. */
  brings: Set<string>;
  /** Every name in the changed lines. */
  names: Set<string>;
  /** What changed import lines name: whole ("big.js"), and the last part without its ending ("money"). */
  imports: Set<string>;
  /** For a manifest: packages on changed lines. */
  packages: Set<string>;
}

function piece(file: string, lines: string[]): Piece {
  const p: Piece = { file, stem: stemOf(file), brings: new Set(), names: new Set(), imports: new Set(), packages: new Set() };
  const manifest = Object.hasOwn(MANIFESTS, basename(file));
  for (const l of lines) {
    if (l.length > 2000) continue; // minified
    for (const re of [DECLARES, KEY, ROUTE]) for (const m of l.matchAll(re)) if (!COMMON_NAME.test(m[1]!) && !CODE_WORDS.has(root(m[1]!.toLowerCase()))) p.brings.add(m[1]!);
    for (const m of l.matchAll(NAME)) p.names.add(m[0]);
    for (const m of l.matchAll(ROUTE)) p.names.add(m[1]!);
    if (IMPORT.test(l)) {
      for (const m of l.matchAll(QUOTED)) p.imports.add(m[1]!).add(basename(m[1]!).split(".")[0]!);
      for (const m of l.matchAll(/\b(?:from|import|use|using)\s+([\w.:]+)/g)) for (const part of m[1]!.split(/[.:]+/)) p.imports.add(part);
    }
    if (manifest) {
      const name = l.match(PACKAGE)?.[1];
      if (name) p.packages.add(name);
    }
  }
  return p;
}

const meets = (a: Set<string>, b: Set<string>) => {
  for (const x of a) if (b.has(x)) return true;
  return false;
};

/** Do two changed files hang together through what changed in them? */
function together(a: Piece, b: Piece): boolean {
  if (a.stem && b.stem && a.stem === b.stem) return true;
  for (const [x, y] of [[a, b], [b, a]] as const) {
    if (meets(x.brings, y.names)) return true;
    if (x.stem && y.imports.has(x.stem)) return true;
    if (meets(x.packages, y.imports)) return true;
    if (MANIFESTS[basename(x.file)]?.includes(basename(y.file)) && (dirname(x.file) === dirname(y.file) || dirname(y.file) === ".")) return true;
  }
  return false;
}

export interface ScopeInput {
  worktree: string;
  from: string;
  to: string;
  files: string[];
  /** What the person asked, in their words. */
  requests: string[];
}

export interface Scope {
  /** False when no file fits the request at all, so nothing can be said about any. */
  known: boolean;
  /** Files nothing in the request points to. */
  asks: string[];
}

export function outside({ worktree, from, to, files, requests }: ScopeInput): Scope {
  const unknown: Scope = { known: false, asks: [] };
  const text = requests.join("\n");
  const asked = new Set([...wordsOf(text)].filter((w) => !EVERYDAY_WORDS.has(w)));
  if (!files.length || files.length > FILES_MAX) return unknown;
  const lines = changedLines(worktree, from, to);
  const named = (file: string) => {
    const at = text.indexOf(basename(file));
    return at >= 0 && !/[\w-]/.test(text[at - 1] ?? "") && !/[\w-]/.test(text[at + basename(file).length] ?? "");
  };
  // A file named in full ("src/index.js") says which one is meant: its folder is then not a word of its own.
  const paths = [...text.matchAll(/[\w.\-@/]*\/[\w.\-@/]+/g)].map((m) => m[0]);
  const inPathOnly = wordsOf(paths.filter((p) => files.some((f) => f.endsWith(p.replace(/^\.?\//, "")))).join(" "));
  const loose = new Set([...asked].filter((w) => !inPathOnly.has(w)));

  const telling = rare(worktree, from, loose);
  const inside = new Set(files.filter((f) => named(f) || shares(loose, wordsOf(f), PATH_WORDS) || shares(telling, wordsOf((lines.get(f) ?? []).join("\n")), CODE_WORDS)));
  if (!inside.size) return unknown;
  const pieces = new Map(files.map((f) => [f, piece(f, lines.get(f) ?? [])]));
  let open = files.filter((f) => !inside.has(f));
  for (let more = [...inside]; more.length && open.length; ) {
    const reached = open.filter((f) => more.some((m) => together(pieces.get(m)!, pieces.get(f)!)));
    for (const f of reached) inside.add(f);
    open = open.filter((f) => !inside.has(f));
    more = reached;
  }
  return { known: true, asks: open };
}
