/** Turning prompt capture on and off: the setting and the agents' hooks together, for the command line and the Mac app. */
import { ADAPTERS } from "../adapters/index.js";
import type { AgentAdapter, FileChange } from "../adapters/types.js";
import { listAgents } from "./agents.js";
import type { Db } from "./db.js";
import { defaultLaunch } from "./self.js";
import { setCapture } from "./work.js";

/** This project's agents whose hooks can send changehop what the person asks. */
export const captureAgents = (db: Db): AgentAdapter[] => ADAPTERS.filter((a) => a.capture && listAgents(db).some((r) => r.id === a.id));

/** Turn capture on here: the setting, and the prompt and edit hooks of the agents set up in this worktree. */
export function turnCaptureOn(db: Db, worktree: string): FileChange[] {
  setCapture(db, true);
  return captureAgents(db).flatMap((a) => a.capture!.install({ worktree, launch: defaultLaunch() }));
}

export function turnCaptureOff(db: Db, worktree: string): FileChange[] {
  setCapture(db, false);
  return captureAgents(db).flatMap((a) => a.capture!.remove(worktree));
}
