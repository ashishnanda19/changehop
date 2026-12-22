# bridge

bridge lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history.

Version 1 covers API changes made by **Claude Code** (backend) and used by **Cursor** (frontend). Everything runs locally: no accounts, no telemetry.

> **Status: step 3 of 5 (human approval).** Agents publish API changes, you review them with `bridge pending`, and only the ones you approve reach the other agent. See [PROGRESS.md](PROGRESS.md). Publishing and reading updates arrive in step 2, and approval in step 3. See [PROGRESS.md](PROGRESS.md).

## Requirements

- macOS or Linux, with git
- Node **22.13 or later** (check with `node --version`; bridge uses the built-in `node:sqlite`)
- Claude Code (`claude --version`) and/or Cursor

## Setup (exact steps)

```sh
cd ~/Desktop/Bridge
npm install          # installs the MCP SDK, zod, TypeScript, Vitest, Express (for the demo tests)
npm run build        # compiles src/ to dist/
npm link             # optional: puts `bridge` on your PATH
```

Without `npm link`, run `node ~/Desktop/Bridge/bin/bridge.js` wherever this README says `bridge`.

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

### If ping fails

- **Claude Code:** `claude mcp get bridge` shows the problem. If you rejected the server by mistake, run `claude mcp reset-project-choices` and start `claude` again.
- **Cursor:** open the Output panel (`Cmd+Shift+U`) and pick **MCP Logs**.
- If the tool runs but returns an error, the error says what to do next. Most fixes are "run `bridge init` again in the project".

> Config formats were checked against the official docs on 2026-12-22: [Claude Code MCP](https://code.claude.com/docs/en/mcp) and Cursor's MCP page. `cursor.com/docs/mcp` now redirects to `docs.grok.com/build/agents-window/mcp`, which documents the same `.cursor/mcp.json` format.

## Use it in your own project

```sh
cd your-project
bridge init
```

`bridge init` is safe to run again. It:

- creates `.bridge/bridge.db` in the repo's main checkout and adds `.bridge/` to `.gitignore`
- registers the two agents, `claude-code` and `cursor`
- adds a `bridge` server (`"type": "stdio"`) to `.mcp.json` (Claude Code) and `.cursor/mcp.json` (Cursor). It leaves every other server alone, and it refuses to replace a `bridge` entry that some other tool wrote.
- adds the agent rules: a marked section in `CLAUDE.md` (your own text in that file is kept), and `.cursor/rules/bridge.mdc` (always applied). Both say: call `get_updates` before a task and always before frontend work, then apply and `ack_update` each update. After changing an API, call `publish_change`. Never approve changes.

The configs contain absolute paths to this copy of bridge and to the Node that ran `init`. If you move either one, run `bridge init` again.

### Worktrees

If your agents work in separate git worktrees, run `bridge init` once in each worktree. Each agent's config records its own worktree, so updates can name the right branch. All worktrees share one database, which lives in the main checkout.

## MCP tools

| Tool             | What it does                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `ping`           | Shows which agent you are, the repo root, your branch and the other agents                                     |
| `publish_change` | Stores an API change: `summary`, `reason`, `endpoints` (`method`, `path`, `request_shape`, `response_shape`, `breaking`) and `files`. Branch and commit are recorded automatically |
| `get_updates`    | Lists approved changes from other agents that you have not acknowledged, breaking first. Never shows your own changes, except your rejected ones |
| `get_details`    | Shows one change in full, including the complete shapes                                                        |
| `ack_update`     | Marks a change as handled, so it leaves `get_updates`                                                          |

Incomplete input is refused with a message that names each missing field, for example `Missing field: endpoints[0].response_shape`. A change that contains a secret (an API key, a token, a password, or a value from your `.env`) is refused and nothing is stored.

## Commands

Reviewing changes (for you, not your agents):

| Command                         | What it does                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bridge pending`                | What is waiting for approval, in plain English: what changed, why, and what could break. Breaking changes are marked. No code |
| `bridge show <id>`              | One change in full, including the request and response shapes, and which agents have handled it     |
| `bridge approve <id>`           | Shows the change and asks `[y/N]`. Only then do other agents see it                                   |
| `bridge reject <id> [note...]`  | Rejects it. Other agents never see it; the publishing agent sees the rejection and your note          |
| `bridge log`                    | Every change, newest first. Filters: `--status pending\|approved\|rejected\|superseded`, `--agent cursor`, `--limit 20` |

Setup:

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `bridge init` | Set bridge up in the current git repository                     |
| `bridge mcp`  | Run the MCP server over stdio. Your agents start this, not you. |
| `bridge help` | Show help                                                       |

Ids look like `c3`; `3` works too.

## When something is wrong

Every bridge error ends with **What to do next**. If an agent's MCP config is wrong (for example a mistyped `BRIDGE_AGENT`), the server still starts and every tool replies with the problem and the fix, so the agent can tell you. The same message is written to the MCP server log.

## Security note: approval is not a security boundary

Nothing reaches another agent until you approve it. bridge enforces this in three ways:

- No MCP tool can approve or reject. `publish_change` refuses unknown fields, so an agent cannot set a status either.
- `bridge approve` and `bridge reject` refuse to run without an interactive terminal (piped input, as an agent's shell tool uses, is refused). They also refuse inside Claude Code's shell (`CLAUDECODE=1`) or any shell with `BRIDGE_AGENT` set. `approve` also asks you to confirm.
- The rules bridge installs tell agents never to run these commands.

**However, the agents have shell access to the same machine, so this is not a security boundary.** An agent that is trying to get around it could, for example, fake a terminal (`script`, `expect`), unset those variables, or edit `.bridge/bridge.db` directly. Treat approval as protection against mistakes and over-eager agents, not against a hostile one.

bridge never stores secrets on purpose: published changes are checked for keys, tokens and `.env` values, and refused if any are found. The check is pattern-based, so it is a safety net and not a guarantee.

## Development

```sh
npm test          # builds, then runs all tests (including end-to-end over stdio)
npm run typecheck # type-checks src and tests
```

Layout:

- `src/core/`: database (schema in `db.ts`), location, agents, init. No MCP or CLI code here.
- `src/adapters/`: one file per agent (Claude Code, Cursor). Adding an agent means adding an adapter.
- `src/mcp/`: the MCP server and its tools.
- `src/cli/`: the `bridge` command.
- `bin/bridge.js`: entry point. It checks the Node version first.
- `demo/`: the demo app template (Express API in `backend/`, plain frontend in `frontend/`). `scripts/create-demo.js` copies it.

Project docs: [SPEC.md](SPEC.md) (what to build), [VISION.md](VISION.md) (where it is going), [PROGRESS.md](PROGRESS.md) (where it is), [DECISIONS.md](DECISIONS.md) (why).
