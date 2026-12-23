import { join } from "node:path";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, hookCommand, isBridgeHook, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile, withGroup } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

const EDIT_TOOLS = "Write|Edit|MultiEdit|NotebookEdit";

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
  order: 10,
  install({ worktree, launch }) {
    return [
      // Project scope: .mcp.json at the project root, {"mcpServers": {name: {type, command, args, env}}}.
      // Source: https://code.claude.com/docs/en/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".mcp.json"),
        "bridge",
        { type: "stdio", ...launch, env: { BRIDGE_AGENT: "claude-code", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
      // Project instructions: ./CLAUDE.md is loaded at launch. HTML comments are
      // stripped before Claude sees it, so the markers cost nothing.
      // Source: https://code.claude.com/docs/en/memory (checked 2026-12-22).
      upsertSection(join(worktree, "CLAUDE.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, worktree),
      // Stop hook: {"hooks": {"Stop": [{"hooks": [{"type": "command", "command", "timeout"}]}]}}, no matcher.
      // In settings.local.json, because the command holds this machine's paths.
      // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const groups = listAt(hooks.Stop, '"hooks.Stop"', shown).flatMap((group) => {
          const list = (group as { hooks?: unknown }).hooks;
          if (!Array.isArray(list)) return [group];
          const kept = list.filter((h) => !isBridgeHook((h as { command?: unknown }).command));
          if (kept.length === list.length) return [group];
          return kept.length ? [{ ...(group as object), hooks: kept }] : [];
        });
        const ours = { hooks: [{ type: "command", command: stopHookCommand(launch, "claude-code", worktree), timeout: STOP_HOOK_TIMEOUT }] };
        return { ...config, hooks: { ...hooks, Stop: [...groups, ours] } };
      }),
    ];
  },
  // Stop input has stop_hook_active (true while continuing because of a
  // Stop hook); {"decision": "block", "reason"} makes Claude go on.
  // Capture (only after `bridge capture on`): UserPromptSubmit has `prompt`
  // and `session_id`, no matcher, and adds context with
  // hookSpecificOutput.additionalContext. PostToolUse with a tool-name
  // matcher; Write and Edit give tool_input.file_path (always absolute).
  // MultiEdit and NotebookEdit are not on the page; listing them costs nothing.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
  capture: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const command = (event: "prompt" | "edit") => ({ type: "command", command: hookCommand(launch, event, "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT });
        let next = setKey(hooks, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "prompt", { hooks: [command("prompt")] }));
        next = setKey(next, "PostToolUse", withGroup(listAt(hooks.PostToolUse, '"hooks.PostToolUse"', shown), "edit", { matcher: EDIT_TOOLS, hooks: [command("edit")] }));
        return { ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "prompt", null));
        next = setKey(next, "PostToolUse", withGroup(listAt(hooks.PostToolUse, '"hooks.PostToolUse"', shown), "edit", null));
        return { ...config, hooks: next };
      }),
    ],
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.session_id), onlyIfNew: false } : null;
    },
    promptReply: (message) => (message ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: message } }) : ""),
    editPath: (input) => {
      const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
      return str(toolInput.file_path) ?? str(toolInput.notebook_path);
    },
    editReply: () => "",
  },
  // Delivery: SessionStart (no matcher, so startup, resume, clear, compact
  // and fork) and UserPromptSubmit both take
  // hookSpecificOutput {hookEventName, additionalContext}; several hooks on
  // one event all run, in parallel. The prompt in the input is ignored.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
  deliver: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const group = { hooks: [{ type: "command", command: hookCommand(launch, "deliver", "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT }] };
        let next = setKey(hooks, "SessionStart", withGroup(listAt(hooks.SessionStart, '"hooks.SessionStart"', shown), "deliver", group));
        next = setKey(next, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "deliver", group));
        return { ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "SessionStart", withGroup(listAt(hooks.SessionStart, '"hooks.SessionStart"', shown), "deliver", null));
        next = setKey(next, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "deliver", null));
        return { ...config, hooks: next };
      }),
    ],
    session: (input) => str(input.session_id),
    reply: (text, input) =>
      text ? JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name === "SessionStart" ? "SessionStart" : "UserPromptSubmit", additionalContext: text } }) : "",
  },
  stopHook: {
    skip: (input) => input.stop_hook_active === true,
    reply: (message) => JSON.stringify({ decision: "block", reason: message }),
  },
  // Claude Code sets CLAUDE_PROJECT_DIR for the MCP servers it starts, and
  // CLAUDECODE=1 in the shells it runs commands in.
  // Source: https://code.claude.com/docs/en/mcp and /settings (checked 2026-12-22).
  projectDir: (env) => env.CLAUDE_PROJECT_DIR,
  // Project skills: .claude/skills/<name>/SKILL.md.
  // Source: https://code.claude.com/docs/en/skills (checked 2026-12-22).
  skills: { install: ".claude/skills", reads: [".claude/skills"] },
  isAgentShell: (env) => env.CLAUDECODE === "1",
  afterInstall: [
    "Run `claude` in this folder and approve the \"bridge\" server when it asks (check with `claude mcp list`).",
    "Ask it: \"call the bridge ping tool\".",
  ],
};

export default claudeCode;
