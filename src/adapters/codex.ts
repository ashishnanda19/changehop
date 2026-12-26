import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, denyReply, hookCommand, type HookEvent, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, str, updateJsonFile, withGroup } from "./hooks.js";
import { tomlMcpServer, upsertTomlMcpServer } from "./toml-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter, AgentEnv, InstallContext } from "./types.js";

// Codex. UNTESTED with an account: nobody has worked with changehop in a real
// Codex yet. The real program (0.180.0) was run with a stand-in for the model
// (eval/agents, 2026-12-26); "seen" below means there.
// Docs checked 2026-12-26 at learn.chatgpt.com/docs, where developers.openai.com/codex redirects:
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

/**
 * After every model request; only a failed one starts changehop. A request
 * that Codex then repeats with success is followed by its Stop, which counts.
 */
function failedRequest(ctx: InstallContext) {
  const command = `i=$(cat); case "$i" in *'"status":"failed"'*) printf %s "$i" | ${hookCommand(ctx.launch, "checkpoint", "codex", ctx.worktree)};; esac`;
  return { hooks: [{ type: "command", command, timeout: CAPTURE_HOOK_TIMEOUT }] };
}

/** Codex allows an Interrupt hook at most 3 seconds. */
const INTERRUPT_TIMEOUT = 3;

const USAGE_LIMIT = /\busage limit\b/i;

/** "try again at 9:16 PM" (today) or "at Dec 28th, 2026 9:05 AM", in this computer's time (Codex's source, protocol/src/error.rs, 0.180.0). */
function resetTime(said: string): string | null {
  const m = /try again at (?:([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}:\d{2} [AP]M)/i.exec(said);
  if (!m) return null;
  const at = new Date(`${m[1] ? `${m[1]}, ${m[2]}` : new Date().toDateString()} ${m[3]}`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The model provider the person set in their own Codex settings, if it is not OpenAI's. Nothing else is read. */
function ownProvider(env: AgentEnv): string | null {
  try {
    const text = readFileSync(join(env.CODEX_HOME || join(env.HOME || homedir(), ".codex"), "config.toml"), "utf8");
    const name = /^\s*model_provider\s*=\s*["']([^"']+)["']/m.exec(text.split(/^\s*\[/m)[0]!)?.[1];
    return name && name !== "openai" ? name : null;
  } catch {
    return null;
  }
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
      // Codex loads project .codex/ layers only in trusted projects (seen).
      upsertTomlMcpServer(join(worktree, ".codex", "config.toml"), "changehop", { ...launch, env: { CHANGEHOP_AGENT: "codex", CHANGEHOP_WORKTREE: worktree } }, worktree),
      // Instructions: AGENTS.md from the project root down to the working folder (32 KiB in all by default).
      upsertSection(join(worktree, "AGENTS.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, worktree),
      // Stop: {"hooks": {"Stop": [{"hooks": [{"type": "command", "command", "timeout"}]}]}}, timeout in seconds.
      // Hooks in a trusted project's .codex/hooks.json run once reviewed in /hooks.
      setGroups(worktree, ["Stop"], "stop", group(ctx, "stop", STOP_HOOK_TIMEOUT)),
      // Guard: before a patch, so two agents do not change one file unnoticed (Phase 10).
      setGroups(worktree, ["PreToolUse"], "guard", group(ctx, "guard", CAPTURE_HOOK_TIMEOUT, EDIT_MATCHER)),
      // Turns that do not end with a Stop (Phase 29).
      setGroups(worktree, ["Interrupt"], "checkpoint", group(ctx, "checkpoint", INTERRUPT_TIMEOUT)),
      setGroups(worktree, ["PostModelRequest"], "checkpoint", failedRequest(ctx)),
    ];
  },
  remove: (worktree) => removeFiles(worktree, { toml: [".codex/config.toml"], json: [".codex/hooks.json"], sections: ["AGENTS.md"] }),
  // Stop input has stop_hook_active; {"decision": "block", "reason"} makes
  // Codex continue with `reason` as the next prompt.
  // Stop input has session_id and last_assistant_message. A turn the person
  // interrupts ends with Interrupt; one that an error or a usage limit ends
  // has no hook but PostModelRequest, with status "failed" and the error (seen).
  stopHook: {
    skip: (input) => input.stop_hook_active === true,
    reply: (message) => JSON.stringify({ decision: "block", reason: message }),
    turn: (input) => {
      const session = str(input.session_id);
      if (input.hook_event_name === "Interrupt") return { session, ended: "cancelled" };
      if (input.hook_event_name !== "PostModelRequest") return { session, ended: "finished", lastMessage: str(input.last_assistant_message) };
      const detail = str(input.error);
      const limit = USAGE_LIMIT.test(detail ?? "");
      return { session, ended: "cut", why: limit ? "rate_limit" : "an API error", lastMessage: null, detail, limit };
    },
    cutoffs: "hook",
  },
  // PreToolUse takes permissionDecision "deny" with a reason; "ask" and a bare
  // "allow" are not supported, and no output changes nothing (Codex's source,
  // read 2026-12-24). The patch is in tool_input.command,
  // also when the model calls the tool from its own script (seen).
  guard: {
    session: (input) => str(input.session_id),
    paths: (input) => patchPaths(str(((input.tool_input ?? {}) as Record<string, unknown>).command) ?? "", str(input.cwd)),
    reply: denyReply,
  },
  instructions: ["AGENTS.md"],
  // "In a linked Git worktree, a project layer can read hooks from the
  // corresponding directory in the main checkout": it runs only those (seen),
  // and `cwd` is the session's folder.
  sessionFolder: (input) => str(input.cwd),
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
  // Running Codex by itself (`changehop run`). UNTESTED with an account.
  // `codex exec` with the workspace-write sandbox: no network, no writing
  // outside the folder, and so no commits and no pushes (seen). Nobody is
  // there to answer: what would need a yes is refused. A new worktree is not
  // a trusted project, so changehop's own server is given for this run alone;
  // trusting the folder stays the person's decision.
  // The docs list `codex exec` for scripts and API keys as "the right default
  // for automation"; the terms do not address a local tool. Source:
  // learn.chatgpt.com/docs/non-interactive-mode, /developer-commands and
  // /config-file/config-reference (checked 2026-12-26, Codex 0.180.0).
  runner: {
    program: "codex",
    untested: true,
    resumes: true,
    // Exit code only: the output can name a part of the key.
    auth: (run, env) => {
      if (env.CODEX_API_KEY) return { ok: true, kind: "CODEX_API_KEY" };
      if (run(["login", "status"]).status === 0) return { ok: true, kind: "your own Codex login" };
      const provider = ownProvider(env);
      if (provider) return { ok: true, kind: `your own model provider "${provider}"` };
      return { ok: false, kind: "no sign-in", why: "Codex is not signed in. Run `codex login` yourself once." };
    },
    args: (ctx) => [
      "exec",
      "--sandbox",
      "workspace-write",
      "-C",
      ctx.worktree,
      ...[
        'approval_policy="never"',
        "sandbox_workspace_write.network_access=false",
        'web_search="disabled"',
        `mcp_servers.changehop=${tomlMcpServer({ ...ctx.launch, env: { CHANGEHOP_AGENT: "codex", CHANGEHOP_WORKTREE: ctx.worktree } })}`,
      ].flatMap((setting) => ["-c", setting]),
      ...(ctx.resume ? ["resume"] : []),
      "--json",
      "-o",
      ctx.outputFile,
      ...(ctx.resume ? [ctx.resume] : []),
      ctx.brief,
    ],
    // One JSON event a line: thread.started with thread_id, item.completed, turn.completed or turn.failed with its error.
    parse: (out) => {
      let conversation: string | null = null;
      let last = "";
      let error = "";
      for (const line of out.stdout.split("\n")) {
        try {
          const e = JSON.parse(line) as { type?: unknown; thread_id?: unknown; item?: { type?: unknown; text?: unknown }; error?: { message?: unknown } };
          if (e.type === "thread.started") conversation = str(e.thread_id);
          else if (e.type === "item.completed" && e.item?.type === "agent_message") last = str(e.item.text) ?? last;
          else if (e.type === "turn.failed") error = str(e.error?.message) ?? "it did not say why";
        } catch {
          // Not an event.
        }
      }
      const ok = out.exitCode === 0 && !error;
      return { ok, summary: ok ? (out.outputFileText?.trim() || last).slice(-2000) : error || last.slice(-2000), costUsd: null, conversation };
    },
    // Codex has no command that shows the limits without a session; the error says when it is over.
    limit: (_run, said) => (USAGE_LIMIT.test(said) ? { until: resetTime(said) } : null),
    costNote: () => "Codex runs on your own login: with ChatGPT sign-in it uses your plan's Codex allowance; with an API key it is billed as API usage. `/status` in Codex shows your limits.",
    termsNote: "Codex's docs describe `codex exec` for scripts, and call an API key the right default for automation. OpenAI's terms do not address a local tool starting it (checked 2026-12-26).",
    powersNote: "It may edit files in its own worktree, and run commands only inside Codex's sandbox: no network, no commits or pushes, and no writing outside that folder and temporary ones. What needs your yes is refused. MCP servers in your own Codex settings are there too, and run outside the sandbox.",
  },
  // Repository skills: .agents/skills from the working folder up to the repo root.
  skills: { install: ".agents/skills", reads: [".agents/skills"] },
  // Set in every shell Codex runs commands in (seen; the docs name no variable).
  isAgentShell: (env) => env.CODEX_THREAD_ID !== undefined,
  afterInstall: [
    "Run `codex` in this folder and trust the project when it asks: Codex reads .codex/config.toml and .codex/hooks.json only in trusted projects.",
    "Type `/hooks` and trust changehop's hooks: Codex skips new hooks until you review them.",
    "Type `/mcp` and check that \"changehop\" is listed. If it is not, see \"Codex\" in changehop's docs/REFERENCE.md.",
    "Ask it: \"call the changehop ping tool\".",
  ],
};

export default codex;
