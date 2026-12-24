/**
 * Phase 10: which agents a change affects. Decided by code, from the lanes
 * and a text search for the names in the change; no model is asked. A
 * change is withheld from an agent only when changehop can tell it does not
 * use it: anything it cannot tell is sent. The person sees the decision,
 * and why, before approving, and can override it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { draftsOf, formatId, type Change } from "./changes.js";
import { approvedOnSameThings, contradictions, thingsOf, type Thing } from "./contradictions.js";
import type { Db } from "./db.js";
import { languageOf } from "./languages.js";
import { LANES_FILE, laneOf, loadLanes } from "./lanes.js";
import { isDataPath } from "./location.js";
import { CODE_FILE, looksLikeServerCode } from "./routes.js";
import { isSecretFile } from "./secrets.js";
import { trustFilter } from "./approval.js";
import { SCHEMA_FILE } from "./unlisted.js";
import { worktreesOf } from "./unpublished.js";
import { andList } from "./words.js";

export interface Target {
  agentId: string;
  sent: boolean;
  /** Plain English, short: "frontend/app.js mentions GET /api/users/:id". */
  why: string;
}

const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 20_000;
const NOT_TEXT = /\.(png|jpe?g|gif|webp|avif|ico|icns|bmp|pdf|woff2?|ttf|otf|eot|mp[34]|mov|webm|wav|ogg|zip|gz|tgz|bz2|7z|jar|wasm|node|so|dylib|dll|exe|bin|sqlite3?|db|map)$/i;
const LOCKFILE = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|go\.sum|mix\.lock)$/;
/** changehop's own section in a shared instructions file: its words are not the project's. */
const OWN_SECTION = /<!-- (?:changehop|bridge):start[\s\S]*?<!-- (?:changehop|bridge):end -->/g;

/** Lowercase letters and digits only, so order-items, orderItems and order_items are one name. */
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

interface FileText {
  squashed: string;
  server: boolean;
}

const cache = new Map<string, { stamp: string; text: FileText }>();

/** null: too large to read. */
function readFile(full: string): FileText | null {
  const st = statSync(full);
  if (!st.isFile()) return { squashed: "", server: false };
  if (st.size > MAX_FILE_BYTES) return null;
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = cache.get(full);
  if (hit?.stamp === stamp) return hit.text;
  const raw = readFileSync(full, "utf8");
  // An agent's config that starts changehop names this computer's folders, not the project's code.
  const own = /(?:CHANGEHOP|BRIDGE)_AGENT/.test(raw);
  const text = { squashed: own ? "" : squash(raw.replace(OWN_SECTION, "")), server: looksLikeServerCode(raw) };
  if (cache.size > 5000) cache.clear();
  cache.set(full, { stamp, text });
  return text;
}

function searchable(file: string): boolean {
  if (isDataPath(file) || isSecretFile(file) || NOT_TEXT.test(file) || LOCKFILE.test(basename(file)) || file === LANES_FILE) return false;
  const dirs = file.split("/").slice(0, -1);
  return !dirs.some((d) => d === "node_modules" || (d.startsWith(".") && d !== ".github"));
}

interface ProjectFile {
  worktree: string;
  path: string;
}

/** Text files of every worktree the agents work in (not those of runs); null when there are too many to read. */
function projectFiles(db: Db, root: string): ProjectFile[] | null {
  const runs = new Set((db.prepare("SELECT worktree FROM agent_runs").all() as Array<{ worktree: string }>).map((r) => r.worktree));
  const out: ProjectFile[] = [];
  for (const { path: worktree } of worktreesOf(root)) {
    if (runs.has(worktree) || !existsSync(worktree)) continue;
    const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: worktree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    for (const path of new Set(listed.split("\0"))) if (path && searchable(path)) out.push({ worktree, path });
    if (out.length > MAX_FILES) return null;
  }
  return out;
}

const GENERIC_SEGMENT = /^(api|rest|graphql|v\d+)$/i;
const PARAMETER = /^(:|\{|<|\[|\*|\$)/;

/** The names to look for, squashed; empty when they are too short or too general to search for. */
function namesIn(thing: Thing): string[] {
  const singular = (name: string) => (name.length > 4 && name.endsWith("ies") ? name.slice(0, -3) : name.length > 3 && name.endsWith("s") ? name.slice(0, -1) : name);
  let names: string[];
  if (thing.endpoint) {
    const last = thing.endpoint.path.split("/").filter((s) => s && !PARAMETER.test(s) && !GENERIC_SEGMENT.test(s)).at(-1);
    names = last ? [singular(squash(last))] : [];
  } else {
    const item = thing.item!;
    names = [item.name, ...(item.renamedFrom ? [item.renamedFrom] : [])].map(squash);
    if (item.kind === "schema") names = names.map(singular);
  }
  return names.every((n) => n.length >= 3) ? names : [];
}

const isCode = (path: string) => CODE_FILE.test(path) || languageOf(path) !== null;

/** Could the code in these files use something new like this? Languages changehop cannot read count as yes. */
function couldUse(thing: Thing, lane: Array<ProjectFile & { text: FileText }>): boolean {
  const code = lane.filter((f) => isCode(f.path));
  const server = (f: (typeof code)[number]) => f.text.server || !CODE_FILE.test(f.path);
  if (thing.endpoint) return code.some((f) => !f.text.server);
  if (thing.item?.kind === "schema") return code.some(server) || lane.some((f) => SCHEMA_FILE.test(f.path));
  return code.length > 0;
}

/** package.json files a change lists whose folder holds, or is inside, one of these folders. */
function sharedManifest(change: Change, folders: string[]): string | null {
  return (
    change.files.find((file) => {
      if (basename(file) !== "package.json") return false;
      const dir = dirname(file);
      return dir === "." || folders.some((f) => f === dir || f.startsWith(`${dir}/`) || dir.startsWith(`${f}/`));
    }) ?? null
  );
}

/** Every other agent: does this change (with its drafts) go to it, and why. */
export function affected(db: Db, root: string, change: Change): Target[] {
  const agents = (db.prepare("SELECT id FROM agents ORDER BY rowid").all() as Array<{ id: string }>).map((a) => a.id);
  const others = agents.filter((id) => id !== change.fromAgent);
  const all = (why: string) => others.map((agentId) => ({ agentId, sent: true, why }));
  const { config, error } = loadLanes(root, agents);
  if (!config) return all(error ? `${LANES_FILE} is broken, so changehop cannot tell` : "no lanes are set, so changehop cannot tell whom it affects");

  const members = [...draftsOf(db, change.seq), change];
  const things = [...new Map(members.flatMap((m) => thingsOf(m)).map((t) => [t.key, t])).values()];
  if (!things.length) return all("it names no endpoint or other item to look for");
  let files: ProjectFile[] | null;
  try {
    files = projectFiles(db, root);
  } catch {
    return all("changehop could not list the project's files");
  }
  if (!files) return all(`the project has more than ${MAX_FILES} files, so changehop did not search it`);

  const listed = new Set(members.flatMap((m) => m.files));
  const earlier = members.flatMap((m) => approvedOnSameThings(db, m));
  const breaking = (key: string) => members.some((m) => thingsOf(m).some((t) => t.key === key && (t.endpoint?.breaking || t.item?.breaking)));
  const what = andList(things.slice(0, 3).map((t) => t.what)) + (things.length > 3 ? ` and ${things.length - 3} more` : "");
  const rivals = contradictions(db, change);
  const applied = db.prepare("SELECT 1 FROM acks WHERE agent_id = ? AND change_seq = ? AND auto_reason IS NULL");

  return others.map((agentId): Target => {
    const send = (why: string) => ({ agentId, sent: true, why });
    const folders = config.lanes.filter((l) => l.agent === agentId).map((l) => l.folder);
    if (!folders.length) return send("it has no lane, so changehop cannot tell");
    const known = earlier.find((c) => c.fromAgent === agentId || applied.get(agentId, c.seq) !== undefined);
    if (known) return send(`it ${known.fromAgent === agentId ? "published" : "applied"} ${known.id}, an earlier version`);
    const rival = rivals.find((x) => x.other.fromAgent === agentId);
    if (rival) return send(`its own ${rival.other.id} describes ${rival.what} too`);
    const undone = members.flatMap((m) => m.reverts).find((seq) => applied.get(agentId, seq) !== undefined);
    if (undone !== undefined) return send(`it applied ${formatId(undone)}, which this undoes`);
    const vague = things.find((t) => !namesIn(t).length);
    if (vague) return send(`the name in ${vague.what} is too short or too general to search for`);

    // Its lane first, then shared files: the best evidence is in its own folders.
    const lane: Array<ProjectFile & { text: FileText }> = [];
    const shared: typeof lane = [];
    let large: string | null = null;
    for (const f of files) {
      const owner = laneOf(config, f.path);
      if (owner && owner.agent !== agentId) continue;
      if (!owner && listed.has(f.path)) continue;
      let text: FileText | null;
      try {
        text = readFile(join(f.worktree, f.path));
      } catch {
        continue; // Deleted, but still in the index.
      }
      if (text) (owner ? lane : shared).push({ ...f, text });
      else large ??= f.path;
    }
    for (const thing of things) {
      const names = namesIn(thing);
      const found = [...lane, ...shared].find((f) => names.some((n) => f.text.squashed.includes(n)));
      if (found) return send(`${found.path} mentions ${thing.what}`);
    }
    if (large) return send(`${large} is too large to search, so changehop cannot tell`);
    if (things.some((t) => t.item?.kind === "dependency") && lane.some((f) => isCode(f.path))) {
      const manifest = members.map((m) => sharedManifest(m, folders)).find(Boolean);
      if (manifest) return send(`its code uses ${manifest} too`);
    }
    const added = things.filter((t) => t.item?.kind !== "dependency" && !breaking(t.key) && !earlier.some((c) => thingsOf(c).some((x) => x.key === t.key)));
    const where = andList(folders.map((f) => `${f}/`));
    if (added.length && !lane.length) return send(`${where} is empty, so changehop cannot tell`);
    const useful = added.find((t) => couldUse(t, lane));
    if (useful) return send(`${useful.what} is new, and its code could use it`);
    return { agentId, sent: false, why: `nothing in ${where} or the shared files mentions ${what}${added.length ? ", and it has no code that could use something new" : ""}` };
  });
}

/** What the person chose instead: every agent, or only these. */
export function chosenTargets(targets: readonly Target[], to: "all" | readonly string[]): Target[] {
  return targets.map((t) => {
    const sent = to === "all" || to.includes(t.agentId);
    return sent === t.sent ? t : { ...t, sent, why: sent ? "you chose to send it" : "you chose not to send it" };
  });
}

/** Record who gets an approved change, inside the approval's transaction. */
export function storeTargets(db: Db, change: Change, draftSeqs: readonly number[], targets: readonly Target[]): void {
  const put = db.prepare("INSERT INTO change_targets (change_seq, agent_id, sent, why) VALUES (?, ?, ?, ?) ON CONFLICT (change_seq, agent_id) DO UPDATE SET sent = excluded.sent, why = excluded.why");
  // An agent that gets this version also gets the earlier ones it was not sent, so a break in them is not lost.
  const before = approvedOnSameThings(db, change).filter((c) => c.fromAgent === change.fromAgent && c.seq !== change.seq);
  const release = db.prepare("UPDATE change_targets SET sent = 1, why = ? WHERE change_seq = ? AND agent_id = ? AND sent = 0");
  for (const t of targets) {
    for (const seq of [change.seq, ...draftSeqs]) put.run(seq, t.agentId, t.sent ? 1 : 0, t.why);
    if (t.sent) for (const c of before) release.run(`sent with ${change.id}`, c.seq, t.agentId);
  }
}

/** Who an approved change was sent to; empty when that was never decided, which means everyone. */
export function storedTargets(db: Db, seq: number): Target[] {
  return (db.prepare("SELECT agent_id, sent, why FROM change_targets WHERE change_seq = ? ORDER BY rowid").all(seq) as Array<{ agent_id: string; sent: number; why: string }>).map((r) => ({ agentId: r.agent_id, sent: r.sent === 1, why: r.why }));
}

/** Send an approved change, with its drafts and earlier versions, to an agent it was withheld from. */
export function sendTo(db: Db, change: Change, agentId: string): void {
  const drafts = draftsOf(db, change.seq).filter((d) => d.approvedAt);
  storeTargets(db, change, drafts.map((d) => d.seq), [{ agentId, sent: true, why: "you chose to send it" }]);
}

export function isSentTo(db: Db, seq: number, agentId: string): boolean {
  const row = db.prepare("SELECT sent FROM change_targets WHERE change_seq = ? AND agent_id = ?").get(seq, agentId) as { sent: number } | undefined;
  return row?.sent !== 0;
}

export interface Withheld {
  id: string;
  /** What it is about: "GET /api/users/:id". */
  what: string;
}

const WITHHELD_DAYS = 7;
const WITHHELD_MAX = 5;

/** Recent approved changes this agent was not sent, newest first, for the one line get_updates adds. */
export function withheldFrom(db: Db, agentId: string, load: (seqs: number[]) => Change[]): Withheld[] {
  const since = new Date(Date.now() - WITHHELD_DAYS * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT c.seq FROM change_targets t JOIN changes c ON c.seq = t.change_seq
       WHERE t.agent_id = ? AND t.sent = 0 AND c.status = 'approved' AND c.approved_at > ?
         AND NOT EXISTS (SELECT 1 FROM acks a WHERE a.agent_id = t.agent_id AND a.change_seq = c.seq)
       ORDER BY c.seq DESC`,
    )
    .all(agentId, since) as Array<{ seq: number }>;
  if (!rows.length) return [];
  const trusted = trustFilter(db);
  const seqs = rows.map((r) => r.seq).filter(trusted).slice(0, WITHHELD_MAX);
  return load(seqs).map((c) => {
    const things = thingsOf(c).map((t) => t.what);
    return { id: c.id, what: things.length ? `${things[0]}${things.length > 1 ? ` and ${things.length - 1} more` : ""}` : c.summary.slice(0, 80) };
  });
}
