import type { LaunchCommand } from "../core/self.js";

/**
 * An adapter connects one kind of agent (Claude Code, Cursor, ...) to bridge.
 * Everything agent-specific lives in its adapter; the core only knows the
 * agent's id. Adding a new agent means adding one adapter.
 */
export interface AgentAdapter {
  /** Value of BRIDGE_AGENT for this agent, e.g. "cursor". */
  id: string;
  /** Human-facing name, e.g. "Cursor". */
  displayName: string;
  /** Write this agent's config files into the worktree. */
  install(ctx: InstallContext): FileChange[];
  /** Plain-English steps the person must do after `bridge init`. */
  afterInstall: string[];
}

export interface InstallContext {
  worktree: string;
  launch: LaunchCommand;
}

export type FileAction = "created" | "updated" | "unchanged";

export interface FileChange {
  path: string;
  action: FileAction;
}
