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

**Done when:** both agents can call ping.

Built:
- Package setup: TypeScript, `bin/bridge.js` entry with a Node 22.13+ check, `npm test`, `npm run typecheck`.
- `.bridge/bridge.db`: `node:sqlite`, WAL mode, busy timeout, versioned migrations, and an `agents` table.
- One shared database for all worktrees, located in the main checkout.
- Agent registry: an unknown or missing `BRIDGE_AGENT` gives an error with the fix and spots case typos.
- Adapters for Claude Code (`.mcp.json`) and Cursor (`.cursor/mcp.json`). They merge into existing configs.
- `bridge init`: idempotent, updates `.gitignore`, prints plain-English next steps.
- MCP server over stdio with a `ping` tool. Setup errors are returned by every tool.
- Demo app (zero-dependency backend and frontend) and `npm run demo -- <folder>`.
- README, including the note that approval is not a security boundary.

Tests: 39 passing, covering location, database, agents, init, CLI, demo, and end-to-end over stdio (both agents at once, worktrees, error cases).

Verified by hand: `claude mcp list` in a fresh demo shows `bridge` with the correct command, waiting for approval.

**Not yet verified:** Cursor actually calling ping. This needs you (see "How to try it").

### How to try it
```sh
cd ~/Desktop/Bridge && npm install && npm run build
npm run demo -- ~/bridge-demo
```
Then follow the printed steps: approve `bridge` in Claude Code, enable it in Cursor, and ask each one to "call the bridge ping tool".

### Open items for later steps
- Agent rules files (`CLAUDE.md` section, `.cursor/rules/bridge.mdc`): step 2.
- DECISIONS #3 (the server starts on setup errors instead of refusing) is flagged for your review.
