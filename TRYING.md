# Trying changehop for a week

Thanks for trying changehop. This page explains what to do, and what to send back after a week. The [reference](docs/REFERENCE.md) has the details behind each step.

## What changehop is for

You run two or more coding agents on one repo, for example Claude Code on the backend and Grok Build (formerly Cursor) on the frontend. When one agent changes an API, it publishes a short note: what changed, why, and what could break. You approve or reject it, and only approved notes reach the other agents. The other agents then don't have to re-read the backend to find out.

Everything stays on your machine. There are no accounts, no telemetry and no network calls, except `changehop skills fetch` when you ask for it.

## Is it for you?

- **You need:**
  - macOS or Linux, with git;
  - Node 22.13 or later;
  - Claude Code, Grok Build (formerly Cursor) or Antigravity; best with at least two on the same repo.
- **It helps most** when one agent works on code that another agent calls, such as a backend and its frontend.
- **If you use one agent at a time,** it helps when you start a new session or switch agents: the next one starts from where the last stopped (`changehop solo on`). The review of API changes matters less then.

## Setup (about 15 minutes)

1. **Install:** `npm install -g changehop` (one command; see the [README](README.md)).
2. **Optional warm-up:** run `npm run demo -- ~/changehop-demo` and do the reference's ["Ping" steps](docs/REFERENCE.md#3-ping-from-claude-code) there. This shows each agent connecting before you touch your own repo.
3. **Your project:** in your project, run `changehop init` and answer its few questions (or follow the [quickstart](docs/QUICKSTART.md)). It adds a `.changehop/` folder (gitignored), a `changehop` entry in each agent's MCP config, and a short rules section for each agent. It leaves your own text and other MCP servers alone.
4. **Connect:** restart or reload each agent and ask it to "call the changehop ping tool". Each should answer "pong" and name itself. If one doesn't, the reply says what to fix.

## During the week

- **Work as usual.** After an agent changes an API, it should publish a change and tell you. You don't need to change how you prompt.
- **Review in your own terminal:** use `changehop pending`, or `changehop dashboard` for a local page.
  - Approve with `changehop approve <id>`, or reject with `changehop reject <id> "why"`.
  - Agents are told never to approve, and changehop refuses to approve or open the dashboard from an agent's shell. This is not a hard security boundary; the reference's [security note](docs/REFERENCE.md#security-note-approval-is-not-a-security-boundary) says why.
- **Optional:** `changehop check` compares the frontend's API calls with the backend.
- **If you work with one agent at a time:** run `changehop solo on`. When an agent stops halfway (usage limit, crash, closed), open the next one and type only `continue`. Note whether it carried on without you explaining. `changehop memory` shows what it was given.
- **Note anything odd as it happens:**
  - an agent that didn't publish when it should have;
  - a note that was wrong or unclear;
  - an update the other agent ignored;
  - an error message that didn't tell you what to do;
  - a new session that still needed you to explain the task again.

## What to send back after a week

Please answer in a few lines each. **Don't paste your code or your API details.** Describe them instead ("a renamed field on a user endpoint").

1. How many days did you use changehop?
2. In the second half of the week, did you turn it on for a task without being reminded? Roughly how many times?
3. **Changes:**
   - Roughly how many changes did you approve, and how many did you reject? `changehop log` lists them all; `changehop log --status rejected` lists only the rejected ones.
   - Why did you reject the ones you rejected?
4. Did the other agent get something right that it would have got wrong without changehop? Give one example.
5. Did changehop get in your way? Give one example.
6. Was any error or note confusing? Paste the message, after removing anything private.
7. Will you keep using it? Why or why not?

## Removing changehop

- **From one project:** run `changehop remove` in it.
  - It takes out changehop's MCP entries, hooks, rules sections and rule files.
  - Everything else in those files stays exactly as it was.
  - It asks before deleting the `.changehop/` folder.
- **From everywhere, and the package too:** `changehop uninstall`.
  - It works through every project `changehop init` set up.
  - It asks before deleting data, run worktrees or approval keys.
  - It ends with `npm uninstall -g changehop`.
- **Afterwards,** restart your agents so they forget the server.
- **Skills you installed** with `changehop skills install` are yours and stay. Delete their folders under `.claude/skills/`, `.cursor/skills/` or `.agents/skills/` if you no longer want them.
