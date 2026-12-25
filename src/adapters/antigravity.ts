import { join } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, hookCommand, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { removeOwnedFile, writeOwnedFile } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

const RULE_MARKER = "<!-- managed by `changehop init`; edits are replaced -->";
const LEGACY_RULE_MARKER = "<!-- managed by `bridge init`; edits are replaced -->";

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

const HOOK_NAME = "changehop-publish-check";
const CAPTURE_NAME = "changehop-capture";
const DELIVER_NAME = "changehop-deliver";
const GUARD_NAME = "changehop-guard";

/**
 * The same hooks under the names `bridge init` gave them before the rename.
 * Dropped whenever changehop writes or removes its own, so there is one copy.
 */
const LEGACY_NAMES: Record<string, string> = { [HOOK_NAME]: "bridge-publish-check", [CAPTURE_NAME]: "bridge-capture", [DELIVER_NAME]: "bridge-deliver" };
function withoutLegacy(config: Record<string, unknown>, name: string): Record<string, unknown> {
  const old = LEGACY_NAMES[name]!;
  if (!(old in config) || !JSON.stringify(config[old]).includes("bridge.js")) return config;
  const { [old]: _gone, ...rest } = config;
  return rest;
}

export const antigravity: AgentAdapter = {
  // Stop input: continuationActive (true while continuing because of a Stop
  // hook) and terminationReason; {"decision": "continue", "reason"} with
  // exit 0 makes the agent go on, and the reason is added as a system message.
  // Capture (only after `changehop capture on`): PreInvocation fires before every
  // model call, with the common `lastUserInput` ("the most recent user
  // prompt") and `conversationId`, so a prompt is recorded once per
  // conversation. It can answer with injectSteps [{systemMessage:
  // {systemMessage}}], which stay in the history, so only when a request is
  // recorded. PostToolUse: matcher is a regex on the tool name; write_file and
  // edit_file take the path in toolCall.args.Path. `{}` leaves things unchanged.
  // Source: https://antigravity.google/docs/hooks (checked 2026-12-23).
  capture: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => {
        const handler = (event: "prompt" | "edit") => ({ type: "command", command: hookCommand(launch, event, "antigravity", worktree), timeout: CAPTURE_HOOK_TIMEOUT });
        return { ...withoutLegacy(config, CAPTURE_NAME), [CAPTURE_NAME]: { PreInvocation: [handler("prompt")], PostToolUse: [{ matcher: "write_file|edit_file", hooks: [handler("edit")] }] } };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => {
        const { [CAPTURE_NAME]: _gone, ...rest } = withoutLegacy(config, CAPTURE_NAME);
        return rest;
      }),
    ],
    prompt: (input) => {
      const text = str(input.lastUserInput);
      return text ? { text, conversation: str(input.conversationId), onlyIfNew: true } : null;
    },
    promptReply: (message) => JSON.stringify(message ? { injectSteps: [{ systemMessage: { systemMessage: message } }] } : {}),
    editPath: (input) => {
      const call = (input.toolCall ?? {}) as { args?: Record<string, unknown> };
      return str(call.args?.Path);
    },
    editReply: () => "{}",
  },
  // Delivery: SessionStart ("fires once when a new conversation session
  // starts, before the first model invocation") and PreInvocation (before
  // each model call) both answer injectSteps [{systemMessage: {systemMessage}}],
  // which stay in the history: changehop sends a set of updates once per conversation.
  // Source: https://antigravity.google/docs/hooks (checked 2026-12-23).
  deliver: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => {
        const handler = { type: "command", command: hookCommand(launch, "deliver", "antigravity", worktree), timeout: CAPTURE_HOOK_TIMEOUT };
        return { ...withoutLegacy(config, DELIVER_NAME), [DELIVER_NAME]: { SessionStart: [handler], PreInvocation: [handler] } };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => {
        const { [DELIVER_NAME]: _gone, ...rest } = withoutLegacy(config, DELIVER_NAME);
        return rest;
      }),
    ],
    session: (input) => str(input.conversationId),
    opens: (input) => input.hookEventName === "SessionStart",
    reply: (text) => JSON.stringify(text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {}),
  },
  // Stop input: conversationId, terminationReason (ERROR,
  // MAX_INVOCATIONS, MAX_FORCED_INVOCATIONS, MAX_TOKEN_BUDGET_EXCEEDED,
  // USER_CANCELED, NO_TOOL_CALL, ...) and `error`. The page does not say what
  // a usage limit looks like, and no event has the agent's last message.
  // Source: https://antigravity.google/docs/hooks (checked 2026-12-25).
  stopHook: {
    skip: (input) => input.continuationActive === true || input.terminationReason === "USER_CANCELED" || input.terminationReason === "ERROR",
    reply: (message) => JSON.stringify({ decision: "continue", reason: message }),
    turn: (input) => {
      const session = str(input.conversationId);
      const reason = str(input.terminationReason);
      if (reason === "ERROR" || reason?.startsWith("MAX_")) return { session, ended: "cut", why: str(input.error) ?? reason.toLowerCase() };
      if (reason === "USER_CANCELED") return { session, ended: "cancelled" };
      return { session, ended: "finished" };
    },
    cutoffs: "status",
  },
  // PreToolUse: {"decision": "deny", "reason"} stops the tool call; `{}`
  // leaves it to Antigravity. write_file and edit_file give toolCall.args.Path.
  // Source: https://antigravity.google/docs/hooks (checked 2026-12-24).
  guard: {
    session: (input) => str(input.conversationId),
    paths: (input) => {
      const path = str(((input.toolCall ?? {}) as { args?: Record<string, unknown> }).args?.Path);
      return path ? [path] : [];
    },
    reply: (reason) => JSON.stringify(reason ? { decision: "deny", reason } : {}),
  },
  instructions: [".agents/rules/*.md", "AGENTS.md"],
  id: "antigravity",
  displayName: "Antigravity",
  order: 30,
  detect: { programs: ["agy", "antigravity"], folders: [".gemini/antigravity"] },
  install({ worktree, launch }) {
    return [
      // Workspace scope: .agents/mcp_config.json, {"mcpServers": {name: {command, args, env, cwd}}}.
      // No `type` field: a `command` means a local stdio server.
      // Source: https://antigravity.google/docs/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".agents", "mcp_config.json"),
        "changehop",
        { ...launch, env: { CHANGEHOP_AGENT: "antigravity", CHANGEHOP_WORKTREE: worktree }, cwd: worktree },
        worktree,
      ),
      // Rules: .agents/rules/<name>.md (the legacy .agent/rules still works; .agents is the current name).
      // Source: https://antigravity.google/docs/rules (checked 2026-12-22).
      writeOwnedFile(join(worktree, ".agents", "rules", "changehop.md"), antigravityRule(), RULE_MARKER, worktree),
      // The same rules under their name from before the rename: one copy, not two.
      removeOwnedFile(join(worktree, ".agents", "rules", "bridge.md"), LEGACY_RULE_MARKER),
      // Stop hook: .agents/hooks.json maps hook names to events; Stop takes a
      // list of handlers {"type": "command", "command", "timeout" (seconds)}.
      // Commands run through sh (cmd.exe on Windows). Workspace hooks run only
      // once the folder is trusted.
      // Source: https://antigravity.google/docs/hooks and /docs/workspace-trust (checked 2026-12-23).
      updateJsonFile(join(worktree, ".agents", "hooks.json"), worktree, (config) => ({
        ...withoutLegacy(config, HOOK_NAME),
        [HOOK_NAME]: { Stop: [{ type: "command", command: stopHookCommand(launch, "antigravity", worktree), timeout: STOP_HOOK_TIMEOUT }] },
        // Guard: before an edit, so two agents do not change one file unnoticed (Phase 10).
        [GUARD_NAME]: { PreToolUse: [{ matcher: "write_file|edit_file", hooks: [{ type: "command", command: hookCommand(launch, "guard", "antigravity", worktree), timeout: CAPTURE_HOOK_TIMEOUT }] }] },
      })),
    ];
  },
  remove: (worktree) => removeFiles(worktree, { json: [".agents/mcp_config.json", ".agents/hooks.json"], owned: [{ file: ".agents/rules/changehop.md", markers: [RULE_MARKER] }, { file: ".agents/rules/bridge.md", markers: [LEGACY_RULE_MARKER] }] }),
  // Workspace skills: .agents/skills/<name>/ (legacy .agent/skills still read).
  // Source: https://antigravity.google/docs/skills (checked 2026-12-22).
  skills: { install: ".agents/skills", reads: [".agents/skills", ".agent/skills"] },
  // Running Antigravity by itself (`changehop run`). UNTESTED: agy is not
  // installed where changehop was built. Headless mode: `agy -p` with
  // --output-format json ({status, response, error, ...}) and --print-timeout.
  // Edits need --dangerously-skip-permissions: otherwise approvals are
  // "soft-denied" in headless runs. The Additional Terms allow "using the
  // Antigravity CLI in headless mode" from another harness.
  // Source: https://antigravity.google/docs/cli/headless and https://antigravity.google/terms/ (checked 2026-12-23).
  runner: {
    program: "agy",
    untested: true,
    args: (ctx) => ["-p", ctx.brief, "--output-format", "json", "--print-timeout", `${ctx.timeoutSec}s`, "--dangerously-skip-permissions"],
    parse: (out) => {
      try {
        const v = JSON.parse(out.stdout) as { status?: unknown; response?: unknown; error?: unknown };
        return { ok: out.exitCode === 0 && !v.error, summary: typeof v.response === "string" ? v.response : typeof v.error === "string" ? v.error : "", costUsd: null };
      } catch {
        return { ok: false, summary: out.stdout.trim().slice(0, 500), costUsd: null };
      }
    },
    costNote: () => "Antigravity runs on your own Google sign-in: it counts against your plan's quota (or AI credits, if you turned overages on). `agy usage` shows what is left.",
    termsNote: "Antigravity's Additional Terms allow calling its CLI in headless mode from another tool (checked 2026-12-23).",
    powersNote: "Antigravity runs with --dangerously-skip-permissions: it may edit files and run any command without asking, in the worktree and beyond it.",
  },
  afterInstall: [
    "Open this folder in Antigravity and trust the workspace when it asks (a workspace's MCP config stays blocked until you do). The next step is the surest check; some versions also list \"changehop\" in the IDE (the \"...\" menu at the top of the agent panel > MCP Servers) or in the Antigravity CLI (`/mcp`).",
    "Ask the agent: \"call the changehop ping tool\" and allow the tool call when it asks.",
  ],
};

export default antigravity;
