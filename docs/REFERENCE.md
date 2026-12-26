# Reference

Everything about changehop in detail. New here? The [README](../README.md) is shorter.

changehop lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history.

It supports **Claude Code**, **Grok Build** (formerly Cursor; see [Grok Build](#grok-build-formerly-cursor)) and **Antigravity**, plus **Codex** (untested; see [Codex](#codex-untested)) and any other MCP agent through [`changehop connect`](#any-other-mcp-agent). Any of them can publish an API change, and every other one receives it once you approve it. changehop tracks each agent separately. Everything runs locally: no accounts, no telemetry.

> **New here?** Start with the **[Quickstart](QUICKSTART.md)** (about five minutes). Something wrong? See [Troubleshooting](TROUBLESHOOTING.md). Also: [what changehop stores](PRIVACY.md) and [what it does not protect against](../SECURITY.md). This page is the full reference.

> **Status:** version 0.8.0, [on npm](https://www.npmjs.com/package/changehop). Agents publish API changes, and you review them with `changehop pending` or `changehop dashboard`. Only the ones you approve reach the other agents, merged so that only the final shape arrives. Optionally, changehop starts the other agent for you, or runs in [automatic mode](#manual-and-automatic-modes). See [PROGRESS.md](../PROGRESS.md).
>
> **changehop was called bridge.** A project set up by bridge keeps working as it is: see [Renamed from bridge](#renamed-from-bridge).
>
> **Trying changehop for a week?** Start with [TRYING.md](../TRYING.md). Something not working? Run `changehop doctor`. What changehop cannot do yet is under [Known limits](#known-limits).

## Requirements

- **macOS or Linux,** with git.
- **Node 22.13 or later.** Check with `node --version`; changehop uses the built-in `node:sqlite`.
- **At least one of:** Claude Code (`claude --version`), Grok Build (the desktop app or `grok`), Antigravity, Codex (untested). Passing changes between agents needs two.

**Windows is not supported.** changehop runs the agents' hooks through `sh`, stops runs by process group, and uses POSIX paths. npm refuses to install it on Windows, and it exits with that message if started there anyway. WSL counts as Linux and may work, but it is untested.

## Install (one command)

```sh
npm install -g changehop
```

That puts `changehop` on your PATH. Then run `changehop init` once in each repository you want it in (see [Use it in your own project](#use-it-in-your-own-project)), and restart your agents.

> **From a clone instead:** run `npm ci && npm pack`, then install the packed file the same way: `npm install -g ./changehop-0.8.0.tgz`.

**From a clone, for development:**

```sh
cd path/to/changehop
npm install          # the MCP SDK, zod, TypeScript, Vitest, Express (for the demo tests)
npm run build        # compiles src/ to dist/
npm link             # optional: puts `changehop` on your PATH
```

Without `npm link`, run `node path/to/changehop/bin/changehop.js` wherever this README says `changehop`.

## Remove (one command)

```sh
changehop uninstall
```

Here is what it does:
1. It lists every folder `changehop init` set up (they are remembered in `~/.changehop/projects.json`), and asks once.
2. It takes changehop's setup out of each folder. That means its MCP entries, hooks and rules sections; everything else in those files stays exactly as it was.
3. It asks separately before deleting three things:
   - the run worktrees and their branches;
   - each repository's data folder (every change, approval and log);
   - your approval keys.
4. It runs `npm uninstall -g changehop`.

To take changehop out of just one repository, run `changehop remove` there. Skills you installed with `changehop skills install` are yours, and stay.

## Test (exact steps)

### 1. Automated tests

```sh
npm test             # builds, then runs every test, including end-to-end over stdio
npm run typecheck    # type-checks src/ and test/
```

The tests create temporary git repos and databases, and delete them afterwards. They do not use the network.

### 2. Create the demo app

```sh
npm run demo -- ~/changehop-demo
```

This copies `demo/` (an Express API with users and orders, plus a plain frontend) into `~/changehop-demo`, makes it a git repo, runs `npm install` there, and runs `changehop init`. The folder must be new or empty. Optionally, run `cd ~/changehop-demo && npm start` and open http://localhost:3000.

### 3. Ping from Claude Code

```sh
cd ~/changehop-demo
claude mcp list      # shows "changehop: ... Pending approval" until you approve it
claude               # approve the "changehop" server when asked
```

In the session, say: **call the changehop ping tool**. Expected reply:

```
pong: changehop 0.8.0 is connected.
You are: claude-code (Claude Code)
Repo root: /Users/you/changehop-demo
...
```

### 4. Ping from Grok Build

**The desktop app** (Cursor's app, renamed):
1. Open `~/changehop-demo` in Grok Build (File > Open Folder).
2. Open **Customize** in the sidebar and turn **changehop** on.
3. In Agent chat, say: **call the changehop ping tool**, then click **Run tool**.

**The terminal, `grok`:**
1. Run `grok` in `~/changehop-demo`.
2. Trust the folder when it asks (or type `/hooks-trust`). Until you do, grok skips the folder's MCP servers and hooks.
3. Ask: **call the changehop ping tool**.

Either way, the reply should say `You are: cursor (Grok Build)` (`cursor` is the id changehop keeps for it), show the same repo root, and list `claude-code` as last seen.

### 5. Ping from Antigravity

1. Open `~/changehop-demo` in Antigravity and **trust the workspace** when it asks. Until you do, it does not start the servers in the folder's `.agents/mcp_config.json`.
2. Ask the agent: **call the changehop ping tool**, and allow the tool call.

Some versions also list **changehop** in a menu: in the IDE, **…** at the top of the agent panel > **MCP Servers**; in the Antigravity CLI, `/mcp`. If you cannot find the menu, the ping is enough.

The reply should say `You are: antigravity (Antigravity)`.

### If ping fails

- **Claude Code:** `claude mcp get changehop` shows the problem. If you rejected the server by mistake, run `claude mcp reset-project-choices` and start `claude` again.
- **Grok Build:** in the desktop app, open the Output panel (`Cmd+Shift+U`) and pick **MCP Logs**. In `grok`, `grok mcp doctor` and `grok inspect` show which servers and hooks it loaded.
- **Any agent:** `changehop doctor` checks every agent's config and says whether its MCP server and hooks have run.
- **Antigravity:** open **Manage MCP Servers** (CLI: `/mcp`). Restart **changehop** there after running `changehop init` again. If it is not listed, check that the workspace is trusted.
- If the tool runs but returns an error, the error says what to do next. Most fixes are "run `changehop init` again in the project".

> Config formats were checked against the official docs: [Claude Code MCP](https://code.claude.com/docs/en/mcp) (2026-12-22); Grok Build's [desktop MCP](https://docs.grok.com/build/agents-window/mcp), [hooks](https://docs.grok.com/build/agents-window/hooks) and [rules](https://docs.grok.com/build/agents-window/rules), and its [terminal's hooks](https://docs.grok.com/build/features/hooks) (2026-12-26) and [user guide](https://github.com/xai-org/grok-build/tree/main/crates/codegen/xai-grok-pager/docs/user-guide) (2026-12-24); Antigravity: [MCP](https://antigravity.google/docs/mcp) and [Rules](https://antigravity.google/docs/rules).

## Grok Build (formerly Cursor)

Cursor was renamed Grok Build on 2026-11-30. changehop treats it as one agent with two programs:

| Program | changehop writes | Notes |
| --- | --- | --- |
| The desktop app (Cursor's app) | `.cursor/mcp.json`, `.cursor/hooks.json`, `.cursor/rules/changehop.mdc` | The same files and format as before the rename. |
| The terminal, `grok` | `.grok/config.toml`, `.grok/hooks/changehop.json` | Needs folder trust (`/hooks-trust` or `grok --trust`). It takes the rules from `.cursor/rules/`. |

- **Type `grok-build`** (or `grok`) wherever changehop asks for an agent: `changehop init --agents grok-build`, `changehop handoff grok-build`, `changehop run grok-build`. changehop keeps `cursor` as its stored id, so your existing changes, approvals and signatures stay valid.
- **Both kinds of `grok` work the same with changehop:** 1.x, and 2.x from the unified channel. Checked on 2026-12-26 with 1.0.116 and 2.0.25 on macOS: the real program, with a stand-in for the model behind it. Nobody has worked with it with an account yet, in the terminal or the desktop app.
- **"Hooks loaded with 6 errors" when `grok` starts is harmless.** It means the desktop app's hooks in `.cursor/hooks.json`, which `grok` does not run. It has its own.
- **An existing Cursor setup keeps working.** Run `changehop init` once to add the terminal's files.
- **`grok` also reads other agents' files:** `.cursor/`, `.mcp.json` and Claude Code's hooks. changehop's hooks notice when `grok` runs a hook written for another program, and do nothing there. Otherwise Grok Build would receive Claude Code's updates and acknowledge them as Claude Code. `changehop doctor` shows these as "also run by Grok Build's terminal (grok), where it does nothing".

## Renamed from bridge

changehop was called bridge until version 0.1.0. A project that bridge set up keeps working:

| What bridge left | What changehop does |
| ---------------- | ------------------- |
| `.bridge/bridge.db` | Keeps using it where it is. It is never moved, because an open SQLite database can be corrupted by a move. |
| Agent configs that run `bin/bridge.js` with `BRIDGE_*` variables | Still work: `bin/bridge.js` now starts changehop, which reads `BRIDGE_*` when `CHANGEHOP_*` is not set. |
| The `bridge` MCP server, hooks, rules sections, `bridge.mdc` / `bridge.md` rule files and the Codex block | `changehop init` replaces them with changehop's, so each agent has one server and one set of rules. Your own entries stay. |
| `~/.config/bridge/approval-keys.json` | Used until `~/.config/changehop/` exists. Approvals made under bridge still hold. |
| Run worktrees in `~/.bridge/worktrees` | Kept where they are; `changehop run --clean` and `changehop uninstall` find them. |

After the update, run `changehop init` once in each project and restart your agents. The tools then appear as `mcp__changehop__*` instead of `mcp__bridge__*`.

## Use it in your own project

```sh
cd your-project
changehop init
```

The first time, it asks a few short questions:
- which agents you use (it suggests the ones it finds on your computer);
- whether you use one at a time or several at once;
- then either whether your agents may share what they know ([solo mode](#never-start-from-zero)), or which folder each agent works in ([lanes](#lanes), written to `changehop.config.json` for you).

Enter takes the answer in brackets, which is no for sharing: that needs your own yes. `changehop init --yes` asks nothing and sets up the three agents below. `--agents` sets up the ones you list, and `--guided` asks again later. Without a terminal it never asks. Once you have chosen your agents, a plain `changehop init` refreshes only those.

`changehop init` is safe to run again. It:

- creates `.changehop/changehop.db` in the repo's main checkout and adds `.changehop/` to `.gitignore`
- registers the agents you chose; without questions, `claude-code`, `cursor` and `antigravity`. To set up only some of them, run `changehop init --agents claude-code,cursor`.
- adds a `changehop` server to each agent's MCP config: `.mcp.json` (Claude Code), `.cursor/mcp.json` and `.grok/config.toml` (Grok Build) and `.agents/mcp_config.json` (Antigravity). It leaves every other server alone, and it refuses to replace a `changehop` entry that some other tool wrote.
- adds the agent rules: a marked section in `CLAUDE.md` (your own text in that file is kept), `.cursor/rules/changehop.mdc` and `.agents/rules/changehop.md` (both always applied). They all say: call `get_updates` before a task and always before frontend work, then apply and `ack_update` each update. After changing an API, call `publish_change`. Never approve changes.

The configs contain absolute paths to this copy of changehop and to the Node that ran `init`. If you move either one, run `changehop init` again.

**Already set up for two agents?** Nothing changes until you run `changehop init` again. When you do, it adds Antigravity's two files and registers it, and it refreshes changehop's own section of the rules. Your MCP configs, your own text and all data stay as they are. Antigravity then gets one update per endpoint with the approved API so far, and it tracks its own acknowledgements.

### Codex (untested)

Nobody has worked with changehop in Codex with an account yet, so tell me what fails. What was checked, on 2026-12-26 with Codex 0.180.0 on macOS: the real program, with a stand-in for the model behind it. Its settings, tools, hooks and `codex exec` work as described here. Whether the real model follows changehop's rules is not known.

Codex is not set up by a plain `changehop init`. To add it:

```sh
changehop init --agents codex
```

After that, a plain `changehop init` refreshes it too. It writes:
- `[mcp_servers.changehop]` in `.codex/config.toml`, between `# changehop:start` and `# changehop:end`. The rest of the file is kept.
- changehop's rules in a marked section of `AGENTS.md`. Grok Build and Antigravity may read `AGENTS.md` as well, so they can see the same rules twice. That is harmless.
- hooks in `.codex/hooks.json`:
  - delivery of approved updates (`SessionStart`, `UserPromptSubmit`);
  - a check before each edit that no other agent is on the file (`PreToolUse`);
  - a reminder to publish and report (`Stop`);
  - a note when a turn was cut short (`Interrupt`, and `PostModelRequest` when the request failed).
  - With `changehop capture on`, also your prompts and the files in each `apply_patch`.

Then:
1. Run `codex` in the folder and trust the project. Codex reads a project's `.codex/` files only in trusted projects.
2. Type `/hooks` and trust changehop's hooks. Codex skips new and changed hooks until you review them, so look there again after an update of changehop, too.
3. Type `/mcp` and check that `changehop` is listed.

In a second git worktree, Codex runs the hooks of the main folder. changehop counts them for the worktree the session is in, if that worktree has been set up as well.

### Any other MCP agent

```sh
changehop connect my-agent --name "My Agent"
```

This registers the agent and writes changehop's rules to `AGENTS.md` (`--no-rules` skips that). It then prints the MCP server entry to paste into the agent's settings, as `mcpServers` JSON, as TOML, and as a bare command with its environment. After that, ask the agent to "call the changehop ping tool".

Such an agent gets updates only when it calls `get_updates`, as the rules tell it to. changehop knows none of its hooks, so it gets no reminder to publish and no delivery at task start. To give it those, write an adapter: one file, described in [ADAPTERS.md](../ADAPTERS.md).

### Worktrees

If your agents work in separate git worktrees, run `changehop init` once in each worktree. Each agent's config records its own worktree, so updates can name the right branch. All worktrees share one database, which lives in the main checkout.

## MCP tools

| Tool             | What it does                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `ping`           | Shows which agent you are, the repo root, your branch and the other agents                                     |
| `publish_change` | Stores an API change: `summary`, `reason`, `endpoints` (`method`, `path`, `request_shape`, `response_shape`, `breaking`), `files`, and optionally `reverts` (ids of the agent's own earlier changes that this one undoes), `schema`, `types`, `dependencies`, `env` (variable names only) and `decisions`. `endpoints` may be left out when one of `schema`, `types`, `dependencies` or `env` is given. Branch and commit are recorded automatically, and the change is checked against git |
| `get_updates`    | Lists approved changes from other agents that you have not acknowledged, breaking first, with the noise taken out (see below). Never shows your own changes, except your rejected ones |
| `get_details`    | Shows one update in full, with the complete final shapes. Accepts `c3` or a merged id such as `c1+c3`           |
| `ack_update`     | Marks an update as handled, so it leaves `get_updates`. Accepts `c3` or `c1+c3`                                  |
| `report_work`    | Says what the agent did, the files, and which of your requests each change serves. See [What you asked](#what-you-asked-and-what-the-agent-did) |
| `get_context`    | A short brief of the project for a fresh chat, or one endpoint, one file or one section in full (`"memory"`: what the agents noted; `"story"`: what the project is, what is built, decisions and why, what failed, what is left). See [Handoff and project map](#handoff-and-project-map) |
| `save_progress`  | The agent's short notes as it works: goal, steps done and left, decisions and why, approaches that failed, open questions. See [Never start from zero](#never-start-from-zero) |
| `suggest_past`   | Only after you ran `changehop learn ask`: lines about the project's past, each with its source. They wait for you. See [What came before](#what-came-before) |

Incomplete input is refused with a message that names each missing field, for example `Missing field: endpoints[0].response_shape`. A change that contains a secret (an API key, a token, a password, or a value from your `.env`) is refused and nothing is stored.

## Less noise

What you review and what an agent receives are cut down to what is still needed:

- **One pending change per endpoint:** if an agent publishes again for the same endpoints before you approved the earlier version, the earlier one is merged into the new one as a draft. `changehop pending` shows one change, lists its drafts, and shows the **net change from what the other agents last received** (for example "response removes name; adds displayName, compared with c1"). Approving it sends the drafts along with it.
- **No net change, nothing to review:** if the new version, with its drafts, leaves the API exactly as the other agents already have it (a rename and its undo, for example), changehop drops it. Nothing waits for approval and nothing is sent. `changehop log` shows it as `dropped`.
- **Short updates:** each `get_updates` item has the endpoint, what changed since the version that agent had (field by field when changehop can read the shapes, otherwise the publisher's summaries), the complete new shape, and the files to read. Reasons and the change-by-change history stay in `get_details`.
- **Merged:** several approved changes from one agent to the same endpoints arrive as one update, for example `c1+c2+c3`, showing **only the final shapes**.
- **Never cut a breaking change:** an endpoint counts as breaking if *any* change merged into it was breaking, both in `changehop pending` and in what the agent receives. When a long history is shortened, every breaking change stays listed.
- **Reverted:** a change and the change that undoes it cancel out for an agent that never applied the first one. The publisher can say so (`reverts: ["c4"]`), and changehop also notices on its own when an endpoint ends up exactly where it was before.
- **Replaced:** if an agent handled a newer change to the same endpoints, older ones it never got are settled automatically.
- **One endpoint, any spelling:** `/api/users/:id`, `/api/users/{id}` and `/api/users/:userId/` count as the same endpoint everywhere above. Updates show the spelling from the newest change.
- **Checked against git:** when an agent publishes, changehop compares the change with the git diff since that agent's previous publish. It warns about **routes that changed but were not published**, and about listed files that did not change. The warnings go to the agent straight away and to you in `changehop pending`. They are advice only; nothing is blocked.

Anything changehop skips is listed under "Skipped, nothing for you to do", and `changehop show` records it (for example "Grok Build (skipped: undone before they applied it)").

Route detection understands `app.get("/path", ...)`-style routes (Express, Fastify shorthand, Hono, Koa router), on one line or several, and Next.js `route` files. A route that answers every method (`app.all`, a Next.js `pages/api` file) is not compared at publish, because changehop cannot tell which method changed.

## Commands

Reviewing changes (for you, not your agents):

| Command                         | What it does                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `changehop pending`                | What is waiting for approval, in plain English: what changed, why, and what could break. Breaking changes are marked. No code |
| `changehop show <id>`              | One change in full, including the request and response shapes, and which agents have handled it     |
| `changehop approve <id> [--to A,B\|all] [--over <id>]` | Shows the change, who gets it and why it waits, and asks `[y/N]`. Only then do other agents see it. `--to` chooses the agents yourself; `--over` answers a contradiction in advance. See [Agents working together](#agents-working-together) |
| `changehop send <id> <agent>`      | Gives an approved change to an agent it was not sent to |
| `changehop status`                 | What each agent is doing now, what is unfinished, what is blocked, and how it gets a change |
| `changehop reject <id> [note...]`  | Rejects it. Other agents never see it; the publishing agent sees the rejection and your note          |
| `changehop log`                    | Every change, newest first (`merged` = a draft of a newer change, `dropped` = no net change). Filters: `--status pending\|approved\|rejected\|superseded`, `--agent cursor`, `--limit 20` |
| `changehop check`                  | Do the frontend's API calls match the backend? Wrong paths, methods and field names, with file and line. See [Contract check](#contract-check) |
| `changehop skills`                 | Agent Skills from sources you approved that fit this project: what each does, where it comes from, which files it would add. See [Skills](#skills) |
| `changehop skills install <name>`  | Copies one skill into the agents' skill folders after you answer yes. Nothing in it is run |
| `changehop accept`                 | Says the backend code as it is now needs no publishing, so changehop stops listing those differences as unpublished. Asks `[y/N]` |
| `changehop passphrase [set\|off]`  | An optional approval passphrase. With it, editing the database does not count as approval. See [Approval passphrase](#approval-passphrase-optional) |
| `changehop fit [branch\|worktree ...] [--into <branch>]` | Do your branches fit together? What breaks when they are merged although git has no complaint, with file and line. Works in any git project, without `init`. See [Do the branches fit together](#do-the-branches-fit-together) |
| `changehop github add` | The same check for pull requests, in your own GitHub Actions: writes `.github/workflows/changehop.yml`, which you commit. See [On GitHub](#on-github) |
| `changehop receipt [<number> \| list \| on \| off]` | When an agent says it is done: what you asked, what it says, which of your commands passed, files nothing you asked points to, and what is not proven. changehop makes it by itself. See [The receipt](#the-receipt) |
| `changehop requests [--agent A]`   | What you asked each agent, what it says it did, what git confirms, and work that matches no request. See [What you asked](#what-you-asked-and-what-the-agent-did) |
| `changehop request add --agent A "text"` | Record something you asked an agent, when no hook captured it |
| `changehop capture [on\|off]`      | Capture what you ask each agent through its hooks. Asks `[y/N]` first |
| `changehop handoff <agent> [--from A] [--task "..."]` | Shows a short brief for the next agent and asks `[y/N]`; on yes the agent gets it from `get_context`. See [Handoff and project map](#handoff-and-project-map) |
| `changehop decision add "text" [--why "..."] [--files a,b]` | Record a decision the agents should keep, with its reason |
| `changehop decisions`              | The decision log: yours, and those in approved changes |
| `changehop decision edit <id> "text" [--why "..."]`, `changehop decision delete <id>` | Correct a decision or take it out. One that came with a change is replaced or hidden in the log and in briefs; the change itself keeps what you approved |
| `changehop story`                  | The project in one place, each line with where it comes from. Also `story search <words>`, `edit <id> "text" [--why]`, `keep <id>`, `delete <id>`, `pin <id>`, `unpin <id>` and `add <about\|built\|decision> "text"`. See [One story per project](#one-story-per-project) |
| `changehop memory [--all]`         | What the agents noted as they worked, outdated ones marked. Also `memory search <words>`, `show`, `edit <id> "text" [--why]`, `keep <id>`, `delete <id>` and `memory brief [--agent A] [--task T]`. See [Never start from zero](#never-start-from-zero). `memory export [file]` and `memory import <file>` move notes and decisions to another computer |
| `changehop learn`                  | What was built and decided before changehop came: reads git, the documents and, asked separately, what you typed to Claude Code. Also `learn show`, `edit <id> "text" [--why]`, `keep <id>...`, `delete <id>...`, `approve` and `ask`. See [What came before](#what-came-before) |
| `changehop solo [on\|off]`         | One agent at a time: each new session of any agent starts from where the last one left off, with nothing to approve. Asks `[y/N]` first |
| `changehop lanes`                  | Which folders belong to which agent, and the uncommitted edits in each agent's folders. See [Lanes](#lanes) |
| `changehop notify [on\|off\|test]` | Desktop notifications when a change is waiting: whether they are on, the last result, or send a test. See [Notifications and delivery](#notifications-and-delivery) |
| `changehop delivery [on\|off]`     | Whether approved updates are handed to each agent by its hooks when a session or task starts. Asks `[y/N]` to change it |
| `changehop dashboard [--port N]`   | In your browser, on this computer only: what needs you, what each agent did, a searchable timeline, the same review, and your requirements. See [Dashboard](#dashboard) |
| `changehop phone [on \| off \| test \| unpair]` | An alert on your phone when something needs you, and approving there. See [Yes from your phone](#yes-from-your-phone) |
| `changehop app [unpair]`           | Is the changehop Mac app paired, so that it can approve? `unpair` takes that back. See [The Mac app](#the-mac-app) |

Setup:

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `changehop init [--yes \| --guided \| --agents a,b]` | Set changehop up in the current git repository. The first time it asks a few questions; `--yes` asks none; `--agents` sets up only those listed (Codex only when chosen or listed) |
| `changehop connect <id> [--name "Name"] [--no-rules]` | Set up any other MCP agent: registers it, writes the rules to `AGENTS.md`, and prints the server entry to paste into it |
| `changehop mcp`  | Run the MCP server over stdio. Your agents start this, not you. |
| `changehop hook stop --agent A --worktree DIR` | Run by an agent's stop hook. Your agents run this, not you. See [Stop hooks](#stop-hooks-a-reminder-to-publish) |
| `changehop hook deliver --agent A --worktree DIR` | Run by an agent's session and task hooks to hand it approved updates. Your agents run this, not you |
| `changehop hook guard --agent A --worktree DIR` | Run by an agent's hook before an edit, to stop it once when another agent is on the same file. Your agents run this, not you |
| `changehop app serve` | How the Mac app talks to changehop. The app runs this, not you |
| `changehop help` | Show help                                                       |

Ids look like `c3`; `3` works too.

## What you asked, and what the agent did

changehop can compare what you asked each agent with what it did, so extra work shows up without reading code.

```sh
changehop capture on      # asks you first; installs prompt and edit hooks for each agent
changehop requests        # each request, what the agent says it did, what git confirms, and flags
changehop request add --agent cursor "Show the nickname on the profile"   # if no hook captured it
```

- **Requests:** with capture on, each prompt you give an agent is stored as a request (`q1`, `q2`, …), in `.changehop/changehop.db` on this computer. Anything that looks like a secret or a `.env` value is removed first, and the request is marked. Capture is off until you turn it on, and `changehop capture off` removes the hooks. Hooks:
  - Claude Code: `UserPromptSubmit` and `PostToolUse` in `.claude/settings.local.json`;
  - Grok Build: `beforeSubmitPrompt` and `afterFileEdit` in `.cursor/hooks.json`; in `grok`, `UserPromptSubmit` and `PostToolUse` on edits in `.grok/hooks/changehop.json`;
  - Codex: `UserPromptSubmit` and `PostToolUse` on `apply_patch` in `.codex/hooks.json`;
  - Antigravity: `PreInvocation` and `PostToolUse` in `.agents/hooks.json`.
- **What the agent says:** when it finishes, the agent calls `report_work`. For each change it gives one plain-English sentence, the files, and the request it serves, or `null` if nobody asked for it. Claude Code, Codex and Antigravity are told the request id when you send the prompt. Grok Build cannot be told then, so it reads its open requests from `get_updates`. The stop hook reminds an agent once if it changed files and did not report.
- **What git confirms:** changehop records the whole worktree, untracked files included, when each request arrives. It shows which files changed after it, apart from what the agent claims.
- **Flags** (in `changehop requests`, on the dashboard's **Asked** page, and as "Work nobody asked for" on the Waiting page):
  - work the agent says nobody asked for;
  - files that changed after a request that the agent did not mention;
  - requests with no work.
- **Limits:**
  - When several agents work in the same checkout, a file counts as an agent's only if its edit hook saw the edit. Edits made through shell commands are not seen by those hooks, so such files are listed as "changehop cannot tell by whom".
  - In a checkout with one agent, a file you changed yourself also counts as the agent's.
  - An agent can still describe an extra change as part of your request. You see its sentence next to your request, and git's list of files next to both.

## The receipt

When an agent says it is done, changehop makes a short receipt by itself, in the background. The agent does not wait for it. You get a notification when there is something to look at; `changehop receipt` shows the newest one, and the Mac app shows it under **Requests**.

```
You asked
  "Add an itemCount to every order" (q1)
Claude Code says
  "Done! Every order has an itemCount and all tests pass."
Look at this
  ! test: failed (exit code 1) after 152 ms
      not ok 1 - order
  ! backend/mail.js changed, and nothing you asked points to it. Did you want this?
Proven
  ✓ git shows 2 changed files: backend/mail.js and backend/orders.js.
Not proven
  - That this is what you wanted. Only you can say.
```

- **When:** a turn ended by itself and files changed since the agent last finished. Not when you stopped the agent, when it was cut off, or when it only answered a question.
- **Your commands** run only if you let them: `changehop commands detect` and `commands set` ask for it, and so does the guided setup. Commands you confirmed in 0.4.0 or earlier run only with `changehop verify`, until you type `changehop receipt on`. They run the code as the agent left it, on your computer, without asking you again.
- **Files outside your request:** needs capture (`changehop capture on`). A file belongs when a word of your request is in its path or its changed lines, or when it hangs together with such a file through what changed (an import, a shared name, its test, a lock file). changehop asks about the others. It does not take the agent's word for it.
- **It is a rule of thumb.** Measured on changehop's own history: it asked about 11 of 100 files that did belong, and caught 55 of 100 that did not. No question does not mean that every file belongs.
- **Not proven** names what the commands do not cover, tests that changed in the same turn, files that changed while the commands ran, and the rest that changehop cannot know. A command that could not start is there too, not under "failed".
- `changehop receipt off` turns all of it off. The Mac app has the same switch in Settings.

## Do the branches fit together

git merges lines. When one branch renames a function and another branch newly calls it by its old name, in another file, git merges both without a complaint, and the code is broken.

```
npx changehop fit                    # every worktree and branch with unmerged work, uncommitted changes included
npx changehop fit feature-a feature-b
npx changehop fit feature-a --into develop
```

It works in any git project: no `init`, no account, no agent. It needs git 2.38 or later.

```
2 breaks that git does not see
  web/cart.js:1  written in agy/cart
      import { format } from "./money.js";
      Imports "format" from web/money.js, which does not export it.
      claude/prices took it out of web/money.js (it was at line 1), which now exports formatMoney.

  web/cart.js:4  written in agy/cart
      return format(items[0].price);
      Reads "price" of each item from GET /api/items, but the backend code does not send it. It sends: id, amount (server.js line 3).
      claude/prices changed that route.
```

- **How:** every two branches are merged in a temporary folder outside your project. changehop then reports what is wrong in the merged code and right in both branches. What was wrong before is not reported.
- **Nothing changes:** no checkout, no file, no branch, no commit. None of your project's code runs. It does not fetch: remote branches are as you last fetched them.
- **Breaks:** JavaScript and TypeScript: API paths, methods and fields; imports of files and names; names whose import or definition is gone; the same name declared twice; and in TypeScript, the number of arguments. Python: imports, and names whose import or definition is gone.
- **Also breaks,** in more kinds of code:
  - **TypeScript types:** code that reads, sends or leaves out a field, or uses a word or enum member, that the other branch changed in the type. Only where the code says which type a value has.
  - **OpenAPI and Swagger files:** calls that no longer fit the file, a `$ref` to something that is gone, and a path or name that stands in it twice.
  - **Database migrations** (SQL, Alembic, Django, Knex, Kysely, Sequelize, TypeORM, Rails, `schema.prisma`): two migrations that both follow the same one, a table or column added twice, and one that is dropped or renamed while the other branch newly uses it, in a migration, in SQL in the code, or through Prisma.
  - **Python:** calls that no longer fit a FastAPI route, and code that reads or gives a field that a class no longer has, or leaves out one it now needs.
- **Things to look at,** which are only probable: too few arguments in JavaScript, a package that was taken out of `package.json`, the same route added twice, two new migrations with the same number, a migration whose order against the other one is not clear, and, in any language, a name that one branch removed everywhere and the other newly uses.
- **Not checked** is always at the end: other languages, types and routes it could only read in part, migrations that run code or put their SQL together, files with conflicts, computed imports, and how the code behaves. "Found nothing" does not mean that the branches fit. Run your tests on the merged code.
- **Which branches:** at most 8 when you name none, newest first, and the main branch. Every two are compared. A break that needs three branches is not found.
- **Exit code:** 1 for a break or a conflict, 2 for something to look at or changed code it could not read, 0 otherwise.

### On GitHub

The same check for pull requests. When one breaks another open one although git sees no conflict, it gets a comment that names both, with file and line. Off until you add it:

```
npx changehop github add     # writes .github/workflows/changehop.yml; read it, commit it, push it
```

- **Where it runs:** in your repository's own GitHub Actions, for each pull request that is opened, changed, closed or merged. changehop has no server. In a private repository the runs count towards your Actions minutes.
- **What it compares:** the pull request with its target branch and with the other open pull requests into the same branch, at most the 40 that changed last, for at most 8 minutes. It says which ones it left out.
- **One comment for each pull request,** kept up to date, also when the other one changes, closes or is merged. When nothing breaks any more, the comment says so. Without a break there is no comment. Things to look at and conflicts are on the run's page.
- **It never blocks a merge.** It can be wrong, so a break does not make the check red. Red means that the check itself did not work.
- **What it may do:** read the code and write comments (`contents: read`, `pull-requests: write`). It runs no code of a pull request and does not check one out.
- **Pull requests from forks and from Dependabot get no comment:** GitHub gives their runs no right to write. The result is on the run's page and as warnings on the check.
- **Pull requests that are open already** are checked at their next push, or when you close and reopen them.
- **No run at all** for a pull request that conflicts with its target branch: GitHub starts none until the conflict is solved.
- **A newer changehop:** run `changehop github add` again. It changes only the version in the file.
- **Turn it off:** delete the file.

## Never start from zero

An agent can stop halfway: it hits its usage limit, it crashes, or you close it. The next session, of the same agent or another one, should continue from where it stopped. You should not have to explain the task again.

**What changehop saves, after every turn:**
- **From the hooks and git, with no extra model call:**
  - each session's start and its last turn;
  - whether that turn finished, was cancelled, or was cut short (and why, for example `rate_limit`);
  - when a turn began, so that one that never ended is seen: a closed window or a crash runs no hook;
  - the files the session changed, with lines added and removed;
  - the commits it made.
  - Claude Code and `grok` have a hook for a turn cut short (`StopFailure`). Codex has one for a turn you interrupt and one for a request that failed. For Grok Build's desktop app and Antigravity, the stop hook's input says so.
- **From the agent's own notes,** with the `save_progress` tool:
  - the goal;
  - what is done, and what is next;
  - decisions and why;
  - approaches that failed and why;
  - open questions.
  - The rules ask agents to save as they go, not at the end, since a session can be cut off at any time. The stop hook asks once per session if files changed and no notes were saved.
- **With prompt capture on:** your request (the goal, when no agent noted one) and the agent's last message. "continue", "go on" and the like never replace the goal.

**When an agent saved no notes,** the next session gets what changehop has instead: what you asked in that session (with prompt capture on), what the agent reported, and which files changed. The brief says that these are not the agent's own words, and marks them unsure.

**What a new session gets:**
- **When:** its deliver hook adds a short brief when the session starts. In `grok`, it arrives after the first tool call instead.
- **Its size:** at most 3,000 characters (under 1,000 tokens).
- **What it says:**
  - the last session that did some work, and how it ended. Files of an unfinished turn are named, so that the next agent checks them;
  - the goal;
  - what is done (notes, then git);
  - what is left;
  - what the project is, the main decisions and what is built (from [the project's story](#one-story-per-project));
  - failed approaches and questions;
  - the project's own instruction lines on it (from `CLAUDE.md`, `AGENTS.md` and the agents' rule files, leaving changehop's own sections out);
  - anything that may be outdated;
  - what changehop does not know.
- **What matters to the task comes first:** when you type only "continue", the task is the goal. Notes are searched with SQLite full-text search, so work on payments starts with the payment decisions. A few other main decisions follow, because their words may not match.
- **An old conversation you come back to** gets a shorter one (at most 2,000 characters), once, when another session worked in the folder since. Only in solo mode.
- **More:** `get_context` with section `"story"` gives the whole story, and `"memory"` all the notes.

**Solo mode:**
- **Without it,** an agent's brief holds only its own sessions and notes, plus your decisions and approved changes. Another agent's work reaches it only through `changehop handoff`.
- **`changehop solo on`** is for one person working with one agent at a time. It is your approval for every agent's sessions and notes, and what you typed in those sessions, to reach the next session of any agent here.
- **What changes with it on:**
  - prompt capture turns on (it says so first);
  - the stop hooks stop asking to publish API changes, since no other agent is waiting.
- **What stays the same:** published API changes still wait for your approval, and `solo on` is refused from an agent's shell.

```sh
changehop solo on
# stop Claude Code halfway, open Grok Build in the same folder, and type only: continue
```

**What is remembered is yours to see and change:**

```sh
changehop memory                         # open notes, newest first; outdated ones marked
changehop memory search "payments"       # full-text search
changehop memory edit m3 "corrected text" --why "the reason"
changehop memory keep m3                 # it still holds, though its file changed
changehop memory delete m3               # for good (asks first)
changehop memory brief --agent grok-build --task "refunds"   # exactly what that session would get
changehop memory export notes.json       # the notes and the decision log, as a file you can read
changehop memory import notes.json       # on another computer: shows what it would add, then asks
```

- **Outdated notes:** a decision, failed approach or question is marked "may be outdated" when a file it names has changed since it was saved.
- **Export and import:** the file holds notes and decisions only. It has no prompts, sessions, changes or approvals. Importing twice adds nothing twice. A file with something that looks like a secret is refused, and your agents read what you import, so import only files you trust.
- **From an agent's shell:** `changehop memory` shows only how many notes there are, and export and import are refused.
- **`.env` and key files:** changehop records the working tree with git at each turn, and leaves these files out, even when they are not in `.gitignore`. So a change to one is not listed among a session's files. Templates such as `.env.example` are included.

### One story per project

Your decisions, approved changes, the agents' notes and what `changehop learn` found are read as one story: what the project is, what is built, decisions and why, what did not work, what is left. Every new session of any agent starts with its short form.

```sh
changehop story                          # all of it, each line with its number and where it comes from
changehop story search "refunds"
changehop story edit d3 "corrected text" --why "the reason"
changehop story keep d3                  # still right, though its code changed
changehop story delete m7                # asks first
changehop story pin d3                   # in every session's start, at most 8 lines
changehop story add about "A shop for bakers"     # also: built, decision
```

- **The numbers** say where a line is kept: `d` a decision, `c` an approved change, `m` an agent's note, `p` what `learn` found or you added, `s` what changehop saw of a session without notes, `q` something you settled in a request that no agent noted.
- **Who gets what does not change:** your decisions, approved changes and approved lines about the past reach every agent. An agent's notes, and what changehop saw of its sessions, reach only that agent, unless [solo mode](#never-start-from-zero) is on.
- **The short form** has the lines you pinned, then those about the task, then others: yours first, in turns with those from changes, notes, the past and sessions without notes. It stays within the 3,000 characters of the opening brief.
- **Marks:** a line is marked when its code is different now, or gone. changehop compares the files a decision, change or note names. For decisions and changes from version 0.3.1 and older it cannot tell, and says nothing.
- **An approved change stays as you approved it.** `story delete c5` only takes it out of the story, and `story keep c5` puts it back. The same goes for `s` and `q` lines: they are left out, not erased, and cannot be edited.
- **"Finished"** is the agent's word. The line says so.
- **What it cannot do:** see that two decisions contradict each other. Delete the old one.
- **From an agent's shell:** `changehop story` shows only how many lines there are.

### What came before

An agent that is new in your project knows nothing of what happened before you installed changehop. `changehop learn` tells it, after you have looked:

```sh
changehop learn                          # asks what it may read, shows what it found, asks before any agent gets it
changehop learn show                     # look again
changehop learn edit p3 "corrected text"
changehop learn keep p4                  # it is right, so it is no longer marked unsure
changehop learn delete p5 p6             # does not come back when you run `learn` again
changehop learn approve                  # let the waiting lines through
changehop learn ask                      # a message for your own agent, so that it writes such lines
```

- **What it reads, after your yes:** the git history (the newest 3,000 commits), the Markdown files that git tracks, and your agents' instruction files.
- **Asked separately:** what you typed to Claude Code about this project. Only your own sentences are used, not Claude's answers, the output of tools or what you pasted. Claude Code deletes conversations after 30 days unless you changed that, and the form it stores them in may change; changehop says so when it cannot read them.
- **No AI model and no network.** Fixed rules pick the lines, so they miss things, and they read English only. With `changehop learn ask` your own agent does it, in a session you opened, on its own plan.
- **Every line says where it comes from:** a commit, a file and line, or the day you said it.
- **"unsure"** marks what changehop cannot stand behind, with the reason: everything you said in a conversation, everything an agent wrote, a feature whose files are gone, something a later commit may have changed. Agents see the mark too.
- **Left out:** lines that look like a secret, a value from an `.env` file, an email address or a long number. You are told how many.
- **No agent gets a line, or hears that lines wait, before your yes.** Solo mode and automatic mode do not change that.
- **Then** they are part of [the project's story](#one-story-per-project): the main ones in each agent's opening brief, all of them in `get_context` with section `"story"`. A line whose file no longer says it is marked "its source has changed".

**Measured, not assumed:** `eval/continue/bench.mjs` finishes the same half-done task three ways, with real Claude Code:
- the repository only;
- a handwritten `HANDOFF.md`;
- changehop's memory.

It records:
- the time;
- the tokens;
- whether the result is correct;
- how often the person had to explain again.

It uses an API key only and costs money, so it asks first. `--dry-run` sets the arms up without running anything. It has not been run with the real Claude Code yet.

## Handoff and project map

A fresh chat does not have to read the whole project. changehop gives it a short brief that points to files and lines, and the agent asks for more when it needs it.

```sh
changehop decision add "Money is stored as integer cents" --why "No float rounding in totals"
changehop handoff cursor --from claude-code --task "Add a Pay button to each order"
# read the brief, answer y, then in a fresh Grok Build chat:
#   "Call the changehop get_context tool and continue from the handoff."
```

- **The brief** (`get_context` with no arguments; about 40 lines for the demo) has:
  - branch and commit, and uncommitted work (changehop's own setup files are counted apart);
  - what is built: routes, frontend API calls, packages, the last approved changes;
  - with a `task`: the routes, calls and files whose names match it, first;
  - the API map from the code: method, path, `file:line`, the response shape (cut at 100 characters);
  - key files with line counts and why each matters (routes, data the handlers use, API calls, pages, `package.json`, schema files, `.env.example`);
  - decisions to keep and why;
  - approved database, type, package and environment-variable items;
  - the agent's own unfinished work: open requests, updates not applied, its pending and rejected changes, backend changes not published, uncommitted files.
- **Asking for more:** `get_context` with `endpoint: "POST /api/orders"` (where it is, its shapes, the version other agents last got, the frontend lines that call it, the files it uses), `file: "backend/store.js"`, or `section: "api" | "files" | "decisions" | "work" | "changes"`.
- **What a brief may contain:** facts changehop reads from the code and git, approved changes, your decisions, and the calling agent's own requests. Another agent's pending changes, prompts and reports are added only by `changehop handoff --from`, which shows you the whole brief and asks before anything is stored. The agent gets a handoff once; later calls return the brief as the project is then. `get_updates` says when a handoff is waiting.
- **The decision log:** your decisions (`changehop decision add`), and decisions agents put in `publish_change`, which count once you approve the change. `changehop decisions` lists them.
- **Updates beyond APIs:** `publish_change` also takes database schema changes, shared types, packages added or removed, and environment variable names. A value is refused, and secrets are refused anywhere. They are shown in `changehop pending`, `show`, the dashboard and `get_updates`, and a breaking item makes the change breaking. At publish, changehop warns about a package added to `package.json`, a new `process.env.X` (or `import.meta.env.X`, `os.getenv("X")`…) or `.env.example` name, and a changed schema or migration file, when the change does not list them.
- **Limits:**
  - Task matching is by words in route paths and file names. A feature with no code yet ("payments") matches nothing by name, so the brief says so and the agent starts from the API map.
  - The API map comes from the same reader as `changehop check`: JavaScript, TypeScript and FastAPI backends.
  - Only a person can hand off or record a decision. Both commands refuse to run from an agent's shell.

## Agents working together

**Changes travel both ways.** Any agent can publish an API change, a database table, a shared type, a package or an environment variable name (never its value). When an agent is about to stop, its hook also asks once about packages, variables and schema files the session changed and did not publish.

**Each change goes only to the agents it affects.** With [lanes](#lanes) set, changehop searches each agent's folders and the shared files for the names in the change. You see the result before you approve:

```
  Goes to: Grok Build (frontend/app.js mentions GET /api/users/:id)
  Not sent to: Antigravity (nothing in docs/ or the shared files mentions GET /api/users/:id)
```

- changehop withholds a change only when it can tell. If no lanes are set, a file is too large, or a name is too short to search for, it sends the change.
- `changehop approve c3 --to all` overrides it. `changehop send c3 <agent>` sends it later. The agent also sees one line saying that it was not sent c3.
- The search never opens `.env` or key files.
- It is a text search, so code that builds a name out of pieces (`"/api/" + kind`) is not found.

**How each agent gets it.** When you approve, and in `changehop status`, changehop says for each agent whether it starts the agent, whether you can start it, or why it cannot be started. In that last case the agent gets the change the next time you use it. In automatic mode you also get a notification naming the agent to open.

**Two changes that contradict each other become a question to you.** For example, two agents describe `GET /api/users/:id` with different fields. Neither is approved, in either mode, until you choose:

```sh
changehop approve c2             # shows both versions and asks: use c2 and refuse c1?
changehop approve c2 --over c1   # the same answer in one line; it still asks you to confirm
changehop reject c2              # keep the other one
```

- The agent whose change you refused is told which one you chose.
- An agent that applied a version and then changes it is not contradicting it.

**Two agents on one file.** Before an edit, a hook checks whether another agent is editing that file in the same checkout, or changed it on another branch that is not merged here. If so, changehop stops the edit once and tells the agent why. The agent can repeat the edit, so this is a warning, not a lock. changehop stores file paths only, never their text.

**`changehop status`** (also at the top of the dashboard's Agents page) shows, per agent, what it is doing now, what is unfinished and what is blocked.

## Notifications and delivery

**Desktop notifications.** Each time an agent publishes a change that waits for you, changehop shows one notification: "changehop: a change is waiting. c3 from Claude Code (breaking): …".
- macOS uses `osascript`. macOS may first ask you to allow notifications, or list them under Script Editor in System Settings > Notifications.
- Linux uses `notify-send`.
- Windows is not supported yet.
- To use another program, set `CHANGEHOP_NOTIFY_COMMAND`. It is run with the title and the text as its two arguments.

While [the Mac app](#the-mac-app) is open and macOS allows it, the app shows them instead, and a click opens the change.

A second kind comes from [the receipt](#the-receipt): an agent says it is done, and a command of yours failed or a file changed that nothing you asked points to.

`changehop notify test` sends one now. `changehop notify off` turns them off. If the last one failed, `changehop pending` says so.

**Delivery at the next task.** Once you approve a change, each other agent gets it from its own hooks at its next session or task, without asking. `changehop init` installs these hooks:

| Agent | Hooks | When the update arrives |
| ----- | ----- | ----------------------- |
| Claude Code | `SessionStart`, `UserPromptSubmit` in `.claude/settings.local.json` | When a session starts, and with your next message |
| Grok Build | `sessionStart`, `postToolUse` in `.cursor/hooks.json`; in `grok`, `PostToolUse` in `.grok/hooks/changehop.json` | When a chat starts, or after the agent's first tool call in a running chat. Its prompt hooks cannot add text, so an update approved mid-chat waits for that first tool call |
| Antigravity | `SessionStart`, `PreInvocation` in `.agents/hooks.json` (as `changehop-deliver`) | When a conversation starts, or before its next model call. Only once you trust the folder |

The rules:
- Only approved changes are delivered, and never an agent's own.
- Each set of updates is delivered once per session. A new session gets them again until the agent acknowledges them with `ack_update`.
- Delivery never acknowledges for the agent. `changehop pending` shows "Its hook delivered it 2 minutes ago; not acknowledged yet" until it does.
- The hook reads the agent's input, which for Claude Code includes your message, but it stores none of it.
- `changehop delivery off` removes the hooks. Agents then get updates only by calling `get_updates`.

## Stop hooks: a reminder to publish

`changehop init` also installs a hook that runs when an agent is about to stop:
- Claude Code: `Stop` in `.claude/settings.local.json`;
- Grok Build: `stop` in `.cursor/hooks.json`, and `Stop` in `.grok/hooks/changehop.json` for `grok`;
- Antigravity: `Stop` in `.agents/hooks.json`.

If the backend code in that worktree changed and no published change says so, the hook asks the agent, once, to publish it with `publish_change` (or to tell you why it needs no publishing). It asks again only if the changes are different. It never asks while the agent is already continuing because of a hook. Hooks already in those files are kept.

Limits:
- Antigravity runs workspace hooks only once you trust the folder.
- Some versions of the desktop app (from when it was Cursor) are reported to ignore the hook's follow-up message. If it does not continue, `changehop pending` and `changehop check` still show the change.
- The hook is a reminder, not a gate. An agent can still stop without publishing.

## Dashboard

```sh
changehop dashboard
```

Run it in your own terminal, not through an agent. It prints a link like `http://127.0.0.1:52817/d/…/?key=…`. Open it in your browser. **The link works once, in one browser**; that browser stays signed in until you stop the dashboard with Ctrl+C. To use another browser, stop it and run `changehop dashboard` again. Do not paste the link into an agent: whoever opens it can approve changes.

- **Home** opens on two things:
  - **What needs you:** changes waiting for your yes, changes that contradict each other, runs that failed, an agent that was cut off, an agent's open questions, approved changes an agent has not applied, backend changes nobody published, and a hook that failed. Each is one sentence with a link.
  - **Since you last looked:** what each agent did, and the approvals, decisions and handoffs. Press **I have seen this** to start fresh. Only that button counts as looking; an open page does not. Before you first press it, you see the last 7 days.
- **Waiting** shows each pending change as a form with numbered boxes: what changed, why, the requirement it is for, the net change for the other agents, what could break, and your decision. Tick **I have read this change**, then **Approve and send** or **Reject** (with an optional note for the agent). The page has no code on it until you open **Show code**.
- **Sessions** has one entry per agent session, always with the same rows: **You asked**, **It says it did**, **Git confirms**, **You did not ask for**, **Unfinished**, and the size of the **brief it got**. File names are behind **Show files**.
  - Requests are recorded only while capture is on (`changehop capture on`). Without them, changehop says it cannot tell what you did not ask for.
  - When two agents worked in one folder at the same time, a file counts as an agent's only if its hook saw the edit. The rest are listed as "cannot tell who".
  - The names of changed files are kept with the session, because git may delete the snapshots they were read from after about two weeks. Older sessions may say that git no longer knows.
  - **Asked** (linked at the top) shows each request on its own, and lets you record one.
- **Timeline** lists every change, decision and handoff by day. Search it by any word, change id, endpoint or file name, or show one kind or one agent.
- **History** (linked from Timeline) lists every change with its decision (Cleared, Refused, merged, replaced or dropped) and its requirement.
- If a waiting change contradicts another one, its form asks **Which one is right?** and the button says which change it refuses. The form also shows why the change waits, who gets it and who does not. Tick **Send it to … too** to send it to everyone.
- **Agents** starts with what each agent is doing, what is unfinished and what is blocked, then shows what each agent did: what it published, which updates it applied, and which it skipped.
- **Requirements** is where you write down what you asked the agents for. On a change, link it to one (or type a new one). Agents never see requirements.

The dashboard refreshes by itself, without JavaScript. Pages with nothing to type in reload every 5 seconds. Pages you read or type in (Home, Sessions, Timeline, Waiting with changes on it, a pending change, Requirements) are never reloaded under you, so nothing you typed is lost. Instead, a small strip at the top checks every 5 seconds and says "New since this page loaded: 1 change waiting. Reload".

**Brief sizes** are counted in characters, which is exact; the tokens are an estimate (3 to 4 characters each). `changehop memory brief` and `changehop handoff` print the size too. changehop does not say briefs save tokens or time, because that has not been measured.

On a large project, Home and Waiting take a moment, because they read the code to find backend changes nobody published. With 6,000 files, Home took about a quarter of a second and Waiting about two thirds.

## Contract check

```sh
changehop check
```

```
2 problems:
  frontend/app.js:33  reads "name" of each item from GET /api/users, but the backend does not send it (c2 removed it and added "fullName"). It sends: id, fullName, email (as of c2).
  frontend/app.js:84  ...
```

`changehop check` reads the frontend's `fetch` and `axios` calls and compares them with:
- the backend's routes, for paths and methods. It reads routes written across several lines, routers mounted with a prefix (`app.use("/api", router)`) and Next.js route files (`app/**/route.ts`, `pages/api/**`).
  FastAPI routes count, too, with `include_router` across files. An OpenAPI or Swagger file stands in for backend code that changehop cannot read.
- the field names the **backend code** sends and reads. For FastAPI these come from `response_model`, the result type and the Pydantic classes. changehop follows each handler through variables, functions and imported files (such as `res.json(store.listUsers())` into `store.js`), until it reaches something it cannot read, such as a database call.
- the shapes in **approved** changehop changes. A field the frontend reads that the backend no longer sends is reported, with the change that removed it.

It lists separately what it could **not** verify, with the reason. For example: a route whose response it cannot read, a URL built at run time, or a router it cannot see mounted. To tell it where the code is: `--frontend web --backend server`. Without those, if `changehop.config.json` has [lanes](#lanes), the check uses them. An agent whose folders hold server code is the backend, and the other agents' folders are the frontend, so a mock server inside the frontend's folder is not mistaken for the backend. The report says which lanes it used.

Exit codes, for scripts:
- **0**: everything was verified and nothing is wrong;
- **1**: problems, or backend changes nobody published (below);
- **2**: no problems found, but something could not be verified.

### Backend changes nobody published

changehop does not wait for an agent to publish. It records the API as the code has it:
- when you run `changehop init`;
- at each publish;
- when you run `changehop accept`.

`changehop pending`, `changehop check`, `changehop log` and the dashboard then compare the code with that record. Each change nobody published is listed, for example:

```
Changed in the backend code but not published (/path/to/repo, branch main):
  ! GET /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.
```

That includes files with no routes, such as a store that a route's handler calls. A renamed route shows as one route gone and one new. Where changehop cannot read a route's response, it says it cannot tell whether the API changed. If a difference needs no publishing (it changes nothing another agent uses), run `changehop accept` in your terminal. It asks you to confirm, and changehop compares with the code as it is from then on.

### Approved but not picked up

`changehop pending`, `changehop log` and the dashboard list each approved change an agent has not picked up yet, with how long ago you approved it and when the agent last connected.

### Pending changes stay with you

In a coding agent's shell, or with no terminal on its input, `changehop pending`, `show`, `log` and `skills agents` hide what pending changes say. They show only how many are waiting. The dashboard refuses to start there.

Limit: Claude Code marks its shell (`CLAUDECODE=1`), and its shell tool gives commands no terminal on their input. Codex (`CODEX_THREAD_ID`) and Grok Build's terminal (`GROK_SESSION_ID`) mark theirs too. Their docs do not promise it, so a new version may stop. Grok Build's desktop app and Antigravity document neither. So if their agent's terminal gives commands a terminal on their input, those agents can still read pending changes through the CLI.

The dashboard has the same report on its **Check** page. On each waiting change it also warns which frontend lines approving the change would break.

## Any language: your own commands

changehop reads JavaScript and TypeScript (routes, shapes and calls) and FastAPI routes in Python. For everything else it relies on git and on your own commands, and it tells you what it could not verify instead of guessing.

**Changed code changehop cannot read.** When a file in another language changes, and it looks like API code (route patterns from common frameworks, or a folder named `api`, `routes`, `controllers`, `handlers`, `models`, `schemas`, `serializers`, `dto` or `migrations`), changehop treats it like an unpublished backend change. The stop hook asks the agent once, and `changehop pending`, `changehop check` and the dashboard show it: "backend/app.go changed (Go). changehop cannot read Go, so it cannot tell whether the API changed." A publish covers it, as does `changehop accept`. Test files are left out.

**FastAPI** routes are compared route by route instead. A project that was set up with version 0.5.0 or older has no record of them yet: run `changehop accept` once, when the code is as you want it. Until then its Python files are compared as whole files.

**Your commands.** Tell changehop how to test, build and type-check your project. It runs only the commands you confirm:

```sh
changehop commands detect                      # suggests commands from package.json, pyproject.toml, go.mod, Cargo.toml, Makefile…; asks y/N for each
changehop commands set test "python3 -m pytest" --in backend --timeout 300
changehop commands                             # list them
changehop commands remove test --in backend
```

They run when you type `changehop verify`, and by themselves after an agent says it is done (see [The receipt](#the-receipt)).

A command runs in its folder (`--in`), or at the top of the repository by default, and covers the files under that folder. Only you can set, detect or remove commands, so an agent's shell is refused. Commands are kept in changehop's database, not in a file an agent could edit, and a command that contains a secret is refused.

**`changehop verify`** runs your commands, one after another, each with its time limit (600 s by default). It shows what passed and what failed, with the last lines of output. Then it lists the files changed on this branch that no command covers: "frontend/app.dart: no command runs in frontend/, so changehop could not verify it." Exit codes:
- **0**: all passed and covered;
- **1**: something failed;
- **2**: nothing failed, but not everything could be verified.

Each run is recorded with secrets removed from its output. On a pending change with code changehop cannot read, `changehop pending` then says "Your commands on this code: test in backend/ passed (2 minutes ago)", or that they have not run on that code yet, or that no command covers it.

## Running the other agent for you

Once you approve a change, changehop can start the agent that has to apply it, through that agent's own command-line tool, on its own branch:

```sh
changehop run claude-code        # the newest approved change it has not applied
changehop run claude-code c3     # a given change; --timeout 900, --budget 1.50
changehop runs                   # every run and how it went
changehop run --clean r2         # remove a run's worktree, and its branch unless you merged it
```

It shows the whole plan before anything starts:
- the branch (`changehop/claude-code-c3`) and the worktree, under `~/.changehop/worktrees/`, outside your repository;
- the exact command and the brief;
- the time limit (1,200 s by default);
- **whose money or plan limits it uses**;
- what the agent may do without asking.

Then it asks. The first run of each agent in a project shows the vendor's terms as checked and needs you to type `yes`.

During and after the run:
1. The branch starts at the code the change was published from.
2. The agent gets changehop's MCP server and rules in that worktree.
3. When the agent finishes, changehop commits what it changed to the branch, leaving its own setup files out.
4. changehop runs [your commands](#any-language-your-own-commands) there and reports.

changehop **never merges or pushes**: you review with `git diff` and merge yourself. It never reads, copies or stores an agent's login. It uses whichever login the agent's own tool already has.

| Agent | Started? | Why |
| ----- | -------- | --- |
| Claude Code | Yes, **only with an API key** | Anthropic's terms do not let third-party tools route work through Pro, Max or Ultra logins. With a subscription login, changehop refuses and says so. Set `ANTHROPIC_API_KEY` in the terminal you run changehop from. Runs are capped with `--max-budget-usd` (2.00 by default). |
| Grok Build | Yes, **only with an xAI API key**, **untested** | `grok -p`, headless, as its docs describe for scripts and CI with `XAI_API_KEY`. Its Acceptable Use Policy forbids unauthorized automated access. A stored `grok` login would win over the key, so each run gets an empty settings folder of its own (`GROK_HOME`): grok cannot see your login, and changehop never touches `~/.grok`. It gets a short list of tools: read, search and edit files, and MCP servers. So it has no shell, no web and no subagents. There is no spending cap flag: a run is limited to 40 turns and the time limit. |
| Antigravity | Yes | Its terms allow headless use from another tool. It needs its command-line tool `agy`, signed in once (`agy login`). It may edit files in its own worktree and run commands only inside Antigravity's sandbox: no network, no writing outside that folder and temporary ones. `git push` is refused, and so is everything else that your own settings in Antigravity do not allow. Your ask and deny rules there hold too. These settings are for one run; changehop writes nothing to yours. It counts against your Google plan's quota. |
| Codex | Yes, **untested** | `codex exec` with the `workspace-write` sandbox: it may edit files in its own worktree, with no network, no commits or pushes, and no web search. What would need your yes is refused. changehop gives it its own MCP server for that run, so you need not trust the new folder. MCP servers in your own Codex settings are there as well, and run outside the sandbox. It uses your ChatGPT plan's allowance, or API pricing with an API key. changehop asks `codex login status` whether you are signed in, and reads from your `~/.codex/config.toml` only which model provider you use. |

### The next step: one agent goes on from another

You build something with one agent, and another one should go on from there:

```sh
changehop next antigravity                            # before or after the first agent's work
changehop next antigravity "Build the orders page"    # in your own words
changehop next                                        # see what is handed over, and start it with one yes
changehop next off
```

1. When another agent says it is done in this folder and files changed, changehop makes [the receipt](#the-receipt) and tells you that the next one can go on. Nothing starts.
2. `changehop next` shows what you asked, what the first agent says, what is proven, what to look at, what the next one will do and whose quota it uses. `b` shows the whole brief.
3. After your yes, the next agent works on a branch of its own (`changehop/antigravity-step1`). It starts from the code as it is in your folder, uncommitted work included. `.env` and key files never go along. It can use the packages installed in your folder.
4. Then changehop runs your commands on the branch. If they fail, [the agent tries again](#check-and-fix). At the end you see what changed, and get a notification.

**It counts as done only when** the agent's tool says it succeeded, git shows changed files, none of your commands failed, and the frontend and the backend on the branch do not contradict each other where they did not before. Otherwise changehop says what is missing, keeps the branch, and `changehop next` can start it again. Exit codes: **0** done, **1** not done, **2** nothing changed, or your commands do not cover everything.

Only you can set or start a next step. There is one per folder. It needs receipts to be on. Ctrl-C and `changehop stop` end the agent. Nothing is merged or pushed.

### Check and fix

When your commands fail, the agent gets the real error and repairs its work. changehop decides from the commands whether it passed, never from what the agent says.

**An agent that `changehop next` started** gets the failure in the same conversation:

```sh
changehop next --tries 2          # at most 2 tries instead of 4 (1 to 10)
changehop next --timeout 600      # seconds for each try, 1200 without it
```

It ends when everything passes, after the last try, or when two tries in a row made no progress (nothing changed, or the same failures). Each try counts against that agent's quota. Calls of the frontend that do not fit the backend go back in the same way.

**An agent in a session you opened yourself** can get its failures back, too. This is off until you turn it on:

```sh
changehop fix on                  # you only
changehop fix                     # is it on?
changehop fix off
```

When Claude Code says it is done and a command fails, changehop sends the failure to its open session and it goes on by itself, at most 3 times for each thing you ask. It uses your own plan, like a message you type. You are told at the end, when it passes or why it stopped, and only then can the next agent go on. If the session is closed or you went on typing, nothing is sent: you get the usual notification, and the next agent finds the failure in its brief. It needs [receipts](#the-receipt) to be on. Of the agents changehop knows, only Claude Code has a documented way to wake an open session.

**Tests may not be weakened to pass.** changehop ends the work and tells you when a test that was there before was removed or skipped, or has fewer assertions. When existing tests, their settings or the scripts in `package.json` changed in another way, it also runs them as they were on the new code; if a command passes only with the changed ones, that is not done. Sometimes a test has to change: look at it and decide. New tests are always fine. changehop knows the usual names of test files and test functions; a check of your own that is neither is not protected.

### A whole job after one yes

You give the task, the steps and who does each, say yes once, and leave:

```sh
changehop job "Customers can see their orders" \
  --step "claude-code: Build the orders API in server.js" \
  --step "antigravity in web: Build the orders page"
changehop job                     # how far it is; at the end one page about everything
changehop job continue            # go on with a paused job, for example after a restart
changehop job stop                # end it now (any shell; `changehop stop` does it, too)
changehop job clean 1             # remove the folders of a job; its branch stays
```

Without `--step` changehop asks for each one. A step is `<agent> [in <folder>,...] [after <step>,...]: <what to do>`. It follows the step before it; `after 0` starts it at once, so steps can run at the same time, each in a folder of its own.

**Before the yes** you see the steps, the limits, whose plan or quota is used and how often at most, and what is off. Your yes covers that what one agent did goes to the next without asking you again.

**Claude Code** does its steps in a session you open yourself. changehop prints the line for it: `cd <the job's folder> && claude "Do your steps of the changehop job."` Leave that window open. changehop wakes it when it is its turn, or when a check of its work fails. It uses your own plan and needs no API key. If the window is closed when its turn comes, you get a notification and the other steps go on. changehop never starts it. **Antigravity** is started by changehop, as with `changehop next`. Agents that only an API key may start work as they do with `changehop run`.

**How a step gets on the job's branch** (`changehop/job1`):
1. The agent works on a branch of its own.
2. changehop commits that, puts it together with what other steps did meanwhile, runs your commands, and checks the calls, the tests and the limits below.
3. If something is wrong, the agent gets it back, as in [Check and fix](#check-and-fix).
4. If all is right, the job's branch moves to exactly the code that was checked.

What failed before the job, and calls that do not fit yet, only have to be right in the last step.

| Limit | Usual | Change it |
|---|---|---|
| Time for the whole job | 120 minutes | `--minutes`, up to 360 |
| Tries for each step, 20 minutes each | 4 | `--tries`, up to 10 |
| Starts in an hour, all agents together | 12 | `--per-hour`, up to 60 |
| Folders of a step | anywhere | `in <folder>` |

**Off unless you allow it for this job** with `--allow`, separated by commas: `packages` (new packages), `database` (its structure), `deleting` (deleting data), `login`, `payments`, `secrets`. changehop tells the agent, and reads its changes afterwards: by file names, dependency lists and words in the code. Work that does it anyway does not get on the job's branch; you find it on the step's own branch, with a question. This can be wrong both ways: it may ask about something harmless, and it may miss something that is written in an unusual way. So look at the branch before you merge it. Files such as `.env` are never committed.

**Taking such work after all:** `changehop job allow <step>`, or the button on [your phone](#yes-from-your-phone). changehop puts that work together with the job's branch as it is now, runs your commands and all other checks on it, and only then moves the branch. The steps that waited for it go on. If a check fails, nothing moves and the page says why.

**A step that is not done** stops only the steps that go on from it. An agent that needs an answer from you writes it down and does the rest; the questions are on the page at the end.

Nothing is merged into your branches or pushed. There is one job at a time in a project.

**Long jobs.** While a job runs, changehop keeps a Mac awake with macOS's own `caffeinate`; the screen may turn off. A closed lid still puts it to sleep, unless it has power and an external screen. So does choosing Sleep, and an empty battery. changehop does not work around that. What happens then:

| | |
|---|---|
| The computer slept | The job goes on after waking. Sleep does not count as time of the job or of a try, and a try the sleep cut off does not count either. |
| It was restarted, or changehop's process was closed | The job is paused. `changehop job continue` goes on where it was; so does opening Claude Code in the job's folder with the same line as before. Nothing starts by itself after a restart. |
| Antigravity reached its usage limit | The step waits until the limit is over, and the other steps go on. changehop asks `agy -p /usage`, which uses no model, when that is. |
| Claude Code reached its usage limit | Claude Code waits in its open window and goes on after the reset. Leave the window open. After a long sleep it may ask you to press Enter. |
| A limit that lasts more than 24 hours | The job pauses once nothing else can be done, and you get a notification. Later: `changehop job continue`. |

While a job only waits for a limit, the Mac stays awake only on mains power.

Tried so far: a real sleep. A restart, a used-up limit and a second computer have been tried only with stand-ins.

**On another computer of yours** that is always on, such as an old laptop, reached with your own `ssh`:

```sh
changehop job --on mini "Customers can see their orders" --step "..."   # mini: a name your ssh knows
changehop job --on mini           # how far it is; stop, continue and clean <n> work, too
changehop job --on mini fetch     # bring the job's branch here, as a branch
```

That computer needs Node 22.13 or newer, git, the same version of changehop, and the agents, signed in by you. changehop looks and says what is missing; it installs nothing there. After your yes it sends the code as it is in your folder now, with its git history, into a folder of its own (`changehop-jobs/<project>`, or `--on mini:<folder>`). Files that git ignores, such as `.env`, are not sent. Then the plan is shown there, in the same terminal, and you say yes to the job. Your own computer can be off after that. Agents with an open session need a terminal there that stays open, for example in `tmux`. Notifications appear on that computer, not on yours.

### Yes from your phone

Your phone gets an alert when something needs you or an agent is finished. There you look at it, and approve, reject, start the next agent, allow a step of a job, let a paused job go on, or stop. Off until you turn it on.

**What you need:** [Tailscale](https://tailscale.com/download) on this computer and on the phone, signed in to the same account. changehop installs nothing and signs in nowhere. Tailscale's free plan is [only for non-commercial use](https://tailscale.com/pricing). An iPhone needs iOS 16.4 or newer.

```sh
changehop phone on       # pair your phone; in a second project: turn it on there, too
changehop phone          # how it is now
changehop phone test     # send a test alert
changehop phone off      # off for this project
changehop phone unpair   # take everything back, in every project
```

1. `changehop phone on` says what will leave this computer and to whom, and asks. Then it shows a QR code. If Tailscale's https is off, it prints the address where you turn it on, once.
2. Scan the code with the phone's camera. The phone makes a key and shows four digits. Say in the terminal whether they are the same.
3. Add the page to the phone's Home Screen, open it from there, unlock it, and press **Turn alerts on**. On an iPhone alerts work only that way.

**Each yes** needs the phone's face or fingerprint check, or its passcode. The phone then signs exactly that action and what you saw. If the change, the code or the step is different by then, changehop does nothing and says so. Stop needs only the unlocked page. The page locks after 15 minutes without use, and shows nothing before you unlock it, not even project names.

**The alerts** say one of a few fixed sentences, and a tap opens the page. You cannot approve in the alert itself. [What leaves your computer](PRIVACY.md#with-your-phone-changehop-phone-on) has the details.

**A sleeping computer cannot be reached.** While something waits for your yes, changehop keeps a Mac from going to sleep by itself, on mains power only and for at most 12 hours. A closed lid still puts it to sleep. After a restart the page is there again once an agent session starts, or after `changehop phone` in a project's folder.

**Another private network** instead of Tailscale: `changehop phone on --address https://<name>[:port] --port <n>`. You see to it that the address leads to `http://127.0.0.1:<n>` on this computer, with a valid certificate and the `Host` header as the phone sent it, and that only your own devices reach it.

**Not there yet:** answering an agent's question in words, a second phone, starting a job, the passphrase's settings. Those stay on the computer.

## Manual and automatic modes

Each project has a mode. **Manual is the default**: nothing reaches another agent, and no agent is started, without your approval.

```sh
changehop mode                   # which mode, the rules, the limits, the latest decisions
changehop mode automatic         # you only; shows everything below and asks you to type yes
changehop mode manual            # back to manual (any shell may do this)
changehop auto                   # every automatic decision, newest first
changehop stop                   # manual now, and stop every automatic run and next step (any shell)
changehop undo c3                # take back a change changehop approved automatically
```

**In automatic mode,** when an agent publishes a change, changehop checks it against fixed rules in code (`src/core/auto.ts`), not a model's judgement. The change still waits for you if it:
- **contradicts another agent's change:** changehop never picks a side;
- **may delete data:** a `DELETE` endpoint, or delete, drop, truncate, wipe, purge, destroy or erase in what it says;
- **changes the database schema:** a schema item, or a migration, `.sql` or `.prisma` file;
- **touches authentication, payments or secrets:** words like auth, login, session, token, password, role, payment, billing, checkout, secret, credential or API key, or any environment variable;
- **changes dependencies:** a dependency item, or a manifest or lockfile;
- **cannot be verified:**
  - a warning from changehop's check against git;
  - code changehop cannot read that none of your commands cover;
  - no `test` command;
  - no git commit;
  - no receiving agent changehop can start;
- **came from a run changehop started.**

It also waits once there have been 6 automatic runs in the past hour, or when an approval passphrase is set. Words are matched whole, after splitting `camelCase` and `snake_case`: `passwordHash` counts as "password", but `authorName` does not count as "auth".

**If no rule matches,** changehop approves the change. Then it starts each agent that receives it and that [it can start](#running-the-other-agent-for-you), one after another, each on its own branch, and runs your commands there:
- Each agent runs at most once per change. A run has up to 1,200 s and a budget of $2.00 where the CLI takes one.
- **The first run whose commands fail, or that does not finish, stops automatic mode:**
  - the project goes back to manual;
  - the branch is kept;
  - changehop tells you.
- **It never merges or pushes.**

Every decision is logged (`changehop auto`) and shown with a desktop notification. Without a notifier (Windows), check `changehop auto`.

`changehop pending` says why automatic mode left a change for you, and the dashboard shows when automatic mode is on.

**Turning it on** needs a `test` command and at least one agent changehop can start. changehop records where that agent's CLI is, so an agent app that starts changehop with a shorter `PATH` still finds it.

The runs start in the background, from the MCP server of the agent that published. They use that process's environment:
- **For Claude Code,** the API key has to be visible there. Put `ANTHROPIC_API_KEY` in the environment you start the publishing agent from, or use Claude Code's own `apiKeyHelper` setting.
- **If the key is not visible,** changehop cannot start Claude Code. The change waits for you, and changehop says why.

**`changehop undo c3`** takes back an automatic approval:
- c3 becomes rejected; agents that have not applied it stop seeing it;
- what c3 replaced comes back;
- its runs are stopped, and their worktrees and unmerged branches are removed;
- changehop names any agent that had already applied c3, so you can ask it to undo the change.

## Lanes

Give each agent its own folders in `changehop.config.json` at the top of the repository:

```json
{
  "lanes": {
    "claude-code": ["backend"],
    "cursor": ["frontend"]
  }
}
```

When a change touches another agent's folder, changehop warns you. In `changehop pending` it appears under **Outside its lane**, and on the dashboard in box 5. It finds this in two ways:
- **The change lists the file.** Then the author is known: the agent that published it.
- **git shows the file edited, but the change does not list it.** Then changehop says it **cannot tell who edited it**: the other agent, you, or the publisher.

`changehop check` also uses the lanes to tell backend code from frontend code (see [Contract check](#contract-check)).

Lanes also decide [which agents a change is sent to](#agents-working-together).

Lanes only warn. Nothing is blocked, and approving is still up to you. The most specific folder wins (`backend/client` can belong to Grok Build inside Claude Code's `backend`), and files in no lane are shared. If the file has a mistake, lanes are turned off and `changehop pending` says what to fix. `changehop lanes` shows the lanes and each worktree's uncommitted edits, grouped by lane.

## Skills

changehop can suggest [Agent Skills](https://agentskills.io) (folders with a `SKILL.md`) that fit your project. It only uses sources you approve:

```sh
changehop skills sources add https://github.com/<owner>/<repo>   # or a folder; asks you to confirm
changehop skills fetch                                            # downloads git sources (git only, nothing run)
changehop skills                                                  # what fits, and why
changehop skills install api-design                               # shows the files, asks [y/N]
changehop skills agents                                           # which agent has which skill
```

For each suggestion, `changehop skills` shows:
- what the skill does;
- where it comes from (source and commit);
- why it fits (for example "express (package.json)"). Skills about a stack or product your project does not use, such as a FastAPI skill in an Express app or a skill for a database service you don't use, are left out, and `changehop skills --all` says why;
- which files it would add, in which folders, for which agents.

It also points out scripts, commands that run when an agent loads the skill, and pre-approved tools.

**Installing only copies files.** changehop never runs anything from a skill, never overwrites a file, and installs nothing unless you answer `y` in your own terminal. Agents cannot approve sources or install skills.

Each agent reads skills from its own folders: Claude Code `.claude/skills/`, Grok Build `.cursor/skills/` (and also `.agents/skills/` and `.claude/skills/`), Antigravity `.agents/skills/`. changehop picks the fewest folders that reach the agents you chose and tells you who else will see the skill. Skills are files in your checkout, so commit them to share them across worktrees.

Agents can list the skills they used in `publish_change` (`skills_used`). They show in `changehop pending`, the dashboard and `changehop skills agents`.

## When something is wrong

Run **`changehop doctor`** in the project. It changes nothing, and checks:
- the install: Node, and the command the agents start;
- the database and `.gitignore`;
- each agent's config, against what `changehop init` would write;
- when each agent last called changehop's MCP server;
- when each hook last ran, whether it failed, and how long it took (last time, and the slowest);
- whether `changehop run` can start each agent.

Every problem has a **Fix:** line under it. It exits with 0 when all is fine, 1 when something is broken, and 2 when something has not run yet, such as a hook in an agent you have not opened since `changehop init`.

Every changehop error ends with **What to do next**. If an agent's MCP config is wrong (for example a mistyped `CHANGEHOP_AGENT`), the server still starts and every tool replies with the problem and the fix, so the agent can tell you. The same message is written to the MCP server log.

## Known limits

**Agents changehop can start by itself** (`changehop run`, and automatic mode):
- **Claude Code:** yes, with an API key only.
- **Grok Build:** yes, with an xAI API key only. **Untested** with an account.
- **Antigravity:** yes, through `agy`. First tried for real on 2026-12-25 (`agy` 1.6.4, macOS).
- **Codex:** yes. **Untested** with an account.

Any other agent gets its updates at its next session or prompt, through its hooks or `get_updates`.

**Your phone:** tried only with a stand-in for Tailscale and Chrome's stand-in for a phone's passkey. A real phone, a real alert and a real Tailscale network are not tried yet.

**Not tried with an account:**
- **Codex** and **Grok Build's terminal.** The real programs were run with a stand-in for the model, on macOS (`eval/agents/`): settings, tools, hooks, and changehop starting them. Not known: whether the real models follow changehop's rules and notes, and how the programs behave with your own settings.
- **Grok Build's desktop app** as a whole. Its files follow its docs. Its docs do not say whether it names itself when it runs Claude Code's hooks (changehop then does nothing there).
- **WSL.**

**Two agents, one file:**
- changehop does not see files changed by shell commands (`sed`, a formatter), or edits by agents set up with `changehop connect`.
- Codex and `grok` stop such an edit (seen in the real programs with a stand-in for the model). The docs of Grok Build's desktop app do not name the field that holds the file. If changehop cannot read it, the edit goes ahead, and `changehop doctor` says so.

**Contradictions:**
- changehop compares field names and types, not meaning. Two changes with the same shape and different behaviour are not noticed.
- It cannot compare descriptions of a database table, so two agents changing the same table is always a question.
- It does not detect shared types that nobody published; the agents' rules ask for them.

**Mid-chat delivery:**
- Claude Code gets an update approved mid-chat with your next prompt.
- Grok Build (both programs) gets it only after its next tool call, because its prompt hooks cannot add text.
- Antigravity gets it before its next model call, once you trust the folder.

**Agent shells:** Claude Code, Codex and Grok Build's terminal mark their shells, so there `changehop approve` recognises an agent by its environment. For the others, changehop relies on the shell having no terminal attached.

**Languages:**
- **changehop reads JavaScript and TypeScript itself:**
  - Express-style routes, including routers mounted with a prefix and routes over several lines;
  - Next.js file routes;
  - response and request shapes;
  - field names in frontend calls.
- **FastAPI:** routes, `response_model`, result types and Pydantic classes. An answer without a type is read only where the function writes it out (`return {"id": …}`). A prefix from a settings class counts with its default. Flask, Django's routes and other frameworks are not read.
- **Types, OpenAPI files and migrations** are read by `changehop fit` as text. TypeScript itself is not started, so a type that TypeScript would work out by itself is not known. Your type check on the merged code finds more.
- **Every other language:** changehop finds changed files with git and relies on [your own commands](#any-language-your-own-commands) to check them. Where they do not cover a change, it says "could not verify" instead of "fine".

**Memory:**
- **`grok`** gets its brief after its first tool call, not at session start.
- **With delivery off** (`changehop delivery off`), no session gets a brief by itself. Agents can still call `get_context`.
- **The benchmark** (`eval/continue/`) has only been run with a stand-in agent, not with the real Claude Code.

**Speed:** every hook makes its agent wait. The aim is under 500 ms. With 6,000 files, on the Mac changehop was built on, the slowest one (at the end of a turn) took 445 to 490 ms, and the others under 200 ms. A slower computer or a larger project can go over it. `changehop doctor` shows your own times, and `node scripts/measure-hooks.mjs` measures them in a throwaway project.

**Moving notes:** `changehop memory export` does not include changes, approvals or requirements. There is no way to merge two databases.

**Windows:** not supported (see [Requirements](#requirements)).

## Security note: approval is not a security boundary

[SECURITY.md](../SECURITY.md) has the short list of what is protected and what is not. This section has the details of approval.

Nothing reaches another agent until you approve it. changehop enforces this in three ways:

- No MCP tool can approve or reject. `publish_change` refuses unknown fields, so an agent cannot set a status either.
- `changehop approve` and `changehop reject` refuse to run without an interactive terminal (piped input, as an agent's shell tool uses, is refused). They also refuse inside Claude Code's shell (`CLAUDECODE=1`) or any shell with `CHANGEHOP_AGENT` set. `approve` also asks you to confirm.
- The rules changehop installs tell agents never to run these commands.
- `changehop dashboard` has the same terminal checks. It listens on 127.0.0.1 only and needs the one-time link it prints. Its forms work only from its own page (same origin, a per-session form token and the "I have read this change" box), so another website cannot approve for you. Its pages live under a secret address and its cookie is limited to it, so another local server you open in the same browser cannot either.

**However, the agents have shell access to the same machine, so this is not a security boundary.** An agent that is trying to get around it could, for example, fake a terminal (`script`, `expect`), unset those variables, read the dashboard link from your terminal's scrollback or process memory, or edit `.changehop/changehop.db` directly (the optional approval passphrase, below, stops the last one from counting as approval). Treat approval as protection against mistakes and over-eager agents, not against a hostile one.

### Approval passphrase (optional)

Without a passphrase, anything that can write to `.changehop/changehop.db` can mark a change approved, and changehop would deliver it. With one, an edit like that no longer counts:

```sh
changehop passphrase set   # choose it (12 characters or more); asks twice, shows nothing
changehop passphrase       # is one set, and does any approval not hold?
changehop passphrase off   # needs the current passphrase
```

From then on `changehop approve` and the dashboard ask for it. changehop turns it into an Ed25519 key (with scrypt) and signs the change's content and approval time with it. Only the public key and the salt are stored: in the database, and again in `~/.config/changehop/approval-keys.json`, outside the project. Agents get a change, and `changehop check` uses its shapes, only if the signature holds. A change marked approved without a valid signature, or edited after it was approved, reaches no agent. `changehop pending`, `changehop show`, `changehop log` and the dashboard list it under **Approvals that do not hold**. To send it anyway, review it and run `changehop approve <id>` with the passphrase. Changes already approved when you first set it are signed then, after you confirm.

What it still does **not** protect against:

- **A program that runs as you and can write outside the project.** It can replace the public key in both places with one it made, then sign anything. The copy in `~/.config` helps only when the agent's sandbox lets it write inside the project and nowhere else.
- **A program that changes changehop's own code** (or Node, or `node_modules`) so that it skips the check.
- **Someone or something that learns the passphrase:** a keylogger, your terminal's scrollback if you typed it in the wrong place, a browser extension that reads the dashboard form, or a guess if it is short. The slow scrypt step makes guessing expensive, not impossible.
- **An agent fooling you into approving.** The passphrase proves that you approved. It does not prove that the change is good.
- **A forgotten passphrase.** It cannot be recovered. To start again, delete this database's entry in `~/.config/changehop/approval-keys.json` and the row in its `approval_key` table. Every approval then counts without a signature again, so check `changehop log` before you set a new one.

changehop never stores secrets on purpose: published changes are checked for keys, tokens and `.env` values, and refused if any are found. The check is pattern-based, so it is a safety net and not a guarantee.

### The Mac app

changehop as an app, with a window and a place in your menu bar. For macOS 14 or later; tested on macOS 27 with Apple silicon only.

**Install it:**

1. Download `changehop-<version>.dmg` from the [releases page](https://github.com/ashishnanda19/changehop/releases), open it, and drag changehop to Applications.
2. Open changehop. **macOS says that it cannot check the app, and does not open it.** That is expected: Apple checks only apps from a paid developer account, and changehop has none. Close that message.
3. Within an hour, open **System Settings > Privacy & Security**, scroll down to **Security**, press **Open Anyway**, and confirm with your password. You do this once for each version you install by hand. [Apple's page about it](https://support.apple.com/en-us/102445) also says what the risk is: do it only for a file you got from the releases page above.
4. The app shows five steps: Node, git, changehop, your first project, and Touch ID. It ticks what your Mac has already and helps with the rest. It downloads nothing before you press the button.

Your agents must be installed and signed in already.

**Home** shows your job, what needs you, and what each agent is doing. In the app you can:

- **Start a job.** Press **New job**, write the task, and choose who does which step. You see the plan with what each agent uses and the limits, then one Touch ID starts the whole job. It is the same job as with `changehop job`.
- **Follow it.** Each step shows its agent and how far it is. When a step waits for your permission, copy the command that shows its work, then press **Allow**. **Continue** lets a paused job go on. If Claude Code takes part, copy the line that opens it, paste it into a terminal and leave it open.
- **Approve or reject** a change. You see which fields it adds and removes, and what could break. You can add a note for the agent and choose which agents get it. Nothing is sent before you confirm with your fingerprint or Mac password.
- **Hand off** to another agent. You see the brief exactly as it is sent.
- **Change the mode,** see what changehop did by itself, and undo an automatic approval.
- **Stop all** automatic runs in every project and go back to manual. This works while the app is locked. A run you started in a terminal is stopped there.
- **Compare what you asked with what was done.** Each request shows what the agent says it did, what git shows, and work you did not ask for, with a message to undo it that you can copy.
- **Search, add, correct and delete** decisions and the agents' notes.
- **Add a project** after seeing every file changehop will add or edit, add an agent to it, find a project you moved, or remove one.
- **Check and repair the setup,** and choose the commands changehop may run.

**Notifications.** The app shows them once you allow it in macOS, and a click opens the change or the run. They cannot approve or reject. In Settings you choose for each project: a change is waiting, a run finished, and an update nobody picked up after an hour (off at first; only while the app is open). When a run fails or automatic mode stops, you are always told. If macOS does not let the app show them, changehop shows them itself, as without the app.

| Keys | What they do |
| ---- | ------------ |
| ⌘1 to ⌘5 | Home, Changes, Requests, Memory, Hand off |
| ⌘[, ⌘] | Previous and next change, request or note |
| ⌘N, ⌘F, ⌘O, ⌘, | New job, search memory, add a project, Settings |
| ⌘↩, ⌘⌫ | Approve or reject the change on screen (you still confirm) |
| ⌘. | Stop all |

The app takes the PATH of your terminal, so that it finds your agents, and nothing else from it. If automatic mode needs an API key from your terminal, turn it on there with `changehop mode automatic`.

**Which changehop it uses.** Yours, if you installed 0.3.0 or later with npm. Otherwise it downloads its own copy into `~/Library/Application Support/changehop/core`, and your agents use that one too in the projects you add. changehop 0.3.0 upgrades the database of each project it opens, and an older changehop can no longer open that project. So if you have an older one, update it with `npm install -g changehop@latest`, press **Repair** in Settings > Setup for each project, and restart your agents.

**Update it.** When there is a new version, **Update to …** appears at the bottom left. Press it: the app downloads the new version, compares it with the checksum published on npm, takes the old one's place and opens again. Its own copy of changehop is updated too; a changehop you installed with npm stays as it is. If anything is wrong, the old app stays. It does not update while your agents work. In Settings > General you can check by hand or turn looking for new versions off. If macOS does not let the app replace itself, it opens the new version's disk image, and you drag it to Applications. Versions up to 0.7.1 have no such button: install the next one by hand once.

**Remove it.** In Settings > Projects, remove each project. Turn off **Open at login** in Settings > General and quit the app. Then delete changehop from Applications, and the folder `~/Library/Application Support/changehop`.

The app talks to changehop through `changehop app serve`, which it starts itself. It opens no network port.

**How approving works.** The app makes a key in your Mac's Secure Enclave. The key cannot be copied, and each use needs your fingerprint or your Mac password. You pair the app with a project once; changehop keeps only the public key, in the project's database and in `~/.config/changehop/app-key.json`. To start a job, approve, reject, hand off, turn on automatic mode, correct or delete memory, or remove a project, changehop sends the app a one-time challenge about exactly that action, and does nothing without the right signature. If the change is different from what you looked at, it refuses.

**What is shown.** Until you unlock the app, it gets only counts, such as how many changes wait. That also holds for any other program that starts `changehop app serve`. Stop and switching to manual never need a signature.

`changehop app` says whether an app is paired, and `changehop doctor` lists it. `changehop app unpair` takes it back, in your terminal only.

What it does **not** protect against:

- **A hostile program that runs as you.** It can edit the database, replace the paired key or change changehop's files. A passphrase still keeps a forged approval from reaching agents; pairing alone does not.
- **A program that pairs before you do.** changehop cannot tell a key in the Secure Enclave from one a program made, so the first pairing is trusted. You get a notification when a key is paired. A passphrase stops such a key from approving anything.
- **A prompt you did not ask for.** Another program can make macOS ask for your fingerprint for this key. Cancel any prompt that does not follow something you just did in the app.
- **You, approving without reading.** Also, anyone who knows your Mac password can use it in place of your fingerprint.
- **What your agents may do by themselves.** Their own accounts and permissions are outside changehop.

### The phone

`changehop phone on` starts one process of changehop's own, for all your projects. It listens on 127.0.0.1 only, and `tailscale serve` passes it on to your own network on port 7443. Tailscale's public Funnel cannot use that port, and changehop refuses to go on when Tailscale says it is public.

**How approving works.** The phone keeps a passkey for the page. changehop has only the public key, in the project's database and in `~/.config/changehop/phone.json`, and it counts only while the two agree. For each yes changehop asks the phone to sign a one-time text that names the action, its details and a hash of what you saw. The signature must say that the phone checked your face, your finger or its passcode. So other devices on your network, and programs on your computer, reach only a locked page.

What it does **not** protect against:

- **A hostile program that runs as you on the computer.** It cannot make the phone's signature, but it can edit the database, put its own key in both places, or change changehop's files. A [passphrase](#approval-passphrase-optional) keeps such an approval from reaching agents. If your phone suddenly cannot unlock the page any more, run `changehop doctor`.
- **Somebody who has your phone and its passcode,** or your Apple or Google account with its synced passkeys, and is on your Tailscale network.
- **You, approving without reading.**

## Development

```sh
npm test          # builds, then runs all tests (including end-to-end over stdio)
npm run typecheck # type-checks src and tests
node scripts/measure-hooks.mjs   # after a build: how long each hook takes, with 6,000 files
```

### Build the Mac app

With Xcode (checked with Xcode 27 on macOS 27 and Apple silicon):

```sh
npm install && npm run build
app/macos/build.sh        # app/macos/build/changehop.app, which uses this repository's changehop
app/macos/demo.sh         # opens it on a made-up project in ~/changehop-mac-demo
app/macos/demo.sh pending # any changehop command, in that project
app/macos/test.sh         # the app's tests, against the real core
app/macos/build.sh package # the disk image for others: Apple silicon and Intel. Before npm pack: it writes its checksum into package.json
npm pack && CHANGEHOP_TEST_PACKAGE="$PWD/changehop-0.8.0.tgz" app/macos/test.sh --filter CleanMacTests # from an empty home folder to a handoff
```

### The clean-machine check

This script packs changehop and installs it with one command, into an empty HOME and npm prefix. It sets up a repository, pings through the server entry in each agent's config, runs `changehop uninstall`, and lists anything left over:

```sh
npm pack
scripts/clean-machine.sh "$PWD/changehop-0.8.0.tgz" "$PWD/scripts/ping-configs.mjs" "$(mktemp -d)/w"
# Linux, in Docker:
docker run --rm -v "$PWD":/src:ro node:22 /src/scripts/clean-machine.sh /src/changehop-0.8.0.tgz /src/scripts/ping-configs.mjs /tmp/w
```

### Layout

- `src/core/`: database (schema in `db.ts`), location, agents, init. No MCP or CLI code here, and no agent names: a test checks that nothing outside `src/adapters/` names one.
- `src/adapters/`: one file per agent (Claude Code, Grok Build, Antigravity, Codex). Each has its config files, its rule format, its next steps and any environment variables it sets. Adding an agent means adding one adapter file; see [ADAPTERS.md](../ADAPTERS.md).
- `src/mcp/`: the MCP server and its tools.
- `src/cli/`: the `changehop` command.
- `src/phone/`: the phone's alerts, its key, pairing, and the process that serves its page.
- `app/web/`: the phone's page. `npm run build:web` puts it in `assets/web`.
- `bin/changehop.js`: entry point. It checks the Node version first.
- `demo/`: the demo app template (Express API in `backend/`, plain frontend in `frontend/`). `scripts/create-demo.js` copies it.

Project docs: [SPEC.md](../SPEC.md) (what to build), [VISION.md](../VISION.md) (where it is going), [PROGRESS.md](../PROGRESS.md) (where it is), [DECISIONS.md](../DECISIONS.md) (why).
