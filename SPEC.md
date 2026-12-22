# bridge — Specification

## PRODUCT

bridge lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history. The long-term goal is a control room for all agents. Version 1 covers only API changes made by Claude Code (backend) and consumed by Cursor (frontend).

## STACK

TypeScript, Node, a stdio MCP server using the official MCP SDK, SQLite, a CLI in the same package. Everything runs locally. No accounts, no telemetry.

## DATA

- Database at `.bridge/bridge.db` in the repo root, gitignored, safe for two processes at once.
- A change has: id, from_agent, created_at, summary (plain English, one or two sentences), reason, endpoints (method, path, request shape, response shape, breaking yes/no), files, git_commit, status (pending, approved, rejected, superseded).
- Read state is stored per agent.
- Each agent is identified by a `BRIDGE_AGENT` environment variable set in its MCP config.

## MCP TOOLS

- `publish_change`: validates input and stores a pending change.
- `get_updates`: returns approved changes from other agents that this agent has not acknowledged, in short form.
- `get_details`: returns one change in full.
- `ack_update`: marks a change as handled.

## CLI

`bridge init`, `pending`, `show`, `approve`, `reject`, `log`.

## RULES

- Nothing reaches another agent without human approval.
- Never store secrets or .env values.
- Errors must say what to do next.
- Every feature has tests.

## NOT IN VERSION 1

Dashboard, vector store, skills, file locking, cloud sync, a third agent.

## RESOLVED DECISIONS (answers to the first review, 2026-12-22)

Where these conflict with the sections above, these win.

### Storage and identity
- **Shared database across worktrees.** The database lives in the main checkout of the repo (see DECISIONS.md, step 1, item 1). Every worktree of the repo uses the same `.bridge/bridge.db`. `BRIDGE_ROOT` overrides this.
- **SQLite driver.** Use the built-in `node:sqlite` and require Node 22.13 or later. Turn on WAL mode and a busy timeout so two processes can share the database.
- **Agent names are registered.** `bridge init` records the allowed agent names (`claude-code`, `cursor`). A missing or unknown `BRIDGE_AGENT` is an error that says how to fix it.
- **IDs** are short and readable, for example `c12`.

### Publishing
- Both agents may call `publish_change`. Nothing in the code is hardcoded to backend-to-frontend.
- **Request and response shapes** are short free-text or TypeScript-style strings, with a length limit.
- **`git_commit` and branch** are recorded by the server from the publisher's checkout. Uncommitted changes are flagged.
- **Secrets.** Every text field is scanned for common key and token patterns, long random-looking strings, and values from `.env` files. A match rejects the change with a message that names the field to fix. Nothing is silently redacted.

### Worktrees and self-contained updates
- The reader may not have the publisher's files yet. Every update must make sense on its own and must name the publisher's branch and commit.

### Reading updates
- A change stays in `get_updates` until this agent acknowledges it. There is no separate "seen" state.
- **Short form:** id, summary, branch, commit, method and path for each endpoint, and whether it is breaking. Breaking changes are listed first.
- **Rejections** are shown to the publishing agent in `get_updates` until it acknowledges them. They are never shown to other agents.

### Superseding
- When a change is approved, any older pending or approved change for the same method and path becomes `superseded`.
- An approved change stays visible until the newer change is also approved. A pending change never hides an approved one.

### Approval
- `bridge approve` requires an interactive terminal confirmation and refuses to run without a TTY.
- `bridge reject` takes an optional reason.
- There is no editing before approval. To change the wording, reject the change and have the agent publish again.
- The agent rules forbid agents from running `bridge approve` or `bridge reject`.
- The README states that this is not a full security boundary: an agent with shell access could still bypass it.
- The human finds pending changes with `bridge pending`. Version 1 has no notifications.

### Setup
- `bridge init` writes the MCP config and a short rule for each agent (Claude Code and Cursor). The rule tells the agent to call `get_updates` at the start of a task, call `publish_change` after changing an API, and never approve or reject changes.
- `bridge log` lists all changes, newest first, with optional `--status` and `--agent` filters.

### Package and tests
- The package stays local and unpublished for now.
- Tests use Vitest. Each test gets a temporary database and a temporary git repo, plus at least one end-to-end test over stdio.
