/** `changehop phone`: pair the person's phone, turn it on or off for a project, and take it back (Phase 26). */
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { now, openDatabase, type Db } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { listProjects } from "../core/install.js";
import { resolveLocation } from "../core/location.js";
import { sendNotification } from "../core/notify.js";
import { forgetPhone, joinPhone, leavePhone, phoneFile, phoneState, readPhone, updatePhone, writePhone, type Phone } from "../core/phone.js";
import { endPhone, ensurePhone, phoneProcess } from "../core/phoneprocess.js";
import { Pairing, PAIR_MS } from "../phone/pairing.js";
import { sendPush, serviceName, vapidKeys } from "../phone/push.js";
import { qrText } from "../phone/qr.js";
import { startPhoneServer, type PhoneServer } from "../phone/server.js";
import { runPhone } from "../phone/service.js";
import { HTTPS_PORT, serve, tailnetName, unserve } from "../phone/tailscale.js";
import { withUsualPath } from "./app.js";
import { requirePerson, type CommandIo } from "./commands.js";
import { localTime } from "./format.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);
const PORT = 17443;

export interface PhoneOptions {
  /** For tests: the built page, and the push service. */
  files?: string;
  post?: typeof fetch;
}

/** Every project of the person, opened one after the other. Returns those that could not be. */
function eachProject(env: NodeJS.ProcessEnv, run: (db: Db, root: string) => void, also?: string): string[] {
  const failed: string[] = [];
  for (const root of new Set([...listProjects(env).map((p) => p.root), ...(also ? [also] : [])])) {
    try {
      const { dbPath } = resolveLocation(root, {});
      if (!existsSync(dbPath)) continue;
      const db = openDatabase(dbPath);
      try {
        run(db, root);
      } finally {
        db.close();
      }
    } catch {
      if (existsSync(root)) failed.push(root);
    }
  }
  return failed;
}

function project(io: CommandIo): { root: string; dbPath: string } | null {
  try {
    const { root, dbPath } = resolveLocation(io.cwd, io.env);
    return existsSync(dbPath) ? { root, dbPath } : null;
  } catch (err) {
    if (err instanceof BridgeError) return null;
    throw err;
  }
}

function needProject(io: CommandIo): { root: string; dbPath: string } {
  const at = project(io);
  if (!at) throw new BridgeError("changehop is not set up in this folder.", "Run this in a project's folder, after `changehop init`.");
  return at;
}

export async function phone(given: CommandIo, args: string[], values: { address?: string | undefined; port?: string | undefined } = {}, opts: PhoneOptions = {}): Promise<number> {
  const io = { ...given, env: withUsualPath(given.env) };
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && !["on", "off", "unpair", "test"].includes(action))) throw new BridgeError(`Unknown \`changehop phone\` arguments: ${args.join(" ")}.`, "Use `changehop phone`, `changehop phone on`, `off`, `test` or `unpair`.");
  if ((values.address !== undefined || values.port !== undefined) && action !== "on") throw new BridgeError("`--address` and `--port` are for `changehop phone on`.", "Run `changehop phone` alone to see how it is now.");
  if (action === "on") return on(io, values, opts);
  if (action === "off") return off(io);
  if (action === "unpair") return unpair(io, opts);
  if (action === "test") return test(io, opts);
  return status(io);
}

function status(io: CommandIo): number {
  const p = readPhone(io.env);
  if (!p) {
    io.out("No phone is paired, so nothing of changehop leaves this computer for one.\n`changehop phone on` pairs yours: it then gets an alert when something needs you, and you can approve from there.\n");
    return 0;
  }
  const at = project(io);
  if (at) ensurePhone(io.env, at.root);
  const running = phoneProcess(io.env) !== null;
  const lines = [`Your phone is paired since ${localTime(p.pairedAt)}. Each yes there needs its face or fingerprint check, or its passcode.`, `  Page     ${p.address}${p.tailscale ? " (only your Tailscale network reaches it)" : ""}`];
  lines.push(p.alerts ? `  Alerts   on, through ${serviceName(p.alerts.endpoint)}'s push service` : "  Alerts   off: open the page on the phone to turn them on");
  if (p.lastAlert) lines.push(`  Last one ${localTime(p.lastAlert.at)}, ${p.lastAlert.ok ? "sent" : `not sent: ${p.lastAlert.error}`}`);
  const here: string[] = [];
  let mismatch = false;
  eachProject(io.env, (db, root) => {
    const state = phoneState(db, io.env);
    if (state === "here") here.push(root);
    if (state === "mismatch" && root === at?.root) mismatch = true;
  });
  lines.push(here.length ? `  On for   ${here.join("\n           ")}` : "  On for   no project: run `changehop phone on` in one");
  if (mismatch) lines.push("", "In this project another key is stored, so the phone can do nothing here. If you did not expect that, something wrote to changehop's database.");
  if (here.length && !running) lines.push("", at ? "The page is starting now." : "The page is not running. It starts with your next agent session, or with `changehop phone` in a project's folder.");
  lines.push("", "`changehop phone off` turns it off for this project, `changehop phone unpair` takes everything back.");
  io.out(lines.join("\n") + "\n");
  return 0;
}

/** An address the person sees to themselves (another private network). */
function ownAddress(raw: string): string {
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    // Said below.
  }
  if (!url || url.protocol !== "https:" || !["", "/"].includes(url.pathname) || url.search || url.hash || url.username || /^[\d.]+$|:/.test(url.hostname)) throw new BridgeError(`"${raw}" cannot be the page's address.`, "Phones ask for a face or fingerprint only on https and at a name, not a number: for example `--address https://mac.home.example --port 17443`.");
  return url.origin;
}

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createServer().once("error", () => done(false));
    s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
  });

async function freePort(): Promise<number> {
  for (let p = PORT; p < PORT + 50; p++) if (await isFree(p)) return p;
  throw new BridgeError("changehop found no free port for the phone's page.", "Name one with `--port`.");
}

function ownPort(raw: string): number {
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1024 || port > 65535) throw new BridgeError(`"${raw}" is not a port changehop can use.`, "Use a number from 1024 to 65535.");
  return port;
}

async function on(io: CommandIo, values: { address?: string | undefined; port?: string | undefined }, opts: PhoneOptions): Promise<number> {
  requirePerson(io, "phone on", "let a phone approve changes");
  const { root, dbPath } = needProject(io);
  const db = openDatabase(dbPath);
  try {
    const p = readPhone(io.env);
    const state = phoneState(db, io.env);
    if (state === "mismatch") throw new BridgeError("This project has the key of another phone, so changehop does not go on.", "If you did not expect that, something wrote to changehop's files. Run `changehop phone unpair`, then pair your phone again.");
    if (p && (values.address !== undefined || values.port !== undefined)) throw new BridgeError("Your phone is paired with the address it has now.", "Run `changehop phone unpair` first, then pair it again with the new one.");
    if (p) {
      if (state === "elsewhere") {
        io.out(`Your phone is paired since ${localTime(p.pairedAt)}. On for this project too, it shows what waits here after your face or fingerprint check, and you can approve, reject, start the next agent and stop.\n`);
        if (!yes(await io.ask(`Turn it on for ${root}? [y/N] `))) {
          io.out("Nothing changed.\n");
          return 0;
        }
        joinPhone(db, p);
      }
      // Also the way to put it right, when Tailscale was set up anew.
      if (p.tailscale) serve(io.env, new URL(p.address).hostname, p.port);
      ensurePhone(io.env, root);
      io.out(`${state === "here" ? "Your phone is on for this project already" : "On"}. The page: ${p.address}\n`);
      return 0;
    }
    return await pairNew(io, db, root, values, opts);
  } finally {
    db.close();
  }
}

async function pairNew(io: CommandIo, db: Db, root: string, values: { address?: string | undefined; port?: string | undefined }, opts: PhoneOptions): Promise<number> {
  if (values.address === undefined && values.port !== undefined) throw new BridgeError("`--port` goes with `--address`.", "Without `--address`, changehop uses Tailscale and chooses the port.");
  if (values.address !== undefined && values.port === undefined) throw new BridgeError("`--address` needs `--port`: where changehop listens on this computer.", "For example `--address https://mac.home.example --port 17443`, and let your network pass that address on to http://127.0.0.1:17443.");
  const own = values.address === undefined ? null : ownAddress(values.address);
  const name = own ? null : tailnetName(io.env);
  const address = own ?? `https://${name}:${HTTPS_PORT}`;
  const port = values.port === undefined ? await freePort() : ownPort(values.port);
  io.out(
    [
      "With your phone paired, you can see there what waits, approve, reject, start the next agent and stop, for this project.",
      "",
      "What leaves this computer, and to whom:",
      own ? `  - What the page shows (changes, receipts, jobs, code) goes to your phone through ${address}, which you set up. Make sure that only your own devices reach it.` : "  - What the page shows (changes, receipts, jobs, code) goes only to your phone, encrypted, over your own Tailscale network. changehop runs no server.",
      "  - Alerts, once you turn them on in the page, go through the push service of your phone's browser: Apple, Google, Mozilla or Microsoft.\n    Each says one of a few fixed sentences, encrypted. No project, file or code.",
      ...(name ? [`  - Tailscale puts this computer's name, ${name}, in a public list of https certificates.`, "", "Tailscale's free plan is only for non-commercial use: https://tailscale.com/pricing", `changehop runs \`tailscale serve --bg --https=${HTTPS_PORT} http://127.0.0.1:${port}\`. Only devices of your network reach that.`] : []),
      "",
      "Every yes on the phone needs its face or fingerprint check, or its passcode. `changehop phone unpair` takes everything back.",
      "",
    ].join("\n"),
  );
  if (!yes(await io.ask("Go on? [y/N] "))) {
    io.out("Nothing changed.\n");
    return 0;
  }

  let served = false;
  let server: PhoneServer | null = null;
  let over!: (how: "paired" | "different" | "late" | "stopped") => void;
  const end = new Promise<"paired" | "different" | "late" | "stopped">((r) => (over = r));
  const stop = () => over("stopped");
  const pairing = new Pairing(address, hostname().replace(/\.local$/, ""), async ({ publicKey, credential, code }) => {
    if (!yes(await io.ask(`\nThe phone shows four digits. Are they ${code}? [y/N] `))) {
      over("different");
      return false;
    }
    const made: Phone = { publicKey, credential, pairedAt: now(), address, port, tailscale: own === null, vapid: vapidKeys(), alerts: null, lastAlert: null };
    writePhone(made, io.env);
    joinPhone(db, made);
    over("paired");
    return true;
  });
  const late = setTimeout(() => over("late"), PAIR_MS);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    server = await startPhoneServer({ env: io.env, address, port, pairing, ...(opts.files ? { files: opts.files } : {}) });
    if (name) {
      serve(io.env, name, port);
      served = true;
    }
    const link = `${address}/pair#${pairing.key}`;
    io.out(`\nScan this with your phone's camera. It works for one phone, for ten minutes.${own ? "" : " Tailscale has to be on there, too. The first time the page can take a minute to open."}\n\n${qrText(link)}\n\n${link}\n`);
    const how = await end;
    if (how !== "paired") {
      io.out(how === "different" ? "\nNothing was paired. If you did not open the link yourself, somebody else did: only devices of your own network can.\n" : how === "late" ? "\nTen minutes are over and no phone was paired. Run `changehop phone on` again when you are ready.\n" : "\nStopped. Nothing was paired.\n");
      if (served) unserve(io.env);
      return how === "stopped" ? 130 : 1;
    }
    sendNotification(db, "changehop: a phone was paired", "It can now approve in this project. Not you? Run changehop phone unpair.", io.env);
    // The phone asks whether it may go on, before the page moves to its own process.
    await sleep(opts.files ? 50 : 2500);
  } catch (err) {
    if (served) unserve(io.env);
    throw err;
  } finally {
    clearTimeout(late);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await server?.close();
  }
  ensurePhone(io.env, root);
  io.out(`\nPaired. The page: ${address}\nOn the phone: add it to the Home Screen, open it from there, and turn the alerts on. On an iPhone alerts work only that way.\nA sleeping computer cannot be reached. While something waits for you, and it is plugged in, changehop keeps this one from going to sleep by itself, for at most 12 hours.\n`);
  return 0;
}

async function off(io: CommandIo): Promise<number> {
  requirePerson(io, "phone off", "turn the phone off for a project");
  const { dbPath } = needProject(io);
  const db = openDatabase(dbPath);
  try {
    io.out(leavePhone(db) ? "Off for this project: the phone shows nothing of it any more. It stays paired; `changehop phone unpair` takes that back, too.\n" : "The phone was not on for this project.\n");
  } finally {
    db.close();
  }
  return 0;
}

/** Forget the phone everywhere. Also for `changehop uninstall`. */
export async function forgetEverywhere(io: CommandIo, opts: PhoneOptions = {}): Promise<{ had: boolean; failed: string[]; tailscale: "off" | "left" | null }> {
  let p: Phone | null = null;
  let had = existsSync(phoneFile(io.env));
  try {
    p = readPhone(io.env);
  } catch {
    // Damaged: it goes away all the same.
  }
  endPhone(io.env);
  // The phone's owner hears of it, whoever did this.
  if (p?.alerts) await sendPush(p.alerts, p.vapid, "unpaired", { kind: "unpaired" }, opts.post);
  forgetPhone(io.env);
  const failed = eachProject(io.env, (db) => { if (leavePhone(db)) had = true; }, project(io)?.root);
  return { had, failed, tailscale: p?.tailscale ? (unserve(io.env) ? "off" : "left") : null };
}

async function unpair(io: CommandIo, opts: PhoneOptions): Promise<number> {
  requirePerson(io, "phone unpair", "unpair the phone");
  if (!yes(await io.ask("Unpair your phone? It can then see and approve nothing, in no project. Approvals you already gave stay. [y/N] "))) {
    io.out("Nothing changed.\n");
    return 0;
  }
  const r = await forgetEverywhere(io, opts);
  io.out(r.had ? "Unpaired. You can delete the page and its passkey from the phone.\n" : "No phone was paired, so there was nothing to take back.\n");
  if (r.tailscale === "off") io.out("Tailscale does not pass the page on any more.\n");
  if (r.tailscale === "left") io.out(`Tailscale did not answer. Run \`tailscale serve --https=${HTTPS_PORT} off\` once it is there again; until then it points to nothing.\n`);
  if (r.failed.length) io.out(`changehop could not open ${r.failed.join(", ")}. The key stored there does not count any more, but run \`changehop phone unpair\` there before you pair a phone again.\n`);
  return 0;
}

async function test(io: CommandIo, opts: PhoneOptions): Promise<number> {
  requirePerson(io, "phone test", "send a test alert");
  const p = readPhone(io.env);
  if (!p) throw new BridgeError("No phone is paired.", "Run `changehop phone on` in a project's folder.");
  if (!p.alerts) throw new BridgeError("The phone's alerts are off.", `Open ${p.address} on the phone (on an iPhone from its Home Screen) and turn them on.`);
  const r = await sendPush(p.alerts, p.vapid, "test", { kind: "test" }, opts.post);
  updatePhone(p.publicKey, { lastAlert: { at: now(), ok: r.how === "sent", error: r.error }, ...(r.how === "gone" ? { alerts: null } : {}) }, io.env);
  if (r.how !== "sent") throw new BridgeError(`The alert was not sent: ${r.error}`, r.how === "gone" ? "The phone does not take alerts any more. Turn them on again in the page." : "Check this computer's internet connection and try again.");
  io.out(`${serviceName(p.alerts.endpoint)}'s push service took it. changehop cannot see whether the phone showed it: look there.\n`);
  return 0;
}

/** `changehop phone-serve`: started by changehop itself. */
export async function phoneServe(io: CommandIo): Promise<void> {
  await runPhone({ env: withUsualPath(io.env), say: (line) => process.stderr.write(line) });
}
