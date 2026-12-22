import { join } from "node:path";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { upsertMcpServer } from "./json-config.js";
import { writeOwnedFile } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

const RULE_MARKER = "<!-- managed by `bridge init`; edits are replaced -->";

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
  install({ worktree, launch }) {
    return [
      // Project scope: .cursor/mcp.json, {"mcpServers": {name: {type: "stdio", command, args, env}}}.
      // Source: cursor.com/docs/mcp, which now redirects to docs.grok.com/build/agents-window/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".cursor", "mcp.json"),
        "bridge",
        { type: "stdio", ...launch, env: { BRIDGE_AGENT: "cursor", BRIDGE_WORKTREE: worktree } },
        worktree,
      ),
      // Rules: .cursor/rules/<name>.mdc (plain .md is ignored there).
      // Source: docs.grok.com/build/agents-window/rules (via cursor.com redirect, checked 2026-12-22).
      writeOwnedFile(join(worktree, ".cursor", "rules", "bridge.mdc"), cursorRule(), RULE_MARKER, worktree),
    ];
  },
  // Project skills: .cursor/skills/ and .agents/skills/, and for compatibility
  // also .claude/skills/. Source: cursor.com/docs/skills, which redirects to
  // docs.grok.com/build/agents-window/skills (checked 2026-12-22).
  skills: { install: ".cursor/skills", reads: [".cursor/skills", ".agents/skills", ".claude/skills"] },
  afterInstall: [
    "Open this folder in Cursor, open Customize in the sidebar (older versions: Cursor Settings > MCP) and turn \"bridge\" on.",
    "In Agent chat, ask: \"call the bridge ping tool\" and click Run tool. Logs: Output panel > MCP Logs.",
  ],
};
