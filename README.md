# bridge

bridge lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history.

Version 1 covers API changes made by **Claude Code** (backend) and used by **Cursor** (frontend). Everything runs locally: no accounts, no telemetry.

> **Status: step 1 of 5 (foundation).** Both agents can connect and call `ping`. Publishing and reading updates arrive in step 2, and approval in step 3. See [PROGRESS.md](PROGRESS.md).

## Requirements

- Node **22.13 or later** (bridge uses the built-in `node:sqlite`)
- git
- Claude Code and/or Cursor

## Install (local, not published to npm)

```sh
cd /path/to/bridge
npm install
npm run build
npm link        # optional: puts `bridge` on your PATH
```

Without `npm link`, run `node /path/to/bridge/bin/bridge.js` wherever this README says `bridge`.

## Try it with the demo app

```sh
npm run demo -- ~/bridge-demo
```

This copies a tiny backend and frontend app into `~/bridge-demo`, makes it a git repo and runs `bridge init` there. Then:

1. **Claude Code:** run `claude` in `~/bridge-demo`, approve the `bridge` server when asked, and say *"call the bridge ping tool"*.
2. **Cursor:** open `~/bridge-demo`, check that `bridge` is enabled under Cursor Settings > MCP, and in Agent chat say *"call the bridge ping tool"*.

Each agent should reply with `pong`, its own name (`claude-code` or `cursor`), its branch, and the same database path.

## Use it in your own project

```sh
cd your-project
bridge init
```

`bridge init` is safe to run again. It:

- creates `.bridge/bridge.db` in the repo's main checkout and adds `.bridge/` to `.gitignore`
- registers the two agents, `claude-code` and `cursor`
- adds a `bridge` server to `.mcp.json` (Claude Code) and `.cursor/mcp.json` (Cursor), leaving any other servers alone

The configs contain absolute paths to this copy of bridge and to the Node that ran `init`. If you move either one, run `bridge init` again.

### Worktrees

If your agents work in separate git worktrees, run `bridge init` once in each worktree. Each agent's config records its own worktree, so updates can name the right branch. All worktrees share one database, which lives in the main checkout.

## Commands

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `bridge init` | Set bridge up in the current git repository                     |
| `bridge mcp`  | Run the MCP server over stdio. Your agents start this, not you. |
| `bridge help` | Show help                                                       |

Coming next: `pending`, `show`, `approve`, `reject`, `log`.

## When something is wrong

Every bridge error ends with **What to do next**. If an agent's MCP config is wrong (for example a mistyped `BRIDGE_AGENT`), the server still starts and every tool replies with the problem and the fix, so the agent can tell you. The same message is written to the MCP server log.

## Security note: approval is not a security boundary

Nothing reaches another agent until you approve it with `bridge approve`. That command asks for confirmation in an interactive terminal, and the rules bridge installs tell agents never to run it. **However, the agents have shell access to the same machine.** A determined or confused agent could still bypass this, for example by editing the database directly. Treat approval as a safety net against mistakes, not as protection against a hostile agent.

bridge never stores secrets on purpose: published changes are checked for keys, tokens and `.env` values and refused if any are found. *(The check arrives with publishing in step 2.)*

## Development

```sh
npm test          # builds, then runs all tests (including end-to-end over stdio)
npm run typecheck # type-checks src and tests
```

Layout:

- `src/core/`: database, location, agents, init. No MCP or CLI code here.
- `src/adapters/`: one file per agent (Claude Code, Cursor). Adding an agent means adding an adapter.
- `src/mcp/`: the MCP server and its tools.
- `src/cli/`: the `bridge` command.
- `bin/bridge.js`: entry point. It checks the Node version first.
- `demo/`: the demo app template. `scripts/create-demo.js` copies it.

Project docs: [SPEC.md](SPEC.md) (what to build), [VISION.md](VISION.md) (where it is going), [PROGRESS.md](PROGRESS.md) (where it is), [DECISIONS.md](DECISIONS.md) (why).
