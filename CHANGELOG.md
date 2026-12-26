# Changes

What changed for you in each version, newest first. Dates are in UTC.

## 0.8.0 (2026-12-26)

The Mac app updates itself. Your projects' data stays as it is. You install this version by hand one last time; the next one takes one press.

- **Update button:** when there is a new version, **Update** appears at the bottom left. Press it: the app downloads the new version, checks it, takes the old one's place and opens again. Settings has **Check now**.
- **Safe to press:** the download must match the checksum published on npm. If anything is wrong, the old app stays. It does not update while your agents work.
- **The app asks npm for a new version** when it opens and every six hours. Nothing about you or your projects is sent, and you can turn it off in Settings.

## 0.7.1 (2026-12-26)

The Mac app shows less, so you can decide faster. Your projects' data stays as it is. If you installed changehop with npm, run `npm install -g changehop@latest`, so that the app gets the shorter texts from it.

- **A change** is a short title, one line for each endpoint, the fields that changed, and what breaks, failed or was not checked. The full text, reasons, files and code are one press away.
- **Requests:** each result is one line. What you did not ask for, what no agent explained and what git does not show come first, already open.
- **When changehop starts an agent, its long instructions no longer show up as your request.** One line stands for them, in the app and in the terminal. Older entries are covered too.
- **Files the computer makes by itself,** like `.DS_Store`, no longer count as work an agent did not explain.
- **Agents are asked for shorter titles and reports:** one line under 80 characters.
- **The app starts in dark mode.** If you chose light or dark before, that stays.

## 0.7.0 (2026-12-26)

The Mac app is new. Your projects' data stays as it is. The app needs changehop 0.7.0 for jobs: if you installed it with npm, run `npm install -g changehop@latest`.

- **Start a whole job from the Mac app:** press **New job** (⌘N), write the task and choose who does which step. You see the plan, its limits and the commands it will run, then one Touch ID starts it. Before, this needed the terminal.
- **Follow the job on Home:** each step with its agent, what it waits for, and what was checked at the end. **Allow** and **Continue** are buttons.
- **A simpler app** that looks like the website, in light and dark. Home shows your job, what needs you and what your agents are doing. Changes, Requests, Memory and Hand off have a list on the left and the details on the right. Mode, setup and projects moved into Settings.
- **Shorter, plainer words** in the app, `changehop status` and the notifications.

## 0.6.0 (2026-12-26)

This version upgrades the data of each project it opens. Version 0.5.0 and older cannot open that project afterwards.

- **Yes from the phone:** `changehop phone on` pairs your phone. It gets an alert when something needs you or an agent is finished, and a page to look, approve, reject, start the next agent, let a job go on, and stop. Each yes needs the phone's face or fingerprint check, or its passcode. Off until you turn it on; the page is reached only over your own Tailscale network.
- **`changehop fit` reads more kinds of code:** shared TypeScript types, OpenAPI and Swagger files, database migrations (SQL, Alembic, Django, Knex, Kysely, Sequelize, TypeORM, Rails, Prisma), FastAPI routes, and the fields of Python classes.
- **The same check on GitHub:** `changehop github add` writes one workflow file. When a pull request breaks another open one although git sees no conflict, it gets one comment that names both and is kept up to date. It runs in your own GitHub Actions, never blocks a merge, and is off until you add the file.
- **`changehop check` and the API map read FastAPI,** and use an OpenAPI file where there is no backend code they can read. A project that was set up before: run `changehop accept` once, so that changehop has a record of its FastAPI routes.
- **`changehop check` works out what `API_URL` stands for** in calls like `${API_URL}/users` from your other calls, and leaves out calls to another server.
- **Codex and Grok Build's terminal work better.** Checked by running the real programs (Codex 0.180.0, `grok` 1.0.116 and 2.0.25) with a stand-in for the model. They are still not tried with a real account.
  - Codex no longer asks before each call of a changehop tool, and `codex exec` no longer refuses them. Every tool now says that it destroys nothing.
  - `changehop run`, `next` and `job` start Codex without network, questions or web search, with changehop's tools also in a folder that Codex does not trust yet, and it goes on in the same conversation when a check fails.
  - **`grok` started by changehop could still run commands** through its `monitor` tool and subagents. It now gets a short list of tools instead of a list of forbidden ones.
  - A turn that you interrupt, or that an error or a usage limit ends, is recorded for Codex, and no longer counted as finished for `grok`.
  - The check that no other agent is on a file covers new and deleted files in `grok`.
  - Codex in a second git worktree counts there, not in the main folder.
  - `changehop approve` refuses in the shells of Codex and `grok`.
  - `grok` no longer reads changehop's rules twice (about 1,100 tokens in each session).
  - `changehop job` and `changehop log --agent` take the name `grok-build`.
  - After the update run `changehop init` once. In Codex, type `/hooks` and trust the new ones.
- **`changehop job allow <step>`:** take the work of a step that waits because it needed more than you had allowed. changehop checks it once more on the job's branch, and the steps after it go on.

## 0.5.0 (2026-12-25)

This version upgrades the data of each project it opens. Version 0.4.0 and older cannot open that project afterwards.

- **Do the branches fit together:** `npx changehop fit` merges your branches and worktrees outside your project, every two of them, and says what breaks although git has no complaint, with file and line. It works in any git project, without setup.
- **The next step:** `changehop next antigravity` says who goes on when another agent is done. changehop tells you when it is; `changehop next` shows what is handed over, and one yes starts Antigravity on a branch of its own, with everything it needs to know. It counts as done only when files changed, your commands pass, and frontend and backend fit together.
- **A whole job after one yes:** `changehop job "..."` takes a task, its steps and who does each. The agents then go from step to step by themselves, on a branch of its own, with limits on time, tries and starts. Claude Code takes part from a session you open once, with your own plan. At the end you get one page: what each agent did, what was checked, what could not be, and what waits for you.
- New packages, the database's structure, deleting data, login, payments and secrets are off in a job unless you allow them.
- **Long jobs:** the Mac stays awake while a job runs. After sleep, a restart or a usage limit a job goes on where it was, and no try is counted twice. `changehop job continue` goes on after a restart. So far only the sleep has been tried for real.
- **A job on another computer of yours:** `changehop job --on <computer>` sends the code there with your own ssh, runs the job there, and `fetch` brings its branch back. Not yet tried with a real second computer.
- The time limit of an agent that changehop starts no longer runs while the computer sleeps.
- A Claude Code session in a git worktree that is set up itself no longer counts twice, there and in the main folder.
- `.env` and key files that an agent makes are never committed on its branch.
- **Check and fix:** when your commands fail after a step, the agent gets the real error and tries again, at most 4 times (`--tries`). It ends sooner when it makes no progress, and when a test that was there before was removed, skipped or weakened.
- **`changehop fix on`:** when Claude Code says it is done and your commands fail, its open session gets the failure back, at most 3 times. Off until you turn it on.
- Antigravity runs with narrow permissions now: files in its own folder, commands only in its sandbox. Before, it ran without any limits.
- Agents that changehop starts can use the packages installed in your folder, so your commands can run on their branch.
- Ctrl-C while an agent runs ends the agent, too.
- **The receipt:** when an agent says it is done, changehop runs your commands by itself and says what failed, which changed files nothing you asked points to, and what is not proven. It notifies you only when there is something to look at. `changehop receipt`, and "Asked and done" in the Mac app.
- Your commands run after an agent only with your yes. Those you set before keep running only with `changehop verify`, until `changehop receipt on`.
- `changehop check` no longer reports fields that are read only from failed answers, such as `error` after `if (!res.ok)`.
- `changehop verify` says "could not run" instead of "failed" when a program was not found.
- `changehop learn` no longer leaves out a good line because the commit that replaced it has a name of ten digits.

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
