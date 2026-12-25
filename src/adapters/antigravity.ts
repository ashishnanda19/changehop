import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { removeFiles } from "./remove.js";
import { BridgeError } from "../core/errors.js";
import { GUIDANCE_BODY, GUIDANCE_DESCRIPTION, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, hookCommand, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { removeOwnedFile, writeOwnedFile } from "./text-files.js";
import type { AgentAdapter, AgentEnv } from "./types.js";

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

/**
 * What `agy` may do in one run. Deny goes before ask, ask before allow. The
 * person's own ask and deny rules are repeated, in case these settings
 * replace them; their allow rules are not.
 */
function oneRunSettings(env: AgentEnv): object {
  const path = join(env.HOME || homedir(), ".gemini", "antigravity-cli", "settings.json");
  let own: { ask?: unknown; deny?: unknown } = {};
  if (existsSync(path)) {
    try {
      own = (JSON.parse(readFileSync(path, "utf8")) as { permissions?: typeof own }).permissions ?? {};
    } catch {
      throw new BridgeError(`changehop could not read your own rules for Antigravity in ${path}, so it does not know what you forbid there. Nothing was started.`, "Fix that file (it is not valid JSON), then try again.");
    }
  }
  const rules = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is string => typeof r === "string") : []);
  return {
    permissions: { allow: ["mcp(changehop/*)"], ask: rules(own.ask), deny: [...new Set(["command(git push)", ...rules(own.deny)])] },
    toolPermission: "proceed-in-sandbox",
    enableTerminalSandbox: true,
    allowNonWorkspaceAccess: false,
  };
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
  // USER_CANCELED, NO_TOOL_CALL, ...), `error`, and fullyIdle (false while
  // its background tasks still run). The page does not say what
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
      return { session, ended: "finished", background: input.fullyIdle === false };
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
  // Running Antigravity by itself (`changehop run`, `changehop next`).
  // Headless mode: `agy -p` with --output-format json ({status, response,
  // error, ...}) and --print-timeout. An action that would need a yes is
  // refused, the run goes on and exits 0, and stderr names the action. So
  // `status` counts, and what git shows (core/next.ts). `--settings` holds for
  // one run and is never saved: nothing of the person's is changed.
  // The Additional Terms allow "using the Antigravity CLI in headless mode"
  // and calling it from another harness.
  // Source: https://antigravity.google/docs/cli/headless, /docs/permissions,
  // /docs/sandbox, /docs/settings and https://antigravity.google/terms/ (checked 2026-12-25, agy 1.6.4).
  runner: {
    program: "agy",
    auth: (run) => {
      // Exit code only: the output names the account.
      if (run(["login", "--status"]).status === 0) return { ok: true, kind: "your Google sign-in" };
      return { ok: false, kind: "no sign-in", why: "Antigravity's command-line tool `agy` is not signed in. Run `agy login` yourself once." };
    },
    // `--conversation <id>`: the next prompt in an earlier run's conversation (/docs/cli/headless).
    resumes: true,
    args: (ctx) => ["-p", ctx.brief, ...(ctx.resume ? ["--conversation", ctx.resume] : []), "--output-format", "json", "--print-timeout", `${ctx.timeoutSec}s`, "--mode", "accept-edits", "--settings", JSON.stringify(oneRunSettings(ctx.env))],
    parse: (out) => {
      const refused = [...new Set(out.stderr.split("\n").map((l) => l.trim()).filter((l) => /\b(denied|not allowed|requires? (approval|permission)|auto-denied)\b/i.test(l)))].slice(0, 5);
      try {
        const v = JSON.parse(out.stdout) as { status?: unknown; response?: unknown; error?: unknown; conversation_id?: unknown };
        const ok = out.exitCode === 0 && v.status === "SUCCESS" && !v.error;
        const said = [v.response, v.error].filter((x): x is string => typeof x === "string" && x.trim() !== "").join(" ")
          // It links every file it names: the name is enough in a terminal.
          .replace(/\[([^\]\n]+)\]\(file:[^)\s]*\)/g, "$1");
        return { ok, summary: ok ? said : `it ended with the status ${typeof v.status === "string" ? v.status : "unknown"}${said ? `: ${said}` : ""}`, costUsd: null, refused, conversation: str(v.conversation_id) };
      } catch {
        return { ok: false, summary: out.stdout.trim().slice(0, 500), costUsd: null, refused };
      }
    },
    // `agy -p /usage` answers without a model: groups of models, each with its
    // limits, remaining_fraction and reset_time (seen with agy 1.6.4, 2026-12-25;
    // https://antigravity.google/docs/plans). It does not say which group a run used.
    limit: (run, said) => {
      const r = run(["-p", "/usage", "--output-format", "json"]);
      try {
        const v = JSON.parse(r.stdout) as { command?: { data?: { groups?: Array<{ buckets?: Array<{ remaining_fraction?: unknown; reset_time?: unknown }> }> } } };
        const groups = (v.command?.data?.groups ?? []).map((g) => (g.buckets ?? []).filter((b) => typeof b.remaining_fraction === "number" && b.remaining_fraction <= 0.001));
        const used = groups.filter((g) => g.length);
        if (!used.length || (used.length < groups.length && !/quota|limit|exhausted|429/i.test(said))) return null;
        const resets = used.flat().map((b) => str(b.reset_time)).filter((t): t is string => t !== null && !Number.isNaN(Date.parse(t))).sort();
        return { until: resets.at(-1) ?? null };
      } catch {
        return null;
      }
    },
    costNote: () => "Antigravity runs on your own Google sign-in: it counts against your plan's quota (or AI credits, if you turned overages on). `agy -p /usage` shows what is left.",
    termsNote: "Antigravity's Additional Terms allow calling its CLI in headless mode from another tool (checked 2026-12-25).",
    powersNote: "It may edit files in its own worktree, and run commands only inside Antigravity's sandbox: no network, and no writing outside that folder and temporary ones. What you did not allow in Antigravity yourself is refused, and `git push` always.",
  },
  afterInstall: [
    "Open this folder in Antigravity and trust the workspace when it asks (a workspace's MCP config stays blocked until you do). The next step is the surest check; some versions also list \"changehop\" in the IDE (the \"...\" menu at the top of the agent panel > MCP Servers) or in the Antigravity CLI (`/mcp`).",
    "Ask the agent: \"call the changehop ping tool\" and allow the tool call when it asks.",
  ],
};

export default antigravity;
