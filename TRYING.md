# Trying bridge for a week

Thanks for trying bridge. This page explains what to do, and what to send back after a week. The [README](README.md) has the details behind each step.

## What bridge is for

You run two or more coding agents on one repo, for example Claude Code on the backend and Cursor on the frontend. When one agent changes an API, it publishes a short note: what changed, why, and what could break. You approve or reject it, and only approved notes reach the other agents. The other agents then don't have to re-read the backend to find out.

Everything stays on your machine. There are no accounts, no telemetry and no network calls, except `bridge skills fetch` when you ask for it.

## Is it for you?

- **You need:**
  - macOS or Linux, with git;
  - Node 22.13 or later;
  - at least two of Claude Code, Cursor and Antigravity, used on the same repo.
- **It helps most** when one agent works on code that another agent calls, such as a backend and its frontend.
- **It does little** if you only ever use one agent at a time.

## Setup (about 15 minutes)

1. **Install:** follow the README's "Setup" section. `npm link` puts `bridge` on your PATH.
2. **Optional warm-up:** run `npm run demo -- ~/bridge-demo` and do the README's "Ping" steps there. This shows each agent connecting before you touch your own repo.
3. **Your project:** in your project, run `bridge init`. It adds a `.bridge/` folder (gitignored), a `bridge` entry in each agent's MCP config, and a short rules section for each agent. It leaves your own text and other MCP servers alone.
4. **Connect:** restart or reload each agent and ask it to "call the bridge ping tool". Each should answer "pong" and name itself. If one doesn't, the reply says what to fix.

## During the week

- **Work as usual.** After an agent changes an API, it should publish a change and tell you. You don't need to change how you prompt.
- **Review in your own terminal:** use `bridge pending`, or `bridge dashboard` for a local page.
  - Approve with `bridge approve <id>`, or reject with `bridge reject <id> "why"`.
  - Agents are told never to approve, and bridge refuses to approve or open the dashboard from an agent's shell. This is not a hard security boundary; the README's security note says why.
- **Optional:** `bridge check` compares the frontend's API calls with the backend.
- **Note anything odd as it happens:**
  - an agent that didn't publish when it should have;
  - a note that was wrong or unclear;
  - an update the other agent ignored;
  - an error message that didn't tell you what to do.

## What to send back after a week

Please answer in a few lines each. **Don't paste your code or your API details.** Describe them instead ("a renamed field on a user endpoint").

1. How many days did you use bridge?
2. In the second half of the week, did you turn it on for a task without being reminded? Roughly how many times?
3. **Changes:**
   - Roughly how many changes did you approve, and how many did you reject? `bridge log` lists them all; `bridge log --status rejected` lists only the rejected ones.
   - Why did you reject the ones you rejected?
4. Did the other agent get something right that it would have got wrong without bridge? Give one example.
5. Did bridge get in your way? Give one example.
6. Was any error or note confusing? Paste the message, after removing anything private.
7. Will you keep using it? Why or why not?

## Removing bridge from a project

- **Files and folders to delete:**
  - the `.bridge/` folder;
  - `.cursor/rules/bridge.mdc` and `.agents/rules/bridge.md`;
  - any skill folders you installed with `bridge skills install`, under `.claude/skills/`, `.cursor/skills/` or `.agents/skills/`.
- **Text to remove:**
  - the `bridge` entry in `.mcp.json`, `.cursor/mcp.json` and `.agents/mcp_config.json`;
  - the part of `CLAUDE.md` between `<!-- bridge:start ... -->` and `<!-- bridge:end -->`;
  - the `.bridge/` line in `.gitignore`, and the `# bridge` comment above it.
- **Then:** `npm unlink -g bridge` removes the `bridge` command, if you used `npm link`.
