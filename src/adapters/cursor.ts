import { join } from "node:path";
import { upsertMcpServer } from "./json-config.js";
import type { AgentAdapter } from "./types.js";

export const cursor: AgentAdapter = {
  id: "cursor",
  displayName: "Cursor",
  install({ worktree, launch }) {
    // Project-scoped MCP servers live in .cursor/mcp.json.
    return [
      upsertMcpServer(
        join(worktree, ".cursor", "mcp.json"),
        "bridge",
        { ...launch, env: { BRIDGE_AGENT: "cursor", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
    ];
  },
  afterInstall: [
    "Open this folder in Cursor, go to Cursor Settings > MCP (or Tools & Integrations) and make sure \"bridge\" is enabled.",
    "In Agent chat, ask: \"call the bridge ping tool\".",
  ],
};
