/**
 * changehop starting itself as a process of its own, which outlives the hook
 * or MCP server that starts it. Its output goes to a log in the data folder,
 * so nobody waits for it.
 */
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { dataDirOf } from "./location.js";
import { bridgeBinPath, type LaunchCommand } from "./self.js";

type Env = Readonly<Record<string, string | undefined>>;

const KEPT = ["CHANGEHOP_NOTIFY_COMMAND", "CHANGEHOP_STATE_DIR", "CHANGEHOP_KEYS_DIR"];

/** The environment without changehop's own variables, which belong to one agent or folder. */
export function withoutOwn(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && ((!k.startsWith("CHANGEHOP_") && !k.startsWith("BRIDGE_")) || KEPT.includes(k))) out[k] = v;
  return out;
}

export interface Background {
  args: string[];
  cwd: string;
  root: string;
  env: Env;
  /** On top of the person's own environment. */
  extra?: Record<string, string>;
  log: string;
  launch?: LaunchCommand | undefined;
}

export function startInBackground({ args, cwd, root, env, extra, log: name, launch }: Background): void {
  const childEnv = { ...withoutOwn(env), ...extra };
  // An app that was not started from a terminal knows few folders. The one with Node has npm, too.
  childEnv.PATH = [childEnv.PATH ?? "/usr/local/bin:/usr/bin:/bin", dirname(process.execPath)].join(delimiter);
  const command = launch ?? { command: process.execPath, args: [bridgeBinPath()] };
  let log: number | "ignore" = "ignore";
  try {
    log = openSync(join(dataDirOf(root).dir, name), "a", 0o600);
  } catch {
    // No log file: the result is still in the database.
  }
  try {
    const child = spawn(command.command, [...command.args, ...args], { cwd, env: childEnv, detached: true, stdio: ["ignore", log, log] });
    child.on("error", () => undefined);
    child.unref();
  } finally {
    if (typeof log === "number") closeSync(log);
  }
}
