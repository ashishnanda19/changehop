import { isAbsolute, join, resolve } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, denyReply, hookCommand, type HookEvent, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, str, updateJsonFile, withGroup } from "./hooks.js";
import { upsertTomlMcpServer } from "./toml-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter, InstallContext } from "./types.js";

// Codex. UNTESTED: nobody has run changehop with a real Codex yet.
// Docs checked 2026-12-23 at learn.chatgpt.com/docs, where developers.openai.com/codex redirects:
// - MCP: /docs/extend/mcp, /docs/config-file/config-basic and config-reference.
// - Hooks: /docs/hooks.
// - AGENTS.md: /docs/agent-configuration/agents-md.
// - Skills: /docs/build-skills.

/** Matcher for file edits: Codex reports them as apply_patch (Edit and Write match too). */
const EDIT_MATCHER = "apply_patch";

const hooksFile = (worktree: string) => join(worktree, ".codex", "hooks.json");

/** Change changehop's groups for `event` on each of these Codex hook events, keeping every other hook. */
function setGroups(worktree: string, events: string[], event: HookEvent, group: Record<string, unknown> | null) {
  return updateJsonFile(hooksFile(worktree), worktree, (config, shown) => {
    let hooks = objectAt(config.hooks, '"hooks"', shown);
    for (const name of events) hooks = setKey(hooks, name, withGroup(listAt(hooks[name], `"hooks.${name}"`, shown), event, group));
    return { ...config, hooks };
  });
}

function group(ctx: InstallContext, event: HookEvent, timeout: number, matcher?: string) {
  return { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: hookCommand(ctx.launch, event, "codex", ctx.worktree), timeout }] };
}

/** File paths in an apply_patch patch, resolved against the folder Codex ran it in. */
export function patchPaths(patch: string, cwd: string | null): string[] {
  const paths = [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map((m) => m[1]!);
  return paths.map((p) => (isAbsolute(p) || !cwd ? p : resolve(cwd, p)));
}

export const codex: AgentAdapter = {
  id: "codex",
  displayName: "Codex",
  order: 40,
  detect: { programs: ["codex"], folders: [".codex"] },
  untested: true,
  optIn: true,
  install(ctx) {
    const { worktree, launch } = ctx;
    return [
      // Project config: .codex/config.toml, [mcp_servers.<name>] with command, args, env.
      // Codex loads project .codex/ layers only in trusted projects. The docs
      // do not say outright that this layer may hold mcp_servers.
      upsertTomlMcpServer(join(worktree, ".codex", "config.toml"), "changehop", { ...launch, env: { CHANGEHOP_AGENT: "codex", CHANGEHOP_WORKTREE: worktree } }, worktree),
      // Instructions: AGENTS.md from the project root down to the working folder (32 KiB in all by default).
      upsertSection(join(worktree, "AGENTS.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, worktree),
      // Stop: {"hooks": {"Stop": [{"hooks": [{"type": "command", "command", "timeout"}]}]}}, timeout in seconds.
      // Hooks in a trusted project's .codex/hooks.json run once reviewed in /hooks.
      setGroups(worktree, ["Stop"], "stop", group(ctx, "stop", STOP_HOOK_TIMEOUT)),
      // Guard: before a patch, so two agents do not change one file unnoticed (Phase 10).
      setGroups(worktree, ["PreToolUse"], "guard", group(ctx, "guard", CAPTURE_HOOK_TIMEOUT, EDIT_MATCHER)),
    ];
  },
  remove: (worktree) => removeFiles(worktree, { toml: [".codex/config.toml"], json: [".codex/hooks.json"], sections: ["AGENTS.md"] }),
  // Stop input has stop_hook_active; {"decision": "block", "reason"} makes
  // Codex continue with `reason` as the next prompt.
  // Stop input has session_id and last_assistant_message. Codex has no
  // hook for a turn cut short (developers.openai.com/codex/hooks, checked 2026-12-24).
  stopHook: {
    skip: (input) => input.stop_hook_active === true,
    reply: (message) => JSON.stringify({ decision: "block", reason: message }),
    turn: (input) => ({ session: str(input.session_id), ended: "finished", lastMessage: str(input.last_assistant_message) }),
  },
  // PreToolUse takes permissionDecision "deny" with a reason; "ask" and a bare
  // "allow" are not supported, and no output changes nothing (Codex's source,
  // read 2026-12-24). The patch's place in the input is not confirmed.
  guard: {
    session: (input) => str(input.session_id),
    paths: (input) => patchPaths(str(((input.tool_input ?? {}) as Record<string, unknown>).command) ?? "", str(input.cwd)),
    reply: denyReply,
  },
  instructions: ["AGENTS.md"],
  // Capture (only after `changehop capture on`): UserPromptSubmit has `prompt`
  // and `session_id` and adds context with hookSpecificOutput.additionalContext.
  // Edits: PostToolUse for apply_patch, whose patch is in tool_input.command;
  // there is no path field, so the paths come from the patch headers.
  capture: {
    install: (ctx) => [
      setGroups(ctx.worktree, ["UserPromptSubmit"], "prompt", group(ctx, "prompt", CAPTURE_HOOK_TIMEOUT)),
      setGroups(ctx.worktree, ["PostToolUse"], "edit", group(ctx, "edit", CAPTURE_HOOK_TIMEOUT, EDIT_MATCHER)),
    ],
    remove: (worktree) => [setGroups(worktree, ["UserPromptSubmit"], "prompt", null), setGroups(worktree, ["PostToolUse"], "edit", null)],
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.session_id), onlyIfNew: false } : null;
    },
    promptReply: (message) => (message ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: message } }) : ""),
    editPath: (input) => {
      const command = str(((input.tool_input ?? {}) as Record<string, unknown>).command);
      const paths = command ? patchPaths(command, str(input.cwd)) : [];
      return paths.length ? paths : null;
    },
    editReply: () => "",
  },
  // Delivery: SessionStart (source startup, resume, clear, compact or fork)
  // and UserPromptSubmit both take hookSpecificOutput {hookEventName,
  // additionalContext}. Codex shows about 2,500 tokens of one hook message
  // and saves the rest to a file; delivery stays under 8,000 characters.
  deliver: {
    install: (ctx) => [setGroups(ctx.worktree, ["SessionStart", "UserPromptSubmit"], "deliver", group(ctx, "deliver", CAPTURE_HOOK_TIMEOUT))],
    remove: (worktree) => [setGroups(worktree, ["SessionStart", "UserPromptSubmit"], "deliver", null)],
    session: (input) => str(input.session_id),
    opens: (input) => input.hook_event_name === "SessionStart",
    reply: (text, input) =>
      text ? JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name === "SessionStart" ? "SessionStart" : "UserPromptSubmit", additionalContext: text } }) : "",
  },
  // Running Codex by itself (`changehop run`). UNTESTED. `codex exec` with the
  // workspace-write sandbox, -C for the folder, and -o for the final message.
  // The docs list it for "scriptable workflows"; the terms do not address a
  // local tool. Source: learn.chatgpt.com/docs/non-interactive-mode and /developer-commands (checked 2026-12-23).
  runner: {
    program: "codex",
    untested: true,
    args: (ctx) => ["exec", "--sandbox", "workspace-write", "-C", ctx.worktree, "-o", ctx.outputFile, ctx.brief],
    parse: (out) => ({ ok: out.exitCode === 0, summary: (out.outputFileText ?? out.stdout).trim().slice(-2000), costUsd: null }),
    costNote: () => "Codex runs on your own login: with ChatGPT sign-in it uses your plan's Codex allowance; with an API key it is billed as API usage. `/status` in Codex shows your limits.",
    termsNote: "Codex's docs describe `codex exec` for scripts and CI. OpenAI's terms do not address a local tool starting it (checked 2026-12-23).",
    powersNote: "Codex may edit files in the worktree (workspace-write sandbox). Its sandbox limits what else it can do.",
  },
  // Repository skills: .agents/skills from the working folder up to the repo root.
  skills: { install: ".agents/skills", reads: [".agents/skills"] },
  // No isAgentShell: the docs name no variable that marks Codex's shell.
  afterInstall: [
    "Run `codex` in this folder and trust the project when it asks: Codex reads .codex/config.toml and .codex/hooks.json only in trusted projects.",
    "Type `/hooks` and trust changehop's hooks: Codex skips new hooks until you review them.",
    "Type `/mcp` and check that \"changehop\" is listed. If it is not, see \"Codex\" in changehop's docs/REFERENCE.md.",
    "Ask it: \"call the changehop ping tool\".",
  ],
};

export default codex;
