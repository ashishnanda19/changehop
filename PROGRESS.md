# Progress

## Version 1 plan

| Step | What | Status |
| ---- | ---- | ------ |
| 1 | Foundation: setup, database, ping, `bridge init`, demo app, README | **Done, waiting for your check** |
| 2 | Tools: publish_change, get_updates, get_details, ack_update, agent rules | Not started |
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

### Open items for later steps
- Agent rules files (`CLAUDE.md` section, `.cursor/rules/bridge.mdc`): step 2.
- DECISIONS #3 (the server starts on setup errors instead of refusing) is flagged for your review.
