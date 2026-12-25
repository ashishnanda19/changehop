# Troubleshooting

Start with this, in your project's folder:

```sh
changehop doctor
```

It changes nothing, and prints a **Fix:** line under everything that is wrong. Every changehop error also ends with **What to do next**. The rest of this page covers what they cannot see.

## `changehop: command not found`

npm put the program in a folder your shell does not search. Run `npm prefix -g`, and add that folder's `bin` to your PATH. If the install itself failed with a permission error, do not use `sudo`: use a Node version manager such as nvm, or [change npm's folder](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

## An agent does not answer "pong"

First run `changehop init` again and restart the agent. Then:

| Agent | Check |
| --- | --- |
| Claude Code | `claude mcp list` should show changehop as connected. If you said no to it once, run `claude mcp reset-project-choices` and start `claude` again. |
| Grok Build, desktop app | **Customize** in the sidebar: changehop must be on. |
| Grok Build, `grok` | Type `/hooks-trust`. Until you do, it skips the project's servers and hooks. |
| Antigravity | Trust the workspace. Then open **Manage MCP Servers** (in its terminal version, `/mcp`) and restart changehop. |
| Codex (untested) | Trust the project, then type `/hooks` and `/mcp`. |

**It works later, but not in the first minute:** some agents load tools in the background after you open a project. Ask it to look for the changehop tools again, in the same conversation.

If the agent answers with an error instead, the error says what to do.

## A new session does not know what happened before

1. `changehop memory brief --agent <agent>` shows exactly what that agent's next session is given.
2. **It says the session starts with no brief:** the agent has not finished a turn since `changehop init`, or its hooks do not run. `changehop doctor` says which.
3. **The brief leaves out what another agent did:** that is the default. `changehop solo on` shares what they know between all your agents, for people who use one at a time.
4. **The brief does not say what you asked for:** changehop keeps your prompts only if you allow it, with `changehop capture on`.

`grok` gets its brief after its first tool call, not at the start of the session.

## An agent changed an API, and nothing is waiting for me

- Run `changehop check`. It lists API changes that no agent published, and you can ask the agent to publish them.
- Automatic mode or solo mode may be on: `changehop mode` and `changehop solo` tell you.
- For languages other than JavaScript and TypeScript, changehop relies on the agent to say what changed.

## I approved a change, and the other agent does not know about it

- Agents get updates when a session starts or when you send a prompt. Send the agent one.
- `changehop status` shows which agents have not picked up which changes.
- An agent also ignores changes that you sent only to others. `changehop show c1` says who it was sent to.

## The hooks feel slow

changehop aims for less than half a second per hook. `changehop doctor` shows how long each one took last time, and the slowest so far. A very large project, a slow disk or a busy computer can take longer.

## "The changehop database is damaged"

changehop never deletes it. The message says which file to move aside. Before each upgrade, changehop also keeps a copy in the same folder: `.changehop/backup-schema-<number>.db`.

## "tracked by git, so it came with the repository"

Someone committed a `.changehop` folder. It can hold commands to run and approvals, so changehop does not use one that comes from somebody else. If it is not yours, delete the folder and run `changehop init`. If you committed it yourself, run `git rm -r --cached .changehop`, commit, and run `changehop init`.

## "a link to ..., outside this project"

A file changehop needs to write, such as `CLAUDE.md`, is a link to a file somewhere else. Replace it with a normal file. Links that stay inside the project are fine.

## I created a git worktree, or moved the project

Run `changehop init` in the new folder. The agents' settings contain its full path.

## I changed Node versions, and the agents stopped answering

Run `changehop init` again in each project. The agents' settings contain the full path of the Node program.

## Move my notes to another computer

```sh
changehop memory export notes.json     # on the old one
changehop memory import notes.json     # on the new one, after `changehop init`
```

## "The app key in this project is not the one paired on this Mac"

changehop keeps the Mac app's public key in two places, and they differ. This happens if you restored an old copy of the project's data or deleted `~/.config/changehop/`. It can also mean that a program changed one of them.

Run `changehop app unpair` in the project, in your own terminal, then pair the app again. Look at `changehop log` for approvals you do not remember.

## macOS does not open the Mac app

macOS blocks it the first time, because it does not come from a paid Apple developer account. Try to open it once, then press **Open Anyway** in System Settings > Privacy & Security. The button is there for about an hour. If macOS says that the app is damaged, delete it and download it again.

## The Mac app does not find my Node

Press **I have it already…** and choose the file named `node`. In a terminal, `which node` shows where it is. It must be 22.13 or later.

## Still stuck?

[Open an issue](https://github.com/ashishnanda19/changehop/issues) with the output of `changehop doctor`. It contains folder names: take out anything private first. For an "Unexpected error", run the command again with `CHANGEHOP_DEBUG=1` in front, and add that output.
