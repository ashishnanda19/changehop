import { join } from "node:path";
import { upsertMcpServer } from "./json-config.js";
import type { AgentAdapter } from "./types.js";

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
  install({ worktree, launch }) {
    // Project-scoped MCP servers live in .mcp.json at the project root.
    return [
      upsertMcpServer(
        join(worktree, ".mcp.json"),
        "bridge",
        { ...launch, env: { BRIDGE_AGENT: "claude-code", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
    ];
  },
  afterInstall: [
    "Start (or restart) Claude Code in this folder and approve the \"bridge\" server when it asks.",
    "Ask it: \"call the bridge ping tool\".",
  ],
};
