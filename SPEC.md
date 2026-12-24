# changehop — Specification

## PRODUCT

changehop lets one developer run several coding agents on one git repo. When one agent changes something another depends on, the other gets a short, human-approved update instead of the whole history. The long-term goal is a control room for all agents. Version 1 covers only API changes made by Claude Code (backend) and consumed by Cursor (frontend).

## STACK

TypeScript, Node, a stdio MCP server using the official MCP SDK, SQLite, a CLI in the same package. Everything runs locally. No accounts, no telemetry.

## DATA

- Database at `.changehop/changehop.db` in the repo root, gitignored, safe for two processes at once.
- A change has: id, from_agent, created_at, summary (plain English, one or two sentences), reason, endpoints (method, path, request shape, response shape, breaking yes/no), files, git_commit, status (pending, approved, rejected, superseded).
- Read state is stored per agent.
- Each agent is identified by a `CHANGEHOP_AGENT` environment variable set in its MCP config.

## MCP TOOLS

- `publish_change`: validates input and stores a pending change.
- `get_updates`: returns approved changes from other agents that this agent has not acknowledged, in short form.
- `get_details`: returns one change in full.
- `ack_update`: marks a change as handled.

## CLI

`changehop init`, `pending`, `show`, `approve`, `reject`, `log`, `dashboard`, `check`.

## RULES

- Nothing reaches another agent without human approval.
- Never store secrets or .env values.
- Errors must say what to do next.
- Every feature has tests.

## NOT IN VERSION 1

Vector store, skills, file locking, cloud sync, a third agent. (The dashboard was added as Feature 1; see below.)

## RESOLVED DECISIONS (answers to the first review, 2026-12-22)

Where these conflict with the sections above, these win.

### Storage and identity
- **Shared database across worktrees.** The database lives in the main checkout of the repo (see DECISIONS.md, step 1, item 1). Every worktree of the repo uses the same `.changehop/changehop.db`. `CHANGEHOP_ROOT` overrides this.
- **SQLite driver.** Use the built-in `node:sqlite` and require Node 22.13 or later. Turn on WAL mode and a busy timeout so two processes can share the database.
- **Agent names are registered.** `changehop init` records the allowed agent names (`claude-code`, `cursor`). A missing or unknown `CHANGEHOP_AGENT` is an error that says how to fix it.
- **IDs** are short and readable, for example `c12`.

### Publishing
- Both agents may call `publish_change`. Nothing in the code is hardcoded to backend-to-frontend.
- **Request and response shapes** are short free-text or TypeScript-style strings, with a length limit.
- **`git_commit` and branch** are recorded by the server from the publisher's checkout. Uncommitted changes are flagged.
- **Secrets.** Every text field is scanned for common key and token patterns, long random-looking strings, and values from `.env` files. A match rejects the change with a message that names the field to fix. Nothing is silently redacted.

### Worktrees and self-contained updates
- The reader may not have the publisher's files yet. Every update must make sense on its own and must name the publisher's branch and commit.

### Reading updates
- A change stays in `get_updates` until this agent acknowledges it. There is no separate "seen" state.
- **Short form:** id, summary, branch, commit, method and path for each endpoint, and whether it is breaking. Breaking changes are listed first.
- **Rejections** are shown to the publishing agent in `get_updates` until it acknowledges them. They are never shown to other agents.

### Superseding
- When a change is approved, an older pending or approved change becomes `superseded` only if all three hold (DECISIONS #23):
  - the same agent published it;
  - the newer change covers every one of its endpoints (same method and path);
  - no endpoint it marked breaking is replaced by a non-breaking one.
- Otherwise the older change stays, and the reader still gets one merged update per endpoint. Paths are compared with parameter names and a trailing slash ignored (`/users/:id` is `/users/{id}`).
- An approved change stays visible until the newer change is also approved. A pending change never hides an approved one.

### Approval
- `changehop approve` requires an interactive terminal confirmation and refuses to run without a TTY.
- `changehop reject` takes an optional reason.
- There is no editing before approval. To change the wording, reject the change and have the agent publish again.
- The agent rules forbid agents from running `changehop approve` or `changehop reject`.
- The README states that this is not a full security boundary: an agent with shell access could still bypass it.
- The human finds pending changes with `changehop pending`. Version 1 has no notifications.

### Setup
- `changehop init` writes the MCP config and a short rule for each agent (Claude Code and Cursor). The rule tells the agent to call `get_updates` at the start of a task, call `publish_change` after changing an API, and never approve or reject changes.
- `changehop log` lists all changes, newest first, with optional `--status` and `--agent` filters.

### Package and tests
- The package stays local and unpublished for now.
- Tests use Vitest. Each test gets a temporary database and a temporary git repo, plus at least one end-to-end test over stdio.

## FEATURE 1: DASHBOARD (2026-12-22)

`changehop dashboard` serves a local web page for reviewing changes. It shows pending changes, history and what each agent did, in plain English, next to the requirement each change was meant to meet. The developer can record requirements, link changes to them, and approve or reject from the page. Done when: you can understand and approve a change without reading code.

### What it shows
- **Waiting** (the start page): every pending change as a declaration with numbered boxes, oldest first. The boxes are what changed, why, the requirement, the net change for the other agents, what could break, and your decision. The same plain-English wording as `changehop pending`: field names only, no shapes or types. A strip at the foot shows where the change is: published, drafts merged, stamped, applied by each other agent.
- **A change** (`/c/c12`): the same declaration, for any change, including decided ones with their stamp, your note and which agents applied it.
- **History**: every change, newest first, with its decision, requirement, publisher and time, filterable by decision.
- **Agents**: what each agent did, newest first. That covers changes it published, updates it applied, and updates it skipped because they were undone or replaced. Each event is shown next to the linked requirement.
- **Requirements**: record what you asked for (title up to 200 characters, optional details up to 2000), see the linked changes and their decisions, and mark requirements met or reopen them.
- **Code stays hidden until you open it.** Shapes, files, commits and the exact git-check notes are inside a closed "Show code" section on every change. Outside it, the git check is summarised in words.

### Requirements
- Only the developer records requirements and links changes to them. No MCP tool reads or writes them, and agents never see them.
- A change counts as meeting the requirements linked to it and to its drafts.
- Requirement text is checked for secrets and `.env` values like every other text field, and refused if it contains one.
- Migration 5 adds `requirements` and `change_requirements`. Existing data is unchanged.

### Who can use it
- It binds to 127.0.0.1 only. `--port N` picks a port; by default it picks a free one.
- Like `changehop approve`, it starts only from an interactive terminal that is not a coding agent's shell.
- It prints a one-time link with a random key. The first browser to open it gets a session cookie (HttpOnly, SameSite=Strict) and the key stops working. Every page needs that session.
- Requests addressed to any host other than `127.0.0.1:PORT` or `localhost:PORT` are refused, which stops DNS-rebinding pages.
- Actions need a form post with the page's own Origin, a per-session form token, and, to approve or reject, the "I have read this change" box ticked.
- The page has no JavaScript. Its headers forbid scripts, framing, outside form targets, referrers and caching.
- As with the CLI, this keeps other websites and well-behaved agents out. It is not a boundary against a hostile program running as the same user (README).

### Not in this feature
Notifications, editing a change before approval, remote access, and agents reading requirements.

## FEATURE 2: CONTRACT CHECK (2026-12-22)

`changehop check` compares the API calls in the frontend with the backend's routes and shapes. It reports wrong paths, methods and field names, with file and line. It says clearly what it could not check instead of guessing. Results show in the CLI and in the dashboard. Done when: a renamed field that the frontend still uses is reported.

### What is compared with what
- **Paths and methods** are checked against the route definitions found in the backend code (`app.get("/path", ...)` style, as the git check already reads them).
- **Field names** are checked against the newest *approved* changehop change for each endpoint: the contract the developer signed off. Pending changes are not the contract yet. A field the frontend reads that the response does not list is a problem. So is a field it sends that the request does not take, or a required request field it leaves out (only when the body is a plain object literal).
- When a field is missing, the report names the approved change that removed it and what that change added, for example "c4 removed it and added "fullName"".

### Which files
- Backend: code files that use express, fastify, hono or koa-router, plus the files in the same folders.
- Frontend: every other code file git knows about.
- Tests, `*.config.*` files, `.d.ts`, minified files, ignored files and files over 512 KB are skipped.
- `--frontend <folder>` and `--backend <folder>` override the guess.

### How far it follows the code
It parses JavaScript, TypeScript and JSX (`@babel/parser`). It finds `fetch` and `axios` calls, including through a wrapper function in the same file such as `api(path, options)`. It follows each response through `await`, `.then`, `.json()`, axios's `.data`, variables, destructuring, loops, array callbacks and functions in the same file. Fields read inside a shared wrapper (such as `body.error`) are not counted against any one endpoint.

### Not checked, and said so
A URL built at run time; a method it cannot read; endpoints with no approved shape; shapes that name a type (`Order[]`) instead of listing fields; paths under a router mounted with `app.use("/prefix", router)`; calls to paths no backend route starts with (static files, other servers); files it cannot parse; backends with no recognisable routes. It does not follow values into other files and does not check behaviour.

### Output
- **CLI:** a summary line, problems as `file:line  message`, then "Not checked", then what the check cannot see. It exits with 1 when problems are found and 0 otherwise.
- **Dashboard:** a **Check** page with the same report; each problem's line of code is under a closed "Show code". On each pending change, box 5 lists the frontend lines that approving it would break: problems that appear when the change's shapes replace the approved ones.
- Agents may run `changehop check` too: it only reads.

## FEATURE 3: LANE LOCK (2026-12-22)

The developer assigns folders to each agent in a config file. changehop warns, in the CLI and the dashboard, when a change touches another agent's folder. It finds this from what the agent publishes and from git. When it cannot know who made an edit, it says so. It only warns and never blocks. Done when: an edit that Cursor publishes in a backend folder raises a warning.

### The config
- `changehop.config.json` at the top of the repository (the main checkout; every worktree uses that copy):
  `{ "lanes": { "claude-code": ["backend"], "cursor": ["frontend"] } }`
- Keys are agent ids. Values are folders relative to the repository. A file belongs to the agent with the most specific matching folder (`backend/client` beats `backend`). Files in no lane are shared, and no one is warned about them.
- The file is optional. Without it there are no lane warnings.
- A broken file (invalid JSON, an unknown agent id, a folder outside the repository, the same folder given to two agents) turns lanes off. It never blocks publishing. `changehop pending`, `changehop lanes` and the dashboard say what is wrong and show an example.

### What is detected, at publish time
- **Listed:** a file the change lists is in another agent's lane. The author is known: the agent that published it.
- **Found in git:** git shows a file changed since the publisher's previous publish. The change does not list it, and it is in another agent's lane. changehop cannot know who edited it (the other agent, the developer, or the publisher without saying so), and the warning says so. It is left out when the lane's owner has already published a change listing that file on the same branch since then.
- Warnings are stored with the change, like the git check's. A later edit to the config does not change old warnings.

### Where it shows
- **The agent:** its publish reply says the change is outside its lane and that the developer will see the warning.
- **CLI:** `changehop pending` and `changehop show` have an "Outside its lane" section. `changehop log` marks the change `[outside its lane]`.
- **Dashboard:** on a waiting change, box 5 has an "Outside its lane" note, one plain line per folder, with exact file names under Show code. History marks the change. The Agents page lists the lanes and the uncommitted edits in each worktree.
- **`changehop lanes`:** the lanes, config problems, and each worktree's uncommitted edits grouped by lane. It warns when a lane's owner has never published from that branch. It always says that it cannot tell who made the edits.

### Not in this feature
Blocking, or git hooks that refuse commits. Watching files between publishes. The contract check still guesses which code is frontend and backend (DECISIONS #78); it does not use lanes yet.

## FEATURE 4: ANTIGRAVITY, AND ONE ADAPTER PER AGENT (2026-12-22)

Everything agent-specific lives in one adapter per agent, and the core stays neutral. A third agent, Antigravity, is added as an adapter. Existing setups keep working. Done when: an approved change reaches all three agents, and each is tracked separately.

### What an adapter holds
- Its id and display name.
- The MCP config files it writes, in the agent's own format, and its rule file.
- The steps the developer follows after `changehop init`.
- Optionally, environment variables the agent sets: the project folder it gives its MCP servers (Claude Code: `CLAUDE_PROJECT_DIR`), and how to tell that a command runs in the agent's shell, so `changehop approve` refuses it (Claude Code: `CLAUDECODE=1`).

The core, the MCP server, the CLI and the dashboard never name an agent. They get these through `src/adapters/index.ts`, the only list of agents. A test fails if any file outside `src/adapters/` names one.

### Antigravity (per antigravity.google/docs/mcp and /docs/rules, checked 2026-12-22)
- MCP: `.agents/mcp_config.json`, `{"mcpServers": {"changehop": {"command", "args", "env", "cwd"}}}`. There is no `type` field: a `command` means a local stdio server. The developer must trust the workspace before Antigravity starts it.
- Rules: `.agents/rules/changehop.md`, starting with `trigger: always_on` frontmatter (without frontmatter the file is ignored). It holds the same guidance as the other agents. `AGENTS.md` is not used, because other tools read it too.
- Antigravity documents no variable that marks its shell, so only `CHANGEHOP_AGENT` (set in the MCP server's environment) and the interactive-terminal check stop it from approving.

### Several receivers
- An approved change goes to every agent except its publisher. Each one gets it, acknowledges it and skips it on its own.
- `changehop show` lists who handled the change and who has not yet. The dashboard has one "Applied by" step per receiving agent. Approve messages name every receiver.
- `changehop init` sets up every supported agent. `changehop init --agents claude-code,cursor` sets up only those listed.
- An existing two-agent setup changes only when `changehop init` runs again. Then Antigravity's files are added and it is registered. Existing files, data and acknowledgements stay. The new agent receives the approved API so far, grouped by endpoint, like any agent that has not applied it.

## FEATURE 5: SKILL SUGGESTIONS (2026-12-22)

changehop suggests Agent Skills (folders with a `SKILL.md`, per the open standard) that fit this project, taken only from sources the developer approved. For each, it shows what the skill does, where it comes from and which files it would add. It installs one only after the developer says yes in a terminal, and it never runs a skill's scripts. It records which agent has which skill, including skills the agents say they used in published changes. Done when: nothing is installed without the developer's yes.

### Sources
- A source is a git repository URL or a local folder. `changehop skills sources add <location>` asks the developer to confirm, in a terminal and not from an agent's shell, like `changehop approve`. Approved sources are stored in the database, not in a file an agent could edit and commit.
- Git sources are downloaded only by `changehop skills fetch`, into `.changehop/skill-sources/`. git runs with hooks, submodules, LFS filters and symlinks turned off. Folders are read in place. No other command uses the network.

### Suggestions (`changehop skills`)
- changehop reads what it can see about the project: file types, `package.json` dependencies (including package scopes, without the project's own workspace packages), Python dependencies (`requirements*.txt`, `pyproject.toml`), Docker files, CI configs (GitHub Actions, GitLab CI, Jenkins, CircleCI, Azure Pipelines), lockfiles (pnpm, Yarn, Bun, uv, Poetry; none means npm or pip), hosting configs (Vercel, Netlify, Cloudflare), API routes in the backend, and API changes published through changehop. Its database comes from ORM and driver dependencies, the Prisma `provider` and docker-compose images. changehop never reads `.env` files or connection strings for this.
- A skill fits when its name, description or metadata mentions one of those, or a plural of it, or a word for it. For an API: route, endpoint, HTTP, request body, backend. For a frontend: website, browser, UI, accessibility, design system. For CI: CI/CD. For a SQL database: database, ORM, schema migration. A JavaScript skill fits a TypeScript project. Phrases that only look like a fact ("plugin API", "container queries", "express checkout") do not count. The reasons are listed, each with where changehop saw it.
- A skill that mentions the project but is about a stack changehop does not see in it (for example Python and FastAPI, for an Express app) is left out. `changehop skills` counts these, and `--all` lists each one with the stack it is about. Stack names that are also everyday words ("React", "Go", "Express") count only when capitalised mid-sentence or as a part of the skill's name.
  - Stacks are languages, frameworks, databases and ORMs, test runners, CSS frameworks, package managers, CI systems, clouds, and products such as Stripe or Hugging Face. Each has a kind.
  - A skill is kept if it also names the project's own stack of that kind ("Express/Fastify" for a Fastify app), or names three or more of one kind ("all SQL databases"). A stack in the skill's own name is what the skill is about, so it is always left out.
  - Test runners, CI systems, bundlers and API styles are "another stack" only for a project that has one of that kind.
- A skill about a product changehop has no entry for is left out the same way, with the name. changehop treats a word as a product name when it is mixed case (PlanetScale, tRPC), has letters around digits (n8n), or is a ".js" library (Three.js). A capitalised everyday word written alone mid-sentence counts too, but only when it is also a part of the skill's name ("Neon" in `neon-postgres`).
  - The name must look like the skill's subject: it is in the skill's name, in the first sentence, or used twice.
  - A name in a list next to something changehop knows ("Jest, Pytest, JUnit or Vitest") does not count, and nor do the project's own dependencies or general names such as GitHub or OAuth.
- Quality is measured in `eval/bench/skillfit.mjs`. On real skills by other people that no version of the matcher was built from, it scores **37% precision and 82% recall** (154 skills; Feature 5's matcher: 15% and 65%). The earlier version scored 38% and 72% on another 219. In a random real catalog about one suggestion in six fits: most of the rest are about other kinds of work, or about tools for AI agents. Sets the matcher was built from score higher and flatter it (EVAL.md "Leaving out skills about unknown product names").
- For each skill that fits: its name, source and commit, what it does, why it fits, and the files it would add, in which folders and for which agents. It also lists scripts it contains, `!`command`` lines that some agents run when they load a skill, pre-approved tools, and its license.
- Skills that fit nothing are counted (`--all` lists them). Folders changehop cannot install are listed with the reason: no description, an invalid name, symbolic links, too large.

### Install (`changehop skills install <name> [--agents a,b] [--source N]`)
- A person at a terminal only. changehop shows the same details, then asks `[y/N]`. Anything but yes writes nothing.
- Each agent's skill folders come from its adapter:
  - Claude Code: `.claude/skills`.
  - Cursor: `.cursor/skills`; it also reads `.agents/skills` and `.claude/skills`.
  - Antigravity: `.agents/skills`; it also reads the legacy `.agent/skills`.
- changehop picks the fewest folders that reach every agent asked for, and names any other agent that will load the skill too.
- Install copies bytes only. It never overwrites a file, and it runs nothing from the skill.

### Records
- `changehop skills agents` lists, per agent, the skills it loads from this checkout. Each one says whether changehop installed it (from which source and commit), and which of the agent's changes used it.
- `publish_change` takes an optional `skills_used` list. It shows in `changehop pending`, `changehop show`, the dashboard and the Agents page.

## FEATURE 6: VECTOR STORE, ONLY IF NEEDED (2026-12-22)

Measured, not built. See EVAL.md "Feature 6: storage and search benchmark" and `eval/bench/`. Result: **no vector store.**
- changehop's searches are exact lookups by agent, endpoint, status and id. At 1,000 and 10,000 changes they return exactly the right changes (100% precision and recall, nothing unapproved leaked).
- The slow paths (up to 0.25 s for an up-to-date agent at 10,000 changes, 1 s for one that joins late) come from loading every approved change in full, which SQL fixes. Searching is not the cost.
- The C++ engine is not proposed, because nothing needs it. It would become worth proposing for a semantic search over about a million items.

Fixes made after the measurement (DECISIONS #106, #107):
- The reader's view loads only related approved changes, in bulk. At 10,000 changes `get_updates` takes 8 ms for an up-to-date agent and 0.15 s for one that joined late.
- An endpoint is identified by its method and normalised path, so `/users/:id`, `/users/{id}` and `/users/:userId/` are one endpoint.


## PHASE 1: NO SILENT MISSES (2026-12-23)

From ROADMAP.md. changehop must never stay quiet, or say all is well, about something it did not check. Done when: in the demo, renaming `name` to `fullName` without publishing, and renaming a route without publishing, both produce clear warnings and a non-zero exit from `changehop check`.

### Reading the backend (items 2 and 5)
- **What it reads:** backend files are parsed with `@babel/parser`, and routes are found from the syntax tree, so a route written across several lines counts. The forms it reads:
  - `x.get("/path", ...)` and the other methods;
  - `x.route("/path").get(...)`;
  - Fastify's `x.route({ method, url })`;
  - routers mounted with a prefix: Express and Koa `use("/prefix", router)`, Hono `route("/prefix", app)` and Fastify `register(plugin, { prefix })`. This includes routers imported from another file and functions that are handed the app;
  - Next.js file routes: `app/**/route.(js|ts)` exporting `GET`, `POST` and so on, and `pages/api/**`.
- **Response shapes from the code:** for each route, changehop works out the request and response shape from the code itself. It follows the handler through:
  - `res.json(...)`, `res.send(...)`, `reply.send(...)` and returned values, `c.json(...)`, `ctx.body = ...`, and `NextResponse.json(...)`/`Response.json(...)`;
  - variables, functions and object methods, including in imported files. Example: `res.json(store.listUsers())` reads the user objects in `store.js`.
  - Only success responses (2xx or no status) make the response shape. Request fields are the ones the handler reads from the body.
- **Where it stops:** at values it cannot follow, such as a database library, an unknown function or a spread of something unknown. Such a route's shape is "could not verify", with the reason.
- **What it cannot read is listed:**
  - backend files changehop cannot parse, and route-like calls it cannot read (decorators, a method name or router it cannot resolve);
  - routes whose path is computed;
  - routers that are never mounted where changehop can see;
  - Next.js API routes that handle every method in one function.

### Unpublished changes (item 1)
- **API snapshots:** changehop records what the API looked like in the code at three moments:
  - at `changehop init`;
  - at each publish, for the endpoints that change lists;
  - when you run `changehop accept`, which says "these differences are fine, nothing needs publishing". Only a person at a terminal can run it.
- **The comparison:** an endpoint has an unpublished change when its route, response fields or request fields in the code now differ from the newest snapshot that covers it. Rejected changes don't cover anything. Each worktree is compared with snapshots from its own branch, or from the newest snapshot whose commit is in its history.
- **What is reported:**
  - a route that was added;
  - a route that was removed or renamed;
  - fields added or removed in a response or request;
  - "could not tell": a backend file changed that feeds a route whose shape changehop cannot read, or a changed backend file whose effect changehop cannot follow.
  - With no snapshot for a branch yet, changehop takes one and says that changes made before then were not seen.
- **Where it shows:**
  - `changehop pending`, `changehop log` and the dashboard show it for every worktree of the repository.
  - `changehop check` shows it for its own worktree.
  - Nothing needs to be published first.

### `changehop check` (items 2 and 3)
- **Field names:** checked against the shapes read from the backend code, and against the newest approved change. Problems from the code say "the backend code does not send it"; problems from the approved change say what they do today.
- **Could not verify:** a call whose endpoint's shape could not be read from the code, and that has no approved shape either, is listed under "Could not verify" with the reason.
- **Exit codes:**
  - `0` only when everything was verified and nothing is wrong;
  - `1` when there are problems or unpublished changes;
  - `2` when there are no problems but something could not be verified.

### Stop hooks (item 4)
- **What `changehop init` installs:** a hook that runs when the agent is about to stop. It is checked against each agent's docs (DECISIONS):
  - Claude Code: `Stop` in `.claude/settings.local.json`;
  - Cursor: `stop` in `.cursor/hooks.json`;
  - Antigravity: `Stop` in `.agents/hooks.json`.
- **What the hook does:** it runs `changehop hook stop --agent <id> --worktree <dir>`, which reads the agent's hook input on stdin. When the worktree has unpublished API changes, or backend changes changehop could not judge, it asks the agent once to publish them, or to tell the person why not. Replies:
  - Claude Code `{"decision":"block","reason"}`;
  - Cursor `{"followup_message"}`;
  - Antigravity `{"decision":"continue","reason"}`.
- **No loops:** it asks again only when the unpublished changes are different (table `hook_prompts`, migration 11, per agent and worktree). It never asks while the agent is already continuing because of a hook (`stop_hook_active`, `continuationActive`, `loop_count` > 0). Cursor's entry also has `loop_limit: 1`. It does not ask when the run was aborted or cancelled (Cursor `status`, Antigravity `terminationReason`).
- **Failures:** bad input, or code changehop cannot read at all, give exit 1 and a message on stderr. All three agents treat that as no answer (fail open), so the agent stops normally.
- **Existing hooks are kept.** changehop adds or replaces only its own entry (a command running `changehop.js" hook stop`). A hook file that is not a JSON object is refused, not overwritten.

### Approved but not picked up (item 6)
`changehop pending`, `changehop log` and the dashboard list, per agent, the approved updates it has not acknowledged, with how long ago each was approved. An agent that has never connected is shown as such.

### Pending changes stay with the person (item 7)
- **What an agent's shell can see:** in a shell that is an agent's, or that has no terminal on its input, the CLI shows no content of pending changes: not their summary, endpoints, shapes or files.
  - This covers `changehop pending`, `changehop show` and `changehop log`.
  - It still shows how many are waiting, and says why the rest is hidden.
- The dashboard already refuses to start in such a shell.

### Approval passphrase (item 8)
- **Setting it:** optional. `changehop passphrase set`, run by a person at a terminal, derives an Ed25519 key from the passphrase with scrypt. It stores only the public key and the salt.
- **What it changes:** when it is set:
  - `changehop approve` and the dashboard ask for the passphrase and sign each approval. The signature covers the change's id, content and approval time.
  - Only changes with a valid signature reach other agents or count as the contract.
  - An approval written straight into the database, or a change edited after approval, is not delivered. `changehop pending` and the dashboard warn about it.
- **When it is first set:** changes that are already approved are signed then, after you confirm. Approvals that already did not hold stay unsigned.
- **Where the key is kept:** in the database (table `approval_key`, migration 10) and in `~/.config/changehop/approval-keys.json`, keyed by the database's path (`CHANGEHOP_KEYS_DIR` overrides the folder). Either copy keeps the passphrase on; the file wins. If the file cannot be read, changehop says so instead of treating the passphrase as off.
- **Commands:** `changehop passphrase` (status), `set` (changing needs the current one), `off` (needs the current one; approvals that did not hold go back to pending first). `changehop approve <id>` on a change marked approved whose approval does not hold shows it and signs it after you confirm.
- **Warnings:** `changehop pending`, `show`, `log` and the dashboard's Waiting page list "Approvals that do not hold".
- **Limits:** the README states what this does not protect against.

### Audit (item 9)
Every place that was quiet or said "all is well" without checking is listed in DECISIONS.md (#125) and fixed. A publish check that could not run is stored as a warning of kind `not-checked` (migration 12). Agents see it under "Not checked", and the person sees it with the change's other warnings.

## PHASE 2: WHAT I ASKED VS WHAT THE AGENT DID (2026-12-23)

Goal: for each thing the person asked an agent, the person sees what the agent says it did, what git confirms changed, and the work that matches no request. They see all of it without reading code.

### Requests: what the person asked
- **A request** is one prompt the person gave one agent, with an id like `q3`. It stores:
  - the agent;
  - the worktree;
  - the text;
  - the source (`hook` or `typed`);
  - the agent's conversation id when a hook gives one;
  - the time;
  - a git tree of the whole worktree at that moment, untracked files included. changehop writes it with a temporary copy of the index, so the real index is never touched.
- **Consent:** capturing prompts is off until the person runs `changehop capture on`, in a terminal, and confirms. That command installs the prompt and edit hooks for every agent and records the consent. `changehop capture off` removes the hooks and the consent. `changehop capture` says which it is. Hook commands left behind do nothing while consent is off. `changehop init` installs them only once capture is on, for example in a new worktree.
- **Captured through hooks** (each checked against the agent's docs on 2026-12-23):
  - **Claude Code:** `UserPromptSubmit` (`prompt`, `session_id`). It answers with `hookSpecificOutput.additionalContext`, which tells the agent the request id.
  - **Cursor:** `beforeSubmitPrompt` (`prompt`, `conversation_id`). It always answers `{"continue": true}`. Cursor has no way to add context to a prompt, so Cursor learns the id from `get_updates`.
  - **Antigravity:** `PreInvocation` (`lastUserInput`, `conversationId`). It fires before every model call, so changehop records a prompt only when it differs from the last one recorded for that conversation. It answers `{}`, or `injectSteps` with a `systemMessage` naming the id when it records one.
- **Typed in:** `changehop request add --agent <id> "text"`, or the form on the dashboard's Requests page, for an agent with no hook or capture off.
- **Kept local, scanned for secrets:** each request's text is checked with the same patterns as published changes, plus the `.env` values. Anything that matches is replaced with `[removed: looked like …]` before it is stored. The request is marked as edited, so the person knows.
- **A hook never blocks the person's prompt.** Errors exit 1, which every agent treats as "go on".

### Files each agent changed
- **Edit hooks**, installed with capture, record each file an agent edits, with the time and that agent's latest request:
  - Claude Code: `PostToolUse` with matcher `Write|Edit|MultiEdit|NotebookEdit`, `tool_input.file_path`;
  - Cursor: `afterFileEdit` (`file_path`);
  - Antigravity: `PostToolUse` with matcher `write_file|edit_file`, `toolCall.args.Path`.

  Edits made through shell commands are not seen by these hooks. Git still sees them.
- **Git:** for each request, the files that changed in the worktree between its tree and the next request's tree, or now. Only files git does not ignore.

### What the agent says it did
- **The MCP tool `report_work`** takes `items: [{ did, files, request }]`:
  - `did`: one sentence in plain English;
  - `files`: the files it changed for it;
  - `request`: the id it serves, or `null` if nobody asked for it.

  `did` is scanned for secrets; a match refuses the report, and nothing is stored. Each item's files must be inside the worktree. A request must be one of this agent's.
- **The reply** says, per item, which files git confirms changed and which it does not. It lists the files git shows changed since the agent's requests that no item mentions, and asks for them to be reported too.
  - An item with no request is flagged as not asked for only when changehop had recorded what was asked (DECISIONS #139).
- **`get_updates`** ends with the agent's open requests and their ids (asked, and no work reported yet), and asks it to call `report_work` when it finishes. The rules installed by `changehop init` say the same.
- **The stop hook** also asks once, per set of files: when files changed since the agent's latest request and it has not reported since, it asks for `report_work`.

### What the person sees (CLI `changehop requests`, dashboard "Asked" page)
- **Per agent, newest request first:** the request text, then:
  - **The agent says:** each item, with its files;
  - **Git confirms:** which of those files changed after the request; a file the agent named that git shows unchanged is marked "git shows no change".
- **Flags:**
  - **Not part of any request:** items the agent reported with `request: null`.
  - **Changed, but the agent did not say why:** files git shows changed in a request's window that no item of the agent's names.
    - Attribution: when only one agent has requests in a worktree, its window's changes are its own; the person may also have edited them, and the page says so.
    - When several agents share a worktree, a file is the agent's only if its edit hook recorded the edit. Other changed files are listed as "changed in this checkout; changehop cannot tell by whom".
  - **No work reported:** a request with no item and no change in git, once a newer request exists or the agent reported since.
- **In an agent's shell** (the same test as for pending changes), `changehop requests` shows how many requests there are and the flags, but not what the person asked. What the person asked one agent is not for the others.
- **The Waiting page** shows a short "Work nobody asked for" section with the first two flags, linking to the Asked page. The Asked page also has a form to type a request in. That is the "done when": the extra change shows without reading code.
- What the agent claims (its items) and what git confirms are always shown apart, never merged.

### Storage
Migration 13 adds:
- `requests`;
- `work_reports` (with the tree at report time);
- `work_items`;
- `file_edits`;
- `settings` (the capture consent).

Request text stays in `.changehop/changehop.db`, which is git-ignored. Nothing is sent anywhere.

## PHASE 3: HANDOFF AND PROJECT MAP (2026-12-23)

Goal: a fresh agent starts from a short brief that points to the right files, instead of reading the whole project. It can ask for more.

### What may go into a brief (the approval rule)
Nothing reaches an agent without the person's approval. A brief therefore contains only:
- facts changehop reads from the code and git itself: routes, shapes, files, branch;
- approved changes;
- the person's own decisions;
- the calling agent's own requests.

Other agents' pending changes, reports and requests stay out. The exception is `changehop handoff`, where the person reads the brief and says yes before the agent gets it.

### The brief (`get_context`, and `changehop handoff`)
Short (about 100 lines at most). It points to files and lines and does not paste code. Sections:
1. **Where:** repository, branch, commit, and the number of uncommitted files.
2. **What is built:**
   - the stacks changehop recognises (backend framework, frontend);
   - the number of routes and frontend API calls;
   - the last approved changes (id and summary).
3. **API map, from the code:** one line per route: method, path, `file:line`, and the response shape, cut to 100 characters. Up to 40 routes; past that it says how many more there are.
4. **Key files:** up to 12, each with its line count and why it matters:
   - routes;
   - data that handlers use (`backend/store.js`: used by GET /api/users…);
   - frontend files with API calls, with their lines;
   - `package.json`, schema or migration files, `.env.example` (names only).

   With a `task`, files and routes that match its words come first, under "Most relevant to your task".
5. **Decisions and reasons:** the person's decisions, and the reasons and decisions of approved changes, newest first, up to 10.
6. **Beyond the API:** the approved database, type, dependency and environment-variable items, up to 10.
7. **Unfinished work** (the calling agent's own):
   - its open requests;
   - how many changes are waiting for approval;
   - unpublished backend changes in its worktree;
   - approved updates it has not applied;
   - uncommitted files.
8. **Ask for more:** how to call `get_context` for a section, one endpoint or one file.

### `get_context` (MCP tool)
- **Arguments** (all optional): `task` (what the agent is about to do), `section` (`api`, `files`, `decisions`, `work`, `changes`: that section in full), `endpoint` (`"POST /api/orders"`), `file` (`"backend/store.js"`).
- **`endpoint`:**
  - where the handler is (file and lines);
  - the request and response shapes from the code;
  - the last approved shape;
  - the frontend lines that call it;
  - the files the handler uses.
- **`file`:**
  - its line count;
  - the routes defined in it, or the routes whose handlers use it;
  - the frontend calls in it;
  - the approved changes that listed it;
  - the decisions that name it.
- **Handoffs:** when a handoff from the person is waiting for this agent, the first call returns it, prefixed "Handoff from the person", and marks it picked up. `get_updates` says when one is waiting.

### `changehop handoff <agent> [--from <agent>] [--task "..."]`
- **Who can run it:** a person at a terminal (`requirePerson`).
- **What it does:**
  1. It builds the brief for `<agent>`.
  2. With `--from`, the brief adds what the person asked that agent, what it reported, and its unfinished work. These are the claims that only a handoff may pass on.
  3. It prints the brief and asks "Give this brief to Cursor? [y/N]".
  4. On yes it stores the brief (table `handoffs`) and prints what to say in a fresh chat: "Call the changehop get_context tool and continue from the handoff."
- **Secrets:** the brief is passed through `redactSecrets` before it is stored.

### Decision log
- **The person:** `changehop decision add "Use integer cents for money" --why "No float rounding" [--files a,b]`, and `changehop decisions`.
- **Agents:** a `decisions` field in `publish_change` (`[{decision, why}]`). These reach other agents only when the change is approved.
- **What briefs use:** the person's decisions; approved changes' decisions and reasons. Table `decisions`: `by` = `person`, or the change it came with.

### Updates beyond APIs
`publish_change` takes these optional lists. `endpoints` may be empty when at least one of them is given.
- `schema`: `[{table, change, breaking}]`. `change` is a plain-English description of the database change.
- `types`: `[{name, file, shape, breaking}]`, for shared types.
- `dependencies`: `[{name, action: added|removed|changed, version?, why?}]`.
- `env`: `[{name, action: added|removed|renamed, renamed_from?, why?}]`.
  - Names only: a name must look like `STRIPE_SECRET_KEY`.
  - Anything with `=` or a value is refused.
  - The text is scanned for secrets and `.env` values, like every field.

They are stored in `change_items` and shown wherever endpoints are:
- `changehop pending` and `show`;
- the dashboard;
- `get_updates` and `get_details`.

A breaking item makes the change breaking. A change with no endpoints is never dropped as "no net change", merged as a draft, or replaced by a later change. The approval signature covers the items (DECISIONS).

**Publish check:** new warnings of kind `unlisted` for:
- dependencies added or removed in a changed `package.json`;
- environment variable names newly read in changed code (`process.env.X`, `import.meta.env.X`, `os.environ["X"]`, `os.getenv("X")`) or added to `.env.example`;
- changed schema or migration files (`*.sql`, `schema.prisma`, `migrations/`);

each when the change does not list them.

### Storage
Migration 14:
- `change_items`, `decisions` and `handoffs`;
- `change_warnings` rebuilt to allow kind `unlisted`.

### As built (differences from the plan above)
- `endpoints` is optional in the tool schema and defaults to an empty list. Leaving it out with no other items gives "Missing field: endpoints (…; for a change with no API endpoints, list schema, types, dependencies or env items instead)".
- `get_context` takes one of `section`, `endpoint` or `file` at a time.
- In the brief, uncommitted files that only hold changehop's setup (agent configs, rules, hooks, the `.gitignore` line) are counted apart, not listed as unfinished work.
- The `unlisted` warning is skipped when git can only compare with an empty repository.
- There is no `record_decision` tool: agents send decisions with `publish_change`, so a person approves them with the change.


## PHASE 4: DELIVERY AND CONTROL (2026-12-23)

Goal: the person hears about a waiting change without watching a terminal, and an approved update reaches the other agent at its next task without anyone asking.

### Desktop notification when a change is waiting
- **When:** each publish that leaves a change waiting for approval sends one notification. A dropped change sends none. A change that absorbed earlier drafts sends one, for the newer change.
- **Text:**
  - title: "changehop: a change is waiting";
  - body: "c3 from Claude Code (breaking): <summary, cut at 120 characters>. Review it with changehop pending or the dashboard."

  Summaries already passed the secret check.
- **How:** on this computer only, with no service.
  - macOS: `osascript` (`display notification`), with the text passed as arguments, never pasted into the script.
  - Linux: `notify-send`.
  - Windows: not yet. `changehop notify` says so.
  - `CHANGEHOP_NOTIFY_COMMAND`: a program run with the title and the body as its two arguments, without a shell. This is for tests and other systems.
- **The run:** synchronous, with a 3-second limit. The result is kept in `settings` (`notify_last`: time, ok or the error).
- **Control:** `changehop notify` shows whether it is on, how it notifies here, and the last result. `changehop notify on|off`. `changehop notify test` sends one. It is on by default.
  - The publish reply never claims the person was notified.
  - When the last notification failed, `changehop pending` says so.
- **Tests:** the runs never notify for real. test/setup.ts sets `CHANGEHOP_NOTIFY_COMMAND` to `true`.

### The dashboard refreshes by itself (no JavaScript)
- **Pages with nothing to type in:** a page whose HTML has no text or password field and no textarea gets `<meta http-equiv="refresh" content="5">`. Examples: Waiting with nothing waiting, History, Agents, and one change's page once it is decided.
- **Pages with a form:** a full reload would lose what the person typed, so these get a small live strip instead. It is an `<iframe>` of `/live?since=<state>&page=<path>`, which refreshes itself every 5 s.
  - Its text is "Up to date (checked 14:02:10)", or "New since this page loaded: 1 change waiting. Reload" (a link with `target="_top"`).
  - The state token covers the newest change, the pending count, the newest decision on a change, the acks, the newest request, report and decision. Code-only differences (unpublished backend changes) are not in it; a reload shows them.
- **Headers:** only `/live` may be framed, by this origin (`frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`). Pages allow `frame-src 'self'`. `script-src` stays absent. `page` must be a dashboard path starting with "/".

### Updates delivered by hooks at session and task start
- **The hook:** a new neutral command, `changehop hook deliver --agent A --worktree W`.
- **What it delivers:** exactly what `get_updates` would give the agent now (approved updates only), headed "Approved updates from other agents are waiting for you (delivered by changehop's hook, so you did not need to ask)…", and ending "apply each, then call ack_update with its id". It also says when a handoff is waiting.
- **Limits:** at most 8,000 characters. Past that it lists the ids and says to call get_updates.
- **Once:** delivered once per agent, session and set of update ids (the `hook_prompts` fingerprint). The same updates are not repeated in the same session, and a new session gets them again until they are acknowledged.
- **What is recorded:** each delivery goes in `deliveries` (agent, change, time). "Approved but not picked up" then says "its hook delivered it at 14:02; not acknowledged yet". Delivery never acknowledges.
- **Where each agent gets it** (docs checked 2026-12-23):
  - **Claude Code:** `SessionStart` (every source) and `UserPromptSubmit`. It answers with `hookSpecificOutput {hookEventName, additionalContext}`. The prompt text in the input is ignored, never stored.
  - **Cursor:** `sessionStart` answers `{additional_context}`; the docs call it fire-and-forget. `postToolUse` answers `{additional_context}` after the first tool call of a task. `beforeSubmitPrompt` cannot add context, so delivery mid-session waits for the agent's first tool call. Said in the README.
  - **Antigravity:** `SessionStart` and `PreInvocation` answer `injectSteps [{systemMessage}]`, under the hook name `changehop-deliver`. `PreInvocation` fires before each model call, so the once rule keeps it to one delivery per conversation.
- **Control:** `changehop delivery on|off` (on by default). Off removes the hooks, and hooks left behind print nothing. `changehop init` installs them while delivery is on. The delivery hook is separate from capture: it never records the prompt.

### The contract check uses lanes
- **When it applies:** `changehop check` without `--frontend` or `--backend`, with lanes in `changehop.config.json`.
- **Which lanes are backend:** a lane with server code in it (`looksLikeServerCode`) is backend, and every code file in it is backend. Code files in other lanes are frontend. Files in no lane are sorted as before.
- **When it does not apply:** if no lane has server code, or no other lane has code, the lanes do not decide.
- **The report says how files were sorted:** "Backend and frontend from lanes in changehop.config.json: backend = claude-code (backend), frontend = cursor (frontend)."

### Storage
Migration 15: `deliveries (agent_id, change_seq, delivered_at)`.

### As built (differences from the plan above)
- **Lanes are sorted by agent, not by folder.** One agent's folders are all backend or all frontend. An agent counts as backend when more of its code files look like server code than make API calls to this app. A frontend lane that holds a mock server (an `app.get(...)` for tests) stays frontend, which is the case the plan was for. When the lanes do not split agents into backend and frontend, the report says: "The lanes in changehop.config.json do not separate backend from frontend, so files were sorted by their code."
- **The line reads** "Backend and frontend from the lanes in changehop.config.json: backend = claude-code (backend), frontend = cursor (frontend)." It appears in `changehop check` and on the dashboard's Check page, which uses the lanes too. Snapshots of the backend's API (`changehop accept`, unpublished differences) are not sorted by lanes, so turning lanes on does not make old snapshots look changed.
- **Cursor's session id** is `session_id`, or `conversation_id` when that is missing. If one Cursor task ever sends different values on different events, it can get the same updates twice. That is harmless, because delivery never acknowledges.
- **Fixed while building:** `changehop accept` treated an error message from taking the snapshot as success. It now stops with that message. This fix has no test of its own.

## PHASE 5: ANY AGENT (2026-12-23)

Goal: adding an agent takes one adapter file and no core change. Agents with no adapter can still connect. A Codex adapter is added and marked untested.

### Adapters are found, not listed
- `src/adapters/index.ts` loads every module in its own folder whose default export is an adapter (it has `id`, `displayName` and `install`). Helper modules have no default export.
- Order: the adapter's `order` number, then its id. Claude Code is 10, Cursor 20, Antigravity 30, Codex 40.
- **The "done when" test.** A copy of the built changehop gets one new adapter file, written by the test. Nothing else in the copy changes. In a new repository, that copy's `changehop init --agents <new id>` must:
  - write the new agent's config;
  - register it;
  - start an MCP server that answers `ping` as that agent;
  - pass on an approved change from another agent through `get_updates`;
  - run the new agent's deliver hook.

  The neutral-core test (no agent names outside `src/adapters`) now reads its word list from the loaded adapters, so it covers new ones.

### Adapter interface additions (made once now, so a future agent needs none)
- `order?: number`, described above.
- `untested?: true`: `changehop init` prints "Codex: untested. changehop has not been tried with a real Codex; tell me what fails." and the help lists the agent as "codex (untested)".
- `optIn?: true`: a plain `changehop init` does not set this agent up. It is set up when listed (`changehop init --agents codex`), and refreshed by later plain `changehop init` runs once it is registered.
- `editPath` may return several paths, for agents whose edit hook gives a patch rather than one file.

### Agents without an adapter: `changehop connect <id> [--name "Name"]`
- **The id:** lowercase letters, digits and dashes, 2 to 32 characters. If the id belongs to an adapter, it says "Use `changehop init --agents <id>`".
- **What it does:**
  - registers the agent, so `CHANGEHOP_AGENT=<id>` is accepted;
  - writes changehop's rules into `AGENTS.md`, in a marked section (`--no-rules` skips this). Many agents read that file.
- **What it prints, to paste into the agent's own MCP settings, since changehop does not know where those live:**
  - the `mcpServers` JSON entry;
  - the same entry as TOML;
  - the bare command and environment (`CHANGEHOP_AGENT`, `CHANGEHOP_WORKTREE`).
- **What it says such an agent cannot do:**
  - there is no stop reminder, no delivery at task start, and no request capture, because changehop knows none of its hooks;
  - changehop cannot tell its shell from yours, so `changehop approve` cannot refuse it (the passphrase still protects approvals);
  - it gets updates only when it calls `get_updates`, which the rules tell it to do at the start of each task.
- **Running it again** changes nothing, except that `--name` updates the name. It runs from any shell, as `changehop init` does.

### Codex adapter (untested, opt-in)
Docs checked 2026-12-23 at learn.chatgpt.com/docs, where developers.openai.com/codex now redirects.
- **MCP:** `.codex/config.toml`, with a `[mcp_servers.changehop]` table (`command`, `args`, `env`).
  - It is written between `# changehop:start` and `# changehop:end` comment lines, and the rest of the file is kept. An unmarked `[mcp_servers.changehop]` is refused.
  - Codex loads project `.codex/` files only in trusted projects. The docs do not say outright that a project file may define MCP servers. If `/mcp` does not list changehop, the README gives the `codex mcp add` line.
- **Rules:** a marked section in `AGENTS.md`. Codex reads at most 32 KiB of AGENTS.md text in total.
- **Hooks:** `.codex/hooks.json`, in Claude Code's group format, with the timeout in seconds.
  - **Stop:** answers `{"decision":"block","reason"}`, and is skipped while `stop_hook_active` is set.
  - **Delivery:** `SessionStart` and `UserPromptSubmit` answer `hookSpecificOutput.additionalContext`. Codex shows at most about 2,500 tokens of one hook message, and delivery's 8,000-character cap stays under that.
  - **Capture:** `UserPromptSubmit` gives `prompt` and `session_id`. For edits, `PostToolUse` with the matcher `apply_patch` gives the patch in `tool_input.command`; the paths come from its `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move to:` lines.
  - Codex runs a new hook only after the person reviews it in `/hooks`, and only in a trusted project.
- **Skills:** `.agents/skills`.
- **Agent shell:** the docs name no variable that marks Codex's shell, so none is checked. This is said in the README.

### Docs: `ADAPTERS.md`
- **The neutral format:**
  - what an agent sends (`publish_change`, `report_work`, `ack_update`) and what it gets back (the `get_updates` text and the delivered text);
  - the environment (`CHANGEHOP_AGENT`, `CHANGEHOP_WORKTREE`, `CHANGEHOP_ROOT`);
  - the hook protocol: `changehop hook stop|prompt|edit|deliver --agent A --worktree W`, with the agent's JSON on stdin, and the adapter choosing what goes to stdout.
- **The adapter interface,** field by field, with a short example adapter.
- **A checklist:** check the agent's docs and write the date in comments, add tests, and run the neutral-core test.

### Storage
None.

### As built (differences from the plan above)
- **`changehop connect` works in a fresh repository.** It does what `changehop init` does when no agent is listed: it creates the database, ignores `.changehop/` in git and takes the first API snapshot. Then it registers the agent.
- **Hook errors:** a failing hook exits with code 1 and explains on stderr. Claude Code, Cursor and Antigravity treat that as no answer. Codex's docs do not say what a non-zero exit does for most events. ADAPTERS.md says so, and asks anyone adding an agent to check this.
- **Printed help:** `init` lists "claude-code, cursor, antigravity; codex (untested) only when listed".

## PHASE 6: ANY LANGUAGE, AND AGENTS THAT RUN BY THEMSELVES (2026-12-23)

Three parts, built in order. Each starts only once the one before passes. B and C get their full spec before they are built, once A passes.

### A. Any language

**What changehop reads.** changehop reads JavaScript and TypeScript (routes, shapes, calls). For every other language it relies on git and on the person's own commands, and it says so instead of guessing.

**Changed code in languages changehop cannot read.**
- Snapshots (`init`, `publish`, `accept`, `first-look`) also record a hash of each "API-looking" code file in another language. Test files are left out. A file looks like API code when either:
  - its text has a route or handler pattern: Python `@app.get(` and `@router.post(` (FastAPI and Flask), Django `path(`, Go `HandleFunc(` and `.GET(`, Java and Kotlin `@GetMapping` and `@RequestMapping`, C# `[HttpGet` and `MapGet(`, Ruby `get '/'` in routes, PHP `Route::get(`, Rust `#[get(` and `.route("`, Elixir `get "/"`;
  - a folder in its path is named `api`, `routes`, `controllers`, `handlers`, `models`, `schemas`, `serializers`, `dto` or `migrations`.
- `findUnpublished` compares those hashes with the snapshot, in the same way it compares backend files. A file a later publish listed, with the same hash, is covered. The item reads: "backend/app.py changed (Python). changehop cannot read Python, so it cannot tell whether the API changed. If it did, publish it; if not, `changehop accept`."
  - It then appears wherever unpublished changes do: the stop hook (once per set), `changehop pending`, `changehop check` and the dashboard.
  - At most 10 files are named; the rest are counted.
- Snapshots from before this phase have no hashes. Nothing is compared until the next snapshot, so there are no false alarms.

**The person's commands.**
- **Kinds:** `test`, `build`, `typecheck`, each optionally for one folder (`--in backend`). A command runs in its folder, at the worktree root by default, and **covers** the files under that folder.
- **`changehop commands`** lists them.
- **`changehop commands detect`** suggests commands and asks `[y/N]` for each. In a terminal that cannot answer, it only prints them. Only confirmed commands are stored. It looks at the root and each top-level folder:
  - `package.json` scripts `test`, `build`, `typecheck` / `type-check` / `tsc`, run with the package manager its lockfile names. With a `tsconfig.json` but no such script, it suggests `npx tsc --noEmit`.
  - Python: `pyproject.toml` / `pytest.ini` / `setup.cfg` / `tox.ini` suggest `python -m pytest`, and a mypy config suggests `mypy .`.
  - Go: `go.mod` suggests `go test ./...`, `go build ./...` and `go vet ./...`.
  - Rust: `Cargo.toml` suggests `cargo test`, `cargo build` and `cargo check`.
  - Ruby: a `Gemfile` with `spec/` suggests `bundle exec rspec`.
  - Java and Kotlin: Maven suggests `mvn -q test`; Gradle suggests `./gradlew test` and `./gradlew build`.
  - `Makefile`: the targets `test` and `build`.
- **`changehop commands set <kind> "<command>" [--in <folder>] [--timeout <seconds>]`** shows the command and asks `[y/N]`. `changehop commands remove <kind> [--in <folder>]` removes one.
- **Person only:** setting, detecting and removing use `requirePerson`, so an agent's shell is refused. Automatic mode (part C) will run these commands without asking.
- **Storage:** commands live in the database, not in a repository file, so an agent editing a file cannot change what changehop runs.

**`changehop verify`.**
- **The run:** each confirmed command, one after another, with `sh -c`, in the current worktree. Each has a time limit (600 s by default).
- **For each command:** passed or failed (exit code, or "stopped after 600 s"), its time, and on failure the last 30 lines of output.
- **Coverage:** the files changed on this branch are listed. On a branch other than the main one, that means since the merge base with it; on the main branch, uncommitted changes. A changed file under no command's folder is reported as **"could not verify"**: "frontend/app.dart: no command runs in frontend/, so changehop could not verify it."
- **Exit code:** 0 when everything passed and is covered, 1 when a command failed, 2 when nothing failed but something could not be verified (no commands, or files not covered).
- **The record:** each run is stored in `verify_runs`, with the worktree, branch, commit, worktree tree, time and per-command results. The output tail is stored with secrets removed (`redactSecrets`).
- Any shell may run it, agents included, because it runs only confirmed commands.

**Where it shows.**
- **`changehop pending` and `changehop show`:** for a change whose files include a language changehop cannot read, one line:
  - "Your commands on this code: test (backend/) passed 2 min ago", when the latest run matches the change's tree;
  - or "not run on this code yet: run `changehop verify`";
  - or "no command covers backend/: could not verify".
- **`changehop check`:** "changehop reads JavaScript and TypeScript only. Not read: 12 Python files in backend/." This is followed by which commands cover them, or "could not verify".

**Storage.** Migration 16:
- `project_commands (kind, folder, command, timeout_sec, confirmed_at, PRIMARY KEY (kind, folder))`;
- `verify_runs (id, worktree, branch, git_commit, tree, started_at, finished_at, ok, results)`.

### B. Run the other agent (to be detailed before building)
After an approved change, changehop starts the affected agent's official CLI in non-interactive mode. The agent gets a short brief, on its own branch and worktree. changehop then runs the person's commands and reports. Each vendor's docs and terms are checked first, and the person sees the cost before the first run.

### C. Manual and automatic modes (to be detailed before building)
Manual is the default. Automatic mode approves ordinary changes by rules in code, and still asks about risky ones. It limits runs and time, logs every decision, and has a stop command and an undo. It never merges into the main branch.

### A as built (differences from the plan above)
- **Python commands use `python3`** (`python3 -m pytest`), because macOS has no `python` outside a virtual environment.
- **A command with a secret is refused** by `changehop commands set`, because commands are stored in the database.
- **`changehop commands detect` in an agent's shell, or where nobody can answer,** prints each suggestion as the `changehop commands set …` line for the person to type, and saves nothing.
- **Coverage in `pending` counts test files too.** They are code changehop cannot read, so whether a command covers them still matters.
- **`changehop check`** exits with 2 when code changehop cannot read is not covered by any command.
- **A command that runs past its time limit** is killed with SIGKILL. Processes it started in the background may outlive it.

### B. Run the other agent (detailed 2026-12-24, before building)

**Docs and terms checked 2026-12-23:**

| Agent | Command-line tool and mode | Terms | What changehop does |
| ----- | -------------------------- | ----- | ---------------- |
| Claude Code | `claude -p` (`--output-format json`, `--permission-mode acceptEdits`, `--mcp-config`, `--strict-mcp-config`, `--max-budget-usd`), checked against `claude --help` 2.1.350 | Scripting your own CLI is allowed. Third-party products may not route work through Pro/Max/Ultra logins on their users' behalf, and changehop may count as one once shipped. | **Runs only when `claude auth status` reports an API key** (`api_key` or `api_key_helper`), the person's choice on 2026-12-24. With a subscription login it refuses and says why. |
| Cursor | Docs now redirect to "Grok Build". The CLI name and headless flags could not be confirmed, and it is not installed here. | Silent on automation. | **Not run**, the person's choice on 2026-12-24. changehop says it cannot start Cursor yet. |
| Antigravity | `agy -p` (`--output-format json`, `--print-timeout`, `--dangerously-skip-permissions`) | Explicitly allows "using the Antigravity CLI in headless mode" from another harness. | Runs. **Untested** (not installed here). |
| Codex | `codex exec` (`--sandbox workspace-write`, `-C`, `--json`, `-o`) | The docs encourage scripted use. The terms do not address a local tool. | Runs. **Untested**. |

**Adapter interface:** an optional `runner`, which gives:
- the program name;
- an `auth(env)` check. It runs the CLI's own status command and returns only the login kind, never the account;
- `command(brief, ctx)`, which builds the argument list;
- `parse(stdout)`, which returns `{ok, summary, costUsd?}`;
- a cost note and a terms note.

The core stays neutral.

**`changehop run <agent> [<change id>]`:** for the person only. The change defaults to the newest approved change that agent has not acknowledged.
1. **Refusals, each with the reason:**
   - the agent has no runner;
   - its program is not on PATH;
   - its login is not allowed (Claude Code: an API key is needed);
   - the change is not approved, or is the agent's own.
2. **The plan, before anything starts:**
   - the branch `changehop/<agent>-<id>` (with `-2`, `-3`… if it is taken), and the worktree path;
   - the exact command line;
   - the brief;
   - the time limit (`run_timeout_sec`, default 1,200 s);
   - Claude Code's budget (`run_budget_usd`, default 2.00, passed as `--max-budget-usd`);
   - the cost note, which says whose credits or plan limits it uses.

   The first run of each agent in a project also shows the terms note and asks for `yes`. Every run asks `[y/N]`.
3. **The worktree:**
   - It goes under `~/.changehop/worktrees/<repo>-<hash>/<branch>`, outside the repository, so the person's own test tools never pick it up.
   - The branch starts at the code the change was published from: its commit, or, when the publish had uncommitted edits, a new commit with that tree and the publish commit as parent ("changehop: c1 as published").
   - changehop runs its own `init` there for that agent, so the agent gets changehop's MCP server and rules for that worktree.
4. **The run:**
   - The agent's CLI starts in that worktree, in its own process group, without `CHANGEHOP_*`, `CLAUDECODE` or `ANTHROPIC_*` variables. The exception is `ANTHROPIC_API_KEY`, which is passed through untouched for Claude Code, because its CLI needs it.
   - It is killed when the time limit is reached.
5. **The brief,** at most 8,000 characters. It covers:
   - "The person approved this change from <agent> and asked changehop to have you apply it";
   - the update in the same format as `get_updates`;
   - "Work only in this folder, on this branch. Do not merge, push or switch branches";
   - "Change your code to match, then call ack_update with <id>".
6. **After the agent exits:**
   - changehop commits everything left in the worktree to the branch (`changehop run r3: <agent> applied c1`). The person's git hooks run. If the commit fails, the changes stay uncommitted and the report says so.
   - It runs the person's commands there, with `runVerify` measured from the branch start.
7. **The report:**
   - the agent's result and its cost, when the CLI reports one;
   - the files changed on the branch;
   - each command's result, and "could not verify";
   - the next step: `git diff <base>..changehop/<branch>`, merging yourself, or `changehop run --clean <run>`.

   changehop never merges or pushes.
8. **The record:** an `agent_runs` row for every run (migration 17), with:
   - id `r<n>`, the change, the agent, the branch, the worktree, the base commit and the start and end times;
   - the status: `done`, `failed`, `timeout` or `refused`;
   - the agent's exit code, its cost, a summary, the verify run and the commit.

   `changehop runs` lists them. `changehop run --clean r3` asks, then removes that worktree and, if it was never merged, the branch.

### B as built (differences from the plan above)
- **Refusals are not recorded as runs.** `changehop run` stops with the reason and nothing is created. `agent_runs` holds only runs that started, with the status `running`, `done`, `failed` or `timeout`.
- **The child environment** is the person's own, minus `CHANGEHOP_*`. Dropping other agents' variables is not needed, because `changehop run` refuses an agent's shell.
- **Claude Code** also gets `--allowedTools mcp__changehop`, so it may call changehop's tools (`ack_update`) without a prompt.
- **Paths are resolved** (`realpath` of the home folder and the worktree), because on macOS `/var` is `/private/var`. Without that, changehop's own setup files were committed to the run branch. A test caught it.
- **Exit code:** 0 when the agent finished and the commands passed and covered everything; 2 when not everything could be verified; 1 otherwise.
- **The real `claude auth status`** on this machine (a subscription login) is refused with the reason. Only the login kind was read.

### C. Manual and automatic modes (detailed 2026-12-24, before building)

**The mode** is per project, kept in its database (`settings.mode`). It is `manual` by default.
- **`changehop mode`** shows the mode, the rules, the limits and the latest automatic decisions.
- **`changehop mode automatic`**, for the person only, lists the rules and limits and needs `yes`. It is refused in two cases:
  - an approval passphrase is set, because only the person can unlock it;
  - no `test` command is set, because then nothing could be verified.
- **`changehop mode manual`** switches back at once.

**Manual:** nothing changes. Nothing is sent or run without the person.

**Automatic:** when a change is published and waits, changehop checks it against rules written in code (`src/core/auto.ts`, `autoRules`). If **any** rule matches, the change waits for the person as usual, and the notification says why ("c3 waits for you: it changes the database schema"). The change is asked about when:
- **it deletes data:** a `DELETE` endpoint; or words like delete, drop, truncate, wipe or purge in its summary, reason or schema items; or a removed schema item;
- **it changes the database schema:** a `schema` item; or a listed file under `migrations/` or `schema/`, a `*.sql` file or `schema.prisma`;
- **it touches authentication, payments or secrets:** an endpoint path, file, summary, reason or item that names auth, login, logout, session, token, password, OAuth, JWT, SSO, permission, role, payment, billing, Stripe, checkout, invoice, subscription, card, secret, credential or API key; or any `env` item;
- **it changes dependencies:** a `dependencies` item; or a listed manifest or lockfile (`package.json`, `*-lock*`, `requirements*.txt`, `pyproject.toml`, `go.mod`, `go.sum`, `Cargo.*`, `Gemfile*`, `pom.xml`, `build.gradle*`);
- **it cannot be verified:**
  - a "check against git" or lane warning;
  - code changehop cannot read that no command covers;
  - no `test` command;
- **it came from a run changehop started automatically:** published from a worktree under `~/.changehop/worktrees`. Agents must not keep waking each other;
- **a limit is reached:** 6 automatic runs in the past hour.

Otherwise the change is **ordinary**: changehop approves it (`auto_approved = 1`), logs it, notifies, and starts a background `changehop auto-run <change>` process. That process:
1. **Starts each receiving agent that has a runner,** one after another. Each starts once per change, with part B's plan, time limit and budget, in mode `automatic`.
   - An agent without a runner, or one whose login is refused, is logged as `could-not-run` with the reason.
   - Those agents still get the update through `get_updates` and their hooks.
2. **After each run:**
   - **If the commands passed,** it notifies: "r3: Claude Code applied c1 on changehop/claude-code-c1; your tests passed. Review and merge it yourself."
   - **If the commands failed or the agent did not finish,** changehop **stops**. It switches the project to manual, logs `stopped`, and notifies: "changehop stopped automatic mode: r3 failed your tests on changehop/…". No further runs happen.

**Never:** changehop never merges into any branch and never pushes, in any mode.

**The log:** `auto_decisions` (migration 18), one row per automatic decision. Each row has the time, the change, the run, the action (`approved`, `asked`, `ran`, `could-not-run`, `stopped`, `undone` or `mode`), the reason in plain words, and a JSON detail. `changehop auto` lists them.

**`changehop stop`** works from any shell, because stopping is always safe:
- it switches the project to manual;
- it kills running automatic runs (each run's process group, recorded as `agent_runs.pid`) and the `auto-run` process;
- it marks those runs `failed` with "Stopped by `changehop stop`", and logs it.

**`changehop undo <change>`,** for the person only, applies only to a change changehop approved automatically. After a `[y/N]`:
- the change becomes `rejected` with the note "Approved automatically, then undone by the person". Agents that have not applied it no longer get it; the publisher sees the note;
- the changes it replaced get back the status they had, which was recorded in the `approved` log entry, and its drafts lose their approval;
- running runs are killed, and its runs' worktrees and unmerged branches are removed;
- agents that had already acknowledged it are named, so the person can ask them to undo it.

**Storage.** Migration 18:
- `auto_decisions`;
- `changes.auto_approved`;
- `agent_runs.pid`.

### C as built (differences from the plan above)
- **"Came from a run changehop started" covers any run, manual or automatic.** It covers any publish from a worktree under `~/.changehop/worktrees`, or from the worktree of any recorded run. A change made inside a run always waits for the person.
- **More "cannot be verified" cases:** no git commit, and no receiving agent that changehop can start now. "Can start" means three things: it has a runner, its CLI is there, and its login passes the check. An approval with nobody to run would be checked by nothing.
- **The CLI the person confirmed is remembered** (`settings.run_program_<agent>`, a path, never a login). `changehop mode automatic` and `changehop run` save it. changehop uses it before searching PATH, because an agent app may start the MCP server with a shorter PATH. The CLI's own folder goes first on its PATH.
- **The order of checks in `auto-run`:** each agent is checked once per change (no runner, then the CLI and login check, then the terms, then the hourly limit). Each failed check is logged as `could-not-run`, and that agent still gets the update the usual way.
- **Notifications in automatic mode are always sent,** even with `changehop notify` off: approved, asked, ran, could not run, stopped. The mode text says so.
- **A run stopped by `changehop stop` or `changehop undo` keeps that record.** When its process ends, `startRun` sees the run already finished and leaves it alone, with no commit and no verify.
- **Stopping checks the process first:** a recorded process id is killed only if `ps` shows the expected program (`auto-run`, or the agent's CLI). A reused id is never killed.
- **`changehop undo`** also clears the approval time of the change and of its drafts. A taken-back approval then never counts as "what the other agents last received".
- **`changehop auto-run`** is not in the help and works from any shell. It acts only on a change changehop approved automatically, in automatic mode, once per agent, so calling it gains an agent nothing.
- **The dashboard** shows a line on every page while automatic mode is on.

## PHASE 7: READY TO SHIP (detailed 2026-12-24, before building)

### The name
**changehop.** The person chose it from five that were free on npm, as a GitHub user or organisation, and as .com and .dev domains (checked 2026-12-24; trademarks not checked). The other four were apiherald, contracthop, handoffwire and shapeherald.

**changehop is the name of:**
- the CLI and its `bin` (`bin/changehop.js`);
- the MCP server, so its tools appear as `mcp__changehop__*`;
- the data folder (`.changehop/changehop.db`);
- the environment variables (`CHANGEHOP_*`);
- the marker lines (`changehop:start` and `changehop:end`);
- the run branches (`changehop/<agent>-c<N>`);
- `~/.changehop/worktrees`;
- `~/.config/changehop`.

### Existing data keeps working
- **A project set up by bridge keeps its data where it is.** When `.bridge/bridge.db` exists and `.changehop/` does not, every command and the MCP server use `.bridge/`. Nothing is moved: agents' MCP servers may have the database open, and moving an open SQLite database (with its WAL files) can corrupt it.
- **Old environment variables are read:** `CHANGEHOP_X` first, then `BRIDGE_X`. A run's child environment drops both.
- **Old agent configs keep starting the server.** `bin/bridge.js` stays as a two-line shim that runs `bin/changehop.js`, so the configs bridge wrote work until `changehop init` rewrites them.
- **`changehop init` replaces what bridge wrote,** without leaving duplicates:
  - the `"bridge"` MCP server entry, only when its command runs `bin/bridge.js`;
  - bridge's hooks;
  - rules sections and TOML blocks between `bridge:start` and `bridge:end`.
- **Approval keys:** `~/.config/changehop/approval-keys.json`, or `~/.config/bridge/` when only that exists. An approval made under bridge still holds: what a signature covers has no product name in it.
- **Run worktrees:** runs recorded with paths under `~/.bridge/worktrees` keep those paths. The rule for changes made inside a run checks both homes.
- **Names kept inside the database:** the SQL function `bridge_route_key` keeps its name, because migration 9 calls it.

### Install and remove
- **Install, one command:** `npm install -g changehop` (Node 22.13 or later). Then `changehop init` in each repository, as before. Until the package is published, the same command takes the packed file: `npm install -g ./changehop-0.1.0.tgz`.
- **`changehop init` remembers each repository it set up,** in `~/.changehop/projects.json` (paths only).
- **Remove from one repository:** `changehop remove`. Each adapter gets a `remove(worktree)` that takes out exactly what its `install` and the capture and delivery hooks wrote:
  - the MCP entries (under both names);
  - every changehop and bridge hook;
  - the rules sections and owned rule files;
  - the TOML block.

  Files left empty are deleted only if changehop made them. Then it **asks** before deleting the repository's data folder (change history), and says what it keeps: skills you installed, which are your choice, and the `.gitignore` line if the data stays.
- **Remove everything, one command:** `changehop uninstall`.
  1. It shows every repository it set up, what it will remove, and which run worktrees and branches exist. It asks once.
  2. It removes the setup from each repository.
  3. It asks separately about deleting data: the repositories' data folders, run worktrees with unmerged branches, and the approval keys.
  4. Last, if changehop was installed with `npm install -g`, it runs `npm uninstall -g changehop` itself.
- **Windows is not supported, and says so:**
  - `package.json` has `"os": ["darwin", "linux"]`, so npm refuses to install it on Windows;
  - `bin/changehop.js` exits with the same message if started there;
  - WSL is Linux to npm and may work, but it is untested.
- **The package:**
  - name `changehop`, version 0.1.0, the MIT license (the person's choice) with a `LICENSE` file;
  - `files`: bin, dist, assets, demo and LICENSE;
  - `prepack` builds;
  - `engines` and `os` are set.

  `"private": true` stays until the person says to publish: it makes an accidental `npm publish` fail.
- **`prompt.md`** is the person's own file. It goes into `.gitignore`, not the repository (the person's choice).

### Tested from a fresh clone
1. Clone the repository into an empty folder; `npm ci`; `npm test`; `npm pack`.
2. **A clean Linux machine in Docker** (`node:22`, nothing else):
   1. `npm install -g` the packed file;
   2. `changehop init` in a demo repository;
   3. ping through each of the three agents' written configs (the server started exactly as each config says);
   4. `changehop uninstall`, then check that nothing is left.
3. **The same on macOS** with an empty HOME and npm prefix.

**The person's step:** real Claude Code, Cursor and Antigravity pinging after the one-command install.

### Phase 7 as built (differences from the plan above)
- **Antigravity's named hooks** (`bridge-publish-check`, `bridge-capture`, `bridge-deliver`) are dropped when changehop writes its own, but only when they run `bridge.js`.
- **Removal is generic.** Each adapter lists its files (`removeFiles` in `src/adapters/remove.ts`). Inside them, changehop removes:
  - every JSON object that is one of its MCP entries or runs one of its hooks, under either name;
  - a hook group whose hooks were all changehop's, as a whole;
  - a list or object that held something and is left empty (one that was empty already stays).

  A file left with nothing else is deleted, and so is an empty folder changehop made. `remove` is optional in the adapter interface, so an adapter written outside changehop still loads.
- **`changehop init` in a run's worktree does not add it to the project list** (`remember: false`).
- **The data question is asked only in the main checkout.** A linked worktree shares the main checkout's data, so `changehop remove` there points to the main checkout instead.
- **Tests never touch the developer's home:** `CHANGEHOP_STATE_DIR` and `CHANGEHOP_KEYS_DIR` point to temporary folders, and the uninstall tests pass their own HOME.
- **The clean-machine check is a script in the repository** (`scripts/clean-machine.sh` with `scripts/ping-configs.mjs`). It runs on macOS and, with Docker, on Linux.
- **Answers piped into `uninstall` all at once are not supported.** Each question reads its own line, so a person answers them one at a time.

## PHASE 8: PROVE IT IN THE REAL APPS (detailed 2026-12-24, before building)

### 1. Grok Build, formerly Cursor (docs checked 2026-12-24)

Cursor became Grok Build on 2026-11-30. Grok Build has two surfaces, and changehop treats them as **one agent**:

| Surface | Files it reads | Source |
| --- | --- | --- |
| The desktop app ("Agents Window", Cursor's app renamed) | `.cursor/mcp.json` (`mcpServers`), `.cursor/hooks.json` (version 1, camelCase events, same output fields as Cursor), `.cursor/rules/*.mdc`, `AGENTS.md` | docs.grok.com/build/agents-window/mcp, /hooks, /rules |
| The terminal, `grok` | `.grok/config.toml` (`[mcp_servers.<name>]`), `.grok/hooks/*.json` (Claude-style groups, camelCase input), `.grok/rules/*.md`, `AGENTS.md`, `CLAUDE.md`; **and, for compatibility, on by default:** `.cursor/mcp.json`, `.cursor/hooks.json`, `.cursor/rules/`, `.mcp.json`, `.claude/settings*.json` hooks | xai-org/grok-build user guide (05, 07, 10, 12, 14), docs.grok.com/build/features/hooks, /settings/reference |

- **The stored id stays `cursor`.**
  - Every change, delivery, run and approval signature (it signs `from_agent`) already uses it.
  - Renaming stored ids would make passphrase-signed approvals fail to verify, so the id is kept as an internal key, like the SQL function `bridge_route_key` in Phase 7.
  - The display name becomes **Grok Build**. `init` refreshes it in the database, so lists, briefs and notifications say Grok Build.
- **Names a person can type.**
  - Wherever a person types an agent name (`--agents`, `handoff`, `run`, `--agent`), `grok-build` and `grok` mean this agent, as does `cursor`.
  - Help and examples show `grok-build`.
  - New adapter field: `aliases`.
- **Existing Cursor setups keep working unchanged.**
  - The desktop app reads the same `.cursor/` files in the same format.
  - Their `CHANGEHOP_AGENT=cursor` and `--agent cursor` stay valid.
- **The terminal gets its own files** from `changehop init`:
  - **MCP:** `.grok/config.toml` with a marked `[mcp_servers.changehop]` block, `CHANGEHOP_AGENT=cursor`. This has the highest priority, so `grok` never takes Claude Code's `.mcp.json` entry, which carries Claude Code's identity.
  - **Hooks:** `.grok/hooks/changehop.json` in grok's format, with commands carrying `--surface terminal`.
    - Stop: `Stop` → `{"decision":"block","reason"}`. Skipped when `stopHookActive` is true or `reason` is not `end_turn`.
    - Delivery: `PostToolUse` → `hookSpecificOutput.additionalContext`. `SessionStart` output is ignored by grok, and an allowing `UserPromptSubmit` cannot add context.
    - Capture (after `capture on`): `UserPromptSubmit` (`prompt`), `PostToolUse` on `search_replace` (path from `toolInput`).
  - **Rules:** `.grok/rules/changehop.md`, a marked file.
  - Project hooks and MCP need folder trust: `/hooks-trust`, or `grok --trust`.
- **Hooks running in the wrong agent are skipped.**
  - `grok` also runs Claude Code's and Cursor's project hooks, and it sets `GROK_HOOK_EVENT` on every hook it runs.
  - A changehop hook that finds itself run by a different agent or surface does nothing and says so in the hook log. Otherwise Grok Build would receive Claude Code's updates and acknowledge them as Claude Code.
  - **Generic form:** an adapter may declare `surfaces`, each with `runsHooks(env)` and its own hook formats. The core compares the running surface with the hook's `--agent` / `--surface`. No agent names appear in the core.
- **Not possible / not known:**
  - The docs name no variable that marks `grok`'s own shell, so `changehop approve` cannot recognise it by environment. It still refuses a shell with no terminal attached.
  - The prompt and edit fields for capture in `grok` are read as documented for Claude-compatible hooks (`prompt`, `toolInput.file_path`/`path`), **untested**.
  - Whether the terminal also loads `.mdc` rules is unclear in the docs, so it may see the guidance twice: from `.grok/rules/` and `.cursor/rules/`.
- **Wording** "Cursor" becomes "Grok Build (formerly Cursor)" in README, TRYING, ADAPTERS, help and init's after-install steps.

### 2. `changehop run` for Grok Build (untested)

- **Terms:**
  - The official docs describe headless `grok -p` for scripts and CI with `XAI_API_KEY` ("API key when not using browser/session login (CI and headless)").
  - The Acceptable Use Policy (effective 2026-08-14) forbids "unauthorized automated or non-human means".
  - The Terms of Service (2026-10-27) forbid sharing account credentials.
  - So, like Claude Code: **API key only.**
  - x.ai blocks automated reading of its legal pages, so I read the Internet Archive's copies of 2026-12-17 and 2026-12-21.
- **Login versus key:** a stored `grok` login wins over `XAI_API_KEY` (docs, Auth Precedence).
  - So changehop runs `grok` with `GROK_HOME` set to an empty folder of its own for that run. grok then has no login to use and takes the key.
  - changehop never reads, copies or moves `~/.grok`. With no key in the environment it refuses, and says why.
- **Command:** `grok -p <brief> --cwd <worktree> --output-format json --always-approve --trust --disallowed-tools run_terminal_cmd,web_search,web_fetch --max-turns 40 --no-auto-update`, plus `GROK_DISABLE_AUTOUPDATER=1`.
  - It may edit files without asking, and has no shell or web.
  - Its MCP server comes from the worktree's `.grok/config.toml` (trusted by `--trust`).
- **Result:** the JSON's `text`, `stopReason` (`end_turn` = done) and `total_cost_usd` (present for API-key traffic).
  - There is no spending cap flag. The run is bounded by `--max-turns` and the run time limit, and the cost note says so.
- New optional runner field: `env(ctx)`, extra environment for the child.

### 3. `changehop doctor`

Read-only. It works from any folder in the repository, and from an agent's shell. It reports on:
- **Install:**
  - changehop's version;
  - Node (needs 22.13+);
  - the command the agents start (exists?);
  - the database (opens, schema version);
  - `.gitignore`.
- **Each agent set up in the project:**
  - **Config:** `init`'s steps re-run as a dry run, through one writing module that keeps pending writes in memory. Every file whose content would change is named as missing or out of date. Fix: `changehop init`.
  - **MCP:** when the agent last called changehop (`agents.last_seen_at`).
  - **Each hook changehop installed:** when it last ran, and with what result.
    - New table `hook_runs` (migration 19): agent, surface, event, worktree, last run, last outcome, count.
    - Every `changehop hook` call records itself. A failed hook records the error, and a skipped one records "skipped".
    - "Has not run yet" comes with the adapter's own advice (for example `/hooks-trust` in grok).
  - **`changehop run`:** whether changehop can start it, from the same check `run` uses.
- **Exit code:** 0 when everything was checked and fine, 1 when something is broken, 2 when something could not be checked (for example a hook that has never run).
- Every problem has a "Fix:" line.

### 4. Checklists for the real apps

`CHECKLISTS.md` has one checklist per app: Claude Code, Grok Build (desktop), Grok Build terminal (`grok`), Antigravity, and Codex (untested). Each covers:
1. install;
2. ping;
3. hooks, read through `changehop doctor`;
4. rename a field;
5. check the other app received and applied it;
6. remove.

Each step says what to expect, and ends in a block to paste back.

### 5. Tests as root

Three tests used `chmod 000` to make a file unreadable, which root ignores:
- the `.env` a publish cannot read;
- the backend file a snapshot cannot read;
- the skill folder that cannot be listed.

They now use a failure root cannot bypass: the file is replaced by a folder (reading it fails with EISDIR), and the folder by a file (listing it fails with ENOTDIR). Checking the whole suite as root needs Linux in Docker: `docker run --rm -v "$PWD":/src:ro node:22 sh -c 'cp -r /src /w && cd /w && npm ci && npm test'`.

### 6. README "Known limits"

It lists:
- which agents changehop can start:
  - Claude Code and Grok Build, with API keys only;
  - Antigravity and Codex, both untested;
- what is untested:
  - the Grok Build runner and its terminal hooks;
  - the Antigravity and Codex runners;
  - Codex as a whole;
- which languages changehop reads itself (JavaScript/TypeScript routes and shapes), and that it relies on your own commands for the rest.

### Phase 8 as built (2026-12-24)

Where the build differs from the plan above:
- **Section 5, tests as root:** the plan replaced files with folders (EISDIR) or folders with files (ENOTDIR). As built, `test/audit.test.ts` mocks `node:fs` instead, failing reads and listings of chosen paths with EACCES. The plan did not work, for two reasons:
  - changehop's secret check deliberately skips a folder named `.env`;
  - the skills walker does not follow links.

  The suite has **not** been run as root here, because Docker is not running. The command is in PROGRESS.md.
- **Build:** `npm run build` now empties `dist/` first. A leftover `dist/adapters/cursor.js` from before the rename registered a second adapter for the same name. `test/build.test.ts` checks that no `dist` file is left without a source.
- **Doctor:** it finds what `changehop init` would write by running init's own steps with writes held in memory (`src/adapters/write.ts`, `dryRun`), then compares that with the disk. So it cannot drift from init.
- **`hook_runs` (migration 19):** one row per agent, program, event, checkout and `ran_in`. A skipped run (`ran_in` = the program that ran it) never overwrites the agent's own row.
- **Typed names:** `grok-build` and `grok` work wherever a person names an agent: `init --agents`, `run`, `handoff` (to and from), `request add` and `requests`.

## PHASE 9: NEVER START FROM ZERO (detailed 2026-12-24, before building)

**Done when:** you stop an agent halfway, open a different one, type only "continue", and it finishes correctly.

Hook docs were checked on 2026-12-24 for every agent. What each agent can do decides how much changehop can save:

| Agent | End of a turn | A turn cut short (error, usage limit) | A new session's brief |
| --- | --- | --- | --- |
| Claude Code | `Stop` (`session_id`, `last_assistant_message`) | `StopFailure` (`error`: `rate_limit`, `billing_error`, …) and `Interrupt` (you pressed Esc; Claude Code 2.1.335 or later), observation only | `SessionStart`, `additionalContext` |
| Grok Build desktop | `stop` (`status`: completed, aborted, error) | the same hook, with `status` | `sessionStart`, `additional_context` |
| Grok Build terminal | `Stop` | `StopFailure` (`error`) and `StopCancelled`, observation only | none at start: stdout is ignored; after its first tool call (`PostToolUse`) |
| Antigravity | `Stop` (`terminationReason`, `error`) | the same hook (`ERROR`, `MAX_TOKEN_BUDGET_EXCEEDED`, `USER_CANCELED`) | `SessionStart`, `injectSteps` |
| Codex (untested) | `Stop` (`last_assistant_message`) | **none**: a cut-off turn is not recorded | `SessionStart`, `additionalContext` (about 2,500 tokens) |

### 1. Saved progress after every turn, from hooks and git

- **Every turn is recorded.** Each agent's stop hook records a turn before it does anything else, even when it then stays quiet: the session, the time, and how the turn ended. Endings:
  - finished;
  - cut short (and why, e.g. `rate_limit`);
  - cancelled.
- **The new `checkpoint` hook event** (`changehop hook checkpoint`) only records and never answers. It is installed on Claude Code's `StopFailure` and `Interrupt`, and grok's `StopFailure` and `StopCancelled`. These run instead of `Stop` when a turn ends early, which is exactly the usage-limit case.
- **A session's starting point** is recorded the first time its deliver hook runs: the commit and a git tree of the whole working tree. With no deliver hook, the session's first recorded turn is its starting point.
- **What a session did** is computed from git, not stored: the files that differ between the session's start and its last turn, with lines added and removed, and the commits made since.
- **The agent's last message** (Claude Code and Codex send it to the stop hook) is kept, cut to 600 characters, with secrets removed. Like the person's prompts, it is kept only while capture is on: text from a session is kept only when the person asked for it.
- **No extra model call.** Everything above comes from hook input and git.
- **Where a hook is missing, changehop says so:**
  - in `changehop doctor`, per agent: no hook for cut-off turns (Codex), or the brief arriving after the first tool call (grok);
  - in the brief's "Not known" line, for example "the goal: prompt capture is off".

### 2. What is remembered

- **The agent's own notes, through a new MCP tool, `save_progress`.** The fields are all optional, but at least one is needed:
  - `goal`;
  - `done[]`;
  - `next[]`;
  - `decisions[]` (decision, why, files);
  - `failed[]` (what was tried, and why it failed);
  - `questions[]`;
  - `files[]`;
  - `finished`.
- **The guidance** tells agents to call it after each step that matters, after a decision, after giving up an approach, and before stopping.
- **The stop hook asks for notes once per session,** and only when the session changed files and saved no notes.
- **What a note may contain:** a note with something that looks like a secret or an `.env` value is refused, as decisions are.
- **Each note becomes a memory:** `m1`, `m2`, … with its kind, text, reason and files. Each file is stored with its content hash at that moment.
- **Kinds:**
  - **goal:** what the work is for;
  - **done:** a step finished;
  - **next:** a step still to do;
  - **decision:** a choice to keep, with its reason;
  - **failed:** an approach that did not work, with why;
  - **question:** something open.
- **A new save replaces old next steps.** It closes that agent's open `next` and `question` items for the same goal. `finished: true` closes the goal too.
- **The goal when no note gives one:** the last captured prompt of the session that is not a continuation ("continue", "go on", "keep going", "resume", "carry on", "proceed", "finish it"). A continuation never replaces the goal.
- **Decisions already on record** (the person's own, and those of approved changes) are used as they are.

### 3. Solo mode

- **`changehop solo on|off|status`.** Turning it on is the person's approval for every agent's sessions and notes to reach the next session of any agent in this project, with nothing to approve each time. Without solo mode, an agent's brief holds only its own sessions and notes, plus the person's decisions and approved changes. Another agent's work still needs `changehop handoff`.
- **Who may change it:**
  - `solo on` is refused from an agent's shell, like `approve`, because it is an approval;
  - `solo off` works from anywhere.
- **`solo on` also turns prompt capture on,** and says so: without it, the next session does not know the goal.
- **In solo mode the stop hook stops asking to publish API changes,** because no other agent is waiting.
- **The approval rules stay everywhere else.** `publish_change` still waits for the person, and automatic mode is unchanged.

### 4. A short brief at the start of each session

- **When it is sent:** the deliver hook adds the brief once per session, when the session starts. For grok, the deliver hook runs after the session's first tool call instead.
- **Its size:** at most 3,000 characters, which is under 1,000 tokens at the usual 3 to 4 characters a token. A test checks this on a large project.
- **What it says, most important first:**
  - the last session: which agent, how long ago, and how it ended;
  - the goal;
  - what is done (notes, then files changed and commits, from git);
  - what is left (next steps, open requests, uncommitted files);
  - the agent's last message;
  - the decisions, failed approaches and open questions that apply;
  - project rules that apply;
  - memories that may be outdated;
  - what changehop does not know;
  - how to ask for more.
- **More detail:**
  - `get_context` with section `"memory"` gives the whole memory;
  - `task: "..."` searches it;
  - the existing full brief gains the same "where the work left off" part.
- **When nothing is remembered,** no brief is sent.

### 5. Only what matters to the task

- **Which notes are picked:** decisions, failed approaches, questions and project rules are picked by the task: the goal when the person typed only "continue", or the task given to `get_context`.
- **How they are found:**
  - full-text search over the memories' text, reasons and files (SQLite FTS5, with word stems);
  - plus memories naming a file that the session changed or that matches the task's words.
- **Fallback:** if this SQLite has no FTS5, the search falls back to plain word matching and says so in doctor.
- **Example:** work on payments brings payment decisions and files, not the whole project. A test has payments, users and orders memories and checks that only the payments ones appear.

### 6. Outdated memories, and the person's control

- **When a memory is outdated:** when a file it names has changed since the memory was saved (its content hash differs). The brief and the list show "may be outdated: backend/pay.js changed since".
  - This applies to decisions, failed approaches and questions.
  - Progress notes (goal, done, next) describe the work as it was, so they are never marked.
- **The person's commands:**
  - `changehop memory` lists them, newest first, with the outdated ones marked;
  - `changehop memory search <words>`;
  - `changehop memory show m3`;
  - `changehop memory edit m3 "<text>" [--why "<why>"]`;
  - `changehop memory keep m3` says it still holds: the hashes are refreshed and the mark cleared;
  - `changehop memory delete m3`;
  - `changehop memory brief [--agent <name>] [--task "<task>"]` prints exactly what the next session of that agent would get.
- **Deleting a memory deletes it for good.** It asks first, unless given `--yes`.

### 7. Start from what the project already has

- **Instruction files:** each adapter lists the instruction files its agent reads:
  - Claude Code: `CLAUDE.md` and `.claude/rules/*.md`;
  - Grok Build desktop: `.cursor/rules/*.mdc` and `AGENTS.md`;
  - grok: `.grok/rules/*.md`, `AGENTS.md` and `CLAUDE.md`;
  - Antigravity: `.agents/rules/*.md` and `AGENTS.md`;
  - Codex: `AGENTS.md`.
- **What the brief takes from them,** leaving out changehop's own sections:
  - the lines that match the task, as file and line, with the line cut to 160 characters (at most 4 lines);
  - for instruction files the receiving agent does not load itself: their names and lengths, so it reads them.

### 8. A repeatable benchmark

- **What it is:** `eval/continue/` finishes the same half-done task three ways:
  1. **repo only:** the code and git;
  2. **handoff:** plus a handwritten `HANDOFF.md`;
  3. **changehop:** plus changehop's memory, saved by replaying the first session's hook events and `save_progress` call through the real hooks and MCP server, with the session ending on a `rate_limit` cut-off.
- **The task:** cancelling an order in the demo app. The backend is done; the frontend button is not. There is a decision to keep (a cancelled order keeps its total) and an approach that failed (deleting the order lost its history).
- **How each arm runs:** in its own copy, with `claude -p "continue"`. Recorded per arm:
  - time;
  - tokens and cost, from `--output-format json`;
  - correctness, from a hidden check script;
  - re-explanations: when the check fails, the arm resumes the session once with a scripted explanation and checks again. The count is 0, 1, or "not finished".
- **The results:** a table in `eval/continue/results/<date>.md`.
- **Who pays:** it runs Claude Code with an API key only, like `changehop run`, so it costs money. It asks first and shows the number of runs.
- **`--dry-run`** sets up the arms and prints the commands without running them.
- **The harness tests** use a stand-in `claude`.

### Phase 9 as built (2026-12-24)

Where the build differs from the plan above:
- **Section 1:** a turn that ends early but is reported as finished by a `checkpoint` hook is still recorded as cut short, since that hook only runs when a turn ended early.
- **Section 1, secrets:** the git tree of the working tree leaves out `.env` files (not templates such as `.env.example`) and key files (`.envrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa` and the like). Adding a file to a tree copies its contents into `.git/objects`. So a change to such a file is not listed among a session's files.
- **Section 3:** `changehop solo off` works from anywhere and does not ask. Turning capture off stays a separate step (`changehop capture off`).
- **Section 6:** `changehop memory` and `memory search`, `show` and `brief` show only a count from an agent's shell, like `pending`.
- **Section 8:** the harness and its check were tested with a stand-in `claude` that runs the changehop arm's real SessionStart hook. **The benchmark has not been run with the real Claude Code:** that costs money, so it is yours to run.
- **Moved without changing behaviour:**
  - the decision log, into `src/core/decisions.ts`;
  - task word matching, into `src/core/words.ts`.

## PHASE 10: AGENTS WORKING TOGETHER (detailed 2026-12-24, before building)

**Done when:** a backend rename by one agent becomes a tested frontend update by another, and two contradicting changes produce a question to you instead of an overwrite.

What each agent offers before an edit (docs checked 2026-12-24):

| Agent | Event before an edit | How changehop stops it once | Not stated in its docs |
| --- | --- | --- | --- |
| Claude Code | `PreToolUse`, `tool_input.file_path` (always absolute) | `permissionDecision: "deny"`; the reason is shown to Claude | how `ask` behaves in `acceptEdits` |
| Grok Build desktop | `preToolUse`, matcher `Write` | `permission: "deny"` with `agent_message`; `ask` is accepted but not enforced | the path field of a `Write` |
| Grok Build terminal | `PreToolUse`, matcher `search_replace` | `decision: "deny"`; the reason is shown to the model | the path field of `search_replace` |
| Antigravity | `PreToolUse`, `write_file` and `edit_file`, `toolCall.args.Path` | `decision: "deny"` with `reason` | whether you or the agent sees the reason |
| Codex (untested) | `PreToolUse`, matcher `apply_patch` | `permissionDecision: "deny"`; `ask` is not supported | the input's shape for a patch |

"Deny once" is the only answer all of them honour, so changehop uses it everywhere.

### 1. Changes travel both ways, only to the agents they affect

- **Both ways:** `publish_change` already carries APIs, schema, shared types, dependencies and variable names from any agent. Three additions:
  - the rules every agent reads say "anything another agent uses", in the frontend as well as the backend;
  - the stop hook also asks about new or removed packages, new variable names and schema files that the session changed and did not publish (names only, never values). Shared types are not detected; the rules ask for them;
  - not in solo mode, as for APIs.
- **Who a change affects** (`src/core/affects.ts`): decided by code, from lanes and a text search for the names in the change. The search never opens `.env` or key files.
  - Files searched for an agent: its lane, and shared files (in no lane). Every worktree of the repository except those of runs.
  - Names searched: an endpoint's last fixed path part, a type, a table, a package, a variable (and its old name).
- **changehop withholds a change only when it can tell.** An agent gets it when any of these holds:
  - it has no lane, or no lanes are set;
  - its files use one of the names;
  - it published or applied an earlier version;
  - the change adds something new that its code could use;
  - a name is too short to search for, or a file is too large to read.
- **You see the decision before you approve:** `changehop pending`, `show` and the dashboard say who gets the change and why, and who does not and why.
  - `changehop approve c3 --to all` (or `--to <agent>,<agent>`) overrides it.
  - `changehop send c3 <agent>` sends it later.
- **A withheld change is not hidden:** `get_updates` names it in one line, and `get_details` still shows it. If a later change to the same thing is sent to that agent, the withheld one is sent with it, so a break is never lost.

### 2. How each agent gets it

- For every agent that gets a change, changehop says one of:
  - it starts the agent on its own branch and runs your commands (automatic mode);
  - you can start it with `changehop run`;
  - it cannot be started (and why), so its hook hands the change over the next time you use it, or it has to call `get_updates`.
- Shown when you approve (terminal and dashboard) and in `changehop status`.
- In automatic mode, when an agent that receives a change cannot be started, you get a notification naming the agent to open.

### 3. Why each change waits

- One sentence, "Why it waits", for every pending change, in both modes: in `pending`, on the dashboard, in `status` and in the notification.
- The first that applies: it contradicts another change; automatic mode left it for you, with its first reason and how many more there are; it was published before automatic mode was on; the project is in manual mode.

### 4. No silent conflicts

**Two agents, one file.** A new hook event, `guard`, runs before an edit in every agent.
- It notes which agent is about to edit which file. Paths only: never the text, and with no need for prompt capture.
- It stops the edit **once per file and session**, with a reason for the agent, when another agent:
  - edited that file in the same checkout during a turn that has not ended (at most 60 minutes ago); or
  - changed it in another worktree, not merged here, and the two copies differ.
- You get a notification, and `changehop status` lists it. The agent may repeat the edit; changehop does not stop it again.
- Continuing another agent's finished work in the same checkout is normal and is not stopped.
- If the hook fails or cannot read the path, the edit goes ahead, and `changehop doctor` says so.
- **Not seen:** files changed by shell commands, and agents set up with `changehop connect`.

**Two changes that contradict.** Two changes from different agents contradict when they describe the same thing differently:
- an endpoint with a different request or response shape;
- a type with a different shape;
- a package or variable with a different action, version or new name;
- the same table (changehop cannot compare the texts, so it asks).

The other change must be waiting for you, or be the approved version now in force that this change's agent had not applied before publishing. An agent that applied a version and then changes it is not contradicting it.
- **The question:** `pending`, the dashboard and the notification show both versions and ask which one is right.
- **Nothing is overwritten without an answer.** The core refuses to approve either change, in both modes, until you choose:
  - `changehop approve c2` asks in the terminal; `--over c1` answers it in advance;
  - the dashboard's button says which change it refuses;
  - `changehop reject c2` keeps the other one.
- **Choosing c2 over c1:** a pending c1 is rejected, with a note to its agent. An approved c1 stays in the log, but its version of that endpoint is no longer sent to anyone or used by `changehop check`. Its agent gets c2.
- **The publishing agent** is told that its change contradicts another one and that you decide. It is never shown a change you have not approved.
- **Automatic mode** has a new rule for it.

### 5. What each agent is doing: `changehop status`

- For you only, like `pending`. The dashboard's Agents page starts with the same view.
- Per agent:
  - **Now:** a run in progress; files it is editing; the request it is on (when capture is on); otherwise how and when its last turn ended.
  - **Unfinished:** its goal and next steps, approved changes it has not applied, its last turn if it was cut short.
  - **Blocked:** changes waiting for you and why, open questions, refused changes it has not read, runs whose commands failed, edits stopped because of another agent.
- What changehop cannot know, it says: without hooks, only when the agent last called it.

### 6. Agents cannot keep waking each other

Unchanged, and tested again with the parts above: each agent once per change, 6 automatic runs an hour, a change from a run waits for you, the first failure returns to manual, `changehop stop`, `changehop undo`.

### Found on the way: the desktop app runs Claude Code's hooks

Grok Build's desktop app also runs the hooks in `.claude/settings.local.json` (third-party hooks, on by default). changehop protected only the terminal from this. The desktop app names itself in every hook's input (`cursor_version`), so changehop now does nothing there except in Grok Build's own hooks. Its docs do not say outright that hooks from `.claude/` get that field: **untested**.

### Phase 10 as built (2026-12-24)

As planned above, with these differences and details:
- **One version of a thing is in force:** the newest approved one, from any agent. When it replaces another agent's version, that older version is no longer sent to anyone, but the rest of its change still is. This also holds when the two shapes are the same, so nobody gets one endpoint twice.
- **A break is carried over:** if the replaced version was breaking and an agent never applied it, the version that replaced it arrives marked breaking.
- **Net change** in `pending` is now compared with the version in force, not with the publisher's own last version.
- **Tables:** two table descriptions add up, so an approved one replaces another only when you chose it.
- **Files an agent is on are kept per session,** so two sessions of one agent do not release each other's files.
- **The dashboard never decides what it did not show.** The contradictions in the form are fixed when the page loads. If another one arrives before you press the button, nothing is approved and the page says why.
- **An agent that cannot be started is announced first,** before the others' runs begin.
- **A change that no agent's code uses** waits in automatic mode: no run could test it.
- **Migration 21:** `change_targets`, `change_overrules`, `file_claims`, `edit_warnings`.
- **Measured:** the hook before an edit took 0.17 to 0.28 s. The dashboard's Waiting page took about 0.5 s with ten changes in a project of 6,000 files.

## PHASE 11: PLAIN-LANGUAGE VISIBILITY (detailed 2026-12-24, before building)

**Done when:** someone who has not read the code can say what each agent did.

No new agent hooks, network access, model calls or JavaScript. Everything shown comes from what changehop already records, plus two additions (migration 22): the files each session changed, and the size of each brief handed over.

### Pages

The top bar becomes: **Home, Waiting (n), Sessions, Timeline, Agents, Requirements, Check.**
- Home is the new first page (`/`). The review forms move from `/` to `/waiting`, unchanged.
- History (the table of changes) and Asked (each request, and the form to record one) keep their addresses. Timeline links to History, Sessions links to Asked.
- Pages where you read or type for a while (Home, Waiting, Sessions, Timeline) are never reloaded under you. The live strip says when something is new. It now also notices a finished turn, a run, a note and an automatic decision.

### 1. Home: what needs you, and what happened since you last looked

**What needs you** (`src/core/needs.ts`): one plain sentence each, with a link to where you act. In this order:
1. approvals that do not hold (passphrase);
2. changes waiting for you, with why. Changes that contradict each other are one question;
3. runs that failed, or whose commands failed;
4. an agent's last session that was cut off;
5. an agent's open questions;
6. approved changes an agent has not applied, naming the agent to open;
7. backend changes nobody published;
8. a hook whose last run failed (`changehop doctor`).

When there is nothing, it says so.

**Since you last looked:** the sessions active since then (item 2), then approvals, refusals, updates applied, decisions, handoffs and automatic decisions.
- **"Looked" means you pressed "I have seen this".** An open page or an automatic check does not count, so nothing can pass unseen. The mark is the time the page was made: what arrived later stays new.
- Before the first press, it shows the last 7 days and says so.
- The mark is stored in the project's database. It never moves back or into the future.

### 2. Sessions: what each agent did (`src/core/story.ts`)

One entry per agent session, and per run changehop started. Always the same rows, in this order:
- **You asked:** your requests in that session. If capture was off, it says changehop did not record them.
- **It says it did:** its work reports, its "done" notes and the changes it published. With none of these, its last message (kept only while capture is on).
- **Git confirms:** how many files and lines changed between the session's start and its last turn, and the commits. File names are behind "Show files". It also says:
  - which files the agent says it changed and git shows no change in;
  - which files changed without the agent mentioning them;
  - when another agent worked in the same folder at the same time: only files its hooks saw count as its own, and the rest are "cannot tell who".
- **You did not ask for:** what the agent reported under no request. If no request was recorded, changehop says it cannot tell.
- **Unfinished:** a turn cut off, its open next steps and questions, requests it did not report on, changes of its that still wait for you.

What an agent says and what git shows are never mixed.

**Which session something belongs to:** a request by its conversation id. Otherwise, requests and reports go by time. What fits no session is listed on Asked, not guessed.

**Kept after git forgets:** git may delete the snapshots changehop compares, after about two weeks. So the hook at the end of each turn now also stores the session's changed files (names and line counts, at most 300, never content). For older sessions without that list, the page says git can no longer tell.

### 3. Timeline: changes, decisions and handoffs (`src/core/timeline.ts`)

- **Changes:** published, approved (by you or automatically), refused, applied, skipped; runs; undone.
- **Decisions:** yours, those in approved changes, and those agents noted (marked as the agent's own). Also mode switches.
- **Handoffs:** given and picked up, with the brief behind "Show brief".
- **Search:** every word must appear, in the text, reason, id, agent, endpoint, name or file. Filters: kind and agent. Newest first, by day, 50 a page.

### 4. The size of each brief

- Recorded when changehop hands one over: a session's brief, approved updates, `get_context`'s brief, a handoff, a run's brief.
- Shown in the session's entry, on the Timeline for handoffs, and by `changehop memory brief` and `changehop handoff`.
- In characters, which is exact. Tokens are labelled as an estimate (3 to 4 characters each).
- **No claim about tokens or time saved.** The benchmark has not been run with a real agent, so the page says the savings are not measured.

### As built (differences from the plan above)
- **An empty Waiting page** still reloads every 5 seconds, as before; with changes on it, it uses the live strip.
- **A run changehop started** has the same rows. "You did not ask for" says changehop does not check that for runs.
- **Home shows at most 5 sessions and 12 events,** then links to the rest. A change published in a session shown above is not repeated.
- **The reason a turn was cut off** is shown without the underscore ("rate limit").
- **Not in the live strip:** backend changes nobody published, because finding them means reading the code.
- **Speed:** Home 1.8 s and Waiting 5.1 s in a project of 6,000 files, nearly all of it reading the code. Sessions and Timeline took 13 ms with three sessions. Left for Phase 12.

## PHASE 12: PRODUCT QUALITY (detailed 2026-12-24, before building)

**Done when:** a developer who has never seen it follows the quickstart without my help.

No new network access, model calls, cloud or telemetry. No change to any agent's config or hook format.

### 1. A guided `changehop init`

The first `changehop init` in a project, in a person's own terminal, asks at most five short questions. Every question has a default (Enter), and an answer it does not understand takes the default and says so.
1. **Which agents do you use here?** A numbered list, with "found on this computer" where the adapter sees the agent's program or its settings folder. It checks only that they exist, and never opens them. Enter: the ones found, or all if none is.
2. **How do you work?** One agent at a time, or several side by side. Skipped with one agent.
3. **One at a time:** may the next session pick up where the last one stopped? This is solo mode and prompt capture, so it says what is kept and where, and Enter means no.
4. **Side by side:** which folder does each agent work in? changehop writes `changehop.config.json` from the answers, unless there is one. Enter skips it.

It ends with what to do next for exactly those agents and that way of working, in at most six steps, and `changehop doctor`.
- `--guided` asks again. `--yes` asks nothing. `--agents`, no terminal, or a project already set up: as before.
- After a guided setup, a plain `changehop init` refreshes only the agents that were chosen.

### 2. Every error says what to do next

- Errors from the system and from SQLite get their own next step: no permission, disk full, read-only disk, too many open files, a damaged database, a database that stays locked, git missing, and a repository git refuses because another user owns it ("dubious ownership").
- A damaged database is never deleted or replaced. The message says how to move it aside and where the last backup is.
- A test finds errors in `src/` thrown without a next step.

### 3. Hook speed

- **Aim:** every hook under 500 ms, start of Node included, in a project of 6,000 files.
- **Measured before:** 0.16 to 0.25 s for all hooks except `stop`: 0.41 s in a small project and 0.81 s with 6,000 files, because it parses every backend file.
- **The fix:** parse only files whose text can hold a route, and the files those import, when they are needed. The result must be the same: a test compares both ways on every example backend in the tests. Home, Waiting and `changehop check` get faster with it.
- **Measuring:** `scripts/measure-hooks.mjs` makes a project, runs every installed hook command as the agent would, prints the times and exits with 1 over the aim. changehop also keeps each hook's last and slowest time, and `changehop doctor` shows them, with a warning over 500 ms.

### 4. Reliability

- **Two agents writing at once:** tests with real processes publishing, reporting and saving notes at the same time. Nothing is lost, and nobody sees "database is locked".
- **Crash recovery:**
  - a process killed in the middle of a write leaves the database whole;
  - agent config files are written to a temporary file and then renamed, so a crash cannot leave half a `.mcp.json`;
  - a run whose changehop process is gone is no longer "running" for ever: it is marked as failed, and its branch is kept.
- **Upgrades:** before a migration, changehop copies the database to `backup-schema-<n>.db` in its data folder. Only the newest backup is kept. Tests upgrade a filled database from every earlier schema, and one made by the published 0.1.1.
- **Export and import of project memory:**
  - `changehop memory export [file]` writes the agents' notes and the decision log as readable JSON. It never overwrites a file. No prompts, sessions, changes or approvals are in it.
  - `changehop memory import <file>` checks every field, refuses secrets, shows what it would add and asks `[y/N]`. Notes already there are skipped. Approvals cannot be imported.
  - Both are for the person only. An imported note goes to agents under the same rules as any other note, so the question says to import only files you trust.

### 5. Security review

Checked on throwaway repositories on 2026-12-24. These holes are real, and are closed in this phase:
1. **A database that came with the repository.** `.changehop/changehop.db` holds the commands `changehop verify` runs, the mode, approvals and the path of each agent's program. If a repository has one committed, `init` accepted it as its own. changehop now refuses a data folder that git tracks, in every command, hook and server start.
2. **Links that point outside the project.** `init` wrote through a committed symbolic link, for example `CLAUDE.md` pointing to a file in the home folder. changehop now writes setup files only inside the project. A link that stays inside the project still works.
3. **Terminal control codes.** An agent's text could carry codes that hide or rewrite what the approval prompt shows. They are taken out when text comes in, and again before anything is printed.
4. **The dashboard's cookie.** Browsers send a cookie to every port of the same host, so another local server you open in that browser (such as the app an agent is building) received it, and could use it to approve. The dashboard now lives under a secret path, and the cookie is limited to it.
5. **Readable by other users of the computer.** The data folder is now private to you (0700).
6. **File names with accents** were quoted by git and then skipped, so changes in them went unnoticed.

`SECURITY.md` lists what is protected and what is not.

### 6. Docs and clean install

- `docs/QUICKSTART.md`, `docs/TROUBLESHOOTING.md`, `docs/PRIVACY.md` and `SECURITY.md`, written for a developer new to changehop. The README starts with the quickstart.
- Every command in the quickstart is run by a test or by `scripts/clean-machine.sh`.
- The clean-machine check runs on macOS and on Linux (Docker, with the oldest supported Node and the current one).

### As built (differences from the plan above)

- **Guided init:**
  - With several agents side by side, the folder question is asked once per agent, so four agents mean six short questions, not five.
  - Its next steps are one per agent plus two.
  - `--guided` answered without the "pick up" question turns solo mode off again. It never turns prompt capture off by itself: it says capture is still on, and how to stop it.
- **Hook speed:** reading fewer files was not enough. A stop hook also asked git for the same facts up to three times, so a hook now asks once (`askingGitOnce` in `core/git.ts`), and a plain checkout's main folder and index are found without git. Only hooks do that; the MCP server and the dashboard always ask again.
- **Backups:** if the backup cannot be made, the upgrade does not start, and the error says so.
- **Runs whose changehop is gone** stay "running" while the agent's own process is still alive. Runs from before this phase have no recorded owner, and are closed after a day.
- **Links out of the project** are found by a trial run of the whole setup, so `init` stops before it has written anything.
- **Found by running on the oldest Node:** `changehop pending`, among others, crashed on Node 22.13 to 22.15, because it used `db.location()`, which those versions do not have. Fixed.
- **`changehop remove`** leaves `changehop.config.json`, because it may be shared through git, and says so.

## Phase 13: changehop for Mac

The person's spec, 2026-12-24, as written. What changed since is under "13a as designed" below, which wins where the two differ.

Written against changehop 0.1.0. If later phases added `doctor`, solo memory or agent status, reuse them instead of building them again.

Screens: https://claude.ai/artifact/FvQMu9jTFf8vg2FhBrmy32 (a clickable, animated prototype with sample data, project "shop-demo"). The screen names below match the titles there.

### 1. Decisions

| Topic | Decision |
| --- | --- |
| Language | Swift and SwiftUI. No third-party packages. I found no reason to use anything else. |
| macOS | 14 or later |
| Shape | `MenuBarExtra` popover plus one main window (sidebar and content) |
| Location | `app/macos/`, not part of the npm package |
| Data | Only through the installed changehop package. The app never opens the database. |
| Network | None, except downloading Node or changehop when the person presses Install |
| Accounts, telemetry | None |
| Cost | Nothing. An unsigned build needs no paid account. |
| Icon | The final changehop mark. App icon: white mark on blue #2F46D8. Menu bar: one-colour template version. |
| Look | Light by default on first launch, whatever the Mac is set to. A full dark mode is one click away, and the choice is remembered. A glass window over the desktop. System font. One accent: #2F46D8, lightened in dark mode. Coral for breaking changes, amber for "needs attention", green for confirmed. Section 6b has the motion. |

### 2. Rules that do not change

1. Nothing reaches another agent without the person's approval, unless they turned on automatic mode.
2. No second database and no second set of rules. The app shows what the core says and calls core functions.
3. No fake terminal. No bypass of the CLI's checks.
4. Notifications never approve or reject.
5. Never store secrets or `.env` values. Never report success for something that was not checked.
6. Pending contents stay hidden from anything that has not proved a person is there.
7. Ask before anything that costs money, and before publishing to npm.

### 3. Approval path

This is the part that needs the most care.

**The problem.** Today `approve` needs an interactive terminal and refuses agent shells. An app cannot use that. A plain "approve over JSON" command would be a new door: any agent with a shell could call it. It could also read pending changes through it.

**The design.**

1. The app creates a signing key in the Mac's Secure Enclave, set to require Touch ID or the Mac password for each use. The private key cannot be read or copied.
2. **Pairing.** On first launch the app shows the key and the person confirms it with Touch ID. The core stores the public key in the database and outside the project, next to the approval keys. If a passphrase is set, pairing also needs the passphrase.
3. For each approve, reject, handoff, turn-on-automatic, memory edit or delete, and project removal, the core issues a one-time challenge. It covers the action, the change id and a hash of the change's content. The app signs it. The core checks the signature, then runs the same function the CLI and dashboard run.
4. If the change was edited after the person looked at it, the hash differs and the action is refused.
5. **Reading** pending contents needs one unlock per app launch, signed the same way. Without it the interface returns counts only.
6. **Passphrase.** If one is set, the app asks for it, sends it over the pipe to the core and never stores it. Approvals are signed with it as they are now.
7. **Stop** and **switch to manual** need no proof, as today.

**What this does not protect against (goes into README).**

- A hostile program running as your user can edit the database, replace the paired public key or change changehop's files. A passphrase still stops a forged approval from reaching agents. The pairing alone does not.
- A person can approve without reading.
- Someone who knows the Mac password can use it in place of Touch ID.
- The person's own Claude Code, Cursor or Antigravity account and its permissions are outside changehop.

**Spike before building (13a).** Confirm that an unsigned, un-notarised app can create and use a Secure Enclave key through CryptoKit, on the Mac that will build it. A command-line tool ([age-plugin-se](https://github.com/remko/age-plugin-se)) does this, which suggests it can. The keychain APIs that need [signing entitlements](https://developer.apple.com/forums/thread/777179) are avoided by saving the key's opaque handle to a file. If the spike fails, stop and report. The fallback choices (passphrase made mandatory in the app, or a paid Developer account) are the person's decision.

### 4. App interface in the core

One new command, `changehop app serve`: JSON lines over stdin and stdout, started by the app as a child process. No port is opened.

- `hello` returns the core version and protocol version. The app refuses a mismatch and says which side to update.
- Read calls: projects, summary, changes, change, code, mode, runs, run report, brief preview, requests, memory, doctor.
- Write calls: the signed actions in section 3, plus stop, set manual, add project, repair setup, run tests, capture on or off, notification settings.
- Events: the core pushes "something changed" using the dashboard's existing state token. The app then reloads.
- Plain-English wording comes from the dashboard model (`src/dashboard/model.ts`), so the two never disagree.
- Errors carry the same message and next step the CLI prints.

### 5. Core work needed first

| Needed | State in 0.1.0 | Work |
| --- | --- | --- |
| `changehop doctor` | Missing | Add the command and a JSON result. Each problem has a fix or plain steps. |
| Machine-readable reads | Missing | The app interface in section 4 |
| App approval path | Missing | Section 3 |
| Memory search, correct, delete, notes | Only add and list decisions | Add them. See the rule below. |
| Agent activity | Last seen, publishes, reports, runs | Derive one status line. Do not invent live activity. |
| Unfinished and blocked | No such idea | Define as below |
| Notifications | Sent with `osascript` | When the app is running, the app sends them and the core does not |

**Memory rule.** A decision that arrived with an approved change may be covered by its passphrase signature. Editing it in place would break the signature. So "correct" adds a new entry that replaces the old one, and "delete" hides the entry from briefs and `get_context`. The change history keeps the original. Decisions the person typed can be edited and deleted directly.

**Agent status,** first match wins: a run is in progress; its change is waiting for you; an approved change it has not picked up; last connected (time).

**Blocked:** an agent cannot receive a change because it waits for review, or its run failed or was stopped. changehop does not know what an agent needs for its task, so the app never claims that.

**Unfinished:** a request with no work report, a run that did not finish, or an API change in the code that nothing published.

### 6. Screens

| # | Screen | Shows | Actions | Empty or problem state |
| --- | --- | --- | --- | --- |
| 1 | Menu bar icon | Number needing you; "Auto" in automatic mode; "!" after a failed run; "?" when not set up | Opens the popover | No number when nothing needs you |
| 1b | Popover | Project, mode, waiting changes, agent lines | Review, Stop all runs, Open | "Nothing needs you" |
| 2 | Home | A live map: the sending agent, you in the middle, the receiving agents. Waiting changes, unfinished and blocked | Review, Stop all runs | "All clear" and last activity |
| 3 | Change | Summary, why, affected endpoints, what could break with file and line, who gets it, git check, last test run, branch and commit. Code only behind "Show code". | Approve, Reject with note, Previous, Next; Waiting and History | Says when changehop could not check something, and why |
| 3d | Locked | Count of waiting changes, before the first unlock | Unlock with Touch ID | Stop and Manual still work |
| 3b | Approve with Touch ID | What happens next | Touch ID or password, passphrase if set | Failure keeps the change waiting |
| 3c | The hop | Which agents the change is on its way to. A rejected change hops back, and a brief hops to its agent. | Review the next change, Back to Home | Shown only after the core confirms the action |
| 4 | Mode | Current mode, what still asks, limits, automatic decisions | Switch per project, Stop all, Undo (automatic approvals only) | Turning on is refused, with the reason, if there is no test command or startable agent |
| 4b | Turn on automatic | Costs per agent, what runs, test command | Confirm with Touch ID | Cancel leaves manual |
| | Run report (click Antigravity on Home) | Change, branch, time used, files changed, test result, that nothing was merged | Show changes, Close | A failed run says why |
| 5 | Handoff | Agent, from, next task, brief preview, warning when the brief reveals a waiting change | Send, Copy the line to say | Needs two agents |
| 6 | Asked and done | Each request, what the agent says it did, what git confirms, "You did not ask for this" | Open the change, Copy a message to undo, Add a request | Explains capture and offers to turn it on |
| 7 | Memory | Search, decisions and notes, why, files | Add, correct, delete | "No decisions yet" |
| 8 | Projects | Name, folder, agents, mode, what needs you | Add, switch, remove, locate a moved folder | "Add your first project" |
| | Add project (from Projects) | Every file it will add or edit, agents, test command | Add, Cancel | Refuses a folder that is not a git repository |
| 9 | Setup | Doctor results | Fix, Repair setup, Check again | Each problem has one fix |
| 9b | First run | Node, git, changehop, first project, pairing | Install or choose | A clear message when Node or changehop is missing |
| 10 | Notifications | Change waiting, run finished or failed, not picked up | Click opens the matching screen | No code or secrets in the text |
| 11 | Settings | Open at login, appearance (Light or Dark, Light by default), notifications, passphrase, capture, shortcuts, limits of approval | Set, change or remove the passphrase | |

#### 6b. Motion

The logo is the idea: a circle hops across an arc and lands as a square. Changes move the same way.

| Moment | Motion | SwiftUI |
| --- | --- | --- |
| Home | Waiting changes float above you. Light travels the arcs. A ring turns around an agent only while its run is in progress. | `TimelineView` with `Canvas` |
| Approve | The fingerprint fills as it is confirmed, then the change flies to each agent and lands with a squash and a ripple | System Touch ID prompt, then `KeyframeAnimator` |
| Mode | Labelled changes move along a belt. Risky ones turn up to you. | `Canvas` |
| Rename in a change | The old field is struck out and an arc draws to the new one | `trim` on a `Path` |
| Asked and done | Lines draw from the request to each result. Work nobody asked for has no line back to it. | `trim` on a `Path` |
| Setup | Checks tick off one at a time as real results arrive | `PhaseAnimator` |
| Moving around | The selected item slides, screens rise in, pressed buttons give | `matchedGeometryEffect`, springs |

Rules for motion:

- It never claims something that did not happen. The hop plays only after the core confirms the approval.
- It never delays an action. Any click skips the rest of an animation.
- Nothing animates when the window is hidden or the popover is closed. Target under 1% CPU when idle, measured in 13b.
- With Reduce Motion on, everything appears in place. Reduce Transparency gives a solid window.
- The Touch ID prompt itself belongs to macOS, so in the real app Apple's own prompt appears over our sheet.

**Agent marks.** The prototype uses simple marks drawn for changehop, not the companies' logos. In the real app, an agent installed as a Mac app shows its own icon, read from that app. The rest keep these marks.

Keyboard: ⌘1 to ⌘6 switch screens, ⌘↩ approve, ⌘⌫ reject, ⌘. stop all, ⌘F search memory, ⌘O add project. Every control can be reached by keyboard and has a VoiceOver label. The person still confirms with Touch ID or the password after ⌘↩.

### 7. A clean Mac, no terminal

- **Node missing:** the app says so and opens the official installer page. It finds Node in the usual places or lets the person choose it, because apps do not get the shell's PATH.
- **git missing:** the app starts Apple's command line tools installer.
- **changehop missing:** with consent, the app installs a private copy from npm into `~/Library/Application Support/changehop`. An existing global install is used if it is new enough. Agent configs then point at whichever copy is in use, and Setup shows it.
- **Gatekeeper:** an unsigned app is blocked on first open. The person allows it in System Settings, Privacy & Security. The README shows the steps.
- **Before release:** a new npm version with the app interface has to be published. Ask first.

A paid Apple Developer account would remove the Gatekeeper warning. It is not needed for this phase. Ask before buying.

### 8. Build order

Stop after each step, report what was checked and what was not, and wait.

| Step | Builds | Check |
| --- | --- | --- |
| 13a | Secure Enclave spike, then doctor, app interface and approval path, with tests | An agent shell cannot read pending contents or approve through the interface. A changed change is refused. Passphrase is enforced. |
| 13b | App shell, menu bar, Home, Change (read only) | Numbers match `changehop pending` |
| 13c | Approve, reject, mode, stop, undo, handoff | Real change approved and received by a second agent |
| 13d | Asked vs done, memory, projects, setup, notifications, settings | Every row in section 6 |
| 13e | Packaging, README, clean-Mac test | The done-when below |

### 9. Done when

On a Mac with none of Node, git or changehop, a person installs the app, sets up a project, approves a real change made by a real agent and hands off to another agent, without opening a terminal.

The terminal rule covers changehop. The agents themselves must already be installed and signed in.

### Checked before building (2026-12-24)

- **Secure Enclave spike: passed**, on macOS 27.2 (Apple silicon) with Xcode 27.3. A throwaway app with an ad-hoc signature, no Team ID and no entitlements created a P-256 key that needs a person, kept its handle in a file, and used it from a new process. Without a person macOS refused to sign (LocalAuthentication -1004). With a fingerprint it signed a one-time challenge; Node verified it and refused an altered one. Not checked: the Mac password instead of a fingerprint, an Intel Mac, macOS 14 itself.
- **Found by the spike:** the handle is not tied to the app. A second app with another bundle id loaded the same file. It cannot sign without a person, but it can bring up a Touch ID prompt of its own for this key. So the file is readable by the user only, the app shows its own sheet before every prompt, and README tells people to cancel a prompt they did not ask for.
- **The core is at 0.2.3, not 0.1.0.** Already there and reused: `changehop doctor`, memory search, edit, keep and delete, agent status with unfinished and blocked, "needs you", sessions, the timeline, solo mode. Still missing: a JSON interface, the approval path, correcting and deleting decisions, and handing notifications to the app.
- Cursor is Grok Build now (Phase 8). The app uses the names the core gives.

### 13a as designed

`changehop app serve` speaks JSON lines. A request is `{"id": 1, "call": "changes", "project": "/path", "params": {}}`. The answer is `{"id": 1, "ok": true, "result": {}}` or `{"id": 1, "ok": false, "error": {"problem": "", "next": ""}}`. An event is `{"event": "changed", "project": "", "text": ""}`.

**One rule for every call: the interface never asks for less proof than the command line does.**

| Proof | Calls |
| --- | --- |
| None: any shell may do it today | `hello`, `projects`, `summary` (counts only while locked), `mode`, `runs`, `doctor`, `stop`, `mode.manual`, `project.plan`, `project.add`, `project.locate`, `repair`, `commands`, `test` |
| Unlocked: one signature per app launch | `changes`, `change`, `code`, `run`, `brief`, `requests`, `memory`, `mode.plan`, full `summary`, `request.add`, `decision.add`, `memory.keep`, `capture`, `notifications` |
| Its own signature, every time | `pair`, `unlock`, `approve`, `reject`, `send`, `handoff`, `mode.automatic`, `undo`, `memory.edit`, `memory.delete`, `decision.edit`, `decision.delete`, `command.set`, `passphrase.set`, `passphrase.off`, `project.remove` |

- **Signing.** `begin` names the action. The core checks that it is possible now and answers with a one-time challenge: the action, the project, every parameter, a hash of the content, a random value and an end time two minutes later. `confirm` returns the signature. A challenge is spent by the first try, right or wrong, and lives only in the process that made it.
- **What the person looked at.** `change` returns a hash of what it showed: the change, its drafts, what it contradicts and who gets it. `begin` must send that hash back, and the core compares it again at `confirm`. If anything differs, it refuses and says to look again. `brief` and `memory` work the same way.
- **Pairing** is per project, with one key per Mac. The public key is kept in `app-key.json` next to the approval keys, and in the project's database. Both must agree. A different key is refused until the person runs `changehop app unpair` in a terminal. Pairing needs the passphrase if one is set. changehop shows a desktop notification when a key is paired, and `changehop doctor` lists it, so pairing never happens unseen.
- **Agent shells.** `app serve` refuses to start in a shell it knows is an agent's, as `changehop approve` does.
- **Passphrase.** It is a field of `confirm` only. It is never logged, stored or repeated in an error.
- **Run tests** starts `changehop verify` as a child process, so Stop still answers while tests run.
- **Notifications.** When the app says it can show notifications, changehop hands them to it. While the app is locked they say only that something waits. If the app is gone, changehop shows them itself again.
- **Decisions.** The person's own can be corrected or deleted. For one that came with an approved change, correcting adds an entry that replaces it and deleting hides it; the change itself is never edited. The CLI gets the same: `changehop decision edit` and `changehop decision delete`.

**What this does not protect against** (README and SECURITY.md): the list in section 3 above, and one more. The first pairing trusts whoever pairs first: a program running as you could pair its own key before you do. changehop tells you when a key is paired; a passphrase stops such a key from approving anything. And since the key's handle is a file, another program can ask macOS to use it, which shows a Touch ID prompt the person did not cause. The app shows its own sheet first, and the README says to cancel any other prompt.

### 13a as built (2026-12-24)

As designed, with these additions:

- `project.removal` shows what removing would delete, and needs the unlock. `settings` works while locked and holds only on/off states. `notifications.ready` and `notice.done` carry notifications. Before it is unlocked, `mode` leaves out the reasons, because a reason can quote a waiting change.
- `begin` also returns `say`, one sentence the app shows on its own sheet before Touch ID, and `passphrase`, whether the action needs it.
- Unlocking ends when the key on this Mac is unpaired or replaced, in processes that are already running too.
- The data moved to schema 24: `app_key`, `app_notices`, and `replaced_by` and `hidden_at` on `decisions`.
- `handoff` saves the exact text that `brief` showed, so nothing can change in between.
- The core checks every second whether something changed. With five projects open that took about 0.1 s of processor time in 30 s.

**Not covered by the tests:** a real Secure Enclave signature. The spike showed that Node accepts one; the tests use a P-256 key made in Node. The Mac password in place of a fingerprint, an Intel Mac and macOS 14 have not been tried.

### 13b as designed (2026-12-24)

**What it is.** A Swift package in `app/macos/`: `ChangehopKit` (finding Node and changehop, the JSON lines, the Secure Enclave key, the app's state) and the SwiftUI app on top of it. No third-party packages. `app/macos/build.sh` makes `changehop.app`, signed for this computer only.

**What it shows.** The menu bar icon and popover, the main window with Home and Change (Waiting and History), and the locked screen with pairing and unlocking. Only screens that exist are in the sidebar; there are no buttons that do nothing yet. Reading waiting changes needs the signed unlock from 13a, so pairing is part of this step although approving is not. In place of Approve and Reject, a change shows the terminal command for them.

- **Finding the core.** The app looks for Node 22.13 or later and for changehop in the usual places, and says which one is missing. A build made in this repository uses this repository's copy. Downloading them is 13e.
- **The number** in the menu bar counts the waiting changes of every project. Home and the sidebar count the open project, as `changehop pending` does there.
- **The map** keeps each agent in a fixed place, so nothing jumps when another agent publishes: the first on the left, the others on the right. Light travels only where something is on its way: from the publisher to you while its change waits, and from you to an agent that has not applied an approved change or is working in a run. Otherwise the map is still.
- **Motion runs in Core Animation,** not in `TimelineView` as section 6b says. macOS then moves the layers without waking the app, which is how it stays under 1% CPU.
- **Field by field.** The core compares the shapes, not the app: each endpoint of `change` also carries `note` (the sentence `changehop pending` prints) and `request` and `response` rows, each `same`, `added`, `removed` or `changed`; null when a shape cannot be read, and then the app shows the text.
- **Before it signs,** the app reads the challenge and refuses one for another action or project.
- **For development only,** a debug build can use a key kept in memory, so screens can be tested without a fingerprint. Release builds do not contain that code.

### 13b as built (2026-12-24)

As designed, with these details:

- **`counts` also has `failed`,** the runs with problems, which are visible while locked like the other counts.
- **Added fields stand in their place** in the new shape, and removed ones in their old place, so a renamed field lines up with its old name.
- **"What could break" also lists code that is broken already,** when the backend was saved before the change was published and the line uses one of the change's endpoints. Before, the dashboard and the app would have said that nothing breaks. One function in the core serves both.
- **"Unfinished and blocked"** shows what the core's status says about each agent. A request is listed as unfinished only when a newer session has ended without reporting it, as in `changehop status`.
- **Approved changes are called "Cleared",** the word the core gives and the dashboard uses.
- **`app/macos/demo.sh`** tries the app on a made-up project with its own keys and settings.


### 13c as designed (2026-12-24)

**What it adds.** Approve, Reject with a note, choosing who gets a change, choosing a side when changes contradict, Undo, the Mode screen, Stop, the run report and Handoff. The sidebar gets Handoff and Mode. The keys keep their final numbers: ⌘1 Home, ⌘2 Changes, ⌘3 Handoff, ⌘6 Mode; ⌘4 and ⌘5 come with 13d. ⌘↩ approves, ⌘⌫ rejects, ⌘. stops everything.

- **One way for every signed action.** The app asks the core to prepare it (`begin`), shows the core's own sentence on a sheet, and asks for the passphrase there if one is set. Only when the person presses Confirm does it ask the core again, so the two-minute limit starts then. If the sentence is different by then, the sheet shows the new one and nothing is signed. macOS then asks for the fingerprint or the password.
- **Before it signs,** the app also compares the challenge's change id, the hash of what was on screen and the agent of a brief with what it asked for, besides the action and the project.
- **A change that changes on screen.** If a waiting change is replaced by a different version while the person looks at it, the app says so. The hash of what was on screen when they pressed Approve is the one that is sent, so the core refuses an old one.
- **The hop** plays after the core has confirmed, and only then. It shows the agents the core named, in the core's words, and never says that an agent has received something: the change is on its way until the agent picks it up. Every button works while it plays.
- **Failure or cancel** leaves the change waiting. A cancelled fingerprint keeps the sheet open; a problem is shown on the sheet.
- **Stop all** stops every project, not only the one on screen, because the menu bar icon speaks for all of them. It works while locked, needs no proof, and says what it stopped. If a project could not be reached, it says which one.
- **Manual** is one click. **Automatic** first shows what the core's plan says: which agents it can start, what each costs, the test commands, the rules and the limits. When the core says no, the reason is shown and there is nothing to confirm.
- **The moving belt on Mode is an example** and is labelled as one. It is not a list of real changes. It stands still with Reduce Motion or when the window is hidden.
- **Undo** is offered only where the core says it is possible: `mode` marks each automatic approval with `canUndo`.
- **Handoff** shows the brief exactly as it will be saved, and names the waiting changes it reveals. The brief is read again when the choices change, and sent only if it is the one on screen. In a project with one agent it says why there is nothing to hand off.
- **Run report** opens from an agent on the map, from "Unfinished and blocked" and from Mode. It says that nothing was merged only when the core says so.
- **Debug builds** go to `app/macos/build/debug/`, so a test build never replaces the app the person uses.

### 13c as built (2026-12-24)

As designed, with these details:

- **The app asks the login shell for its PATH once at start,** with a limit of five seconds, and takes nothing else from it. An app opened from Finder gets a short PATH, and would say that agents and test commands are missing. An API key in the shell's settings is not read, so automatic mode that needs one is turned on in a terminal.
- **After an approval the app says how each agent gets the change,** in the core's words, not "It is on its way": an agent that changehop cannot start gets it only the next time the person uses it.
- **A brief no longer warns about the receiving agent's own waiting changes.** That agent wrote them.
- **"Stop all" ends automatic runs only,** as `changehop stop` does. A run started in a terminal is stopped there, and its report says so.
- **The Undo button** follows `canUndo`, which the `mode` answer now has for each decision.

### 13d as designed (2026-12-24)

**What it adds.** Five screens: Asked and done, Memory, Projects, Setup and Settings; and notifications shown by the app. The sidebar has Home, Changes, Handoff, Asked and done, Memory, Mode (⌘1 to ⌘6), and below them Projects, Setup and Settings (⌘,). ⌘F searches memory, ⌘O adds a project.

- **Asked and done.** The core puts each request together, not the app: what was asked, what the agent says it did, what git shows for each file, what nobody asked for, and what changed without a word. An item says "Git shows these files changed", "Git does not show all of it" or "Git cannot tell". It never says "done": changehop compares files and cannot judge the meaning. Work nobody asked for stands under the request that came before it, without a line to it. The core also writes the message to undo it, and names the agent's change that touched the same files. With capture off, the screen says what capture does and offers to turn it on, or to type a request.
- **Memory.** One search over decisions and agents' notes. Correct and Delete need a signature, as designed in 13a; adding a decision and "Still right" (for a note whose files changed) need the unlock. A decision that came with a change is replaced or hidden, and the screen says that the change keeps it.
- **Projects.** Add shows every file first and which agents are chosen. A project that is already there can get another agent the same way. Remove shows what goes, and asks separately about the data and about runs that still have a branch. A folder that moved can be located. One that was deleted can be taken off the list (`project.forget`, new in the core): only when the folder is not there, and only by an unlocked app.
- **Setup.** The results of `changehop doctor`, one row for each part, with its worst line; opening a row shows every line. The core marks the problems that `changehop init` repairs, and those have the button Repair setup; every other problem shows its steps. The test commands are here too, because automatic mode needs one: use a suggested one or type it (signed, since changehop runs it on this computer), then run them.
- **Settings.** Open at login, appearance, notifications, saving what is asked (capture), the approval passphrase (set, change, turn off), what approval does not protect against, and the keys.
- **Notifications.** macOS asks once whether changehop may show them, after the first pairing. Until the person allows it, and when macOS did not show one, changehop shows them itself as before. They never approve or reject; a click opens the change or the run. Three kinds can be turned on or off for each project: a change is waiting (on), a run finished (on), an update is not picked up after an hour (off). The last one works while the app is open, and says each update once. In automatic mode the person is always told when a change waits for them or automatic mode stopped.
- **Schema 25:** a notice can name a run, so that a click opens it.
- **Not in this step:** installing Node, git or changehop from the app, and the guided first run. They are 13e. Until then the app says what is missing.

### 13d as built (2026-12-24)

As designed, with these details:

- **What git shows is said in four ways:** "Git shows the change", "Git shows only part of it", "Git shows no change" and "Git cannot tell". Files that changed in a folder several agents share, and that no agent reported, are listed below the requests.
- **A run that finished is a notification of its own** and can be turned off. A run that failed, automatic mode that stopped, and an agent changehop cannot start are always told.
- **Texts for the app name no terminal command.** The system's own notification still says what to type.
- **⌘F searches Memory** in the whole app. ⌘[ and ⌘] also go through requests and memory.
- **The app signs only what the person chose, word for word:** for each action it compares every parameter it knows with the challenge (the text of a correction, the command, what is deleted), not only the change and the receiver.
- **Test commands are set in Setup, not removed there.** `changehop commands remove` in a terminal removes one.

### 13e as designed (2026-12-24)

**What it adds.** The app on a Mac that has nothing yet: it finds or helps to install Node, git and changehop, and leads to the first project and Touch ID. A disk image to give to others, and the README for it.

- **Before it starts changehop, the app looks at the Mac:** Node 22.13 or later, a git that works, and a changehop that has the app interface (0.3.0 or later). If one is missing, the window shows five steps: Node, git, changehop, your first project, Touch ID. Each says what was found and has one button. The app looks again every few seconds while the window shows the steps, and when the person comes back to it, so nobody presses "Try again" after an installer.
- **Node:** the button opens Node's own download page. A Node in an unusual place can be chosen; the app asks it for its version before it uses it. The PATH of the terminal is searched too.
- **git:** `/usr/bin/git` exists on every Mac and only opens Apple's installer when the tools are missing. So the app first asks `xcode-select -p`, which opens nothing. The button starts Apple's installer (`xcode-select --install`). changehop itself is not started before git works, so that it cannot open that installer unasked.
- **changehop:** an npm install that is already there is used if it is new enough. Otherwise the button installs a copy for the app only, from npm, into `~/Library/Application Support/changehop/core`. The app says what it downloads and from where before the person presses it. It installs the version the app was built for, without install scripts and without npm's audit call. The download goes to a folder beside it, is started once to see that it is that version, and only then takes the place of the old one. A failed download changes nothing.
- **An older changehop of the person's own** is named with its version. They can update it in their terminal, or let the app keep its own copy; the app then says that Setup has to be fixed in each project, because the agents still start the old one.
- **The first project and Touch ID** are the last two steps of the same window. After Touch ID the app shows Home.
- **Packaging.** `app/macos/build.sh package` makes `build/changehop-<version>.dmg` with the app for Apple silicon and Intel and a link to Applications. The app has the version of the npm package it was built with, and nothing from this computer in it. It is signed for no one ("ad hoc"), so macOS blocks it the first time; README shows Apple's steps. A paid Apple account would remove that, and is not bought.
- **Version 0.3.0** is the first with the app interface. Publishing it to npm and putting the disk image on GitHub each need the person's yes. Until then the packaged app cannot install changehop by itself, and says that npm does not have that version yet.
- **Clean-Mac test.** This computer has Node, git and Xcode, and no virtual Mac. What can be checked here: the steps against pretended Macs, a real install with npm into an empty home folder, and the whole way from there (add a project, pair, a change over the real MCP server started from the project's own config, approve, hand off). The done-when itself needs a Mac without these tools, and is the person's check.

### 13e as built (2026-12-24)

As designed, with these details:

- **The order is Node, git, changehop, project, Touch ID,** and only the first open step has its button. The steps stay until Touch ID is on in the first project, and never come back after that.
- **The person's own npm install comes first** when it is new enough; the app's copy is used only without one. The app's copy must have at least the app's version, so a newer app asks to replace it.
- **When the app installs its copy beside an older changehop,** it says that the agents still start the old one and what to do: Fix in Setup, a restart, and an update.
- **git that waits for the Xcode licence** is told apart from git that is missing.
- **`build.sh package` stops** if the app names a folder of this computer. It has no test code in it.
- **The real install is a test of its own** (`CleanMacTests`). It downloads from npm, so it runs only when it is asked for.
