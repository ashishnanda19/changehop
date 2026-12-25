import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { removeFiles } from "./remove.js";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { CAPTURE_HOOK_TIMEOUT, denyReply, hookCommand, isBridgeHook, listAt, objectAt, setKey, STOP_HOOK_TIMEOUT, stopHookCommand, str, updateJsonFile, withGroup } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

/** Seconds the background hook may wait: for the person's commands, or for its turn in a job, which may pause (core/jobs.ts). */
const WAKE_HOOK_TIMEOUT = 48 * 3600;

const EDIT_TOOLS = "Write|Edit|MultiEdit|NotebookEdit";

/** Entries of a conversation that hold nothing the person typed (Claude Code 2.x). */
const NOT_THE_PERSON = new Set(["assistant", "system", "attachment", "progress", "summary", "queue-operation", "file-history-snapshot", "file-history-delta", "last-prompt", "ai-title", "custom-title", "mode"]);

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  displayName: "Claude Code",
  order: 10,
  detect: { programs: ["claude"], folders: [".claude"] },
  install({ worktree, launch }) {
    return [
      // Project scope: .mcp.json at the project root, {"mcpServers": {name: {type, command, args, env}}}.
      // Source: https://code.claude.com/docs/en/mcp (checked 2026-12-22).
      upsertMcpServer(
        join(worktree, ".mcp.json"),
        "changehop",
        { type: "stdio", ...launch, env: { CHANGEHOP_AGENT: "claude-code", CHANGEHOP_WORKTREE: worktree } },
        worktree,
      ),
      // Project instructions: ./CLAUDE.md is loaded at launch. HTML comments are
      // stripped before Claude sees it, so the markers cost nothing.
      // Source: https://code.claude.com/docs/en/memory (checked 2026-12-22).
      upsertSection(join(worktree, "CLAUDE.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, worktree),
      // Stop hook: {"hooks": {"Stop": [{"hooks": [{"type": "command", "command", "timeout"}]}]}}, no matcher.
      // In settings.local.json, because the command holds this machine's paths.
      // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const groups = listAt(hooks.Stop, '"hooks.Stop"', shown).flatMap((group) => {
          const list = (group as { hooks?: unknown }).hooks;
          if (!Array.isArray(list)) return [group];
          const kept = list.filter((h) => !isBridgeHook((h as { command?: unknown }).command));
          if (kept.length === list.length) return [group];
          return kept.length ? [{ ...(group as object), hooks: kept }] : [];
        });
        const ours = { hooks: [{ type: "command", command: stopHookCommand(launch, "claude-code", worktree), timeout: STOP_HOOK_TIMEOUT }] };
        // StopFailure runs instead of Stop when a turn ends on an API error
        // (rate_limit, billing_error, ...): changehop only records it (Phase 9).
        const cutoff = { hooks: [{ type: "command", command: hookCommand(launch, "checkpoint", "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT }] };
        let next = setKey(hooks, "StopFailure", withGroup(listAt(hooks.StopFailure, '"hooks.StopFailure"', shown), "checkpoint", cutoff));
        // Interrupt: the person stopped the turn (Esc, Ctrl+C); Stop does not run then.
        // Claude Code runs it from version 2.1.335, and not while it is closing.
        next = setKey(next, "Interrupt", withGroup(listAt(next.Interrupt, '"hooks.Interrupt"', shown), "checkpoint", cutoff));
        // Guard: before an edit, so two agents do not change one file unnoticed (Phase 10).
        const guard = { matcher: EDIT_TOOLS, hooks: [{ type: "command", command: hookCommand(launch, "guard", "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT }] };
        next = setKey(next, "PreToolUse", withGroup(listAt(next.PreToolUse, '"hooks.PreToolUse"', shown), "guard", guard));
        return { ...config, hooks: { ...next, Stop: [...groups, ours] } };
      }),
    ];
  },
  remove: (worktree) => removeFiles(worktree, { json: [".mcp.json", ".claude/settings.local.json"], sections: ["CLAUDE.md"] }),
  // Stop input has stop_hook_active (true while continuing because of a
  // Stop hook); {"decision": "block", "reason"} makes Claude go on.
  // Capture (only after `changehop capture on`): UserPromptSubmit has `prompt`
  // and `session_id`, no matcher, and adds context with
  // hookSpecificOutput.additionalContext. PostToolUse with a tool-name
  // matcher; Write and Edit give tool_input.file_path (always absolute).
  // MultiEdit and NotebookEdit are not on the page; listing them costs nothing.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
  capture: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const command = (event: "prompt" | "edit") => ({ type: "command", command: hookCommand(launch, event, "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT });
        let next = setKey(hooks, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "prompt", { hooks: [command("prompt")] }));
        next = setKey(next, "PostToolUse", withGroup(listAt(hooks.PostToolUse, '"hooks.PostToolUse"', shown), "edit", { matcher: EDIT_TOOLS, hooks: [command("edit")] }));
        return { ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "prompt", null));
        next = setKey(next, "PostToolUse", withGroup(listAt(hooks.PostToolUse, '"hooks.PostToolUse"', shown), "edit", null));
        return { ...config, hooks: next };
      }),
    ],
    prompt: (input) => {
      const text = str(input.prompt);
      return text ? { text, conversation: str(input.session_id), onlyIfNew: false } : null;
    },
    promptReply: (message) => (message ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: message } }) : ""),
    editPath: (input) => {
      const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
      return str(toolInput.file_path) ?? str(toolInput.notebook_path);
    },
    editReply: () => "",
  },
  // Delivery: SessionStart (no matcher, so startup, resume, clear, compact
  // and fork) and UserPromptSubmit both take
  // hookSpecificOutput {hookEventName, additionalContext}; several hooks on
  // one event all run, in parallel. The prompt in the input is ignored.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-23).
  deliver: {
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const group = { hooks: [{ type: "command", command: hookCommand(launch, "deliver", "claude-code", worktree), timeout: CAPTURE_HOOK_TIMEOUT }] };
        let next = setKey(hooks, "SessionStart", withGroup(listAt(hooks.SessionStart, '"hooks.SessionStart"', shown), "deliver", group));
        next = setKey(next, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "deliver", group));
        return { ...config, hooks: next };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        let next = setKey(hooks, "SessionStart", withGroup(listAt(hooks.SessionStart, '"hooks.SessionStart"', shown), "deliver", null));
        next = setKey(next, "UserPromptSubmit", withGroup(listAt(hooks.UserPromptSubmit, '"hooks.UserPromptSubmit"', shown), "deliver", null));
        return { ...config, hooks: next };
      }),
    ],
    session: (input) => str(input.session_id),
    opens: (input) => input.hook_event_name === "SessionStart",
    reply: (text, input) =>
      text ? JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name === "SessionStart" ? "SessionStart" : "UserPromptSubmit", additionalContext: text } }) : "",
  },
  // Stop input has session_id and last_assistant_message; StopFailure has
  // error (rate_limit, authentication_failed, billing_error, server_error, ...)
  // and its output is ignored. background_tasks lists what still runs.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-25).
  stopHook: {
    skip: (input) => input.stop_hook_active === true,
    reply: (message) => JSON.stringify({ decision: "block", reason: message }),
    turn: (input) =>
      input.hook_event_name === "StopFailure"
        ? { session: str(input.session_id), ended: "cut", why: str(input.error) ?? "an API error", lastMessage: null, detail: str(input.last_assistant_message), limit: input.error === "rate_limit" && !/not your usage limit/i.test(str(input.last_assistant_message) ?? "") }
        : input.hook_event_name === "Interrupt"
          ? { session: str(input.session_id), ended: "cancelled" }
          : { session: str(input.session_id), ended: "finished", lastMessage: str(input.last_assistant_message), background: Array.isArray(input.background_tasks) && input.background_tasks.length > 0 },
    cutoffs: "hook",
  },
  // A Stop hook with asyncRewake runs in the background, and wakes an idle
  // session when it exits with 2: stderr is shown to Claude as a system
  // reminder. Its timeout holds, unlike that of other background hooks.
  // Source: https://code.claude.com/docs/en/hooks#run-hooks-in-the-background (checked 2026-12-25, Claude Code 2.1.358).
  // "In a worktree, it uses the file at the main checkout's root", and it runs the hooks of both.
  // Source: https://code.claude.com/docs/en/settings (checked 2026-12-25), and seen with Claude Code 2.1.358.
  sharedHookFile: join(".claude", "settings.local.json"),
  wake: {
    program: "claude",
    install: ({ worktree, launch }) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        const group = { hooks: [{ type: "command", command: hookCommand(launch, "wait", "claude-code", worktree), asyncRewake: true, timeout: WAKE_HOOK_TIMEOUT }] };
        return { ...config, hooks: setKey(hooks, "Stop", withGroup(listAt(hooks.Stop, '"hooks.Stop"', shown), "wait", group)) };
      }),
    ],
    remove: (worktree) => [
      updateJsonFile(join(worktree, ".claude", "settings.local.json"), worktree, (config, shown) => {
        const hooks = objectAt(config.hooks, '"hooks"', shown);
        return { ...config, hooks: setKey(hooks, "Stop", withGroup(listAt(hooks.Stop, '"hooks.Stop"', shown), "wait", null)) };
      }),
    ],
    session: (input) => str(input.session_id),
    exitCode: 2,
  },
  // PreToolUse: permissionDecision "deny" stops the call and shows Claude the
  // reason; exit 0 with no output goes on as usual. file_path is absolute.
  // Source: https://code.claude.com/docs/en/hooks (checked 2026-12-24).
  guard: {
    session: (input) => str(input.session_id),
    paths: (input) => {
      const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
      const path = str(toolInput.file_path) ?? str(toolInput.notebook_path);
      return path ? [path] : [];
    },
    reply: denyReply,
  },
  // Loaded at launch: CLAUDE.md and .claude/rules/*.md (https://code.claude.com/docs/en/memory).
  instructions: ["CLAUDE.md", ".claude/rules/*.md"],
  // <config folder>/projects/<project>/<session>.jsonl, <project> being the
  // working folder with every other character than a letter or digit as "-",
  // cut and followed by a hash above 200 characters. The entries' form is
  // Claude Code's own and may change, so anything unknown is reported, not
  // guessed. Source: https://code.claude.com/docs/en/claude-directory (checked 2026-12-25).
  conversations: {
    files(folders, env) {
      const projects = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude"), "projects");
      const names = folders.map((f) => f.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200));
      const list = (dir: string) => {
        try {
          return readdirSync(dir, { withFileTypes: true });
        } catch {
          return []; // Claude Code was never used here, or its folder may not be read.
        }
      };
      return list(projects)
        .filter((d) => d.isDirectory() && names.some((n) => d.name === n || d.name.startsWith(`${n}-`)))
        .flatMap((d) => list(join(projects, d.name)).filter((f) => f.isFile() && f.name.endsWith(".jsonl")).map((f) => join(projects, d.name, f.name)))
        .sort();
    },
    worthReading: (line) => !line.includes('"toolUseResult"') && !line.includes('"tool_result"') && !/^\{"type":"(?!user")/.test(line),
    entry(value) {
      const message = value.message as { content?: unknown } | undefined;
      if (value.type !== "user") return NOT_THE_PERSON.has(String(value.type)) ? { folder: "", at: "", typed: null } : null;
      const folder = str(value.cwd);
      const at = str(value.timestamp);
      if (!folder || !at || !message) return null;
      const origin = (value.origin as { kind?: unknown } | null | undefined)?.kind;
      const notTyped = value.isMeta || value.isSidechain || value.isCompactSummary || value.toolUseResult !== undefined || (origin !== undefined && origin !== "human");
      const content = message.content;
      const typed =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.flatMap((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? [str((b as { text?: unknown }).text) ?? ""] : [])).join("\n")
            : null;
      if (typed === null) return null;
      return { folder, at, typed: notTyped || !typed.trim() ? null : typed };
    },
  },
  // Claude Code sets CLAUDE_PROJECT_DIR for the MCP servers it starts, and
  // CLAUDECODE=1 in the shells it runs commands in.
  // Source: https://code.claude.com/docs/en/mcp and /settings (checked 2026-12-22).
  projectDir: (env) => env.CLAUDE_PROJECT_DIR,
  // Running Claude Code by itself (`changehop run`): `claude -p` with JSON
  // output, edits allowed without prompts (acceptEdits), changehop's MCP server
  // from the worktree's .mcp.json only, and a spending cap.
  // Flags checked against `claude --help` 2.1.350 and
  // https://code.claude.com/docs/en/headless (2026-12-23).
  // Only with an API key: Anthropic's terms bar third-party products from
  // routing work through subscription logins (the person's choice, DECISIONS #131).
  runner: {
    program: "claude",
    auth: (run) => {
      const r = run(["auth", "status", "--json"]);
      let kind = "unknown";
      try {
        const v = (JSON.parse(r.stdout) as { authMethod?: unknown }).authMethod;
        if (typeof v === "string") kind = v;
      } catch {
        // Not JSON: an older CLI, or not signed in.
      }
      if (kind === "api_key" || kind === "api_key_helper") return { ok: true, kind: "an API key" };
      const said = kind === "claude.ai" || kind === "oauth_token" ? "a Claude subscription login" : kind === "none" ? "no login" : `"${kind}"`;
      return {
        ok: false,
        kind: said,
        why: `Claude Code is signed in with ${said}. changehop starts Claude Code only with an API key, because Anthropic's terms do not let third-party tools route work through subscription logins. Set ANTHROPIC_API_KEY in the terminal you run changehop from (API usage is billed to that key), then try again.`,
      };
    },
    args: (ctx) => [
      "-p",
      ctx.brief,
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "mcp__changehop",
      "--mcp-config",
      join(ctx.worktree, ".mcp.json"),
      "--strict-mcp-config",
      "--max-budget-usd",
      ctx.budgetUsd.toFixed(2),
    ],
    parse: (out) => {
      try {
        const v = JSON.parse(out.stdout) as { result?: unknown; is_error?: unknown; total_cost_usd?: unknown };
        return {
          ok: out.exitCode === 0 && v.is_error !== true,
          summary: typeof v.result === "string" ? v.result : "",
          costUsd: typeof v.total_cost_usd === "number" ? v.total_cost_usd : null,
        };
      } catch {
        return { ok: false, summary: out.stdout.trim().slice(0, 500), costUsd: null };
      }
    },
    costNote: ({ budgetUsd }) =>
      `Claude Code runs on your API key: it is billed as API usage, capped at $${budgetUsd.toFixed(2)} for this run (--max-budget-usd; the cap is an estimate and a run can pass it a little).`,
    termsNote:
      "Anthropic's docs describe `claude -p` for scripts and CI. Their terms do not let third-party tools route work through Pro, Max or Ultra logins, so changehop runs Claude Code only with an API key (checked 2026-12-23).",
    powersNote: "Claude Code may edit files in the worktree without asking. Other commands it wants to run are refused, since nobody is there to approve them.",
  },
  // Project skills: .claude/skills/<name>/SKILL.md.
  // Source: https://code.claude.com/docs/en/skills (checked 2026-12-22).
  skills: { install: ".claude/skills", reads: [".claude/skills"] },
  isAgentShell: (env) => env.CLAUDECODE === "1",
  afterInstall: [
    "Run `claude` in this folder and approve the \"changehop\" server when it asks (check with `claude mcp list`).",
    "Ask it: \"call the changehop ping tool\".",
  ],
};

export default claudeCode;
