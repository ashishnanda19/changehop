import { join } from "node:path";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { STOP_HOOK_TIMEOUT, stopHookCommand, updateJsonFile } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { writeOwnedFile } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

const RULE_MARKER = "<!-- managed by `bridge init`; edits are replaced -->";

/**
 * Antigravity workspace rule: .agents/rules/*.md. Every file there must start
 * with YAML frontmatter naming a `trigger`, or it is silently ignored;
 * `always_on` puts it in every conversation. Files over 24,000 bytes are cut.
 * AGENTS.md would also work, but other tools read that file too, so they
 * would get these instructions twice.
 */
export function antigravityRule(): string {
  return `---
trigger: always_on
description: ${JSON.stringify(GUIDANCE_DESCRIPTION)}
---
${RULE_MARKER}
# ${GUIDANCE_TITLE}

${GUIDANCE_BODY}
`;
}

const HOOK_NAME = "bridge-publish-check";

export const antigravity: AgentAdapter = {
  // Stop input: continuationActive (true while continuing because of a Stop
  // hook) and terminationReason; {"decision": "continue", "reason"} with
  // exit 0 makes the agent go on, and the reason is added as a system message.
  stopHook: {
    skip: (input) => input.continuationActive === true || input.terminationReason === "USER_CANCELED" || input.terminationReason === "ERROR",
    reply: (message) => JSON.stringify({ decision: "continue", reason: message }),
  },
  id: "antigravity",
  displayName: "Antigravity",
  install({ worktree, launch }) {
    return [
      // Workspace scope: .agents/mcp_config.json, {"mcpServers": {name: {command, args, env, cwd}}}.
      // No `type` field: a `command` means a local stdio server.
      // Source: https://antigravity.google/docs/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".agents", "mcp_config.json"),
        "bridge",
        { ...launch, env: { BRIDGE_AGENT: "antigravity", BRIDGE_WORKTREE: worktree }, cwd: worktree },
        worktree,
      ),
      // Rules: .agents/rules/<name>.md (the legacy .agent/rules still works; .agents is the current name).
      // Source: https://antigravity.google/docs/rules (checked 2026-12-22).
      writeOwnedFile(join(worktree, ".agents", "rules", "bridge.md"), antigravityRule(), RULE_MARKER, worktree),
      // Stop hook: .agents/hooks.json maps hook names to events; Stop takes a
      // list of handlers {"type": "command", "command", "timeout" (seconds)}.
      // Commands run through sh (cmd.exe on Windows). Workspace hooks run only
      // once the folder is trusted.
      // Source: https://antigravity.google/docs/hooks and /docs/workspace-trust (checked 2026-12-23).
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => ({
        ...config,
        [HOOK_NAME]: { Stop: [{ type: "command", command: stopHookCommand(launch, "antigravity", worktree), timeout: STOP_HOOK_TIMEOUT }] },
      })),
    ];
  },
  // Workspace skills: .agents/skills/<name>/ (legacy .agent/skills still read).
  // Source: https://antigravity.google/docs/skills (checked 2026-12-22).
  skills: { install: ".agents/skills", reads: [".agents/skills", ".agent/skills"] },
  afterInstall: [
    "Open this folder in Antigravity and trust the workspace when it asks (a workspace's MCP config stays blocked until you do). Check that \"bridge\" is listed under MCP Servers: in the IDE, the \"...\" menu at the top of the agent panel > MCP Servers > Manage MCP Servers; in the Antigravity CLI, `/mcp`.",
    "Ask the agent: \"call the bridge ping tool\" and allow the tool call when it asks.",
  ],
};
