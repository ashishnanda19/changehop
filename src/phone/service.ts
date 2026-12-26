/**
 * `changehop phone-serve` (Phase 26): the one process of a person that serves
 * the phone's page and sends its alerts, for every project the phone is on
 * for. It ends when the phone is unpaired or on for no project, and starts
 * again with the next agent session, MCP server or job.
 */
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { keepAwake } from "../core/awake.js";
import { listPending } from "../core/changes.js";
import { now, openDatabase, type Db } from "../core/db.js";
import { listProjects } from "../core/install.js";
import { canAllow, jobSteps, loadJob } from "../core/jobs.js";
import { resolveLocation } from "../core/location.js";
import { openAlerts, phoneState, readPhone, updatePhone, type AlertKind } from "../core/phone.js";
import { MARK_MS, phoneOwner, phonePid, phoneProcess } from "../core/phoneprocess.js";
import { openStep } from "../core/steps.js";
import { stateDir } from "../core/statedir.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import { sendPush, type Sent } from "./push.js";
import { startPhoneServer, type PhoneServer } from "./server.js";

type Env = NodeJS.ProcessEnv;

const TICK_MS = 1000;
/** Between two tries when the push service cannot be reached. */
const AGAIN_MS = [5_000, 15_000, 60_000];
/** So long at most the Mac stays awake because something waits. */
const AWAKE_MS = 12 * 3_600_000;

/** The databases of the projects the phone is on for, kept open. */
class Projects {
  private readonly open = new Map<string, { db: Db; file: number }>();
  constructor(private readonly env: Env) {}

  all(): Db[] {
    const out: Db[] = [];
    for (const root of new Set(listProjects(this.env).map((p) => p.root))) {
      try {
        const { dbPath } = resolveLocation(root, {});
        const file = statSync(dbPath, { throwIfNoEntry: false })?.ino;
        let at = this.open.get(root);
        if (at && at.file !== file) {
          at.db.close();
          this.open.delete(root);
          at = undefined;
        }
        if (file === undefined) continue;
        if (!at) this.open.set(root, (at = { db: openDatabase(dbPath), file }));
        if (phoneState(at.db, this.env) === "here") out.push(at.db);
      } catch {
        // One project that cannot be read must not stop the others.
      }
    }
    return out;
  }

  close(): void {
    for (const { db } of this.open.values()) db.close();
    this.open.clear();
  }
}

/** Does something wait for the person's yes? */
function waits(db: Db): boolean {
  if (listPending(db).length) return true;
  if (db.prepare("SELECT 1 FROM next_steps WHERE status = 'ready'").get()) return true;
  const job = loadJob(db);
  return job !== null && job.status !== "stopped" && jobSteps(db, job.seq).some(canAllow);
}

export interface ServiceOptions {
  env: Env;
  say?: (line: string) => void;
  /** For tests. */
  files?: string;
  post?: typeof fetch;
  until?: () => boolean;
  tick?: number;
}

export async function runPhone({ env, say = () => {}, files, post, until = () => false, tick = TICK_MS }: ServiceOptions): Promise<void> {
  const phone = readPhone(env);
  if (!phone) return;
  let server: PhoneServer | null = null;
  for (let tries = 0; !server; tries++) {
    try {
      server = await startPhoneServer({ env, address: phone.address, port: phone.port, ...(files ? { files } : {}) });
    } catch (e) {
      if (phoneProcess(env)) return;
      // The one before this may still be leaving; otherwise another program has the port.
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 20) return say(`${now()} phone: ${(e as Error).message}\n`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  mkdirSync(stateDir(env), { recursive: true, mode: 0o700 });
  writeFileSync(phonePid(env), JSON.stringify({ pid: process.pid, version: CHANGEHOP_VERSION, at: now() }) + "\n", { mode: 0o600 });
  let over = false;
  const leave = () => void (over = true);
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, leave);
  const projects = new Projects(env);
  const awake = keepAwake(env);
  let marked = Date.now();
  let waitsSince: number | null = null;
  let failed = 0;
  let notBefore = 0;
  let sending: Promise<void> | null = null;

  const send = async (dbs: Db[]): Promise<void> => {
    const target = readPhone(env);
    // Alerts turned on later are about what happens then.
    if (!target?.alerts) return dbs.forEach((db) => void db.prepare("DELETE FROM phone_alerts").run());
    const news = dbs.flatMap((db) => openAlerts(db).map((a) => ({ db, ...a })));
    if (!news.length) return;
    // One of each kind is enough: it only says that there is something to look at.
    for (const kind of new Set(news.map((n) => n.kind))) {
      const mine = news.filter((n) => n.kind === kind);
      const r = await push(target.alerts, kind);
      updatePhone(target.publicKey, { lastAlert: { at: now(), ok: r.how === "sent", error: r.error }, ...(r.how === "gone" ? { alerts: null } : {}) }, env);
      if (r.how === "later") {
        notBefore = Date.now() + AGAIN_MS[Math.min(failed++, AGAIN_MS.length - 1)]!;
        say(`${now()} phone: ${r.error}\n`);
        return;
      }
      failed = 0;
      for (const n of mine) n.db.prepare("DELETE FROM phone_alerts WHERE id = ?").run(n.id);
      if (r.how === "gone") return;
    }
  };
  const push = (target: NonNullable<typeof phone.alerts>, kind: AlertKind): Promise<Sent> => sendPush(target, phone.vapid, kind, { kind }, post);

  try {
    while (!over && !until()) {
      const still = readPhone(env);
      if (still?.publicKey !== phone.publicKey || still.address !== phone.address || still.port !== phone.port) break;
      const dbs = projects.all();
      if (!dbs.length) break;
      server.tick();
      if (!sending && Date.now() >= notBefore) sending = send(dbs).catch((e: Error) => say(`${now()} phone: ${e.message}\n`)).finally(() => (sending = null));
      waitsSince = dbs.some(waits) ? (waitsSince ?? Date.now()) : null;
      awake(waitsSince !== null && Date.now() - waitsSince < AWAKE_MS ? "wait" : null);
      if (Date.now() - marked > MARK_MS) {
        marked = Date.now();
        // Another one took its place. Not asked with phoneProcess: after the computer slept, its mark is old.
        if (phoneOwner(env) !== process.pid) break;
        utimesSync(phonePid(env), new Date(), new Date());
      }
      await new Promise((r) => setTimeout(r, tick));
    }
  } finally {
    await sending;
    awake(null);
    projects.close();
    for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.off(s, leave);
    if (phoneOwner(env) === process.pid) rmSync(phonePid(env), { force: true });
    await server.close();
  }
}
