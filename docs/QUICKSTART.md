# Quickstart

changehop lets the coding agents in one project work together. It does three things:

- **You give a task and go rest:** the agents hand the work to each other, check it with your tests and fix it, until it is done or they need you. You say yes once, at the start.
- **You switch between agents, or start a new chat:** the next session starts with a short brief of where the last one stopped.
- **You run several agents at once:** when one changes something another depends on, the other gets a short update, after you approve it.

Everything stays on your computer. There is no account and nothing to configure by hand.

**You need** macOS or Linux, git, Node 22.13 or later (`node --version`), and at least one of Claude Code, Grok Build (formerly Cursor), Antigravity or Codex.

## 1. Install

```sh
npm install -g changehop
```

## 2. Set up your project

In your project's folder (it must be a git repository):

```sh
changehop init
```

It asks a few questions: which agents you use, and whether you use one at a time or several at once. Press Enter to take the suggested answer. It ends with a short list of what to do in each agent.

## 3. Connect your agents

Follow that list. It comes down to this, for each agent:

1. Open the agent in your project's folder. If it was already open, restart it.
2. When it asks whether to trust the folder or allow "changehop", say yes.
3. Type: **call the changehop ping tool**

The agent should answer `pong` and its own name. If it does not, see [Troubleshooting](TROUBLESHOOTING.md#an-agent-does-not-answer-pong).

## 4. Use it

### Give a task and leave

```sh
changehop commands detect          # once: which of your tests changehop may run
changehop job "Customers can see their orders" \
  --step "claude-code: Build the orders API" \
  --step "antigravity: Build the orders page"
```

You see the plan and its limits, and say yes. For Claude Code changehop prints a line that you run in a second window and leave open. Leave the computer on, with its lid open. `changehop job` shows how far it is. The result waits on a branch of its own. [More about jobs](REFERENCE.md#a-whole-job-after-one-yes)

### One agent at a time

Give your agent a small task, as you normally would. When it has finished, look at what the next session will be told:

```sh
changehop memory brief
```

Now start a new session, in the same agent or (if you said yes to picking up where the last one stopped) in another one, and type only **continue**.

### Several agents at once

Ask one agent to change an API, for example to rename a field that your frontend uses. When it is done, you get a notification. Then:

```sh
changehop pending        # what changed, and what it breaks
changehop approve c1     # send it to the other agents
```

The other agent gets the update with its next session or prompt. Nothing reaches it until you approve.

If you prefer your browser, `changehop dashboard` shows the same, plus what each agent did and what needs you.

## 5. Check that it all works

```sh
changehop doctor
```

It checks each agent's setup and whether its hooks have really run. Every problem comes with a fix. "Has not run yet" is normal for an agent you have not used since step 2.

## Take it out again

```sh
changehop remove         # out of this project; asks before deleting its data
changehop uninstall      # out of every project, and the program too
```

Your own files and settings stay as they were.

## More

- [Troubleshooting](TROUBLESHOOTING.md)
- [What changehop stores, and where](PRIVACY.md)
- [What it protects you from, and what it does not](../SECURITY.md)
- [Everything else](REFERENCE.md)
