# Privacy

changehop has no server, no account and no telemetry. What it stores stays on your computer.

## What it stores in your project

All of it is in `.changehop/changehop.db`. git ignores the folder, and only your user account can open it.

| What | When |
| --- | --- |
| API and code changes the agents publish: a summary, the reason, the shapes, the file names | Always |
| Notes the agents save as they work: goal, steps, decisions, failed attempts, questions | Always |
| Each session: when it and its turns started and ended, and the names of the files that changed | Always |
| Your decisions, requirements, approvals, settings, and requests you record yourself | When you make them |
| What `changehop learn` found about the project's past: lines from git, documents and instruction files | When you run it |
| Sentences you typed to Claude Code earlier, found by `changehop learn` | Only if you said yes to that question |
| The receipt of a turn: which of your commands passed, their last lines when they failed, the files that changed, and what the agent said it did | When an agent says it is done and files changed |
| A next step or a job: your task, the steps, what each agent was told and said, and how the checks went | When you use `changehop next` or `changehop job` |
| When each hook ran, and how long it took | Always |
| **What you type to the agents, and the last message of each turn** | **Only if you said yes** (`changehop capture on`, or solo mode) |

With solo mode on, every agent in the project can get the notes, the file names and what you typed to the others. The setup asks you first, and Enter means no.

Stop keeping what you type with `changehop capture off`. Delete one note with `changehop memory delete m3`, any line of the project's story with `changehop story delete p3`. A change (`c`) and what changehop saw of a session (`s`, `q`) are only left out of the story; the record stays until you delete the project's data.

changehop also uses git to remember what your files looked like when a session started. Those snapshots go into your own `.git` folder, are never on a branch, and are never pushed. git deletes them after a while. Files such as `.env` and keys that git does not already track are left out.

## What it stores outside your project

- `~/.changehop/`: the list of projects you set up, so that `changehop uninstall` can clean them, and the working copies that `changehop run`, `changehop next` and `changehop job` make.
- `~/.config/changehop/`: only if you set an approval passphrase, use the Mac app or pair a phone. It holds what is needed to check the passphrase, never the passphrase itself, and the public key of the app. With a paired phone also `phone.json`: the public key of the phone, the page's address, where its alerts go, and the key that signs them.
- `~/Library/Application Support/changehop/`: only with the Mac app. The app's own copy of changehop, and a handle to its key. The key itself stays in your Mac's Secure Enclave.

## Secrets

Before anything is stored, changehop looks for keys, tokens, passwords and the values in your `.env` files. Text from agents that contains one is refused. In what you type, it is taken out. This works by patterns, so it can miss one: do not rely on it.

changehop never reads, copies or stores an agent's login.

`changehop learn` leaves out a whole line when it looks like a secret, an email address or a long number. If it cannot read one of your `.env` files, it does not read your conversations at all.

## What leaves your computer

**Nothing, except to another computer of yours when you ask for it.** changehop goes online only with one of these:

- `changehop job --on <computer>`: after your yes it sends the project's code and git history to that computer, with your own ssh. Files git ignores, such as `.env`, are not sent.
- `changehop phone on`: see the next part. Off until you turn it on.
- `changehop github`, only inside your own GitHub Actions, and only after you committed the file that `changehop github add` writes: it gets your pull requests from GitHub and writes its comment there, with the token GitHub gives that run. The comment shows the lines of code that break. Who can see the pull request can see the comment.
- `changehop skills fetch`: downloads the skill sources you added, with git.
- `changehop uninstall`: runs `npm uninstall`.
- **The Mac app looks for a new version** when it opens and every six hours. It asks npm for changehop's newest version and, if there is one, GitHub whether its file is there. It sends nothing about you or your projects; as with any request, both see your internet address. Turn it off in **Settings > General**. **Update** downloads the new version from GitHub, and changehop from npm if the app uses its own copy, only when you press it.
- **The Mac app,** only when you press the button: **Install changehop** downloads changehop from npm, **Download Node** opens nodejs.org in your browser, and **Install git** opens Apple's own installer.

### With your phone (`changehop phone on`)

| What | To whom | When |
| --- | --- | --- |
| What the page shows: changes, receipts, jobs, the next step, and code when you open it | Your phone only. It goes over your own Tailscale network, encrypted from device to device. changehop runs no server, and the page is not on the public internet | While you have the page open and unlocked |
| An alert: one word that stands for a fixed sentence, such as "Something waits for your yes". No project, agent, file or code | The push service of your phone's browser: Apple, Google, Mozilla or Microsoft. The word is encrypted for your phone; the service sees that an alert came, when, from which internet address, and the address of the changehop project on GitHub as its sender | After you turn alerts on in the page |
| Your computer's name and your Tailscale network's name, such as `mac.tail1234.ts.net` | A public list of https certificates. Anyone can read it; nobody can open the page with it | Once, when Tailscale makes the certificate |
| Which devices you have and when they are online | Tailscale, the company, under [its own privacy policy](https://tailscale.com/privacy-policy) | While you use Tailscale |

The phone's private key never leaves the phone's own key store. On an iPhone that is iCloud Keychain, so your other Apple devices can use the key too, each time after Face ID, Touch ID or the password. The phone stores no project data: the page asks your computer each time. `changehop phone unpair` takes everything back; the name stays in the public list.

With `--address` you use another network of your own, and what the first and third rows say depends on it.

**Your agents are different.** Claude Code, Grok Build and the others send what they read to their own companies. That includes the updates and briefs changehop gives them, just like any file they open. `changehop memory brief` and `changehop show c1` let you see that text yourself. `changehop run`, `next`, `job` and automatic mode start those same agents for you.

Notifications are shown by your operating system, and contain the summary of the change.

## Take your data with you, or delete it

- `changehop memory export` writes the notes and decisions to a file you can read.
- `changehop remove` asks whether to delete the project's data.
- `changehop uninstall` does the same for every project, and for the folders above.
