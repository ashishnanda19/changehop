/**
 * Is the process that serves the phone's page there (src/phone/service.ts),
 * and starting it. Apart from it, because every hook of an agent asks, and
 * must not load a server for that.
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { startInBackground } from "./background.js";
import { phoneFile } from "./phone.js";
import { stateDir } from "./statedir.js";
import { CHANGEHOP_VERSION } from "./version.js";

type Env = NodeJS.ProcessEnv;

/** How often it says that it is still there. */
export const MARK_MS = 60_000;

export const phonePid = (env: Env) => join(stateDir(env), "phone.json");

/** Which process wrote that it is the one, still there or not. */
export function phoneOwner(env: Env): number | null {
  try {
    return (JSON.parse(readFileSync(phonePid(env), "utf8")) as { pid: number }).pid;
  } catch {
    return null;
  }
}

/** Its process, or null when none is there. */
export function phoneProcess(env: Env): { pid: number; version: string } | null {
  const file = phonePid(env);
  try {
    const { pid, version } = JSON.parse(readFileSync(file, "utf8")) as { pid: number; version: string };
    // The system may have given a dead process's number to another one.
    if (!Number.isInteger(pid) || pid < 2 || Date.now() - statSync(file).mtimeMs > 3 * MARK_MS) return null;
    process.kill(pid, 0);
    return { pid, version };
  } catch {
    return null;
  }
}

const isNewer = (a: string, b: string): boolean => a.localeCompare(b, "en", { numeric: true }) > 0;

/** Start it if the phone is on and it is not there. Called often, so it costs one look at a file when no phone is paired. Never throws. */
export function ensurePhone(env: Env, root: string): void {
  try {
    if (!existsSync(phoneFile(env)) || process.env.CHANGEHOP_NO_BACKGROUND) return;
    const there = phoneProcess(env);
    // Projects can use different copies of changehop: the newest one serves the page, and they do not take turns.
    if (there && !isNewer(CHANGEHOP_VERSION, there.version)) return;
    if (there) endPhone(env);
    startInBackground({ args: ["phone-serve"], cwd: root, root, env, log: "phone.log" });
  } catch {
    // `changehop phone` says what is wrong.
  }
}

export function endPhone(env: Env): void {
  const there = phoneProcess(env);
  rmSync(phonePid(env), { force: true });
  if (there && there.pid !== process.pid) {
    try {
      process.kill(there.pid, "SIGTERM");
    } catch {
      // It has ended.
    }
  }
}
