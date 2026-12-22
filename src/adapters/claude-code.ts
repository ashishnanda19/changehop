import { join } from "node:path";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { upsertMcpServer } from "./json-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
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
    ];
  },
  afterInstall: [
    "Run `claude` in this folder and approve the \"bridge\" server when it asks (check with `claude mcp list`).",
    "Ask it: \"call the bridge ping tool\".",
  ],
};
