<img src="https://raw.githubusercontent.com/ashishnanda19/changehop/main/brand/changehop-logo-1024.png" width="96" height="96" alt="changehop's logo: a yellow bunny on blue">

# changehop

**Give your AI agents a task and go rest.** They hand the work to each other, check it and fix it, until it is done or they need you. Everything stays on your computer.

**Website: [www.changehop.com](https://www.changehop.com)**

You say what you want and which agent does which part. Claude Code builds the backend, Antigravity takes over for the frontend, and your own tests check every step. You say yes once, at the start, and read one page at the end. If you would rather decide each step yourself, that is how changehop works until you ask for a job.

## What it does

- **Works through a whole job.** Claude Code and Antigravity take turns. Your tests check each step, and the agent repairs what fails.
- **Hands work over.** A new session, or another agent, starts where the last one stopped. You explain nothing twice.
- **Stops your agents from breaking each other's code.** When one changes an API, a database table or a shared type, you see what would break. Say yes, and the others know.
- **Reaches you on your phone** when something needs your yes.
- **Checks whether your branches fit together** before you merge them, also on GitHub for pull requests.
- **Compares what you asked for with what was done,** and remembers decisions and the reasons for them.

There is no account, no cloud and no tracking.

## Works with

| Agent | Tried with real changes |
| --- | --- |
| Claude Code | Yes |
| Antigravity | Yes |
| Grok Build (formerly Cursor) | Not yet |
| Codex | Not yet |
| Any other MCP agent, with `changehop connect` | Not yet |

## Install

You need macOS or Linux, git, and [Node](https://nodejs.org/en/download) 22.13 or later. Windows is not supported.

**In the terminal, on Mac or Linux:**

```sh
npm install -g changehop
```

**As a Mac app,** for macOS 14 or later:

1. Download the disk image from the [releases page](https://github.com/ashishnanda19/changehop/releases) and drag changehop to Applications.
2. Open it. macOS stops it the first time, because changehop has no paid Apple developer account.
3. Go to **System Settings > Privacy & Security**, press **Open Anyway** and confirm. [What Apple says about this](https://support.apple.com/en-us/102445)
4. Follow the steps in the app. It sets up your first project too.

When there is a new version, press **Update** in the app.

## Use it

**1. Set up your project.** In its folder, which has to be a git repository:

```sh
changehop init
```

It asks which agents you use, and whether they may share what they know with each other. Press Enter to take the answer in brackets.

**2. Connect your agents.** Restart each agent in that folder and allow changehop when it asks. Then type: *call the changehop ping tool*. It should answer `pong`.

**3. Give a task and leave.** Say who does what. The first line is needed once: it asks which of your tests changehop may run.

```sh
changehop commands detect
changehop job "Customers can see their orders" \
  --step "claude-code: Build the orders API" \
  --step "antigravity: Build the orders page"
```

In the Mac app, press **New job** instead: it is the same job, without typing commands.

You see the plan and its limits before you say yes. changehop starts Antigravity itself. For Claude Code it prints a line that you run in a second window and leave open. Leave the computer on, with its lid open. The result is on a branch of its own: nothing is merged or pushed. `changehop job` shows how far it is, and at the end what was checked and what was not.

**4. Say yes from your phone,** if you like. Without this, changehop notifies you on the computer.

```sh
changehop phone on
```

It needs [Tailscale](https://tailscale.com/download) on both devices, and has not been tried with a real phone yet. [How it works](docs/REFERENCE.md#yes-from-your-phone)

**5. Or work with your agents yourself.** When one changes something that others depend on, you get a notification:

```sh
changehop pending        # what changed, and what would break
changehop approve c1     # send it to the other agents
changehop reject c1      # do not send it
```

If you said yes to sharing, a new session of any agent continues where the last one stopped. Just type *continue*. You can also turn it on later with `changehop solo on`.

**6. Before you merge,** see whether your branches fit together. This works in any git project, also without step 1. The second line checks your pull requests on GitHub, in your own GitHub Actions:

```sh
npx changehop fit
npx changehop github add
```

The Mac app does steps 1, 3 and 5 too. You can also see and approve changes in your browser with `changehop dashboard`.

**Something not working?** `changehop doctor` checks everything and says how to fix it.

## Remove it

```sh
changehop remove         # from this project
changehop uninstall      # from every project, and the program too
```

Your own files and settings stay as they were.

## More

[Quickstart](docs/QUICKSTART.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [What is stored, and where](docs/PRIVACY.md) · [Security](SECURITY.md) · [Full reference](docs/REFERENCE.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

[MIT license](LICENSE)
