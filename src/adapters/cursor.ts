import { join } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, hookCommand, isBridgeHook, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile, withEntry } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { removeOwnedFile, writeOwnedFile } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

const RULE_MARKER = "<!-- managed by `changehop init`; edits are replaced -->";
const LEGACY_RULE_MARKER = "<!-- managed by `bridge init`; edits are replaced -->";

/** Cursor project rule: .cursor/rules/*.mdc with YAML frontmatter; alwaysApply puts it in every chat. */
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

export const cursor: AgentAdapter = {
  id: "cursor",
  displayName: "Cursor",
  order: 20,
  install({ worktree, launch }) {
    return [
      // Project scope: .cursor/mcp.json, {"mcpServers": {name: {type: "stdio", command, args, env}}}.
      // Source: cursor.com/docs/mcp, which now redirects to docs.grok.com/build/agents-window/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".cursor", "mcp.json"),
        "changehop",
        { type: "stdio", ...launch, env: { CHANGEHOP_AGENT: "cursor", CHANGEHOP_WORKTREE: worktree } },
        worktree,
      ),
      // Rules: .cursor/rules/<name>.mdc (plain .md is ignored there).
      // Source: docs.grok.com/build/agents-window/rules (via cursor.com redirect, checked 2026-12-22).
      writeOwnedFile(join(worktree, ".cursor", "rules", "changehop.mdc"), cursorRule(), RULE_MARKER, worktree),
      // The same rules under their name from before the rename: one copy, not two.
      removeOwnedFile(join(worktree, ".cursor", "rules", "bridge.mdc"), LEGACY_RULE_MARKER),
      // Stop hook: {"version": 1, "hooks": {"stop": [{"command", "timeout" (seconds), "loop_limit"}]}},
      // run from the project root. loop_limit 1: at most one follow-up from this hook.
      // Source: https://docs.grok.com/build/agents-window/hooks.md, where cursor.com/docs now redirects (checked 2026-12-23).
      updateJsonFile(join(worktree, ".cursor", "hooks.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const kept = listAt(hooks.stop, '"hooks.stop"', shown).filter((h) => !isBridgeHook((h as { command?: unknown }).command));
        const ours = { command: stopHookCommand(launch, "cursor", worktree), timeout: STOP_HOOK_TIMEOUT, loop_limit: 1 };
        return { version: 1, ...config, hooks: { ...hooks, stop: [...kept, ours] } };
      }),
    ];
  },
  remove: (worktree) => removeFiles(worktree, { json: [".cursor/mcp.json", ".cursor/hooks.json"], owned: [{ file: ".cursor/rules/changehop.mdc", markers: [RULE_MARKER] }, { file: ".cursor/rules/bridge.mdc", markers: [LEGACY_RULE_MARKER] }] }),
  // Stop input: status ("completed", "aborted" or "error") and loop_count
  // (follow-ups already sent); {"followup_message"} is sent as the next message.
  // Capture (only after `changehop capture on`): beforeSubmitPrompt has `prompt`
  // and `conversation_id` and answers {"continue", "user_message"}; it cannot
  // add context, so Cursor learns request ids from get_updates. afterFileEdit
  // has `file_path` (absolute); it fires for the Agent's edits, not for
  // files changed by shell commands.
  // Source: https://docs.grok.com/build/agents-window/hooks.md (checked 2026-12-23).
  capture: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".cursor", "hooks.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const entry = (event: "prompt" | "edit") => ({ command: hookCommand(launch, event, "cursor", worktree), timeout: CAPTURE_HOOK_TIMEOUT });
        let next = setKey(hooks, "beforeSubmitPrompt", withEntry(listAt(hooks.beforeSubmitPrompt, '"hooks.beforeSubmitPrompt"', shown), "prompt", entry("prompt")));
        next = setKey(next, "afterFileEdit", withEntry(listAt(hooks.afterFileEdit, '"hooks.afterFileEdit"', shown), "edit", entry("edit")));
        return { version: 1, ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".cursor", "hooks.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "beforeSubmitPrompt", withEntry(listAt(hooks.beforeSubmitPrompt, '"hooks.beforeSubmitPrompt"', shown), "prompt", null));
        next = setKey(next, "afterFileEdit", withEntry(listAt(hooks.afterFileEdit, '"hooks.afterFileEdit"', shown), "edit", null));
        return { ...config, hooks: next };
      }),
    ],
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.conversation_id), onlyIfNew: false } : null;
    },
    promptReply: () => JSON.stringify({ continue: true }),
    editPath: (input) => str(input.file_path),
    editReply: () => "",
  },
  // Delivery: sessionStart ({session_id, ...}) answers {"additional_context"};
  // the docs call it fire-and-forget. beforeSubmitPrompt cannot add context,
  // so within a session the update arrives through postToolUse
  // {"additional_context"}, after the agent's first tool call of the task.
  // Source: https://docs.grok.com/build/agents-window/hooks, where cursor.com/docs/agent/hooks redirects (checked 2026-12-23).
  deliver: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".cursor", "hooks.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const entry = { command: hookCommand(launch, "deliver", "cursor", worktree), timeout: CAPTURE_HOOK_TIMEOUT };
        let next = setKey(hooks, "sessionStart", withEntry(listAt(hooks.sessionStart, '"hooks.sessionStart"', shown), "deliver", entry));
        next = setKey(next, "postToolUse", withEntry(listAt(hooks.postToolUse, '"hooks.postToolUse"', shown), "deliver", entry));
        return { version: 1, ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".cursor", "hooks.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "sessionStart", withEntry(listAt(hooks.sessionStart, '"hooks.sessionStart"', shown), "deliver", null));
        next = setKey(next, "postToolUse", withEntry(listAt(hooks.postToolUse, '"hooks.postToolUse"', shown), "deliver", null));
        return { ...config, hooks: next };
      }),
    ],
    session: (input) => str(input.session_id) ?? str(input.conversation_id),
    reply: (text) => JSON.stringify(text ? { additional_context: text } : {}),
  },
  stopHook: {
    skip: (input) => input.status !== undefined && input.status !== "completed" ? true : typeof input.loop_count === "number" && input.loop_count > 0,
    reply: (message) => JSON.stringify({ followup_message: message }),
  },
  // Project skills: .cursor/skills/ and .agents/skills/, and for compatibility
  // also .claude/skills/. Source: cursor.com/docs/skills, which redirects to
  // docs.grok.com/build/agents-window/skills (checked 2026-12-22).
  skills: { install: ".cursor/skills", reads: [".cursor/skills", ".agents/skills", ".claude/skills"] },
  afterInstall: [
    "Open this folder in Cursor, open Customize in the sidebar (older versions: Cursor Settings > MCP) and turn \"changehop\" on.",
    "In Agent chat, ask: \"call the changehop ping tool\" and click Run tool. Logs: Output panel > MCP Logs.",
  ],
};

export default cursor;
