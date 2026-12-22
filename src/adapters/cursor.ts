import { join } from "node:path";
import { upsertMcpServer } from "./json-config.js";
import type { AgentAdapter } from "./types.js";

export const cursor: AgentAdapter = {
  id: "cursor",
  displayName: "Cursor",
  install({ worktree, launch }) {
    // Project scope: .cursor/mcp.json, {"mcpServers": {name: {type: "stdio", command, args, env}}}.
    // Source: cursor.com/docs/mcp, which now redirects to docs.grok.com/build/agents-window/mcp (checked 2026-12-22).
    return [
      upsertMcpServer(
        join(worktree, ".cursor", "mcp.json"),
        "bridge",
        { type: "stdio", ...launch, env: { BRIDGE_AGENT: "cursor", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
    ];
  },
  afterInstall: [
    "Open this folder in Cursor, open Customize in the sidebar (older versions: Cursor Settings > MCP) and turn \"bridge\" on.",
    "In Agent chat, ask: \"call the bridge ping tool\" and click Run tool. Logs: Output panel > MCP Logs.",
  ],
};
