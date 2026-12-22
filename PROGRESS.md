# Progress

## Version 1 plan

| Step | What | Status |
| ---- | ---- | ------ |
| 1 | Foundation: setup, database, ping, `bridge init`, demo app, README | Done |
| 2 | Tools: publish_change, get_updates, get_details, ack_update, agent rules | **Done, waiting for your check** |
| 3 | Approval CLI: pending, approve, reject, log | Not started |
| 4 | Less noise: diff checks, merging, reverts | Not started |
| 5 | EVAL.md | Not started |

## Step 1: Foundation (2026-12-22)

**Done when:** ping works from both Claude Code and Cursor and each reports its own name.

Built:
- Package setup: TypeScript, `bin/bridge.js` entry with a Node 22.13+ check, `npm run build`, `npm test`, `npm run typecheck`.
- MCP config formats checked against the current official docs for Claude Code and Cursor (see DECISIONS #16).
- `.bridge/bridge.db`: `node:sqlite`, WAL mode, busy timeout, versioned migrations, and the full schema from SPEC.md (`agents`, `changes`, `change_endpoints`, `change_files`, `acks`).
- One shared database for all worktrees, located in the main checkout.
- Agent registry: an unknown or missing `BRIDGE_AGENT` gives an error with the fix and spots case typos.
- Adapters for Claude Code (`.mcp.json`) and Cursor (`.cursor/mcp.json`). They keep other entries and never replace a `bridge` entry that bridge did not write.
- `bridge init`: idempotent, creates `.bridge/`, updates `.gitignore`, prints plain-English next steps.
- MCP server over stdio with `ping`. It returns the agent's name, the repo root, its checkout and branch, the database, and the other agents.
- Demo app: Express 5 API with in-memory users and orders, a plain frontend, and `npm run demo -- <folder>`.
- README with exact setup and test steps.

Tests: 53 passing, across location, database, schema, agents, init, CLI, demo API, demo script, and end-to-end over stdio.

Verified for real (2026-12-22):
- **Claude Code:** `claude -p` in a fresh demo called `ping` and got back `You are: claude-code (Claude Code)` and the repo root.
- **Cursor config:** the exact command in the demo's `.cursor/mcp.json`, started from another folder by an MCP client, returned `You are: cursor (Cursor)` with the same root, and saw claude-code as last seen.
- **Not yet verified:** Cursor's own app calling ping. There is no Cursor CLI on this machine, so this needs you (README, Test step 4).

## Step 2: The four tools (2026-12-22)

**Done when:** you rename a response field in the demo through Claude Code, and Cursor updates the frontend without you explaining the change.

Built:
- `publish_change`: validates input and names each missing or bad field, refuses secrets and `.env` values, records branch, commit and uncommitted state, and supersedes older versions of the same endpoints. **For step 2 only, changes are approved straight away** (`AUTO_APPROVE` in `src/core/changes.ts`).
- `get_updates`: approved changes from other agents that this agent has not acknowledged, breaking first. Never shows its own changes, except its own rejected ones.
- `get_details`: one change in full. Refuses pending or rejected changes from other agents.
- `ack_update`: per-agent read state. Idempotent.
- Rules written by `bridge init`: a `CLAUDE.md` section (publish after API changes) and `.cursor/rules/bridge.mdc` (get, apply, ack before frontend work). Formats checked against the current docs.

Tests: 120 passing. New tests cover input validation (every field), secrets, publish, filtering of own and acknowledged changes, superseding, visibility, acks, rules files, and end-to-end over stdio, including two processes publishing and reading at once (50 parallel writes).

Verified for real (2026-12-22, fresh demo):
- **Claude Code**, asked only to "rename name to fullName in the backend", called `publish_change` on its own because of the CLAUDE.md rule. It sent three endpoints, all marked breaking, with complete shapes.
- **A Claude stand-in for Cursor**, connected as `cursor` and given only the Cursor rule text and an unrelated frontend task ("add a loading message"), called `get_updates`, applied `fullName` in the two places that used `name`, and called `ack_update`.
- **Not yet verified:** the Cursor app itself (no Cursor CLI here). This is the test in "How to try step 2".

### How to try step 2
1. `cd ~/Desktop/Bridge && npm install && npm run build`
2. `npm run demo -- ~/bridge-demo-2` (a new folder; or run `bridge init` again in an older demo so it gets the rules).
3. Cursor: open `~/bridge-demo-2`, turn **bridge** on under **Customize**, and start a **new** Agent chat.
4. Claude Code: `cd ~/bridge-demo-2 && claude`, approve the bridge server, then say: *Rename the user field `name` to `fullName` in the backend API. Only edit files in backend/.* Allow `publish_change` when asked.
5. Cursor, without mentioning the rename: *Add a "Loading users…" message to the users list while it loads.* Click **Run tool** for the bridge calls.
6. Check: `npm start`, open http://localhost:3000, and confirm the names show and "Orders for …" uses the full name.

### Open items
- DECISIONS #3 (the server starts on setup errors) and #23 (stricter superseding) are flagged for your review.
- Step 3 must set `AUTO_APPROVE = false`.
