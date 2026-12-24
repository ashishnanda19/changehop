/** `changehop app`: is the Mac app paired, take the pairing back, and (for the app itself) serve it. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { inAgentShell } from "../adapters/index.js";
import { fingerprint, macKey, pairingOf, unpairMac, unpairProject } from "../core/appkey.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { listProjects } from "../core/install.js";
import { resolveLocation } from "../core/location.js";
import { requirePerson, withDb, type CommandIo } from "./commands.js";
import { localTime } from "./format.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

/**
 * An app started from the Finder has almost nothing on its PATH, so the
 * agents' command-line tools and npm would not be found. Add the usual
 * places, after what is already there.
 */
export function withUsualPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = env.HOME || homedir();
  const have = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const usual = [dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return { ...env, PATH: [...have, ...usual.filter((d) => !have.includes(d) && existsSync(d))].join(delimiter) };
}

export async function app(io: CommandIo, args: string[]): Promise<number> {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && action !== "serve" && action !== "unpair")) {
    throw new BridgeError(`Unknown \`changehop app\` arguments: ${args.join(" ")}.`, "Use `changehop app` or `changehop app unpair`. The Mac app runs `changehop app serve` itself.");
  }
  if (action === "serve") return serve(io);
  if (action === "unpair") return unpair(io);
  const key = macKey(io.env);
  if (!key) {
    io.out("The changehop Mac app is not paired on this computer, so it can approve nothing.\n");
    return 0;
  }
  io.out(`The changehop Mac app is paired since ${localTime(key.pairedAt)} (key ${fingerprint(key.publicKey)}). Each approval needs your fingerprint or Mac password.\n`);
  let here: string | null = null;
  try {
    const { dbPath, root } = resolveLocation(io.cwd, io.env);
    if (existsSync(dbPath)) {
      here = withDb(io, (db) => {
        const state = pairingOf(db, io.env);
        return state === "here" ? `It can approve changes in ${root}.` : state === "mismatch" ? `In ${root} another key is stored, so it can approve nothing there. If you did not expect that, something wrote to changehop's database.` : `It cannot approve changes in ${root} yet: turn that on in the app.`;
      });
    }
  } catch (err) {
    if (!(err instanceof BridgeError)) throw err;
    // Not in a project: the line above is all there is to say.
  }
  if (here) io.out(`${here}\n`);
  io.out("To take this back: `changehop app unpair`.\n");
  return 0;
}

/** Forget the app's key, here and in every project changehop knows. */
async function unpair(io: CommandIo): Promise<number> {
  requirePerson(io, "app unpair", "unpair the Mac app");
  let key: string | null = null;
  try {
    const mac = macKey(io.env);
    key = mac ? fingerprint(mac.publicKey) : null;
  } catch {
    key = "unreadable";
  }
  if (!yes(await io.ask(`Unpair the changehop Mac app${key ? ` (key ${key})` : ""}? It can then approve nothing until you pair it again. Approvals you already gave stay. [y/N] `))) {
    io.out("Nothing changed.\n");
    return 0;
  }
  const paths = new Set(listProjects(io.env).map((p) => p.root));
  try {
    paths.add(resolveLocation(io.cwd, io.env).root);
  } catch (err) {
    if (!(err instanceof BridgeError)) throw err;
    // Not in a project.
  }
  let n = unpairMac(io.env) ? 1 : 0;
  const failed: string[] = [];
  for (const root of paths) {
    try {
      const { dbPath } = resolveLocation(root, {});
      if (!existsSync(dbPath)) continue;
      const db = openDatabase(dbPath);
      try {
        if (unpairProject(db)) n++;
      } finally {
        db.close();
      }
    } catch {
      if (existsSync(root)) failed.push(root);
    }
  }
  io.out(n ? "Unpaired. The Mac app can approve nothing until you pair it again.\n" : "The Mac app was not paired, so there was nothing to take back.\n");
  if (failed.length) io.out(`changehop could not open ${failed.join(", ")}. The key stored there does not count any more, but run \`changehop app unpair\` there before you pair the app with it again.\n`);
  return 0;
}

/** Until the app closes the pipe. Refused in an agent's shell, like approving. */
async function serve(io: CommandIo): Promise<number> {
  if (inAgentShell(io.env) || io.env.CHANGEHOP_AGENT) {
    throw new BridgeError("`changehop app serve` was run from a coding agent's shell. It is for the changehop Mac app, where a person approves.", "Ask the person to look in the app, or to run `changehop pending` in their own terminal.");
  }
  if (io.terminalInput) {
    throw new BridgeError("`changehop app serve` is how the changehop Mac app talks to changehop, not a command to type.", "Use `changehop pending`, `changehop approve` or `changehop dashboard` in a terminal.");
  }
  const { AppSession } = await import("../app/serve.js");
  const session = new AppSession({ env: withUsualPath(io.env), send: (m) => process.stdout.write(JSON.stringify(m) + "\n") });
  const timer = setInterval(() => session.tick(), 1000);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const stop = () => lines.close();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  // The app is gone: nobody is left to answer.
  process.stdout.once("error", stop);
  lines.on("line", (line) => void session.handle(line));
  await new Promise<void>((resolve) => lines.once("close", resolve));
  clearInterval(timer);
  session.close();
  return 0;
}
