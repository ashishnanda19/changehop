import { join } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, hookCommand, type HookEvent, isBridgeHook, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile, withEntry, withGroup } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { removeOwnedFile, writeOwnedFile } from "./text-files.js";
import { upsertTomlMcpServer } from "./toml-config.js";
import type { AgentAdapter, AgentSurface, InstallContext } from "./types.js";

// Grok Build, called Cursor until 2026-11-30. One agent with two programs:
// - the desktop app (the "Agents Window", Cursor's app renamed) reads .cursor/
//   in Cursor's format, unchanged: docs.grok.com/build/agents-window/mcp,
//   /hooks and /rules (checked 2026-12-24);
// - the terminal, `grok`, reads .grok/ in its own format, and for
//   compatibility also .cursor/, .mcp.json and .claude/ (on by default):
//   xai-org/grok-build user guide 05, 07, 10, 12 and 14, and
//   docs.grok.com/build/features/hooks and /settings/reference (checked 2026-12-24).
// The stored id stays "cursor": changes, deliveries, runs and approval
// signatures already use it (SPEC, Phase 8). People type "grok-build".

const RULE_MARKER = "<!-- managed by `changehop init`; edits are replaced -->";
const LEGACY_RULE_MARKER = "<!-- managed by `bridge init`; edits are replaced -->";
const ID = "cursor";
const TERMINAL = "terminal";

/** Desktop app project rule: .cursor/rules/*.mdc with YAML frontmatter; alwaysApply puts it in every chat. */
export function cursorRule(): string {
  return `---
description: ${JSON.stringify(GUIDANCE_DESCRIPTION)}
alwaysApply: true
---
${RULE_MARKER}
# ${GUIDANCE_TITLE}

${GUIDANCE_BODY}
`;
}

const desktopHooks = (worktree: string) => join(worktree, ".cursor", "hooks.json");
const terminalHooks = (worktree: string) => join(worktree, ".grok", "hooks", "changehop.json");

/**
 * The terminal's hook file: {"hooks": {"<Event>": [{"matcher"?, "hooks": [{"type": "command", "command", "timeout"}]}]}},
 * Claude-style groups with PascalCase event names. changehop's own file, so
 * nothing else is in it unless the person adds something.
 */
function setTerminalGroups(worktree: string, events: string[], event: HookEvent, group: Record<string, unknown> | null) {
  return updateJsonFile(terminalHooks(worktree), worktree, (config, shown) => {
    let hooks = objectAt(config.hooks, '"hooks"', shown);
    for (const name of events) hooks = setKey(hooks, name, withGroup(listAt(hooks[name], `"hooks.${name}"`, shown), event, group));
    return { ...config, hooks };
  });
}

function terminalGroup(ctx: InstallContext, event: HookEvent, timeout: number, matcher?: string) {
  return { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: hookCommand(ctx.launch, event, ID, ctx.worktree, TERMINAL), timeout }] };
}

/** The desktop app's flat hook lists: change changehop's `event` entry on each of these events. */
function setDesktopEntries(worktree: string, events: string[], event: HookEvent, entry: Record<string, unknown> | null) {
  return updateJsonFile(desktopHooks(worktree), worktree, (config, shown) => {
    let hooks = objectAt(config.hooks, '"hooks"', shown);
    for (const name of events) hooks = setKey(hooks, name, withEntry(listAt(hooks[name], `"hooks.${name}"`, shown), event, entry));
    return entry ? { version: 1, ...config, hooks } : { ...config, hooks };
  });
}

const USAGE_LIMIT = /\b(rate|usage).?limit|\b429\b/i;

/** The terminal's names, in hooks, for the tools that change files. 2.x offers its models others, but gives hooks these (seen). */
const EDIT_TOOLS = "search_replace|write|Delete";

/**
 * What grok may use when changehop starts it: a list of what is allowed,
 * since a command can also run through monitor, a subagent or a schedule.
 * 2.x takes 1.x's names (seen); Delete is there from 2.x on.
 */
const RUN_TOOLS = "read_file,list_dir,grep,search_replace,write,Delete,todo_write,search_tool,use_tool";

/** The file an edit tool's input names: file_path in the terminal (seen). The desktop app's docs do not say, so the likely ones are tried. */
function editedFile(toolInput: unknown): string[] {
  const tool = (typeof toolInput === "object" && toolInput !== null ? toolInput : {}) as Record<string, unknown>;
  const path = str(tool.file_path) ?? str(tool.path) ?? str(tool.target_file);
  return path ? [path] : [];
}

/**
 * `grok`, the terminal. It sets GROK_HOOK_EVENT on every hook it runs
 * (Runner-injected variables), including the Claude Code and desktop app
 * hooks it reads for compatibility; those then do nothing.
 * Input is camelCase (sessionId, stopHookActive, toolInput).
 */
const terminal: AgentSurface = {
  id: TERMINAL,
  displayName: "Grok Build's terminal (grok)",
  runsHooks: (env) => typeof env.GROK_HOOK_EVENT === "string" && env.GROK_HOOK_EVENT !== "",
  // What follows was seen with the real grok 1.0.116 and 2.0.25 and a stand-in
  // for the model (eval/agents, 2026-12-26), too.
  // Stop: {"decision": "block", "reason"} keeps it working, the reason fed
  // back as a user message. stopHookActive is true once a stop hook already
  // blocked this turn; a Stop with reason "shutdown" or "channel_closed" is
  // the session ending, not a turn.
  // StopFailure (input `error`: rate_limit, ...) and StopCancelled run
  // instead of Stop when a turn ends early; both are observation only, and
  // GROK_HOOK_EVENT names the event: "stop_failure", "stop_cancelled" (seen;
  // StopCancelled is not in the current list of events, but 2.0.25 runs it).
  // A session that ends runs one more Stop, whatever ended the turn before.
  stopHook: {
    skip: (input) => input.stopHookActive === true || (typeof input.reason === "string" && input.reason !== "end_turn"),
    reply: (message) => JSON.stringify({ decision: "block", reason: message }),
    closes: (input) => input.reason === "shutdown" || input.reason === "channel_closed",
    turn: (input, env) => {
      const session = str(input.sessionId);
      const event = (env.GROK_HOOK_EVENT ?? "").replace(/_/g, "").toLowerCase();
      if (event === "stopfailure") {
        const detail = str(input.errorDetails);
        return { session, ended: "cut", why: str(input.error) ?? "an API error", lastMessage: null, detail, limit: input.error === "rate_limit" || USAGE_LIMIT.test(detail ?? "") };
      }
      if (event === "stopcancelled") return { session, ended: "cancelled" };
      return { session, ended: "finished", lastMessage: str(input.lastAssistantMessage), background: Array.isArray(input.backgroundTasks) && input.backgroundTasks.length > 0 };
    },
    cutoffs: "hook",
  },
  // PreToolUse: {"decision": "deny", "reason"} stops the call and the model
  // sees the reason; no output lets it run (user guide 10-hooks, checked 2026-12-24).
  guard: {
    session: (input) => str(input.sessionId),
    paths: (input) => editedFile(input.toolInput),
    reply: (reason) => (reason ? JSON.stringify({ decision: "deny", reason }) : ""),
  },
  // Loaded by itself: .grok/rules/*.md, the desktop app's .cursor/rules/*.mdc
  // (unless the person turned that off), AGENTS.md and CLAUDE.md (seen).
  instructions: [".cursor/rules/*.mdc", ".grok/rules/*.md", "AGENTS.md", "CLAUDE.md"],
  // Delivery: SessionStart's output is ignored and an allowing
  // UserPromptSubmit cannot add context, so the update arrives through
  // PostToolUse hookSpecificOutput.additionalContext, after the agent's first
  // tool call of the task.
  deliver: {
    session: (input) => str(input.sessionId),
    reply: (text) => (text ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } }) : ""),
    startsAt: "first-tool-call",
  },
  // Capture (after `changehop capture on`): the prompt from UserPromptSubmit,
  // edited paths from PostToolUse (both seen). An allowing prompt hook's
  // output is discarded.
  capture: {
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.sessionId), onlyIfNew: false } : null;
    },
    promptReply: () => "",
    editPath: (input) => {
      const tool = (input.toolInput ?? {}) as Record<string, unknown>;
      return str(tool.file_path) ?? str(tool.path) ?? str(tool.target_file);
    },
    editReply: () => "",
  },
  hookHelp: "In grok, run /hooks-trust in this folder (project hooks are skipped until the folder is trusted), then check the Hooks tab with /hooks.",
};

export const grokBuild: AgentAdapter = {
  id: ID,
  displayName: "Grok Build",
  aliases: ["grok-build", "grok"],
  order: 20,
  detect: { programs: ["grok"], folders: [".grok", ".cursor"] },
  surfaces: [terminal],
  install(ctx) {
    const { worktree, launch } = ctx;
    const env = { CHANGEHOP_AGENT: ID, CHANGEHOP_WORKTREE: worktree };
    return [
      // Desktop app: .cursor/mcp.json, {"mcpServers": {name: {type: "stdio", command, args, env}}}.
      upsertMcpServer(join(worktree, ".cursor", "mcp.json"), "changehop", { type: "stdio", ...launch, env }, worktree),
      // Desktop app rules: .cursor/rules/<name>.mdc (plain .md is ignored there).
      writeOwnedFile(join(worktree, ".cursor", "rules", "changehop.mdc"), cursorRule(), RULE_MARKER, worktree),
      // The same rules under their name from before the rename: one copy, not two.
      removeOwnedFile(join(worktree, ".cursor", "rules", "bridge.mdc"), LEGACY_RULE_MARKER),
      // Desktop app stop hook: {"version": 1, "hooks": {"stop": [{"command", "timeout" (seconds), "loop_limit"}]}},
      // run from the project root. loop_limit 1: at most one follow-up from this hook.
      updateJsonFile(desktopHooks(worktree), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const kept = listAt(hooks.stop, '"hooks.stop"', shown).filter((h) => !isBridgeHook((h as { command?: unknown }).command));
        const ours = { command: stopHookCommand(launch, ID, worktree), timeout: STOP_HOOK_TIMEOUT, loop_limit: 1 };
        return { version: 1, ...config, hooks: { ...hooks, stop: [...kept, ours] } };
      }),
      // Guard: before an edit, so two agents do not change one file unnoticed (Phase 10).
      setDesktopEntries(worktree, ["preToolUse"], "guard", { command: hookCommand(launch, "guard", ID, worktree), timeout: CAPTURE_HOOK_TIMEOUT, matcher: "Write|Delete" }),
      // Terminal MCP: [mcp_servers.changehop] in .grok/config.toml, the source
      // grok ranks first. Without it grok would take the "changehop" entry from
      // .cursor/mcp.json or Claude Code's .mcp.json. Repo-local servers need folder trust.
      upsertTomlMcpServer(join(worktree, ".grok", "config.toml"), "changehop", { ...launch, env }, worktree),
      // Terminal rules: it reads .cursor/rules/, so the copy that older versions wrote for it cost the same tokens twice.
      removeOwnedFile(join(worktree, ".grok", "rules", "changehop.md"), RULE_MARKER),
      // Terminal stop hook (timeout in seconds; grok's own default for Stop is 600).
      setTerminalGroups(worktree, ["Stop"], "stop", terminalGroup(ctx, "stop", STOP_HOOK_TIMEOUT)),
      // Terminal: a turn cut short (StopFailure) or cancelled (StopCancelled) is only recorded (Phase 9).
      setTerminalGroups(worktree, ["StopFailure", "StopCancelled"], "checkpoint", terminalGroup(ctx, "checkpoint", CAPTURE_HOOK_TIMEOUT)),
      setTerminalGroups(worktree, ["PreToolUse"], "guard", terminalGroup(ctx, "guard", CAPTURE_HOOK_TIMEOUT, EDIT_TOOLS)),
    ];
  },
  remove: (worktree) =>
    removeFiles(worktree, {
      json: [".cursor/mcp.json", ".cursor/hooks.json", ".grok/hooks/changehop.json"],
      toml: [".grok/config.toml"],
      owned: [
        { file: ".cursor/rules/changehop.mdc", markers: [RULE_MARKER] },
        { file: ".cursor/rules/bridge.mdc", markers: [LEGACY_RULE_MARKER] },
        { file: ".grok/rules/changehop.md", markers: [RULE_MARKER] },
      ],
    }),
  // Desktop app stop input: status ("completed", "aborted" or "error") and
  // loop_count (follow-ups already sent); {"followup_message"} is sent as the next message.
  // Capture (only after `changehop capture on`): beforeSubmitPrompt has `prompt`
  // and `conversation_id` and answers {"continue", "user_message"}; it cannot
  // add context, so the agent learns request ids from get_updates. afterFileEdit
  // has `file_path` (absolute); it fires for the Agent's edits, not for
  // files changed by shell commands. The terminal's hooks go in its own file.
  capture: {
    install: (ctx) => {
      const entry = (event: "prompt" | "edit") => ({ command: hookCommand(ctx.launch, event, ID, ctx.worktree), timeout: CAPTURE_HOOK_TIMEOUT });
      return [
        setDesktopEntries(ctx.worktree, ["beforeSubmitPrompt"], "prompt", entry("prompt")),
        setDesktopEntries(ctx.worktree, ["afterFileEdit"], "edit", entry("edit")),
        setTerminalGroups(ctx.worktree, ["UserPromptSubmit"], "prompt", terminalGroup(ctx, "prompt", CAPTURE_HOOK_TIMEOUT)),
        setTerminalGroups(ctx.worktree, ["PostToolUse"], "edit", terminalGroup(ctx, "edit", CAPTURE_HOOK_TIMEOUT, EDIT_TOOLS)),
      ];
    },
    remove: (worktree) => [
      setDesktopEntries(worktree, ["beforeSubmitPrompt"], "prompt", null),
      setDesktopEntries(worktree, ["afterFileEdit"], "edit", null),
      setTerminalGroups(worktree, ["UserPromptSubmit"], "prompt", null),
      setTerminalGroups(worktree, ["PostToolUse"], "edit", null),
    ],
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.conversation_id), onlyIfNew: false } : null;
    },
    promptReply: () => JSON.stringify({ continue: true }),
    editPath: (input) => str(input.file_path),
    editReply: () => "",
  },
  // Delivery in the desktop app: sessionStart answers {"additional_context"};
  // the docs call it fire-and-forget. beforeSubmitPrompt cannot add context,
  // so within a session the update arrives through postToolUse
  // {"additional_context"}, after the agent's first tool call of the task.
  deliver: {
    install: (ctx) => {
      const entry = { command: hookCommand(ctx.launch, "deliver", ID, ctx.worktree), timeout: CAPTURE_HOOK_TIMEOUT };
      return [
        setDesktopEntries(ctx.worktree, ["sessionStart", "postToolUse"], "deliver", entry),
        setTerminalGroups(ctx.worktree, ["PostToolUse"], "deliver", terminalGroup(ctx, "deliver", CAPTURE_HOOK_TIMEOUT)),
      ];
    },
    remove: (worktree) => [
      setDesktopEntries(worktree, ["sessionStart", "postToolUse"], "deliver", null),
      setTerminalGroups(worktree, ["PostToolUse"], "deliver", null),
    ],
    session: (input) => str(input.session_id) ?? str(input.conversation_id),
    opens: (input) => input.hook_event_name === "sessionStart",
    reply: (text) => JSON.stringify(text ? { additional_context: text } : {}),
  },
  stopHook: {
    skip: (input) => (input.status !== undefined && input.status !== "completed" ? true : typeof input.loop_count === "number" && input.loop_count > 0),
    reply: (message) => JSON.stringify({ followup_message: message }),
    turn: (input) => {
      const session = str(input.conversation_id) ?? str(input.session_id);
      if (input.status === "error") return { session, ended: "cut", why: "an error" };
      if (input.status === "aborted") return { session, ended: "cancelled" };
      return { session, ended: "finished" };
    },
    cutoffs: "status",
  },
  // preToolUse must always answer valid JSON: anything else blocks the edit.
  // "deny" stops it, with agent_message for the agent; "ask" is not enforced
  // (docs.grok.com/build/agents-window/hooks, checked 2026-12-24).
  guard: {
    session: (input) => str(input.conversation_id) ?? str(input.session_id),
    paths: (input) => editedFile(input.tool_input),
    reply: (reason) => JSON.stringify(reason ? { permission: "deny", user_message: reason, agent_message: reason } : { permission: "allow" }),
  },
  // The desktop app also runs the hooks in .claude/settings.local.json. It puts
  // cursor_version in every hook's input, so changehop can tell. The docs do
  // not say outright that hooks from .claude/ get it too: UNTESTED.
  runsHooks: (input) => typeof input.cursor_version === "string",
  // The desktop app loads .cursor/rules/*.mdc and AGENTS.md (docs.grok.com/build/agents-window/rules).
  instructions: [".cursor/rules/*.mdc", "AGENTS.md"],
  // Project skills: .cursor/skills/ and .agents/skills/, and for compatibility
  // also .claude/skills/ (docs.grok.com/build/agents-window/skills, checked 2026-12-22).
  // The terminal reads .cursor/skills/ and .claude/skills/ for compatibility.
  skills: { install: ".cursor/skills", reads: [".cursor/skills", ".agents/skills", ".claude/skills"] },
  hookHelp: "Restart Grok Build in this folder and start a new chat. If it still has not run, check that .cursor/hooks.json is valid JSON (`changehop init` rewrites it).",
  // Set in every shell of the terminal's agent (seen). GROK_AGENT is there too,
  // but a person can set that one: it names the agent profile. The desktop
  // app's shell is not known.
  isAgentShell: (env) => env.GROK_SESSION_ID !== undefined,
  // `changehop run`, UNTESTED with an account; seen with a stand-in for the model. Headless `grok -p` is
  // documented for scripts and CI with an API key (XAI_API_KEY, "CI and
  // headless"); the Acceptable Use Policy (2026-08-14) forbids unauthorized
  // automated access. A stored login wins over XAI_API_KEY (Auth Precedence),
  // so grok gets an empty GROK_HOME of the run's own: it has no login to use,
  // and changehop never reads, copies or moves ~/.grok.
  runner: {
    program: "grok",
    untested: true,
    auth: (_run, env) => {
      if (typeof env.XAI_API_KEY === "string" && env.XAI_API_KEY !== "") return { ok: true, kind: "an xAI API key (XAI_API_KEY)" };
      return {
        ok: false,
        kind: "no xAI API key",
        why: "changehop starts Grok Build only with an xAI API key, the way its docs describe scripted and CI use. Set XAI_API_KEY in the terminal you run changehop from (API usage is billed to that key), then try again. changehop never uses your grok login: the run gets an empty settings folder of its own, so grok cannot see it.",
      };
    },
    args: (ctx) => [
      "-p",
      ctx.brief,
      "--cwd",
      ctx.worktree,
      "--output-format",
      "json",
      "--always-approve",
      "--trust",
      "--tools",
      RUN_TOOLS,
      "--max-turns",
      "40",
      "--no-auto-update",
    ],
    env: (ctx) => ({ GROK_HOME: ctx.scratchDir, GROK_DISABLE_AUTOUPDATER: "1" }),
    parse: (out) => {
      try {
        const v = JSON.parse(out.stdout) as { text?: unknown; message?: unknown; stopReason?: unknown; total_cost_usd?: unknown };
        return {
          ok: out.exitCode === 0 && v.stopReason === "end_turn",
          summary: str(v.text) ?? str(v.message) ?? "",
          costUsd: typeof v.total_cost_usd === "number" ? v.total_cost_usd : null,
        };
      } catch {
        return { ok: false, summary: out.stdout.trim().slice(0, 500), costUsd: null };
      }
    },
    // The error does not say when it is over.
    limit: (_run, said) => (USAGE_LIMIT.test(said) ? { until: null } : null),
    costNote: () =>
      "Grok Build runs on your xAI API key: it is billed as API usage. grok has no spending cap flag, so a run is limited only by its 40 turns and the run's time limit.",
    termsNote:
      "Grok Build's docs describe headless `grok -p` for scripts and CI with an API key (XAI_API_KEY). The Acceptable Use Policy (effective 2026-08-14) forbids unauthorized automated access, so changehop runs it only with an API key and never with your login (checked 2026-12-24).",
    powersNote: "Grok Build may edit files in the worktree without asking. In the run it gets no shell, no web access and no subagents.",
  },
  afterInstall: [
    'Desktop app: open this folder in Grok Build, open Customize in the sidebar and turn "changehop" on. In Agent chat, ask: "call the changehop ping tool" and click Run tool.',
    'Terminal: run `grok` in this folder and trust it when asked (or type /hooks-trust): until then grok skips the project\'s MCP servers and hooks. Then ask: "call the changehop ping tool".',
  ],
};

export default grokBuild;
