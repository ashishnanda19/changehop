/**
 * `changehop app serve` (SPEC.md, Phase 13, section 4): the Mac app's way into
 * the core. JSON lines over the pipes of a child process; no port is opened.
 *
 * Any program could start this process, so it never does more than the
 * command line lets an agent's shell do until a person has proved to be
 * there: `begin` gives a one-time challenge, and `confirm` takes the
 * signature the Secure Enclave made after Touch ID or the Mac password.
 * Unlocking once lets this one process read what waits; every approval, and
 * everything else that changes what agents get, is signed for itself.
 *
 * The phone (Phase 26) signs like the Mac app, with the passkey it was paired
 * with. It may do only what src/app/phone.ts names, sees only the projects it
 * is on for, and before the unlock it sees nothing at all.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { adaptersFor } from "../adapters/index.js";
import { dryRun } from "../adapters/write.js";
import { approvalKey } from "../core/approval.js";
import { fingerprint, macKey, pairingOf, signedBy } from "../core/appkey.js";
import { appShows, appStops, openNotices, takeNotice, type Notice } from "../core/appnotices.js";
import { getMode, setMode, stopAutomatic } from "../core/auto.js";
import { turnCaptureOff, turnCaptureOn } from "../core/capture.js";
import { openDatabase, type Db } from "../core/db.js";
import { addDecision } from "../core/decisions.js";
import { deliveryEnabled } from "../core/delivery.js";
import { BridgeError, describeError } from "../core/errors.js";
import { agentSteps, ensureGitignored, init } from "../core/init.js";
import { forgetProject, listProjects, rememberProject } from "../core/install.js";
import { dataDirOf, findMainRoot, findWorktree, resolveLocation } from "../core/location.js";
import { keepMemory, parseMemoryId } from "../core/memory.js";
import { keepInStory } from "../core/projectstory.js";
import { NOTIFY_KINDS, notifyEnabled, recordNotification, sendNotification, setNotify, showNotification, type NotifyKind } from "../core/notify.js";
import { cleanDeep } from "../core/plaintext.js";
import { codeTree, detectCommands, latestRunOn } from "../core/projectcmds.js";
import { bridgeBinPath, defaultLaunch, type LaunchCommand } from "../core/self.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import { notPickedUp } from "../core/updates.js";
import { andList, ago } from "../core/words.js";
import { setReceipts } from "../core/receipt.js";
import { captureEnabled, recordRequest } from "../core/work.js";
import * as model from "../dashboard/model.js";
import { continueJob, MAC_ACTIONS, MAC_READS, PHONE_ACTIONS, PHONE_CALLS, PHONE_ONLY_ACTIONS, PHONE_READS } from "./phone.js";
import { phoneState } from "../core/phone.js";
import { ACTIONS, type BriefShown, type Prepared } from "./actions.js";
import { agentChoices, brief, counts, optionalText, projectName, projectView, READS, text, type Params, type ProjectRow, type Scope } from "./reads.js";

/** Changed only when an older app or core could misread the other. */
export const PROTOCOL = 1;

const CHALLENGE_MS = 120_000;
const RETRY_MS = 30_000;
const MAX_OPEN = 8;
const MAX_BRIEFS = 20;
/** How often to look for updates nobody picked up, and when one counts as late. */
const LATE_CHECK_MS = 5 * 60_000;
const LATE_MS = 60 * 60_000;
export const MAX_LINE = 1024 * 1024;

export interface ServeOptions {
  env: NodeJS.ProcessEnv;
  send: (message: Record<string, unknown>) => void;
  /** The phone's door instead: its paired key as it is now, and whether that key signed a text (src/phone/server.ts). */
  phone?: { key: () => string | null; signed: (publicKey: string, text: string, given: unknown) => boolean };
  /** For tests. */
  now?: () => number;
  launch?: LaunchCommand;
  /** The program and arguments that run `changehop <command>` (Run tests). */
  self?: { command: string; args: string[] };
}

interface Open {
  db: Db;
  root: string;
  worktrees: string[];
  dbPath: string;
  /** The database file itself: a deleted and remade one is another file. */
  file: number;
  dataVersion: number;
  token: string;
  /** This process wrote to it, which data_version does not show. */
  wrote: boolean;
  lastNotice: number;
  /** When to look for late updates again. */
  lateAt: number;
}

interface Challenge {
  text: string;
  /** The sentence the person confirms. */
  say: string;
  until: number;
  /** null: unlock, which belongs to no project. */
  project: string | null;
  signer: string;
  prepared: Prepared | null;
}

const LOCKED = new BridgeError("changehop is locked: it shows what waits only to a person.", "Unlock it in the app with Touch ID or your Mac password.");

export class AppSession {
  private greeted = false;
  /** The key that unlocked this process. Another key, or none, on this Mac locks it again. */
  private unlockedBy: string | null = null;
  /** Projects that could not be opened for notices, and when to try again. */
  private readonly later = new Map<string, number>();
  private showsNotices = false;
  private closed = false;
  private readonly open = new Map<string, Open>();
  private readonly challenges = new Map<string, Challenge>();
  private readonly briefs = new Map<string, Map<string, BriefShown>>();
  private readonly tests = new Map<string, ChildProcess>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly clock: () => number;

  constructor(private readonly opts: ServeOptions) {
    // The folder comes from each call, never from the environment.
    this.env = { ...opts.env };
    delete this.env.CHANGEHOP_ROOT;
    delete this.env.CHANGEHOP_WORKTREE;
    this.clock = opts.now ?? Date.now;
  }

  /** The key this door's signatures come from, as it is on this computer now. */
  private get trusted(): string | null {
    return this.opts.phone ? this.opts.phone.key() : (macKey(this.env)?.publicKey ?? null);
  }

  private joined(db: Db): "none" | "here" | "elsewhere" | "mismatch" {
    return this.opts.phone ? phoneState(db, this.env) : pairingOf(db, this.env);
  }

  get unlocked(): boolean {
    return this.unlockedBy !== null && this.trusted === this.unlockedBy;
  }

  /** One line from the app. Never throws; always answers. */
  async handle(line: string): Promise<void> {
    if (line.trim()) this.reply(await this.answer(line));
  }

  async answer(line: string): Promise<Record<string, unknown>> {
    let id: unknown = null;
    try {
      if (line.length > MAX_LINE) throw new BridgeError("The app sent a message that is too large.", "Shorten the text and try again.");
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        throw new BridgeError("The app sent something changehop cannot read.", "Update the changehop app and changehop to the newest versions.");
      }
      if (typeof message !== "object" || message === null || Array.isArray(message)) throw new BridgeError("The app sent something changehop cannot read.", "Update the changehop app and changehop to the newest versions.");
      if (typeof message.id === "number" || typeof message.id === "string") id = message.id;
      const params = typeof message.params === "object" && message.params !== null && !Array.isArray(message.params) ? (message.params as Params) : {};
      const result = await this.call(String(message.call ?? ""), message.project, params);
      return { id, ok: true, result: cleanDeep(result) };
    } catch (err) {
      const [problem, next] = err instanceof BridgeError ? [err.problem, err.next] : splitError(describeError(err));
      return { id, ok: false, error: cleanDeep({ problem, next }) };
    }
  }

  private reply(message: Record<string, unknown>): void {
    if (!this.closed) this.opts.send(message);
  }

  private async call(name: string, project: unknown, p: Params): Promise<unknown> {
    if (name === "hello") return this.hello(p);
    if (!this.greeted) throw new BridgeError("The app has to say hello first.", "Restart the changehop app.");
    if (this.opts.phone && name !== "begin" && name !== "confirm") {
      if (!PHONE_CALLS.has(name)) throw notOnPhone();
      if (!this.unlocked) throw LOCKED_PHONE;
    }
    switch (name) {
      case "projects":
        return { projects: this.projects() };
      case "begin":
        return this.begin(p, project);
      case "confirm":
        return this.confirm(p);
      case "project.plan":
        return this.plan(p);
      case "project.add":
        return this.add(p);
      case "project.locate":
        return this.locate(project, p);
      case "project.forget":
        return this.forget(project);
      case "notifications.ready":
        return this.notices(p);
      default:
    }
    const at = this.project(project);
    if (this.opts.phone) this.needUnlocked(at);
    const scope = this.scope(at);
    // Own names only: `toString` is not a call.
    const reads = this.opts.phone ? { ...READS, ...PHONE_READS } : { ...READS, ...MAC_READS };
    const read = Object.hasOwn(reads, name) ? reads[name] : undefined;
    if (read) {
      if (!read.locked) this.needUnlocked(at);
      return read.run(scope, p);
    }
    at.wrote = true;
    switch (name) {
      // Always safe, so nobody has to prove anything, as on the command line.
      case "stop": {
        const r = stopAutomatic(at.db);
        return { wasAutomatic: r.wasAutomatic, runs: r.runs.map((x) => ({ id: x.id, branch: x.branch })), mode: getMode(at.db) };
      }
      case "job.continue":
        return continueJob(scope);
      case "mode.manual":
        if (getMode(at.db) !== "manual") setMode(at.db, "manual", "Switched to manual mode.");
        return { mode: "manual" };
      case "repair":
        return this.repair(at);
      case "test":
        return this.test(at);
      case "notice.done":
        return this.noticeDone(at, p);
      default:
    }
    const writes = this.unlockedWrites(at, scope, p);
    const write = Object.hasOwn(writes, name) ? writes[name] : undefined;
    if (!write) throw new BridgeError(`changehop does not know the call "${name.slice(0, 60)}".`, "Update changehop to the newest version.");
    this.needUnlocked(at);
    return write();
  }

  /** What the command line asks a person for, but sends nothing to an agent: one unlock per launch is enough. */
  private unlockedWrites(at: Open, scope: Scope, p: Params): Record<string, () => unknown> {
    const { db, root } = at;
    return {
      brief: () => {
        const b = brief(scope, p);
        const shown = this.briefs.get(root) ?? new Map<string, BriefShown>();
        shown.delete(b.seen);
        shown.set(b.seen, { to: b.to.id, from: b.from?.id ?? null, task: b.task, text: b.text });
        while (shown.size > MAX_BRIEFS) shown.delete(shown.keys().next().value!);
        this.briefs.set(root, shown);
        return b;
      },
      "request.add": () => {
        const agent = text(p, "agent", "which agent you asked");
        if (!model.agentIds(db).includes(agent)) throw new BridgeError("This project has no such agent.", "Choose one from the list.");
        const q = recordRequest(db, { agentId: agent, worktree: root, text: text(p, "text", "what you asked"), source: "typed" })!;
        return { id: q.id, redacted: q.redacted };
      },
      "decision.add": () => {
        const files = Array.isArray(p.files) ? p.files.filter((f): f is string => typeof f === "string") : [];
        const d = addDecision(db, { decision: text(p, "text", "what you decided"), why: optionalText(p, "why"), files }, root);
        return { ref: `d${d.seq}` };
      },
      "story.keep": () => ({ id: keepInStory(db, text(p, "id", "which line"), root).id }),
      "memory.keep": () => ({ id: keepMemory(db, parseMemoryId(text(p, "id", "which note"))).id }),
      capture: () => {
        const on = this.onOff(p);
        const files = at.worktrees.filter((w) => existsSync(w)).flatMap((w) => (on ? turnCaptureOn(db, w) : turnCaptureOff(db, w)));
        return { on, files: files.filter((f) => f.action !== "unchanged").map((f) => ({ path: f.path, action: f.action })) };
      },
      receipts: () => {
        const on = this.onOff(p);
        setReceipts(db, on);
        return { on };
      },
      notifications: () => {
        const on = this.onOff(p);
        const kind = p.kind ?? "waiting";
        if (typeof kind !== "string" || !Object.hasOwn(NOTIFY_KINDS, kind)) throw new BridgeError("changehop does not know this kind of notification.", "Update changehop to the newest version.");
        setNotify(db, on, kind as NotifyKind);
        return { kind, on };
      },
    };
  }

  private onOff(p: Params): boolean {
    if (typeof p.on !== "boolean") throw new BridgeError("The app did not say on or off.", "Try again.");
    return p.on;
  }

  private hello(p: Params) {
    if (p.protocol !== PROTOCOL) {
      const older = typeof p.protocol === "number" && p.protocol > PROTOCOL;
      throw new BridgeError(
        `The changehop app and changehop ${CHANGEHOP_VERSION} do not fit together (the app speaks version ${String(p.protocol).slice(0, 20)}, changehop ${PROTOCOL}).`,
        older ? "Update changehop: `npm install -g changehop`, or Repair setup in the app." : "Update the changehop app.",
      );
    }
    this.greeted = true;
    // Anyone on the person's network can ask this much.
    if (this.opts.phone) return { unlocked: this.unlocked };
    const key = macKey(this.env);
    return {
      core: CHANGEHOP_VERSION,
      protocol: PROTOCOL,
      node: process.versions.node,
      program: this.opts.launch?.args[0] ?? bridgeBinPath(),
      unlocked: this.unlocked,
      paired: key ? { key: key.publicKey, fingerprint: fingerprint(key.publicKey), since: key.pairedAt } : null,
      agents: agentChoices(),
    };
  }

  // ---------- projects ----------

  /** The projects the person set up, one per repository, with every worktree changehop is in. */
  private known(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const r of listProjects(this.env)) out.set(r.root, [...(out.get(r.root) ?? []), r.worktree]);
    return out;
  }

  private projects() {
    return [...this.known()].map(([root, worktrees]) => {
      const row: ProjectRow = { path: root, name: projectName(root), worktrees, found: existsSync(root), problem: null };
      try {
        const at = this.project(root);
        if (this.opts.phone && this.joined(at.db) !== "here") return null;
        return { ...row, ...projectView(this.scope(at)) };
      } catch (err) {
        const [problem, next] = err instanceof BridgeError ? [err.problem, err.next] : splitError(describeError(err));
        // changehop cannot tell whether the phone is on for this one.
        return this.opts.phone ? null : { ...row, problem: { problem, next } };
      }
    }).filter((x) => x !== null);
  }

  /** Only folders the person set changehop up in: a call cannot name any other. */
  private project(raw: unknown): Open {
    const worktrees = typeof raw === "string" ? this.known().get(raw) : undefined;
    if (typeof raw !== "string" || !worktrees) throw new BridgeError("changehop does not know this project.", "Add it in Projects.");
    if (!existsSync(raw)) {
      this.release(raw);
      throw new BridgeError(`${raw} is not there any more.`, "If you moved it, choose its new place in Projects (Locate). If you deleted it, remove it from the list.");
    }
    const at = this.open.get(raw);
    if (at && fileOf(at.dbPath) === at.file) {
      at.worktrees = worktrees;
      return at;
    }
    this.release(raw);
    const { dbPath } = resolveLocation(raw, {});
    const file = fileOf(dbPath);
    if (file === null) throw new BridgeError(`changehop's data is not in ${raw}.`, "Add the project again in Projects.");
    const db = openDatabase(dbPath);
    const made: Open = { db, root: raw, worktrees, dbPath, file, dataVersion: dataVersion(db), token: model.stateToken(db), wrote: false, lastNotice: 0, lateAt: 0 };
    this.open.set(raw, made);
    return made;
  }

  private release(root: string): void {
    const at = this.open.get(root);
    if (!at) return;
    this.open.delete(root);
    at.db.close();
  }

  private scope(at: Open): Scope {
    return { db: at.db, root: at.root, worktrees: at.worktrees, env: this.env, unlocked: this.unlocked && this.joined(at.db) === "here" };
  }

  private needUnlocked(at: Open): void {
    const pairing = this.joined(at.db);
    if (this.opts.phone && pairing !== "here") throw new BridgeError("The phone is not on for this project.", "Run `changehop phone on` in its folder on the computer.");
    if (pairing === "mismatch") throw MISMATCH;
    if (pairing !== "here") throw new BridgeError("This app is not paired with this project, so changehop shows it only how many changes wait.", "Turn on approvals for this project in the app.");
    if (!this.unlocked) throw LOCKED;
  }

  private folder(p: Params): string {
    const raw = text(p, "folder", "which folder");
    if (!isAbsolute(raw) || !existsSync(raw) || !statSync(raw).isDirectory()) throw new BridgeError(`${raw} is not a folder.`, "Choose the folder your project is in.");
    return raw;
  }

  private chosen(p: Params) {
    const ids = Array.isArray(p.agents) ? p.agents.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length) throw new BridgeError("Choose at least one agent.", "Tick the agents you use in this project.");
    return adaptersFor(ids);
  }

  /** Every file adding this project would write. Nothing is written. */
  private plan(p: Params) {
    const worktree = findWorktree(this.folder(p));
    const root = findMainRoot(worktree);
    const adapters = this.chosen(p);
    resolveLocation(worktree, {});
    const launch = this.opts.launch ?? defaultLaunch();
    const data = dataDirOf(root);
    const already = existsSync(data.dbPath);
    const how = already ? this.hooksOf(data.dbPath) : { capture: false, deliver: true };
    const { result } = dryRun(() => [ensureGitignored(root, basename(data.dir)), ...adapters.flatMap((a) => agentSteps(a, { worktree, launch }, how))]);
    const files = new Map<string, string>();
    for (const f of result) if (f.action !== "unchanged" && files.get(f.path) !== "created") files.set(f.path, f.action);
    return {
      folder: worktree,
      root,
      name: projectName(root),
      already,
      data: data.dbPath,
      files: [...files].map(([path, action]) => ({ path, action })),
      tests: detectCommands(worktree),
    };
  }

  /** Which hooks a project that is there already uses, so the plan names the files that adding an agent writes. */
  private hooksOf(dbPath: string) {
    const db = openDatabase(dbPath);
    try {
      return { capture: captureEnabled(db), deliver: deliveryEnabled(db) };
    } finally {
      db.close();
    }
  }

  private add(p: Params) {
    const r = init({ cwd: this.folder(p), env: this.env, adapters: this.chosen(p), chosen: true, ...(this.opts.launch ? { launch: this.opts.launch } : {}) });
    return {
      path: r.root,
      worktree: r.worktree,
      created: r.databaseCreated,
      files: [r.gitignore, ...r.files].map((f) => ({ path: f.path, action: f.action })),
      next: r.adapters.map((a) => ({ id: a.id, name: a.displayName, steps: a.afterInstall })),
    };
  }

  /** The person moved the folder: use its new place, and write the new paths into the agents' configs. */
  private locate(project: unknown, p: Params) {
    const worktrees = typeof project === "string" ? this.known().get(project) : undefined;
    if (typeof project !== "string" || !worktrees) throw new BridgeError("changehop does not know this project.", "Add it in Projects.");
    if (existsSync(project)) throw new BridgeError(`${project} is still there.`, "Locate is for a folder you moved.");
    const root = findMainRoot(findWorktree(this.folder(p)));
    if (!existsSync(dataDirOf(root).dbPath)) throw new BridgeError(`changehop's data is not in ${root}, so it may be another project.`, "Choose the folder you moved, or add this one as a new project.");
    this.release(project);
    const r = init({ cwd: root, env: this.env, ...(this.opts.launch ? { launch: this.opts.launch } : {}) });
    for (const w of worktrees) forgetProject(this.env, w);
    rememberProject(this.env, r.worktree, r.root);
    return { path: r.root, files: r.files.map((f) => ({ path: f.path, action: f.action })) };
  }

  /** The person deleted the folder: take it off the list. There is nothing left to clean up, or to sign. */
  private forget(project: unknown) {
    const worktrees = typeof project === "string" ? this.known().get(project) : undefined;
    if (typeof project !== "string" || !worktrees) throw new BridgeError("changehop does not know this project.", "It may be off the list already.");
    if (existsSync(project)) throw new BridgeError(`${project} is still there.`, "Use Remove, which also takes changehop's setup out of the folder.");
    if (!this.unlocked) throw LOCKED;
    this.release(project);
    for (const w of worktrees) forgetProject(this.env, w);
    return { path: project };
  }

  /** `changehop init` again in every folder of the project: it only refreshes changehop's own entries. */
  private repair(at: Open) {
    const files = at.worktrees.filter((w) => existsSync(w)).flatMap((w) => init({ cwd: w, env: this.env, ...(this.opts.launch ? { launch: this.opts.launch } : {}) }).files);
    return { files: files.filter((f) => f.action !== "unchanged").map((f) => ({ path: f.path, action: f.action })) };
  }

  // ---------- Run tests ----------

  /** `changehop verify` in a process of its own, so Stop and everything else still answers meanwhile. */
  private test(at: Open): Promise<unknown> {
    if (this.tests.has(at.root)) throw new BridgeError("Your commands are already running here.", "Wait for them to finish.");
    const self = this.opts.self ?? { command: process.execPath, args: [bridgeBinPath()] };
    const child = spawn(self.command, [...self.args, "verify"], { cwd: at.root, env: this.env, stdio: "ignore", detached: true });
    this.tests.set(at.root, child);
    return new Promise((resolve, reject) => {
      child.once("error", (err) => {
        this.tests.delete(at.root);
        reject(new BridgeError(`changehop could not start your commands: ${err.message}.`, "Open Setup and press Repair setup."));
      });
      child.once("exit", (code, signal) => {
        this.tests.delete(at.root);
        if (code === null || this.closed) return reject(new BridgeError(`Your commands were stopped (${signal ?? "the app closed"}).`, "Run them again."));
        const run = latestRunOn(at.db, codeTree(at.root));
        resolve({
          exitCode: code,
          text: code === 0 ? "Your commands passed." : code === 1 ? "Your commands failed." : "changehop could not verify everything.",
          run: run ? { ok: run.ok, at: run.finishedAt, commands: run.results } : null,
        });
      });
    });
  }

  // ---------- proof that a person is there ----------

  private begin(p: Params, project: unknown) {
    const action = String(p.action ?? "");
    if (this.opts.phone && !PHONE_ACTIONS.has(action)) throw notOnPhone();
    if (this.opts.phone && action !== "unlock" && !this.unlocked) throw LOCKED_PHONE;
    const given = typeof p.params === "object" && p.params !== null && !Array.isArray(p.params) ? (p.params as Params) : {};
    const until = this.clock() + CHALLENGE_MS;
    const nonce = randomBytes(32).toString("base64url");
    let signer: string;
    let prepared: Prepared | null = null;
    let root: string | null = null;
    if (action === "unlock") {
      const key = this.trusted;
      if (!key) throw this.opts.phone ? new BridgeError("No phone is paired with this computer.", "Run `changehop phone on` in a project's folder on the computer.") : new BridgeError("No app is paired with changehop on this Mac yet.", "Turn on approvals for a project first.");
      signer = key;
    } else {
      const actions = this.opts.phone ? { ...ACTIONS, ...PHONE_ONLY_ACTIONS } : { ...ACTIONS, ...MAC_ACTIONS };
      const prepare = Object.hasOwn(actions, action) ? actions[action] : undefined;
      if (!prepare) throw new BridgeError(`changehop does not know the action "${action.slice(0, 60)}".`, "Update changehop to the newest version.");
      const at = this.project(project);
      root = at.root;
      // Preparing can say what a change contradicts or a note holds, so it needs the unlock too.
      if (action !== "pair") this.needUnlocked(at);
      prepared = prepare({ ...this.scope(at), briefs: this.briefs.get(at.root) ?? new Map(), release: () => this.release(at.root) }, given);
      prepared.check();
      signer = prepared.signer ?? this.trusted!;
    }
    const challenge = JSON.stringify({ changehop: this.opts.phone ? "phone" : "app", v: PROTOCOL, action, project: root, params: prepared?.params ?? {}, seen: prepared?.seen ?? null, nonce, until: new Date(until).toISOString() });
    for (const [n, c] of this.challenges) if (c.until < this.clock()) this.challenges.delete(n);
    while (this.challenges.size >= MAX_OPEN) this.challenges.delete(this.challenges.keys().next().value!);
    const say = cleanDeep(prepared?.say ?? (this.opts.phone ? "Show what waits." : "Show what waits, until you quit the app.")) as string;
    this.challenges.set(nonce, { text: challenge, say, until, project: root, signer, prepared });
    return { nonce, challenge, say, until: new Date(until).toISOString(), passphrase: Boolean(prepared?.passphrase) && root !== null && approvalKey(this.project(root).db) !== null };
  }

  private confirm(p: Params) {
    const nonce = String(p.nonce ?? "");
    const c = this.challenges.get(nonce);
    // Spent by the first try, right or wrong.
    this.challenges.delete(nonce);
    if (!c) throw new BridgeError("This confirmation was already used, or changehop does not know it.", "Try the action again. Nothing was done.");
    if (c.until < this.clock()) throw new BridgeError("This confirmation is too old.", "Try the action again. Nothing was done.");
    if (this.opts.phone && p.say !== c.say) throw new BridgeError("What the page confirmed is not what changehop asked, so changehop did nothing.", "Reload the page and try again.");
    if (this.opts.phone && !this.opts.phone.signed(c.signer, c.text, p.signature)) {
      throw new BridgeError("This yes did not come from the phone that is paired with this computer, so changehop did nothing.", "Try again. If you paired another phone meanwhile, use that one.");
    } else if (!this.opts.phone && !signedBy(c.signer, c.text, p.signature)) throw new BridgeError("The signature does not match, so changehop did nothing.", "Try again. If it keeps happening, run `changehop app unpair` in your terminal and pair the app again.");
    if (!c.prepared) {
      // The key may have been replaced since.
      if (this.trusted !== c.signer) throw MISMATCH;
      this.unlockedBy = c.signer;
      return { unlocked: true };
    }
    const at = this.project(c.project);
    if (c.prepared.signer === undefined) {
      this.needUnlocked(at);
      if (this.trusted !== c.signer) throw MISMATCH;
    }
    c.prepared.check();
    at.wrote = true;
    const secret = (key: string) => (typeof p[key] === "string" && p[key] !== "" ? (p[key] as string) : null);
    const result = c.prepared.run({ passphrase: secret("passphrase"), newPassphrase: secret("newPassphrase") });
    if (c.prepared.signer !== undefined) {
      // Whoever just signed the pairing has proved to be there.
      this.unlockedBy = c.signer;
      if (existsSync(at.root)) showNotification(at.db, "changehop: an app was paired", `An app can now approve changes in ${projectName(at.root)}, with your fingerprint or Mac password. If that was not you, run changehop app unpair in your terminal.`, this.env);
    }
    return result;
  }

  // ---------- events ----------

  /** The app may show notifications (or not): only then does changehop stop showing its own. */
  private notices(p: Params) {
    this.showsNotices = this.onOff(p);
    if (this.showsNotices) appShows(this.env);
    else appStops(this.env);
    return { on: this.showsNotices };
  }

  /** The app says whether macOS showed it. If not, changehop shows it itself. */
  private noticeDone(at: Open, p: Params) {
    const notice = takeNotice(at.db, Number(p.id));
    if (!notice) return { known: false };
    if (p.shown === true) recordNotification(at.db, { at: new Date(this.clock()).toISOString(), ok: true, error: null });
    else showNotification(at.db, notice.title, notice.body, this.env);
    return { known: true };
  }

  private noticeText(at: Open, n: Notice) {
    const open = this.scope(at).unlocked;
    return { id: n.id, title: open ? n.title : `changehop: ${projectName(at.root)}`, body: open ? n.body : "Something happened that you should look at. Unlock changehop to see it.", change: open && n.changeSeq !== null ? `c${n.changeSeq}` : null, run: open && n.runSeq !== null ? `r${n.runSeq}` : null, receipt: open ? n.receiptSeq : null };
  }

  /** Approved changes an agent has not picked up after an hour, if the person wants to know: each one once, also after a restart. */
  private sayLate(at: Open): void {
    if (at.lateAt > this.clock()) return;
    at.lateAt = this.clock() + LATE_CHECK_MS;
    if (!notifyEnabled(at.db, "late")) return;
    const names = model.names(at.db);
    const row = at.db.prepare("SELECT value FROM settings WHERE key = 'notify_late_said'").get() as { value: string } | undefined;
    const said = new Set(row ? (JSON.parse(row.value) as string[]) : []);
    const still: string[] = [];
    let news = false;
    for (const w of notPickedUp(at.db)) {
      const late = w.items.filter((i) => this.clock() - Date.parse(i.approvedAt) > LATE_MS);
      const fresh = late.filter((i) => !said.has(`${w.agentId}:${i.id}`));
      still.push(...late.map((i) => `${w.agentId}:${i.id}`));
      if (!fresh.length) continue;
      news = true;
      const ids = andList(fresh.map((i) => i.id));
      const it = fresh.length === 1 ? "it" : "them";
      sendNotification(at.db, `changehop: ${ids} ${fresh.length === 1 ? "is" : "are"} not picked up yet`, `${names(w.agentId)} has not confirmed ${ids}, approved ${ago(fresh[0]!.approvedAt, this.clock())}. It gets ${it} when you next use it in this project.`, this.env, { changeSeq: Number(fresh[0]!.id.slice(1)) });
    }
    if (news || still.length < said.size) at.db.prepare("INSERT INTO settings (key, value) VALUES ('notify_late_said', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(still));
  }

  /** Called every second: tell the app what changed. Costs one cheap question per project while nothing does. */
  tick(): void {
    if (!this.greeted || this.closed) return;
    if (this.showsNotices) {
      for (const root of this.known().keys()) {
        if (this.open.has(root) || (this.later.get(root) ?? 0) > this.clock()) continue;
        this.later.set(root, this.clock() + RETRY_MS);
        this.quietly(() => this.project(root));
      }
    }
    for (const at of [...this.open.values()]) {
      this.quietly(() => {
        if (!existsSync(at.root)) {
          this.release(at.root);
          this.reply({ event: "changed", project: at.root, text: "The project's folder is not there any more." });
          return;
        }
        if (this.showsNotices) {
          this.sayLate(at);
          for (const n of openNotices(at.db, at.lastNotice)) {
            at.lastNotice = n.id;
            this.reply({ event: "notice", project: at.root, ...(cleanDeep(this.noticeText(at, n)) as object) });
          }
        }
        const version = dataVersion(at.db);
        if (version === at.dataVersion && !at.wrote) return;
        const now = model.stateToken(at.db);
        const news = model.whatChanged(at.token, now);
        at.dataVersion = version;
        at.token = now;
        at.wrote = false;
        if (news) this.reply({ event: "changed", project: at.root, text: news, ...counts(at.db) });
      });
    }
  }

  /** A project that cannot be read now must not stop the others: `projects` says what is wrong with it. */
  private quietly(fn: () => void): void {
    try {
      fn();
    } catch {
      // Said when the app asks for the project.
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.showsNotices) appStops(this.env);
    for (const child of this.tests.values()) {
      try {
        // Its own process group, so what the commands started stops too.
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already over.
      }
    }
    this.challenges.clear();
    for (const at of this.open.values()) at.db.close();
    this.open.clear();
  }
}

const notOnPhone = () => new BridgeError("This is not for the phone.", "Do it on the computer.");
const LOCKED_PHONE = new BridgeError("changehop is locked.", "Unlock it with your phone's face or fingerprint check, or its passcode.");

const MISMATCH = new BridgeError(
  "The app key in this project is not the one paired on this Mac, so changehop does not accept it.",
  "If you did not expect this, something wrote to changehop's files. Run `changehop app unpair` in this project in your terminal, then pair the app again.",
);

function dataVersion(db: Db): number {
  return (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
}

function fileOf(path: string): number | null {
  return statSync(path, { throwIfNoEntry: false })?.ino ?? null;
}

function splitError(message: string): [string, string] {
  const [problem, next] = message.split("\nWhat to do next: ");
  return [problem!, next ?? "Try again."];
}
