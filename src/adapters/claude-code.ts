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
