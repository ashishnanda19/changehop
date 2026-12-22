# Decisions

Small technical decisions, made without asking, with the reason. Newest at the bottom of each step.

## Step 1: Foundation (2026-12-22)

1. **The database lives in the main checkout, found with `git worktree list --porcelain`.** The first entry is always the main worktree. This is more reliable than taking the parent of `--git-common-dir`, which gives the wrong folder inside submodules. Bare repositories are an error that tells you to set `BRIDGE_ROOT`.

2. **The MCP configs use absolute paths for Node and bridge, plus `BRIDGE_WORKTREE`.** Cursor and Claude Code may start MCP servers with a different `PATH` (and so an older `node`) and in an unknown working folder. `init` writes `process.execPath`, the absolute path of `bin/bridge.js`, and the worktree path. The cost is that you must run `init` again after moving bridge, changing Node, or creating a worktree, and the README and `init` output both say so.

3. **The server starts even when setup is wrong, and every tool returns the error.** *This differs from the accepted default ("refuse to start").* A server that refuses to start shows up only as a red dot in an MCP log that people rarely open. Answering every tool call with "X is wrong; do Y" means the agent shows the fix in the chat. The error is also written to stderr. Nothing works until the setup is fixed, so the safety intent is unchanged. **Flagged for review.**

4. **`.mcp.json` and `.cursor/mcp.json` are not gitignored.** They are the normal place for project MCP config, and you may want to commit them. They contain machine-specific paths, which is fine for one developer working locally. This will be revisited if bridge is ever shared.

5. **Migrations use `PRAGMA user_version` inside `BEGIN IMMEDIATE`.** IMMEDIATE takes the write lock up front, so two processes starting at once cannot both run a migration. Tables are `STRICT`. A database from a newer bridge is refused with "update bridge".

6. **Concurrency uses WAL mode with `busy_timeout = 5000`.** Readers never block the writer, and writers wait up to 5 seconds instead of failing.

7. **The `node:sqlite` "experimental" warning is hidden.** It is printed on every start and would confuse people. Only that one warning is filtered, in `bin/bridge.js` and in the test setup.

8. **`bin/bridge.js` is plain JavaScript and checks the Node version before importing anything.** On an old Node, you get a clear message instead of an import error.

9. **The CLI has no argument-parsing dependency.** There are only a few commands, so a `switch` is enough. `node:util` `parseArgs` will be added when flags arrive (`log --status`).

10. **Toolchain: TypeScript 7 (native `tsc`), Vitest 5, zod 4, MCP SDK 1.32.** These were the latest at the time. The output is ES modules targeting ES2023.

11. **The end-to-end tests run the built `dist/` through `bin/bridge.js`, exactly as an agent does.** `npm test` builds first.

12. **The demo is a template that gets copied into its own repo.** It is not run inside the bridge repo. If it were, `init` would write `.mcp.json` into bridge's own source tree and attach bridge to every Claude Code session used to develop bridge. The demo has no dependencies and commits its own `.gitignore` with `.bridge/`, so `init` leaves the demo's working tree clean apart from the two MCP configs.

13. **`ping` records `last_seen_at`, so it is not read-only.** This lets each agent see whether the other has connected, and it will feed the dashboard later.

14. **Agent identity is a registry in the database, filled by adapters.** `init` registers each adapter's id. A new agent (Antigravity, for example) means one new adapter file and no core changes.

15. **Committed straight to `main`.** The repo is brand new and has no other history to protect.
