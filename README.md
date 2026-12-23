# bridge

bridge lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history.

It supports **Claude Code**, **Cursor** and **Antigravity**, plus **Codex** (untested; see [Codex](#codex-untested)) and any other MCP agent through [`bridge connect`](#any-other-mcp-agent). Any of them can publish an API change, and every other one receives it once you approve it. bridge tracks each agent separately. Everything runs locally: no accounts, no telemetry.

> **Status:** version 1 plus Features 1–6: dashboard, contract check, lanes, Antigravity and skill suggestions. Feature 6, a vector store, was measured and is not needed. Agents publish API changes, and you review them with `bridge pending` or `bridge dashboard`. Only the ones you approve reach the other agents, merged so that only the final shape arrives. See [PROGRESS.md](PROGRESS.md).
>
> **Trying bridge for a week?** Start with [TRYING.md](TRYING.md).

## Requirements

- macOS or Linux, with git
- Node **22.13 or later** (check with `node --version`; bridge uses the built-in `node:sqlite`)
- At least two of: Claude Code (`claude --version`), Cursor, Antigravity

## Setup (exact steps)

```sh
cd path/to/bridge    # the folder you cloned or copied bridge into
npm install          # installs the MCP SDK, zod, TypeScript, Vitest, Express (for the demo tests)
npm run build        # compiles src/ to dist/
npm link             # optional: puts `bridge` on your PATH
```

Without `npm link`, run `node path/to/bridge/bin/bridge.js` wherever this README says `bridge`.

## Test (exact steps)

### 1. Automated tests

```sh
npm test             # builds, then runs every test, including end-to-end over stdio
npm run typecheck    # type-checks src/ and test/
```

The tests create temporary git repos and databases, and delete them afterwards. They do not use the network.

### 2. Create the demo app

```sh
npm run demo -- ~/bridge-demo
```

This copies `demo/` (an Express API with users and orders, plus a plain frontend) into `~/bridge-demo`, makes it a git repo, runs `npm install` there, and runs `bridge init`. The folder must be new or empty. Optionally, run `cd ~/bridge-demo && npm start` and open http://localhost:3000.

### 3. Ping from Claude Code

```sh
cd ~/bridge-demo
claude mcp list      # shows "bridge: ... Pending approval" until you approve it
claude               # approve the "bridge" server when asked
```

In the session, say: **call the bridge ping tool**. Expected reply:

```
pong: bridge 0.1.0 is connected.
You are: claude-code (Claude Code)
Repo root: /Users/you/bridge-demo
...
```

### 4. Ping from Cursor

1. Open `~/bridge-demo` in Cursor (File > Open Folder).
2. Open **Customize** in the sidebar (older versions: **Cursor Settings > MCP**) and turn **bridge** on.
3. In Agent chat, say: **call the bridge ping tool**, then click **Run tool**.

The reply should say `You are: cursor (Cursor)`, show the same repo root, and list `claude-code` as last seen.

### 5. Ping from Antigravity

1. Open `~/bridge-demo` in Antigravity and **trust the workspace** when it asks. Until you do, it does not start the servers in the folder's `.agents/mcp_config.json`.
2. Check that **bridge** is listed: in the IDE, the **…** menu at the top of the agent panel > **MCP Servers** > **Manage MCP Servers**. In the Antigravity CLI, type `/mcp`.
3. Ask the agent: **call the bridge ping tool**, and allow the tool call.

The reply should say `You are: antigravity (Antigravity)`.

### If ping fails

- **Claude Code:** `claude mcp get bridge` shows the problem. If you rejected the server by mistake, run `claude mcp reset-project-choices` and start `claude` again.
- **Cursor:** open the Output panel (`Cmd+Shift+U`) and pick **MCP Logs**.
- **Antigravity:** open **Manage MCP Servers** (CLI: `/mcp`). Restart **bridge** there after running `bridge init` again. If it is not listed, check that the workspace is trusted.
- If the tool runs but returns an error, the error says what to do next. Most fixes are "run `bridge init` again in the project".

> Config formats were checked against the official docs on 2026-12-22: [Claude Code MCP](https://code.claude.com/docs/en/mcp) and Cursor's MCP page. `cursor.com/docs/mcp` now redirects to `docs.grok.com/build/agents-window/mcp`, which documents the same `.cursor/mcp.json` format. Antigravity: [MCP](https://antigravity.google/docs/mcp) and [Rules](https://antigravity.google/docs/rules).

## Use it in your own project

```sh
cd your-project
bridge init
```

`bridge init` is safe to run again. It:

- creates `.bridge/bridge.db` in the repo's main checkout and adds `.bridge/` to `.gitignore`
- registers the agents: `claude-code`, `cursor` and `antigravity`. To set up only some of them, run `bridge init --agents claude-code,cursor`.
- adds a `bridge` server to each agent's MCP config: `.mcp.json` (Claude Code), `.cursor/mcp.json` (Cursor) and `.agents/mcp_config.json` (Antigravity). It leaves every other server alone, and it refuses to replace a `bridge` entry that some other tool wrote.
- adds the agent rules: a marked section in `CLAUDE.md` (your own text in that file is kept), `.cursor/rules/bridge.mdc` and `.agents/rules/bridge.md` (both always applied). They all say: call `get_updates` before a task and always before frontend work, then apply and `ack_update` each update. After changing an API, call `publish_change`. Never approve changes.

The configs contain absolute paths to this copy of bridge and to the Node that ran `init`. If you move either one, run `bridge init` again.

**Already set up for two agents?** Nothing changes until you run `bridge init` again. When you do, it adds Antigravity's two files and registers it, and it refreshes bridge's own section of the rules. Your MCP configs, your own text and all data stay as they are. Antigravity then gets one update per endpoint with the approved API so far, and it tracks its own acknowledgements.

### Codex (untested)

Nobody has run bridge with a real Codex yet. Its adapter was written from Codex's docs (checked 2026-12-23), so tell me what fails. It is not set up by a plain `bridge init`. To add it:

```sh
bridge init --agents codex
```

After that, a plain `bridge init` refreshes it too. It writes:
- `[mcp_servers.bridge]` in `.codex/config.toml`, between `# bridge:start` and `# bridge:end`. The rest of the file is kept.
- bridge's rules in a marked section of `AGENTS.md`. Cursor and Antigravity may read `AGENTS.md` as well, so they can see the same rules twice. That is harmless.
- hooks in `.codex/hooks.json`: a reminder to publish (`Stop`), and delivery of approved updates (`SessionStart`, `UserPromptSubmit`). With `bridge capture on`, it also records your prompts and the files in each `apply_patch`.

Then:
1. Run `codex` in the folder and trust the project. Codex reads a project's `.codex/` files only in trusted projects.
2. Type `/hooks` and trust bridge's hooks. Codex skips new hooks until you review them.
3. Type `/mcp`. Codex's docs do not say outright that a project's `config.toml` may add MCP servers. If `bridge` is not listed, add it for your user instead:

   ```sh
   codex mcp add bridge --env BRIDGE_AGENT=codex --env BRIDGE_WORKTREE="$PWD" -- node /path/to/bridge/bin/bridge.js mcp
   ```

   That entry goes in your user config, `~/.codex/config.toml`, and points at this one folder for every project. Delete its `[mcp_servers.bridge]` table there when you work elsewhere.

What it cannot do: bridge cannot tell Codex's shell from yours, because Codex's docs name no variable for it. So `bridge approve` cannot refuse Codex. Use an [approval passphrase](#approval-passphrase-optional) if that matters to you.

### Any other MCP agent

```sh
bridge connect my-agent --name "My Agent"
```

This registers the agent and writes bridge's rules to `AGENTS.md` (`--no-rules` skips that). It then prints the MCP server entry to paste into the agent's settings, as `mcpServers` JSON, as TOML, and as a bare command with its environment. After that, ask the agent to "call the bridge ping tool".

Such an agent gets updates only when it calls `get_updates`, as the rules tell it to. bridge knows none of its hooks, so it gets no reminder to publish and no delivery at task start. To give it those, write an adapter: one file, described in [ADAPTERS.md](ADAPTERS.md).

### Worktrees

If your agents work in separate git worktrees, run `bridge init` once in each worktree. Each agent's config records its own worktree, so updates can name the right branch. All worktrees share one database, which lives in the main checkout.

## MCP tools

| Tool             | What it does                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `ping`           | Shows which agent you are, the repo root, your branch and the other agents                                     |
| `publish_change` | Stores an API change: `summary`, `reason`, `endpoints` (`method`, `path`, `request_shape`, `response_shape`, `breaking`), `files`, and optionally `reverts` (ids of the agent's own earlier changes that this one undoes), `schema`, `types`, `dependencies`, `env` (variable names only) and `decisions`. `endpoints` may be left out when one of `schema`, `types`, `dependencies` or `env` is given. Branch and commit are recorded automatically, and the change is checked against git |
| `get_updates`    | Lists approved changes from other agents that you have not acknowledged, breaking first, with the noise taken out (see below). Never shows your own changes, except your rejected ones |
| `get_details`    | Shows one update in full, with the complete final shapes. Accepts `c3` or a merged id such as `c1+c3`           |
| `ack_update`     | Marks an update as handled, so it leaves `get_updates`. Accepts `c3` or `c1+c3`                                  |
| `report_work`    | Says what the agent did, the files, and which of your requests each change serves. See [What you asked](#what-you-asked-and-what-the-agent-did) |
| `get_context`    | A short brief of the project for a fresh chat, or one endpoint, one file or one section in full. See [Handoff and project map](#handoff-and-project-map) |

Incomplete input is refused with a message that names each missing field, for example `Missing field: endpoints[0].response_shape`. A change that contains a secret (an API key, a token, a password, or a value from your `.env`) is refused and nothing is stored.

## Less noise

What you review and what an agent receives are cut down to what is still needed:

- **One pending change per endpoint:** if an agent publishes again for the same endpoints before you approved the earlier version, the earlier one is merged into the new one as a draft. `bridge pending` shows one change, lists its drafts, and shows the **net change from what the other agents last received** (for example "response removes name; adds displayName, compared with c1"). Approving it sends the drafts along with it.
- **No net change, nothing to review:** if the new version, with its drafts, leaves the API exactly as the other agents already have it (a rename and its undo, for example), bridge drops it. Nothing waits for approval and nothing is sent. `bridge log` shows it as `dropped`.
- **Short updates:** each `get_updates` item has the endpoint, what changed since the version that agent had (field by field when bridge can read the shapes, otherwise the publisher's summaries), the complete new shape, and the files to read. Reasons and the change-by-change history stay in `get_details`.
- **Merged:** several approved changes from one agent to the same endpoints arrive as one update, for example `c1+c2+c3`, showing **only the final shapes**.
- **Never cut a breaking change:** an endpoint counts as breaking if *any* change merged into it was breaking, both in `bridge pending` and in what the agent receives. When a long history is shortened, every breaking change stays listed.
- **Reverted:** a change and the change that undoes it cancel out for an agent that never applied the first one. The publisher can say so (`reverts: ["c4"]`), and bridge also notices on its own when an endpoint ends up exactly where it was before.
- **Replaced:** if an agent handled a newer change to the same endpoints, older ones it never got are settled automatically.
- **One endpoint, any spelling:** `/api/users/:id`, `/api/users/{id}` and `/api/users/:userId/` count as the same endpoint everywhere above. Updates show the spelling from the newest change.
- **Checked against git:** when an agent publishes, bridge compares the change with the git diff since that agent's previous publish. It warns about **routes that changed but were not published**, and about listed files that did not change. The warnings go to the agent straight away and to you in `bridge pending`. They are advice only; nothing is blocked.

Anything bridge skips is listed under "Skipped, nothing for you to do", and `bridge show` records it (for example "Cursor (skipped: undone before they applied it)").

Route detection understands one-line `app.get("/path", ...)`-style routes (Express, Fastify shorthand, Hono, Koa router) in server files. It does not yet understand file-based routing such as Next.js, or routes defined across several lines.

## Commands

Reviewing changes (for you, not your agents):

| Command                         | What it does                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bridge pending`                | What is waiting for approval, in plain English: what changed, why, and what could break. Breaking changes are marked. No code |
| `bridge show <id>`              | One change in full, including the request and response shapes, and which agents have handled it     |
| `bridge approve <id>`           | Shows the change and asks `[y/N]`. Only then do other agents see it                                   |
| `bridge reject <id> [note...]`  | Rejects it. Other agents never see it; the publishing agent sees the rejection and your note          |
| `bridge log`                    | Every change, newest first (`merged` = a draft of a newer change, `dropped` = no net change). Filters: `--status pending\|approved\|rejected\|superseded`, `--agent cursor`, `--limit 20` |
| `bridge check`                  | Do the frontend's API calls match the backend? Wrong paths, methods and field names, with file and line. See [Contract check](#contract-check) |
| `bridge skills`                 | Agent Skills from sources you approved that fit this project: what each does, where it comes from, which files it would add. See [Skills](#skills) |
| `bridge skills install <name>`  | Copies one skill into the agents' skill folders after you answer yes. Nothing in it is run |
| `bridge accept`                 | Says the backend code as it is now needs no publishing, so bridge stops listing those differences as unpublished. Asks `[y/N]` |
| `bridge passphrase [set\|off]`  | An optional approval passphrase. With it, editing the database does not count as approval. See [Approval passphrase](#approval-passphrase-optional) |
| `bridge requests [--agent A]`   | What you asked each agent, what it says it did, what git confirms, and work that matches no request. See [What you asked](#what-you-asked-and-what-the-agent-did) |
| `bridge request add --agent A "text"` | Record something you asked an agent, when no hook captured it |
| `bridge capture [on\|off]`      | Capture what you ask each agent through its hooks. Asks `[y/N]` first |
| `bridge handoff <agent> [--from A] [--task "..."]` | Shows a short brief for the next agent and asks `[y/N]`; on yes the agent gets it from `get_context`. See [Handoff and project map](#handoff-and-project-map) |
| `bridge decision add "text" [--why "..."] [--files a,b]` | Record a decision the agents should keep, with its reason |
| `bridge decisions`              | The decision log: yours, and those in approved changes |
| `bridge lanes`                  | Which folders belong to which agent, and the uncommitted edits in each agent's folders. See [Lanes](#lanes) |
| `bridge notify [on\|off\|test]` | Desktop notifications when a change is waiting: whether they are on, the last result, or send a test. See [Notifications and delivery](#notifications-and-delivery) |
| `bridge delivery [on\|off]`     | Whether approved updates are handed to each agent by its hooks when a session or task starts. Asks `[y/N]` to change it |
| `bridge dashboard [--port N]`   | The same review in your browser, on this computer only, with history, what each agent did and your requirements. See [Dashboard](#dashboard) |

Setup:

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `bridge init [--agents a,b]` | Set bridge up in the current git repository, for every agent or only those listed. Codex only when listed |
| `bridge connect <id> [--name "Name"] [--no-rules]` | Set up any other MCP agent: registers it, writes the rules to `AGENTS.md`, and prints the server entry to paste into it |
| `bridge mcp`  | Run the MCP server over stdio. Your agents start this, not you. |
| `bridge hook stop --agent A --worktree DIR` | Run by an agent's stop hook. Your agents run this, not you. See [Stop hooks](#stop-hooks-a-reminder-to-publish) |
| `bridge hook deliver --agent A --worktree DIR` | Run by an agent's session and task hooks to hand it approved updates. Your agents run this, not you |
| `bridge help` | Show help                                                       |

Ids look like `c3`; `3` works too.

## What you asked, and what the agent did

bridge can compare what you asked each agent with what it did, so extra work shows up without reading code.

```sh
bridge capture on      # asks you first; installs prompt and edit hooks for each agent
bridge requests        # each request, what the agent says it did, what git confirms, and flags
bridge request add --agent cursor "Show the nickname on the profile"   # if no hook captured it
```

- **Requests:** with capture on, each prompt you give an agent is stored as a request (`q1`, `q2`, …), in `.bridge/bridge.db` on this computer. Anything that looks like a secret or a `.env` value is removed first, and the request is marked. Capture is off until you turn it on, and `bridge capture off` removes the hooks. Hooks:
  - Claude Code: `UserPromptSubmit` and `PostToolUse` in `.claude/settings.local.json`;
  - Cursor: `beforeSubmitPrompt` and `afterFileEdit` in `.cursor/hooks.json`;
  - Antigravity: `PreInvocation` and `PostToolUse` in `.agents/hooks.json`.
- **What the agent says:** when it finishes, the agent calls `report_work`. For each change it gives one plain-English sentence, the files, and the request it serves, or `null` if nobody asked for it. Claude Code and Antigravity are told the request id when you send the prompt. Cursor cannot be told then, so it reads its open requests from `get_updates`. The stop hook reminds an agent once if it changed files and did not report.
- **What git confirms:** bridge records the whole worktree, untracked files included, when each request arrives. It shows which files changed after it, apart from what the agent claims.
- **Flags** (in `bridge requests`, on the dashboard's **Asked** page, and as "Work nobody asked for" on the Waiting page):
  - work the agent says nobody asked for;
  - files that changed after a request that the agent did not mention;
  - requests with no work.
- **Limits:**
  - When several agents work in the same checkout, a file counts as an agent's only if its edit hook saw the edit. Edits made through shell commands are not seen by those hooks, so such files are listed as "bridge cannot tell by whom".
  - In a checkout with one agent, a file you changed yourself also counts as the agent's.
  - An agent can still describe an extra change as part of your request. You see its sentence next to your request, and git's list of files next to both.

## Handoff and project map

A fresh chat does not have to read the whole project. bridge gives it a short brief that points to files and lines, and the agent asks for more when it needs it.

```sh
bridge decision add "Money is stored as integer cents" --why "No float rounding in totals"
bridge handoff cursor --from claude-code --task "Add a Pay button to each order"
# read the brief, answer y, then in a fresh Cursor chat:
#   "Call the bridge get_context tool and continue from the handoff."
```

- **The brief** (`get_context` with no arguments; about 40 lines for the demo) has:
  - branch and commit, and uncommitted work (bridge's own setup files are counted apart);
  - what is built: routes, frontend API calls, packages, the last approved changes;
  - with a `task`: the routes, calls and files whose names match it, first;
  - the API map from the code: method, path, `file:line`, the response shape (cut at 100 characters);
  - key files with line counts and why each matters (routes, data the handlers use, API calls, pages, `package.json`, schema files, `.env.example`);
  - decisions to keep and why;
  - approved database, type, package and environment-variable items;
  - the agent's own unfinished work: open requests, updates not applied, its pending and rejected changes, backend changes not published, uncommitted files.
- **Asking for more:** `get_context` with `endpoint: "POST /api/orders"` (where it is, its shapes, the version other agents last got, the frontend lines that call it, the files it uses), `file: "backend/store.js"`, or `section: "api" | "files" | "decisions" | "work" | "changes"`.
- **What a brief may contain:** facts bridge reads from the code and git, approved changes, your decisions, and the calling agent's own requests. Another agent's pending changes, prompts and reports are added only by `bridge handoff --from`, which shows you the whole brief and asks before anything is stored. The agent gets a handoff once; later calls return the brief as the project is then. `get_updates` says when a handoff is waiting.
- **The decision log:** your decisions (`bridge decision add`), and decisions agents put in `publish_change`, which count once you approve the change. `bridge decisions` lists them.
- **Updates beyond APIs:** `publish_change` also takes database schema changes, shared types, packages added or removed, and environment variable names. A value is refused, and secrets are refused anywhere. They are shown in `bridge pending`, `show`, the dashboard and `get_updates`, and a breaking item makes the change breaking. At publish, bridge warns about a package added to `package.json`, a new `process.env.X` (or `import.meta.env.X`, `os.getenv("X")`…) or `.env.example` name, and a changed schema or migration file, when the change does not list them.
- **Limits:**
  - Task matching is by words in route paths and file names. A feature with no code yet ("payments") matches nothing by name, so the brief says so and the agent starts from the API map.
  - The API map comes from the same reader as `bridge check`: JavaScript and TypeScript backends.
  - Only a person can hand off or record a decision. Both commands refuse to run from an agent's shell.

## Notifications and delivery

**Desktop notifications.** Each time an agent publishes a change that waits for you, bridge shows one notification: "bridge: a change is waiting. c3 from Claude Code (breaking): …".
- macOS uses `osascript`. macOS may first ask you to allow notifications, or list them under Script Editor in System Settings > Notifications.
- Linux uses `notify-send`.
- Windows is not supported yet.
- To use another program, set `BRIDGE_NOTIFY_COMMAND`. It is run with the title and the text as its two arguments.

`bridge notify test` sends one now. `bridge notify off` turns them off. If the last one failed, `bridge pending` says so.

**Delivery at the next task.** Once you approve a change, each other agent gets it from its own hooks at its next session or task, without asking. `bridge init` installs these hooks:

| Agent | Hooks | When the update arrives |
| ----- | ----- | ----------------------- |
| Claude Code | `SessionStart`, `UserPromptSubmit` in `.claude/settings.local.json` | When a session starts, and with your next message |
| Cursor | `sessionStart`, `postToolUse` in `.cursor/hooks.json` | When a chat starts, or after the agent's first tool call in a running chat. Cursor's prompt hook cannot add text, so an update approved mid-chat waits for that first tool call |
| Antigravity | `SessionStart`, `PreInvocation` in `.agents/hooks.json` (as `bridge-deliver`) | When a conversation starts, or before its next model call. Only once you trust the folder |

The rules:
- Only approved changes are delivered, and never an agent's own.
- Each set of updates is delivered once per session. A new session gets them again until the agent acknowledges them with `ack_update`.
- Delivery never acknowledges for the agent. `bridge pending` shows "Its hook delivered it 2 minutes ago; not acknowledged yet" until it does.
- The hook reads the agent's input, which for Claude Code includes your message, but it stores none of it.
- `bridge delivery off` removes the hooks. Agents then get updates only by calling `get_updates`.

## Stop hooks: a reminder to publish

`bridge init` also installs a hook that runs when an agent is about to stop:
- Claude Code: `Stop` in `.claude/settings.local.json`;
- Cursor: `stop` in `.cursor/hooks.json`;
- Antigravity: `Stop` in `.agents/hooks.json`.

If the backend code in that worktree changed and no published change says so, the hook asks the agent, once, to publish it with `publish_change` (or to tell you why it needs no publishing). It asks again only if the changes are different. It never asks while the agent is already continuing because of a hook. Hooks already in those files are kept.

Limits:
- Antigravity runs workspace hooks only once you trust the folder.
- Some Cursor versions are reported to ignore the hook's follow-up message. If Cursor does not continue, `bridge pending` and `bridge check` still show the change.
- The hook is a reminder, not a gate. An agent can still stop without publishing.

## Dashboard

```sh
bridge dashboard
```

Run it in your own terminal, not through an agent. It prints a link like `http://127.0.0.1:52817/?key=…`. Open it in your browser. **The link works once, in one browser**; that browser stays signed in until you stop the dashboard with Ctrl+C. To use another browser, stop it and run `bridge dashboard` again. Do not paste the link into an agent: whoever opens it can approve changes.

- **Waiting** shows each pending change as a form with numbered boxes: what changed, why, the requirement it is for, the net change for the other agents, what could break, and your decision. Tick **I have read this change**, then **Approve and send** or **Reject** (with an optional note for the agent). The page has no code on it until you open **Show code**.
- **History** lists every change with its decision (Cleared, Refused, merged, replaced or dropped) and its requirement.
- **Agents** shows what each agent did: what it published, which updates it applied, and which it skipped.
- **Requirements** is where you write down what you asked the agents for. On a change, link it to one (or type a new one). Agents never see requirements.

The dashboard refreshes by itself, without JavaScript. Pages with nothing to type in reload every 5 seconds. Pages with a form (Waiting, a pending change, Requirements) are never reloaded under you, so nothing you typed is lost. Instead, a small strip at the top checks every 5 seconds and says "New since this page loaded: 1 change waiting. Reload".

## Contract check

```sh
bridge check
```

```
2 problems:
  frontend/app.js:33  reads "name" of each item from GET /api/users, but the backend does not send it (c2 removed it and added "fullName"). It sends: id, fullName, email (as of c2).
  frontend/app.js:84  ...
```

`bridge check` reads the frontend's `fetch` and `axios` calls and compares them with:
- the backend's routes, for paths and methods. It reads routes written across several lines, routers mounted with a prefix (`app.use("/api", router)`) and Next.js route files (`app/**/route.ts`, `pages/api/**`).
- the field names the **backend code** sends and reads. bridge follows each handler through variables, functions and imported files (such as `res.json(store.listUsers())` into `store.js`), until it reaches something it cannot read, such as a database call.
- the shapes in **approved** bridge changes. A field the frontend reads that the backend no longer sends is reported, with the change that removed it.

It lists separately what it could **not** verify, with the reason. For example: a route whose response it cannot read, a URL built at run time, or a router it cannot see mounted. To tell it where the code is: `--frontend web --backend server`. Without those, if `bridge.config.json` has [lanes](#lanes), the check uses them. An agent whose folders hold server code is the backend, and the other agents' folders are the frontend, so a mock server inside the frontend's folder is not mistaken for the backend. The report says which lanes it used.

Exit codes, for scripts:
- **0**: everything was verified and nothing is wrong;
- **1**: problems, or backend changes nobody published (below);
- **2**: no problems found, but something could not be verified.

### Backend changes nobody published

bridge does not wait for an agent to publish. It records the API as the code has it:
- when you run `bridge init`;
- at each publish;
- when you run `bridge accept`.

`bridge pending`, `bridge check`, `bridge log` and the dashboard then compare the code with that record. Each change nobody published is listed, for example:

```
Changed in the backend code but not published (/path/to/repo, branch main):
  ! GET /api/users changed in the code (backend/store.js): its response removes name and adds fullName. No published change says so.
```

That includes files with no routes, such as a store that a route's handler calls. A renamed route shows as one route gone and one new. Where bridge cannot read a route's response, it says it cannot tell whether the API changed. If a difference needs no publishing (it changes nothing another agent uses), run `bridge accept` in your terminal. It asks you to confirm, and bridge compares with the code as it is from then on.

### Approved but not picked up

`bridge pending`, `bridge log` and the dashboard list each approved change an agent has not picked up yet, with how long ago you approved it and when the agent last connected.

### Pending changes stay with you

In a coding agent's shell, or with no terminal on its input, `bridge pending`, `show`, `log` and `skills agents` hide what pending changes say. They show only how many are waiting. The dashboard refuses to start there.

Limit: Claude Code marks its shell (`CLAUDECODE=1`), and its shell tool gives commands no terminal on their input. Cursor and Antigravity document neither. So if their agent's terminal gives commands a terminal on their input, those agents can still read pending changes through the CLI.

The dashboard has the same report on its **Check** page. On each waiting change it also warns which frontend lines approving the change would break.

## Any language: your own commands

bridge reads JavaScript and TypeScript: routes, shapes and calls. For any other language it relies on git and on your own commands, and it tells you what it could not verify instead of guessing.

**Changed code bridge cannot read.** When a file in another language changes, and it looks like API code (route patterns from common frameworks, or a folder named `api`, `routes`, `controllers`, `handlers`, `models`, `schemas`, `serializers`, `dto` or `migrations`), bridge treats it like an unpublished backend change. The stop hook asks the agent once, and `bridge pending`, `bridge check` and the dashboard show it: "backend/app.py changed (Python). bridge cannot read Python, so it cannot tell whether the API changed." A publish covers it, as does `bridge accept`. Test files are left out.

**Your commands.** Tell bridge how to test, build and type-check your project. It runs only the commands you confirm:

```sh
bridge commands detect                      # suggests commands from package.json, pyproject.toml, go.mod, Cargo.toml, Makefile…; asks y/N for each
bridge commands set test "python3 -m pytest" --in backend --timeout 300
bridge commands                             # list them
bridge commands remove test --in backend
```

A command runs in its folder (`--in`), or at the top of the repository by default, and covers the files under that folder. Only you can set, detect or remove commands, so an agent's shell is refused. Commands are kept in bridge's database, not in a file an agent could edit, and a command that contains a secret is refused.

**`bridge verify`** runs your commands, one after another, each with its time limit (600 s by default). It shows what passed and what failed, with the last lines of output. Then it lists the files changed on this branch that no command covers: "frontend/app.dart: no command runs in frontend/, so bridge could not verify it." Exit codes:
- **0**: all passed and covered;
- **1**: something failed;
- **2**: nothing failed, but not everything could be verified.

Each run is recorded with secrets removed from its output. On a pending change with code bridge cannot read, `bridge pending` then says "Your commands on this code: test in backend/ passed (2 minutes ago)", or that they have not run on that code yet, or that no command covers it.

## Running the other agent for you

Once you approve a change, bridge can start the agent that has to apply it, through that agent's own command-line tool, on its own branch:

```sh
bridge run claude-code        # the newest approved change it has not applied
bridge run claude-code c3     # a given change; --timeout 900, --budget 1.50
bridge runs                   # every run and how it went
bridge run --clean r2         # remove a run's worktree, and its branch unless you merged it
```

It shows the whole plan before anything starts:
- the branch (`bridge/claude-code-c3`) and the worktree, under `~/.bridge/worktrees/`, outside your repository;
- the exact command and the brief;
- the time limit (1,200 s by default);
- **whose money or plan limits it uses**;
- what the agent may do without asking.

Then it asks. The first run of each agent in a project shows the vendor's terms as checked and needs you to type `yes`.

During and after the run:
1. The branch starts at the code the change was published from.
2. The agent gets bridge's MCP server and rules in that worktree.
3. When the agent finishes, bridge commits what it changed to the branch, leaving its own setup files out.
4. bridge runs [your commands](#any-language-your-own-commands) there and reports.

bridge **never merges or pushes**: you review with `git diff` and merge yourself. It never reads, copies or stores an agent's login. It uses whichever login the agent's own tool already has.

| Agent | Started? | Why |
| ----- | -------- | --- |
| Claude Code | Yes, **only with an API key** | Anthropic's terms do not let third-party tools route work through Pro, Max or Ultra logins. With a subscription login, bridge refuses and says so. Set `ANTHROPIC_API_KEY` in the terminal you run bridge from. Runs are capped with `--max-budget-usd` (2.00 by default). |
| Cursor | No | Its CLI docs now redirect to "Grok Build", and its command and headless flags could not be confirmed. |
| Antigravity | Yes, **untested** | Its terms allow headless use from another tool. It runs with `--dangerously-skip-permissions` (its only documented way to allow edits headless), and the plan says so. It counts against your Google plan's quota. |
| Codex | Yes, **untested** | `codex exec` with the `workspace-write` sandbox. It uses your ChatGPT plan's allowance, or API pricing with an API key. |

## Manual and automatic modes

Each project has a mode. **Manual is the default**: nothing reaches another agent, and no agent is started, without your approval.

```sh
bridge mode                   # which mode, the rules, the limits, the latest decisions
bridge mode automatic         # you only; shows everything below and asks you to type yes
bridge mode manual            # back to manual (any shell may do this)
bridge auto                   # every automatic decision, newest first
bridge stop                   # manual now, and stop every automatic run (any shell)
bridge undo c3                # take back a change bridge approved automatically
```

**In automatic mode,** when an agent publishes a change, bridge checks it against fixed rules in code (`src/core/auto.ts`), not a model's judgement. The change still waits for you if it:
- **may delete data:** a `DELETE` endpoint, or delete, drop, truncate, wipe, purge, destroy or erase in what it says;
- **changes the database schema:** a schema item, or a migration, `.sql` or `.prisma` file;
- **touches authentication, payments or secrets:** words like auth, login, session, token, password, role, payment, billing, checkout, secret, credential or API key, or any environment variable;
- **changes dependencies:** a dependency item, or a manifest or lockfile;
- **cannot be verified:**
  - a warning from bridge's check against git;
  - code bridge cannot read that none of your commands cover;
  - no `test` command;
  - no git commit;
  - no receiving agent bridge can start;
- **came from a run bridge started.**

It also waits once there have been 6 automatic runs in the past hour, or when an approval passphrase is set. Words are matched whole, after splitting `camelCase` and `snake_case`: `passwordHash` counts as "password", but `authorName` does not count as "auth".

**If no rule matches,** bridge approves the change. Then it starts each agent that receives it and that [it can start](#running-the-other-agent-for-you), one after another, each on its own branch, and runs your commands there:
- Each agent runs at most once per change. A run has up to 1,200 s and a budget of $2.00 where the CLI takes one.
- **The first run whose commands fail, or that does not finish, stops automatic mode:**
  - the project goes back to manual;
  - the branch is kept;
  - bridge tells you.
- **It never merges or pushes.**

Every decision is logged (`bridge auto`) and shown with a desktop notification. Without a notifier (Windows), check `bridge auto`.

`bridge pending` says why automatic mode left a change for you, and the dashboard shows when automatic mode is on.

**Turning it on** needs a `test` command and at least one agent bridge can start. bridge records where that agent's CLI is, so an agent app that starts bridge with a shorter `PATH` still finds it.

The runs start in the background, from the MCP server of the agent that published. They use that process's environment:
- **For Claude Code,** the API key has to be visible there. Put `ANTHROPIC_API_KEY` in the environment you start the publishing agent from, or use Claude Code's own `apiKeyHelper` setting.
- **If the key is not visible,** bridge cannot start Claude Code. The change waits for you, and bridge says why.

**`bridge undo c3`** takes back an automatic approval:
- c3 becomes rejected; agents that have not applied it stop seeing it;
- what c3 replaced comes back;
- its runs are stopped, and their worktrees and unmerged branches are removed;
- bridge names any agent that had already applied c3, so you can ask it to undo the change.

## Lanes

Give each agent its own folders in `bridge.config.json` at the top of the repository:

```json
{
  "lanes": {
    "claude-code": ["backend"],
    "cursor": ["frontend"]
  }
}
```

When a change touches another agent's folder, bridge warns you. In `bridge pending` it appears under **Outside its lane**, and on the dashboard in box 5. It finds this in two ways:
- **The change lists the file.** Then the author is known: the agent that published it.
- **git shows the file edited, but the change does not list it.** Then bridge says it **cannot tell who edited it**: the other agent, you, or the publisher.

`bridge check` also uses the lanes to tell backend code from frontend code (see [Contract check](#contract-check)).

Lanes only warn. Nothing is blocked, and approving is still up to you. The most specific folder wins (`backend/client` can belong to Cursor inside Claude Code's `backend`), and files in no lane are shared. If the file has a mistake, lanes are turned off and `bridge pending` says what to fix. `bridge lanes` shows the lanes and each worktree's uncommitted edits, grouped by lane.

## Skills

bridge can suggest [Agent Skills](https://agentskills.io) (folders with a `SKILL.md`) that fit your project. It only uses sources you approve:

```sh
bridge skills sources add https://github.com/<owner>/<repo>   # or a folder; asks you to confirm
bridge skills fetch                                            # downloads git sources (git only, nothing run)
bridge skills                                                  # what fits, and why
bridge skills install api-design                               # shows the files, asks [y/N]
bridge skills agents                                           # which agent has which skill
```

For each suggestion, `bridge skills` shows:
- what the skill does;
- where it comes from (source and commit);
- why it fits (for example "express (package.json)"). Skills about a stack or product your project does not use, such as a FastAPI skill in an Express app or a skill for a database service you don't use, are left out, and `bridge skills --all` says why;
- which files it would add, in which folders, for which agents.

It also points out scripts, commands that run when an agent loads the skill, and pre-approved tools.

**Installing only copies files.** bridge never runs anything from a skill, never overwrites a file, and installs nothing unless you answer `y` in your own terminal. Agents cannot approve sources or install skills.

Each agent reads skills from its own folders: Claude Code `.claude/skills/`, Cursor `.cursor/skills/` (and also `.agents/skills/` and `.claude/skills/`), Antigravity `.agents/skills/`. bridge picks the fewest folders that reach the agents you chose and tells you who else will see the skill. Skills are files in your checkout, so commit them to share them across worktrees.

Agents can list the skills they used in `publish_change` (`skills_used`). They show in `bridge pending`, the dashboard and `bridge skills agents`.

## When something is wrong

Every bridge error ends with **What to do next**. If an agent's MCP config is wrong (for example a mistyped `BRIDGE_AGENT`), the server still starts and every tool replies with the problem and the fix, so the agent can tell you. The same message is written to the MCP server log.

## Security note: approval is not a security boundary

Nothing reaches another agent until you approve it. bridge enforces this in three ways:

- No MCP tool can approve or reject. `publish_change` refuses unknown fields, so an agent cannot set a status either.
- `bridge approve` and `bridge reject` refuse to run without an interactive terminal (piped input, as an agent's shell tool uses, is refused). They also refuse inside Claude Code's shell (`CLAUDECODE=1`) or any shell with `BRIDGE_AGENT` set. `approve` also asks you to confirm.
- The rules bridge installs tell agents never to run these commands.
- `bridge dashboard` has the same terminal checks. It listens on 127.0.0.1 only and needs the one-time link it prints. Its forms work only from its own page (same origin, a per-session form token and the "I have read this change" box), so another website cannot approve for you.

**However, the agents have shell access to the same machine, so this is not a security boundary.** An agent that is trying to get around it could, for example, fake a terminal (`script`, `expect`), unset those variables, read the dashboard link from your terminal's scrollback or process memory, or edit `.bridge/bridge.db` directly (the optional approval passphrase, below, stops the last one from counting as approval). Treat approval as protection against mistakes and over-eager agents, not against a hostile one.

### Approval passphrase (optional)

Without a passphrase, anything that can write to `.bridge/bridge.db` can mark a change approved, and bridge would deliver it. With one, an edit like that no longer counts:

```sh
bridge passphrase set   # choose it (12 characters or more); asks twice, shows nothing
bridge passphrase       # is one set, and does any approval not hold?
bridge passphrase off   # needs the current passphrase
```

From then on `bridge approve` and the dashboard ask for it. bridge turns it into an Ed25519 key (with scrypt) and signs the change's content and approval time with it. Only the public key and the salt are stored: in the database, and again in `~/.config/bridge/approval-keys.json`, outside the project. Agents get a change, and `bridge check` uses its shapes, only if the signature holds. A change marked approved without a valid signature, or edited after it was approved, reaches no agent. `bridge pending`, `bridge show`, `bridge log` and the dashboard list it under **Approvals that do not hold**. To send it anyway, review it and run `bridge approve <id>` with the passphrase. Changes already approved when you first set it are signed then, after you confirm.

What it still does **not** protect against:

- **A program that runs as you and can write outside the project.** It can replace the public key in both places with one it made, then sign anything. The copy in `~/.config` helps only when the agent's sandbox lets it write inside the project and nowhere else.
- **A program that changes bridge's own code** (or Node, or `node_modules`) so that it skips the check.
- **Someone or something that learns the passphrase:** a keylogger, your terminal's scrollback if you typed it in the wrong place, a browser extension that reads the dashboard form, or a guess if it is short. The slow scrypt step makes guessing expensive, not impossible.
- **An agent fooling you into approving.** The passphrase proves that you approved. It does not prove that the change is good.
- **A forgotten passphrase.** It cannot be recovered. To start again, delete this database's entry in `~/.config/bridge/approval-keys.json` and the row in its `approval_key` table. Every approval then counts without a signature again, so check `bridge log` before you set a new one.

bridge never stores secrets on purpose: published changes are checked for keys, tokens and `.env` values, and refused if any are found. The check is pattern-based, so it is a safety net and not a guarantee.

## Development

```sh
npm test          # builds, then runs all tests (including end-to-end over stdio)
npm run typecheck # type-checks src and tests
```

Layout:

- `src/core/`: database (schema in `db.ts`), location, agents, init. No MCP or CLI code here, and no agent names: a test checks that nothing outside `src/adapters/` names one.
- `src/adapters/`: one file per agent (Claude Code, Cursor, Antigravity). Each has its config files, its rule format, its next steps and any environment variables it sets. Adding an agent means adding an adapter and listing it in `src/adapters/index.ts`.
- `src/mcp/`: the MCP server and its tools.
- `src/cli/`: the `bridge` command.
- `bin/bridge.js`: entry point. It checks the Node version first.
- `demo/`: the demo app template (Express API in `backend/`, plain frontend in `frontend/`). `scripts/create-demo.js` copies it.

Project docs: [SPEC.md](SPEC.md) (what to build), [VISION.md](VISION.md) (where it is going), [PROGRESS.md](PROGRESS.md) (where it is), [DECISIONS.md](DECISIONS.md) (why).
