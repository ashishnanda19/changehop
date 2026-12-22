import { join } from "node:path";
import { upsertMcpServer } from "./json-config.js";
import type { AgentAdapter } from "./types.js";

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
  install({ worktree, launch }) {
    // Project scope: .mcp.json at the project root, {"mcpServers": {name: {type, command, args, env}}}.
    // Source: https://code.claude.com/docs/en/mcp (checked 2026-12-22).
    return [
      upsertMcpServer(
        join(worktree, ".mcp.json"),
        "bridge",
        { type: "stdio", ...launch, env: { BRIDGE_AGENT: "claude-code", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
    ];
  },
  afterInstall: [
    "Run `claude` in this folder and approve the \"bridge\" server when it asks (check with `claude mcp list`).",
    "Ask it: \"call the bridge ping tool\".",
  ],
};
