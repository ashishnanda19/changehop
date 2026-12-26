# Security

changehop runs on your computer, as you, next to coding agents that can already run commands there. It protects you from **mistakes, over-eager agents, and repositories you did not write**. It does not protect you from a hostile program that runs as you.

Reviewed on 2026-12-24, by changehop's own author and tools. Nobody independent has audited it.

## What it protects

| Risk | What changehop does |
| --- | --- |
| **An agent sends something to another agent without you** | Agents have no tool to approve. `changehop approve` needs a person's terminal and refuses in an agent's shell it recognises. Automatic mode, solo mode and prompt capture start only when you turn them on. |
| **A program uses the Mac app's interface to approve or read** | `changehop app serve` shows only counts, and approves nothing, without a signature from the key you paired, which needs your fingerprint or Mac password each time. |
| **A repository you clone brings commands or approvals** | changehop runs only commands that you confirmed on this computer, and by itself only those you allowed for that. They are kept in `.changehop/`, and changehop refuses a `.changehop/` folder that git tracks. `changehop.config.json`, which is shared, holds only folder names. |
| **A repository you clone contains links** | changehop writes its setup files only inside the project, also through links. |
| **A file or folder name contains shell commands** | Paths in hook commands are quoted, and changehop passes file names to programs without a shell. |
| **An agent's text hides something in your terminal or browser** | Control codes and characters that reverse text are removed. The dashboard escapes all text and runs no JavaScript. |
| **Another website or local server uses the dashboard** | It listens on 127.0.0.1 only. It opens from a link that works once, lives under a secret address, and accepts forms only from its own pages. Its cookie is not sent to other local servers. |
| **Somebody on your network, or a program on your computer, uses the phone's page** | It shows nothing before your paired phone has signed, and each approval needs a new signature after the phone's face or fingerprint check. It listens on 127.0.0.1 and is passed on only to your own Tailscale network. See [The phone](docs/REFERENCE.md#the-phone). |
| **Secrets end up in the database** | Text is checked for keys, tokens and `.env` values first. |
| **Other users of the computer read your data** | The data folder is open only to you. |

## What it does not protect against

- **An agent that sets out to get around it.** Agents run as you. One could fake a terminal, edit `.changehop/changehop.db`, read the dashboard's link, or change changehop itself. The [approval passphrase](docs/REFERENCE.md#approval-passphrase-optional) makes edited approvals invalid, but it does not stop the rest.
- **A program that pairs its own key before you pair the Mac app, or that raises a fingerprint prompt you did not ask for.** changehop notifies you when a key is paired. Cancel prompts you did not cause. See [The Mac app](docs/REFERENCE.md#the-mac-app).
- **A browser extension you installed.** One that may read every page can read the dashboard and press its buttons. Use a browser profile without extensions if that worries you. The Mac app asks for your fingerprint instead.
- **What an agent does with its own powers.** changehop does not limit which files an agent can change or which commands it can run. Use the agent's own permission settings or a sandbox for that.
- **What your own commands do with an agent's code.** After an agent says it is done, changehop runs the commands you allowed for that. A test the agent has just written, or a changed `package.json`, then runs as you, outside the agent's own permission prompts and sandbox. Do not allow it where you would not let that agent run your tests by itself. `changehop receipt off` stops it.
- **False or manipulated text that you approve.** Updates and notes are instructions another agent will read. Notes in an agent's own memory reach its next session without your approval, and in solo mode those of every agent do. `changehop memory` shows them all.
- **Your own commands.** `changehop verify` runs your test commands, which run the project's code, including code an agent has just written.
- **Agents started by `changehop run` and automatic mode.** They work on their own branch, not in a sandbox.
- **The rest of a repository you clone.** It can contain its own agent settings, hooks and MCP servers. Your agent asks whether you trust them, and changehop does not check them.
- **A project copied without git's knowledge.** changehop recognises a foreign `.changehop/` folder because git tracks it. In a zip file or a copied folder it cannot tell. Delete the folder before you run `changehop init`.
- **A secret in an unusual form.** The check works by patterns.
- **Lost or stolen data.** The database is not encrypted. Use your disk's encryption.

## Report a problem

Please report security problems privately, through [GitHub's "Report a vulnerability"](https://github.com/ashishnanda19/changehop/security/advisories/new). If that page is not available, open an issue that says only that you found a security problem, without any details, and you will be told where to send them.
