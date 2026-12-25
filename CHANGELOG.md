# Changes

What changed for you in each version, newest first. Dates are in UTC.

## 0.4.0 (2026-12-25)

This version upgrades the data of each project it opens. Versions 0.3.1 and older cannot open that project afterwards, so update changehop everywhere you use it, and the Mac app too.

- **`changehop learn`:** agents can know what was built and decided before you installed changehop. It reads the git history, the documents and, only if you say yes to that too, what you typed to Claude Code. You see every line first, with where it comes from.
- **One story per project:** every new session of any agent starts with what the project is, the main decisions and why, and what is built, even when their words do not match the task. `changehop story` shows all of it with where each line comes from; you can search, correct, pin and add lines.
- **Switching agents without explaining:** when an agent saved no notes, the next one gets what you asked, what was reported and which files changed, marked as not that agent's own words.
- A turn that ended without a word (a closed window, a crash) is no longer called finished. The next agent is told which files to check.
- Going back to an old conversation tells it what another agent did in the meantime (solo mode).
- A session that only answered a question no longer hides the one before it that did the work.
- The setup asks plainly whether your agents may share what they know, and with whom. Enter means no.
- Decisions, changes and steps are marked when the code they name is different now.
- Mac app: Memory is now Story, with every part in one list.
- Publishing a change takes the same short time however many came before it. The 50th used to take four times as long as the first.
- Mac app: a change that was already sent is no longer called "New to the other agents".
- The tests run on GitHub for every change to the code.

## 0.3.1 (2026-12-24)

- A new logo: Hop, a yellow bunny.
- A short README with only the steps. The long one is now the [full reference](docs/REFERENCE.md).

## 0.3.0 (2026-12-24)

- **changehop for Mac:** an app in the menu bar, for macOS 14 or later. It shows what waits, what an approval would break, what you asked and what was done, memory and settings. Approving there needs your fingerprint or Mac password.

## 0.2.3 (2026-12-24)

- Agents are told to look for changehop's tools again when they load late. Antigravity did not find them at the start of a session.
- `changehop doctor` no longer warns about the order of hooks, which is not a problem.

## 0.2.2 (2026-12-24)

- A note such as "c1 waits for approval" now comes with what has happened to that change since.
- An agent is no longer blamed for a route that another agent changed and published.
- An update that needs no edit can be closed.

## 0.2.1 (2026-12-24)

- Work is no longer called "not part of any request" when changehop never recorded what was asked.
- `changehop log | head` ends quietly.

## 0.2.0 (2026-12-24)

- **Never start from zero:** changehop saves where the work stands after every turn. With `changehop solo on`, a new session of any agent goes on from there.
- **Agents working together:** a change goes only to the agents it affects. Two changes that contradict each other become a question for you. Two agents on the same file get a warning.
- **`changehop status`,** and a dashboard that says what needs you, tells each session in plain words, and has a history you can search.
- **`changehop doctor`** checks the installation and says how to fix it.
- Setup asks a few plain questions. Memory can be exported and imported.
- Cursor is now Grok Build. Its terminal tool is supported too, but not tried with real changes yet.

## 0.1.1 (2026-12-23)

- npm shows the link to the source code. Nothing else changed.

## 0.1.0 (2026-12-23)

The first version: short updates between Claude Code, Cursor and Antigravity that you approve, checked against git. It compares frontend calls with the backend, runs your own test commands, can start another agent on its own branch, and has a manual and an automatic mode.
