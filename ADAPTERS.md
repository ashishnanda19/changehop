# Adding an agent to changehop

changehop's core knows nothing about any particular agent. It knows agent **ids** (`claude-code`, `cursor`, `my-agent`), and everything agent-specific lives in one **adapter** file under `src/adapters/`. This page describes:
- what passes between changehop and an agent (the neutral format);
- the two ways to add an agent: `changehop connect` (no code) and an adapter file;
- the adapter interface, field by field.

## What changehop needs from an agent

An agent works with changehop when it can do two things:

1. **Start changehop's MCP server** (stdio) with two environment variables:
   - `CHANGEHOP_AGENT`: the agent's id. changehop refuses ids that are not registered, so a typo cannot quietly create a second identity.
   - `CHANGEHOP_WORKTREE`: the absolute path of the git worktree the agent works in.

   It may also set `CHANGEHOP_ROOT`, the main checkout, when the worktree is a linked git worktree. changehop normally finds it by itself.
2. **Read changehop's rules**, which tell it when to call which tool. The text is `GUIDANCE_BODY` in `src/core/guidance.ts`. Every agent gets the same text; only the file it goes in differs.

Hooks are optional. They let changehop remind an agent to publish when it stops, hand it approved updates when a task starts, and record what you ask it.

## The neutral format

### MCP tools (the same for every agent)

| Tool | The agent sends | It gets back |
| ---- | --------------- | ------------ |
| `ping` | nothing | which agent it is, the repo, the branch, the other agents |
| `publish_change` | `summary`, `reason`, `endpoints` (each with `method`, `path`, `request_shape`, `response_shape`, `breaking`), `files`; optional `schema`, `types`, `dependencies`, `env` (names only), `decisions`, `reverts`, `skills_used` | the change id (`c4`), or why it was merged, dropped or refused |
| `get_updates` | nothing | approved updates from the other agents, its own rejections, its open requests, a waiting handoff |
| `get_details` | `id` | the reasons and the change-by-change history of one update |
| `ack_update` | `id` | confirmation; the person sees which agent applied what |
| `get_context` | optional `task`, `endpoint`, `file`, `section` | a short project brief that points to files instead of pasting them |
| `report_work` | one sentence per thing it did, with files and the request id it serves | what git shows it changed but it did not report |

The exact input schemas are in `src/core/changes.ts` (`publishInputSchema`), `src/core/context.ts` and `src/core/work.ts`. Every agent gets them over MCP.

### What an update looks like

`get_updates` and the delivery hooks both send plain text:

```
1 update to handle (breaking first).
...
c1  BREAKING  from claude-code, branch main, commit 393e125
    GET /api/users/:id  BREAKING
      New response: { id: number; fullName: string; email: string }
    What changed: GET /api/users/:id now returns fullName instead of name.
    Files, only if you need more than the shapes above: backend/app.js
```

Only changes the person approved go out, and never an agent's own. With an approval passphrase set, only signed ones go out.

### The hook protocol

Every hook runs one command:

```
changehop hook <event> --agent <id> --worktree <dir>
```

| Event | When the agent should run it | What changehop does |
| ----- | ---------------------------- | ---------------- |
| `stop` | the agent is about to stop | if the backend changed and nothing was published, asks once to publish or report |
| `deliver` | a session or task starts, or before the next model call | hands over approved updates, once per session |
| `prompt` | the person sends a message (only after `changehop capture on`) | records the request and tells the agent its id |
| `edit` | the agent edited files (only after `changehop capture on`) | records which files |
| `guard` | before the agent edits a file | notes which files the agent is on, and stops the edit once when another agent is on the same file. If the hook fails, it answers "go ahead" |
| `checkpoint` | a turn ended early: an error, a usage limit, or cancelled (for agents with a hook for it, like Claude Code's `StopFailure`) | only records the turn, for the next session's brief; prints nothing |

The `stop` hook records every turn too, before anything else.

The agent's own JSON arrives on stdin. The adapter reads the fields it needs (a session id, the prompt, the edited paths) and decides what goes to stdout in the agent's format. On an error, the hook exits with code 1 and explains on stderr. Claude Code, Grok Build and Antigravity treat that as no answer and carry on. When you add an agent, check in its docs that exit code 1 does not block it. For Codex, its docs do not say.

## Way 1: `changehop connect` (no code)

For an MCP agent changehop has no adapter for:

```sh
changehop connect my-agent --name "My Agent"
```

The command:
- registers `my-agent`;
- writes changehop's rules into `AGENTS.md`, which many agents read (`--no-rules` skips this);
- prints the MCP server entry three ways: `mcpServers` JSON, TOML, and the bare command with its environment.

Paste the entry into the agent's own MCP settings, then ask it to "call the changehop ping tool".

Such an agent gets updates only when it calls `get_updates`, and changehop cannot tell its shell from yours. To get hooks, write an adapter.

## Way 2: an adapter file

Add one file to `src/adapters/` whose **default export** is an `AgentAdapter`. That is the whole change: `src/adapters/index.ts` loads every module in its folder whose default export is an adapter, and nothing else lists agents by hand. The test `test/any-agent.test.ts` proves it. It adds a single new adapter file to a copy of the built changehop, then sets the agent up, serves it, and delivers it an approved change.

### The interface (`src/adapters/types.ts`)

| Field | Required | What it is |
| ----- | -------- | ---------- |
| `id` | yes | the value of `CHANGEHOP_AGENT`, e.g. `"cursor"` |
| `displayName` | yes | the name people see, e.g. `"Grok Build"` |
| `aliases` | no | other names a person may type, the first shown in help: for an agent its vendor renamed, the new name, while `id` stays (Grok Build: `["grok-build", "grok"]`, id `cursor`) |
| `surfaces` | no | further programs of the same agent that read their own config and run hooks in their own format (Grok Build's terminal, `grok`). Each has `id`, `displayName`, `runsHooks(env)` (true when that program started the hook) and its own `stopHook`, `guard`, `deliver` and `capture` formats. `install` writes their files too, with `--surface <id>` in their hook commands. A hook that finds another agent's program running it does nothing |
| `hookHelp` | no | what to try when one of its hooks has never run, shown by `changehop doctor` |
| `install(ctx)` | yes | writes the agent's MCP config, its rules and its stop hook into `ctx.worktree`, launching changehop with `ctx.launch`; returns the files with `created`, `updated` or `unchanged` |
| `remove(worktree)` | no, but please | takes out everything `install`, `capture` and `deliver` wrote, keeping the rest of each file, for `changehop remove` and `changehop uninstall`. `removeFiles(worktree, { json, sections, owned, toml })` in `src/adapters/remove.ts` does it from a list of the files. Without it, `changehop remove` says which agent's files it left |
| `afterInstall` | yes | plain-English steps for the person after `changehop init` |
| `skills` | yes | `{ install, reads }`: the folder changehop installs Agent Skills into, and every folder the agent loads them from |
| `order` | no | its place in lists (Claude Code 10, Grok Build 20, Antigravity 30, Codex 40) |
| `untested` | no | `true` until someone has run it with the real agent; `changehop init` and the help say so |
| `optIn` | no | `true` to leave it out of a plain `changehop init` until it is listed once in `--agents` |
| `stopHook` | no | `skip(input)`: true when changehop must not ask now (the agent is already continuing because of a hook). `reply(message)`: what makes the agent go on with `message`. `turn(input, env)`: the session id, whether the turn finished, was cut short (and why) or was cancelled, and the agent's last message if the hook sends it. `cutoffs`: `"hook"` when `install` adds a `checkpoint` hook for turns cut short, `"status"` when the stop hook's input says so; left out when the agent has neither |
| `guard` | no | the hook before an edit: `session(input)`, the same id the stop hook gives (a turn's end releases its files); `paths(input)`, the files about to be edited, absolute or relative; `reply(reason)`, the agent's "deny" answer, or its "allow" answer when `reason` is null. `install` writes the hook entry, matched to the agent's edit tools |
| `runsHooks(input)` | no | for an agent whose main program also runs other agents' hook files: true when this program sent the hook's input. Those hooks then do nothing |
| `deliver` | no | `install` and `remove` for the deliver hooks; `session(input)`: the session id, so the same updates go out once per session; `reply(text, input)`: `text` in the agent's "add context" format, or its "nothing to add" answer when `text` is null. `startsAt`: `"first-tool-call"` when its first deliver hook of a session runs only after a tool call (the brief arrives then). `opens(input)`: true for the event that only opens a session, so that a session in which nothing was asked is not taken for work |
| `instructions` | no | the project instruction files the agent loads by itself, e.g. `["CLAUDE.md", ".claude/rules/*.md"]`. The brief points other agents to them, and quotes their lines that match the task |
| `capture` | no | `install` and `remove` for the prompt and edit hooks; `prompt(input)`, `promptReply(message)`, `editPath(input)` (one path, several, or null) and `editReply()` |
| `projectDir(env)` | no | the project folder, if the agent names it in the environment of the MCP servers it starts |
| `isAgentShell(env)` | no | true when `env` is a shell the agent runs commands in, so `changehop approve` can refuse it. Leave it out rather than guess |
| `runner` | no | how `changehop run` starts the agent's own CLI headless. Leave it out unless the agent's docs and terms allow another tool to start it. `program`, `args(ctx)` and `parse(out)` (ok, summary, cost, what the CLI refused) are required. Optional: `auth(run, env)` says whether its login may be used (from its own status command or the environment; never read the login itself), `env(ctx)` adds environment variables (`ctx.scratchDir` is an empty folder made for the run, outside the worktree, removed afterwards), `resumes` says that `args` can go on in the conversation `parse` returned (`ctx.resume`), so a new try after a failure needs no whole brief, and `untested`. `costNote`, `termsNote` and `powersNote` are shown before a run |
| `wake` | no | a hook that waits in the background after the agent stops and can make its open session go on (`changehop fix`). Only when the agent's docs describe one: `install`, `remove`, `session(input)` and the `exitCode` that wakes it with what was written to stderr |

### Helpers you can use

- `json-config.ts`, `upsertMcpServer`: adds or refreshes `mcpServers.changehop` in a JSON file and keeps everything else. It refuses an entry named `changehop` that changehop did not write.
- `toml-config.ts`, `upsertTomlMcpServer`: the same for `[mcp_servers.changehop]` in TOML, written between comment markers.
- `text-files.ts`:
  - `upsertSection`: puts the rules between markers in a shared file such as `AGENTS.md`;
  - `writeOwnedFile`: writes a file changehop owns completely.
- `hooks.ts`:
  - `hookCommand` builds the `changehop hook …` command line, with quoting;
  - `updateJsonFile` edits a JSON hook file;
  - `withGroup` works on Claude Code–style hook lists, and `withEntry` on flat ones. Both replace only changehop's own hooks;
  - `str` reads a string field from hook input.

### A small example

```ts
import { join } from "node:path";
import { GUIDANCE_BODY, GUIDANCE_TITLE } from "../core/guidance.js";
import { upsertMcpServer } from "./json-config.js";
import { upsertSection } from "./text-files.js";
import type { AgentAdapter } from "./types.js";

// Docs checked <date>: <links to the agent's MCP, rules and hooks docs>.
export const nova: AgentAdapter = {
  id: "nova",
  displayName: "Nova",
  order: 50,
  untested: true,
  install: ({ worktree, launch }) => [
    upsertMcpServer(join(worktree, ".nova", "mcp.json"), "changehop", { ...launch, env: { CHANGEHOP_AGENT: "nova", CHANGEHOP_WORKTREE: worktree } }, worktree),
    upsertSection(join(worktree, "NOVA.md"), `## ${GUIDANCE_TITLE}\n\n${GUIDANCE_BODY}`, worktree),
  ],
  afterInstall: ["Open this folder in Nova and turn on the \"changehop\" MCP server.", "Ask it: \"call the changehop ping tool\"."],
  skills: { install: ".nova/skills", reads: [".nova/skills"] },
};

export default nova;
```

### Checklist

1. Read the agent's **current official docs** for MCP config, rules and hooks. Put the links and the date in comments next to each format you write.
2. Write only what the docs describe. If the agent cannot do something (no hook that can add context, for example), leave the field out and say so in `afterInstall` or docs/REFERENCE.md.
3. Keep the person's files: change only changehop's own entries, and refuse to overwrite anything changehop did not write.
4. Add tests. Look at `test/codex.test.ts`: it installs, starts the server from the written config, and runs each installed hook through `sh`.
5. Run `npm test`. The neutral-core test fails if the agent's name appears anywhere outside `src/adapters/`.
6. Give it a `remove`, and test that `changehop init` followed by `changehop remove` leaves `git status` as it was (`test/install.test.ts`).
7. Mark it `untested: true` until someone has used it with the real agent.

## The agents changehop has adapters for

| Agent | MCP config | Rules | Hooks |
| ----- | ---------- | ----- | ----- |
| Claude Code | `.mcp.json` | `CLAUDE.md` | `.claude/settings.local.json` |
| Grok Build, desktop app (id `cursor`) | `.cursor/mcp.json` | `.cursor/rules/changehop.mdc` | `.cursor/hooks.json` |
| Grok Build, terminal `grok` | `.grok/config.toml` | `.grok/rules/changehop.md` | `.grok/hooks/changehop.json` |
| Antigravity | `.agents/mcp_config.json` | `.agents/rules/changehop.md` | `.agents/hooks.json` |
| Codex (untested, opt-in: `changehop init --agents codex`) | `.codex/config.toml` | `AGENTS.md` | `.codex/hooks.json` |

Codex is marked untested because nobody has run changehop with a real Codex yet.
