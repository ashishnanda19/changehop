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
  /**
   * Agent Skills folders in a project, relative to the worktree: where bridge
   * installs a skill for this agent, and every folder the agent loads skills
   * from (some agents read other agents' folders too).
   */
  skills: { install: string; reads: string[] };
  /**
   * How this agent's stop hook talks to `bridge hook stop`. `install` writes
   * the hook entry (as part of `install`). The core decides what to ask; the
   * adapter knows the agent's input and output format.
   */
  stopHook?: StopHook;
}

export interface StopHook {
  /** True when bridge must not ask now: the agent is already continuing because of a stop hook, or the run did not end normally. */
  skip(input: Record<string, unknown>): boolean;
  /** What to print on stdout so the agent goes on with `message`. */
  reply(message: string): string;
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
