import type { TurnEnd } from "../core/memory.js";
import type { LaunchCommand } from "../core/self.js";

export type { TurnEnd };

/**
 * An adapter connects one kind of agent (Claude Code, Grok Build, ...) to changehop.
 * Everything agent-specific lives in its adapter; the core only knows the
 * agent's id. Adding a new agent means adding one adapter.
 */
export interface AgentAdapter {
  /** Value of CHANGEHOP_AGENT for this agent, e.g. "cursor". */
  id: string;
  /** Human-facing name, e.g. "Grok Build". */
  displayName: string;
  /**
   * Other names a person may type for this agent, the first shown in help.
   * For an agent renamed by its vendor: the stored id stays, the new name is
   * typed (Grok Build keeps the id "cursor").
   */
  aliases?: readonly string[];
  /**
   * Further programs of the same agent that read their own config and run
   * hooks in their own format (Grok Build's terminal, `grok`). `install`
   * writes their files too. Their hook commands carry `--surface <id>`.
   */
  surfaces?: readonly AgentSurface[];
  /** What to try when a hook has never run, for `changehop doctor`. */
  hookHelp?: string;
  /**
   * The project instruction files this agent loads by itself, relative to the
   * worktree; a folder of them as "dir/*.ext". changehop's own files and
   * sections in them are left out where they are read.
   */
  instructions?: readonly string[];
  /** Where it comes in lists and examples: lower first. Without it, after those that have one. */
  order?: number;
  /**
   * Signs that this agent is on the computer, for the guided setup's
   * suggestion: programs on PATH, and folders in the home folder. Only
   * whether they exist is checked; nothing in them is read.
   */
  detect?: { programs: string[]; folders: string[] };
  /** Nobody has tried it with the real agent yet. `changehop init` and the help say so. */
  untested?: true;
  /** A plain `changehop init` leaves it out until it is listed in `--agents` once; after that it is refreshed like the others. */
  optIn?: true;
  /** Write this agent's config files into the worktree. */
  install(ctx: InstallContext): FileChange[];
  /**
   * Take out everything install, capture and deliver wrote, under changehop's
   * name or bridge's (its old name), keeping the rest of each file.
   * Optional for adapters written outside changehop; without it, `changehop
   * remove` says which agent's files it left.
   */
  remove?(worktree: string): FileChange[];
  /** Plain-English steps the person must do after `changehop init`. */
  afterInstall: string[];
  /**
   * The project folder, if this agent names it in the environment of the
   * MCP servers it starts. Used only when CHANGEHOP_WORKTREE is not set.
   */
  projectDir?(env: AgentEnv): string | undefined;
  /**
   * True when `env` is a shell this agent runs commands in, so a person did
   * not type the command. Lets `changehop approve` refuse an agent.
   */
  isAgentShell?(env: AgentEnv): boolean;
  /**
   * Agent Skills folders in a project, relative to the worktree: where changehop
   * installs a skill for this agent, and every folder the agent loads skills
   * from (some agents read other agents' folders too).
   */
  skills: { install: string; reads: string[] };
  /**
   * How this agent's stop hook talks to `changehop hook stop`. `install` writes
   * the hook entry (as part of `install`). The core decides what to ask; the
   * adapter knows the agent's input and output format.
   */
  stopHook?: StopHook;
  /** How this agent's hook before an edit talks to `changehop hook guard`. `install` writes the hook entry. */
  guard?: GuardHook;
  /**
   * True when this agent's main program runs the hook, as far as the hook's
   * input says. For a program that also runs other agents' hook files: those
   * hooks then do nothing (see AgentSurface.runsHooks).
   */
  runsHooks?(input: Record<string, unknown>): boolean;
  capture?: CaptureHooks;
  deliver?: DeliverHooks;
  /** The conversations this agent keeps on this computer, for `changehop learn` (only after the person's own yes). */
  conversations?: Conversations;
  /**
   * How changehop starts this agent's own command-line tool, non-interactively,
   * to apply an approved change on its own branch (`changehop run`). Leave it
   * out when the agent's docs or terms do not allow it.
   */
  runner?: AgentRunner;
  /**
   * The hook file, when a session in a linked git worktree runs the one of
   * the main checkout, too. The hooks of the main checkout then do nothing
   * in a worktree that has its own: each event would count twice.
   */
  sharedHookFile?: string;
  /**
   * The folder a hook's session works in, from the hook's input. For an agent
   * that runs the main checkout's hooks in every linked worktree: the hook
   * then counts for the session's own worktree.
   */
  sessionFolder?(input: Record<string, unknown>): string | null;
  /** How a hook of this agent can wake an open, idle session. Leave it out when its docs have no such way. */
  wake?: WakeHook;
}

/** A hook that starts when the agent stops, waits in the background, and can make the session go on (core/fix.ts). */
export interface WakeHook {
  /** The program a person opens a session with. It takes the first prompt as its argument. */
  program: string;
  install(ctx: InstallContext): FileChange[];
  remove(worktree: string): FileChange[];
  session(input: Record<string, unknown>): string | null;
  /** The exit code that wakes the session with what was written to stderr. */
  exitCode: number;
}

/**
 * One more program of an agent (see AgentAdapter.surfaces). Hooks run by
 * another agent's program for compatibility do nothing: the core asks every
 * surface whether it is the program running the hook.
 */
export interface AgentSurface {
  /** Value of `--surface`, e.g. "terminal". */
  id: string;
  displayName: string;
  /** True when `env` is a hook started by this program. */
  runsHooks(env: AgentEnv): boolean;
  stopHook?: StopHook;
  guard?: GuardHook;
  capture?: Pick<CaptureHooks, "prompt" | "promptReply" | "editPath" | "editReply">;
  deliver?: Pick<DeliverHooks, "session" | "reply" | "startsAt" | "opens">;
  /** What to try when one of its hooks has never run, for `changehop doctor`. */
  hookHelp?: string;
  /** The instruction files this program loads by itself (see AgentAdapter.instructions). */
  instructions?: readonly string[];
}

/** Where an agent keeps its conversations, and how to find in them what the person typed. */
export interface Conversations {
  /** Files that may belong to these project folders. Each entry's own folder is checked afterwards. */
  files(folders: string[], env: AgentEnv): string[];
  /** A cheap look at a line before it is parsed: can it hold something the person typed? */
  worthReading(line: string): boolean;
  /**
   * One entry: null when its form is not known. `typed` is what the person
   * typed, or null for everything else (answers, tools, summaries).
   */
  entry(value: Record<string, unknown>): { folder: string; at: string; typed: string | null } | null;
}

/** What changehop gives a runner to build the command line. */
export interface RunContext {
  brief: string;
  worktree: string;
  timeoutSec: number;
  /** Spending cap per run in US dollars, for CLIs that take one. */
  budgetUsd: number;
  /** A file the CLI may write its final message to. */
  outputFile: string;
  /** How to start changehop's MCP server. */
  launch: LaunchCommand;
  /** An empty folder made for this run, outside the worktree, removed afterwards. */
  scratchDir: string;
  /** The conversation of an earlier try to go on in; only for a runner that `resumes`. */
  resume?: string | undefined;
  /** The person's environment, to find the CLI's own settings (never its login). */
  env: AgentEnv;
}

/** What the agent's CLI printed, for `parse`. */
export interface RunOutput {
  stdout: string;
  exitCode: number | null;
  /** The contents of RunContext.outputFile, if the CLI wrote it. */
  outputFileText: string | null;
  stderr: string;
}

export interface AgentRunner {
  /** The program on PATH, e.g. "claude". */
  program: string;
  /** Nobody has run it with the real CLI yet. */
  untested?: true;
  /** `args` can go on in an earlier conversation (RunContext.resume). Without it, a new try gets the whole brief again. */
  resumes?: true;
  /**
   * After a run that failed: is a usage limit used up, and when does it reset
   * (ISO, or null when the CLI does not say)? Must not use a model.
   */
  limit?(run: (args: string[]) => { status: number | null; stdout: string }, said: string): { until: string | null } | null;
  /**
   * Is the CLI signed in in a way changehop may use? Runs the CLI's own status
   * command through `run` and returns only the kind of login, never the account.
   */
  auth?(run: (args: string[]) => { status: number | null; stdout: string }, env: AgentEnv): { ok: boolean; kind: string; why?: string };
  /** The arguments after the program name. */
  args(ctx: RunContext): string[];
  /** Extra environment for the CLI, on top of the person's own (without changehop's variables). */
  env?(ctx: RunContext): Record<string, string>;
  /** Did the run succeed, a short summary, and its cost if the CLI reports one. */
  parse(out: RunOutput): { ok: boolean; summary: string; costUsd: number | null; /** What the CLI said it did not let the agent do. */ refused?: string[]; /** Its conversation, to go on in (see `resumes`). */ conversation?: string | null };
  /** Whose money or plan limits a run uses, shown before every run. */
  costNote(ctx: { budgetUsd: number }): string;
  /** The terms as checked, shown before the first run in a project. */
  termsNote: string;
  /** A warning about what the agent may do unasked, shown with the plan. */
  powersNote: string;
}

/**
 * Hooks that hand the agent its approved updates when a session or task
 * starts (`changehop hook deliver`). Installed while delivery is on. They
 * never record the prompt.
 */
export interface DeliverHooks {
  /** Add the deliver hooks to this agent's hook file, keeping every other hook. */
  install(ctx: InstallContext): FileChange[];
  /** Take them out again. */
  remove(worktree: string): FileChange[];
  /** The session or conversation id from the hook input, so the same updates are delivered once per session. */
  session(input: Record<string, unknown>): string | null;
  /** What to print: `text` added to the agent's context, or the "nothing to add" answer when null. */
  reply(text: string | null, input: Record<string, unknown>): string;
  /** When the first deliver hook of a session runs: at its start (the default), or only after its first tool call. */
  startsAt?: "session" | "first-tool-call";
  /** True for the event that only opens (or reopens) a session: no turn has begun. Without it, every deliver hook is part of a turn. */
  opens?(input: Record<string, unknown>): boolean;
}

/**
 * Prompt and edit hooks, installed only with the person's consent
 * (`changehop capture on`). The core records; the adapter knows the formats.
 */
export interface CaptureHooks {
  /** Add the prompt and edit hooks to this agent's hook file, keeping every other hook. */
  install(ctx: InstallContext): FileChange[];
  /** Take changehop's prompt and edit hooks out again. */
  remove(worktree: string): FileChange[];
  /** The person's prompt from the hook input, or null. */
  prompt(input: Record<string, unknown>): { text: string; conversation: string | null; onlyIfNew: boolean } | null;
  /** What to print after a prompt; `message` is set when a request was recorded. */
  promptReply(message: string | null): string;
  /** The edited files' paths from the edit hook input (one, several for a patch, or null). */
  editPath(input: Record<string, unknown>): string | string[] | null;
  /** What to print after an edit. */
  editReply(): string;
}

/** The hook that runs before an edit (`changehop hook guard`), so two agents do not change one file unnoticed. */
export interface GuardHook {
  /** The session or conversation id: the same one the stop hook gives, since a turn's end releases its files. */
  session(input: Record<string, unknown>): string | null;
  /** The files about to be edited; empty when the input names none. */
  paths(input: Record<string, unknown>): string[];
  /** What to print: `reason` stops this edit and is shown to the agent; null lets it go ahead. */
  reply(reason: string | null): string;
}

export interface StopHook {
  /** True when changehop must not ask now: the agent is already continuing because of a stop hook, or the run did not end normally. */
  skip(input: Record<string, unknown>): boolean;
  /** True when the session itself is closing, after its last turn ended or in the middle of one: no turn is recorded. */
  closes?(input: Record<string, unknown>): boolean;
  /**
   * How the turn ended, for memory: the session id, finished or cut short
   * (and why), and the agent's last message if its hook sends it. Read for
   * the stop hook and for the checkpoint hook (`changehop hook checkpoint`),
   * which runs when a turn ends early. Without it, turns are recorded as
   * finished, in one session.
   */
  turn?(input: Record<string, unknown>, env: AgentEnv): TurnEnd;
  /**
   * How changehop learns of a turn cut short (an error, a usage limit):
   * "hook" when install adds a checkpoint hook for it, "status" when the stop
   * hook's input says so. Left out when the agent has neither.
   */
  cutoffs?: "hook" | "status";
  /** What to print on stdout so the agent goes on with `message`. */
  reply(message: string): string;
}

export type AgentEnv = Readonly<Record<string, string | undefined>>;

export interface InstallContext {
  worktree: string;
  launch: LaunchCommand;
}

export type FileAction = "created" | "updated" | "unchanged" | "removed";

export interface FileChange {
  path: string;
  action: FileAction;
}
