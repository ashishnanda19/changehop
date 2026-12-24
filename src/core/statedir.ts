import { homedir } from "node:os";
import { join } from "node:path";

/** changehop's own folder in the person's home: the project list, run worktrees, and whether the Mac app is running. */
export function stateDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.CHANGEHOP_STATE_DIR || join(env.HOME || homedir(), ".changehop");
}
