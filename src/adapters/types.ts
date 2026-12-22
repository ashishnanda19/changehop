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
  /**
   * The project folder, if this agent names it in the environment of the
   * MCP servers it starts. Used only when BRIDGE_WORKTREE is not set.
   */
  projectDir?(env: AgentEnv): string | undefined;
  /**
   * True when `env` is a shell this agent runs commands in, so a person did
   * not type the command. Lets `bridge approve` refuse an agent.
   */
  isAgentShell?(env: AgentEnv): boolean;
}

export type AgentEnv = Readonly<Record<string, string | undefined>>;

export interface InstallContext {
  worktree: string;
  launch: LaunchCommand;
}

export type FileAction = "created" | "updated" | "unchanged";

export interface FileChange {
  path: string;
  action: FileAction;
}
