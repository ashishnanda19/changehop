# Progress

> The product was renamed **changehop** in Phase 7. Entries before that say "bridge", the name it had then.

## Version 1 plan

| Step | What | Status |
| ---- | ---- | ------ |
| 1 | Foundation: setup, database, ping, `bridge init`, demo app, README | Done |
| 2 | Tools: publish_change, get_updates, get_details, ack_update, agent rules | Done |
| 3 | Approval CLI: pending, approve, reject, log | Done |
| 4 | Less noise: diff checks, one pending change per endpoint, short updates, reverts | **Done (second pass to match prompt.md), waiting for your check** |
| 5 | EVAL.md | Guide written; **stand-in runs done** for the same-checkout and separate-branch setups; real Cursor runs not done yet |
| F1 | `bridge dashboard`: local review page with requirements | Done |
| F2 | `bridge check`: frontend API calls against the backend | **Done, waiting for your check** |
| F3 | Lane lock: folders per agent, warnings in the CLI and dashboard | **Done, waiting for your check** |
| F4 | Antigravity as a third agent; one adapter per agent, neutral core | **Done, waiting for your check** |
| F5 | Skill suggestions from approved sources; install only after your yes | **Done, waiting for your check** |
| F6 | Vector store, only if needed: measured; **not needed**. Fixes (a), (b) and (c) made | **Done, waiting for your check** |

## Step 1: Foundation (2026-12-22)

**Done when:** ping works from both Claude Code and Cursor and each reports its own name.

Built:
- Package setup: TypeScript, `bin/bridge.js` entry with a Node 22.13+ check, `npm run build`, `npm test`, `npm run typecheck`.
- MCP config formats checked against the current official docs for Claude Code and Cursor (see DECISIONS #16).
- `.bridge/bridge.db`: `node:sqlite`, WAL mode, busy timeout, versioned migrations, and the full schema from SPEC.md (`agents`, `changes`, `change_endpoints`, `change_files`, `acks`).
- One shared database for all worktrees, located in the main checkout.
- Agent registry: an unknown or missing `BRIDGE_AGENT` gives an error with the fix and spots case typos.
- Adapters for Claude Code (`.mcp.json`) and Cursor (`.cursor/mcp.json`). They keep other entries and never replace a `bridge` entry that bridge did not write.
- `bridge init`: idempotent, creates `.bridge/`, updates `.gitignore`, prints plain-English next steps.
- MCP server over stdio with `ping`. It returns the agent's name, the repo root, its checkout and branch, the database, and the other agents.
- Demo app: Express 5 API with in-memory users and orders, a plain frontend, and `npm run demo -- <folder>`.
- README with exact setup and test steps.

Tests: 53 passing, across location, database, schema, agents, init, CLI, demo API, demo script, and end-to-end over stdio.

Verified for real (2026-12-22):
- **Claude Code:** `claude -p` in a fresh demo called `ping` and got back `You are: claude-code (Claude Code)` and the repo root.
- **Cursor config:** the exact command in the demo's `.cursor/mcp.json`, started from another folder by an MCP client, returned `You are: cursor (Cursor)` with the same root, and saw claude-code as last seen.
- **Not yet verified:** Cursor's own app calling ping. There is no Cursor CLI on this machine, so this needs you (README, Test step 4).

## Step 2: The four tools (2026-12-22)

**Done when:** you rename a response field in the demo through Claude Code, and Cursor updates the frontend without you explaining the change.

Built:
- `publish_change`: validates input and names each missing or bad field, refuses secrets and `.env` values, records branch, commit and uncommitted state, and supersedes older versions of the same endpoints. **For step 2 only, changes are approved straight away** (`AUTO_APPROVE` in `src/core/changes.ts`).
- `get_updates`: approved changes from other agents that this agent has not acknowledged, breaking first. Never shows its own changes, except its own rejected ones.
- `get_details`: one change in full. Refuses pending or rejected changes from other agents.
- `ack_update`: per-agent read state. Idempotent.
- Rules written by `bridge init`: a `CLAUDE.md` section (publish after API changes) and `.cursor/rules/bridge.mdc` (get, apply, ack before frontend work). Formats checked against the current docs.

Tests: 120 passing. New tests cover input validation (every field), secrets, publish, filtering of own and acknowledged changes, superseding, visibility, acks, rules files, and end-to-end over stdio, including two processes publishing and reading at once (50 parallel writes).

Verified for real (2026-12-22, fresh demo):
- **Claude Code**, asked only to "rename name to fullName in the backend", called `publish_change` on its own because of the CLAUDE.md rule. It sent three endpoints, all marked breaking, with complete shapes.
- **A Claude stand-in for Cursor**, connected as `cursor` and given only the Cursor rule text and an unrelated frontend task ("add a loading message"), called `get_updates`, applied `fullName` in the two places that used `name`, and called `ack_update`.
- **Not yet verified:** the Cursor app itself (no Cursor CLI here). This is the test in "How to try step 2".

### How to try step 2
1. `cd ~/Desktop/Bridge && npm install && npm run build`
2. `npm run demo -- ~/bridge-demo-2` (a new folder; or run `bridge init` again in an older demo so it gets the rules).
3. Cursor: open `~/bridge-demo-2`, turn **bridge** on under **Customize**, and start a **new** Agent chat.
4. Claude Code: `cd ~/bridge-demo-2 && claude`, approve the bridge server, then say: *Rename the user field `name` to `fullName` in the backend API. Only edit files in backend/.* Allow `publish_change` when asked.
5. Cursor, without mentioning the rename: *Add a "Loading users…" message to the users list while it loads.* Click **Run tool** for the bridge calls.
6. Check: `npm start`, open http://localhost:3000, and confirm the names show and "Orders for …" uses the full name.

## Step 3: Human approval (2026-12-22)

**Done when:** a rejected change never reaches Cursor.

Built:
- New changes are **pending**. `get_updates` and `get_details` only give other agents approved (or superseded) changes.
- CLI: `bridge pending` (plain English: what changed, why, what could break, with breaking changes marked and no shapes), `show <id>` (everything, including shapes), `approve <id>` (asks `[y/N]`), `reject <id> [note]`, and `log [--status] [--agent] [--limit]`.
- Approve and reject refuse without an interactive terminal or inside an agent's shell. No MCP tool can approve, reject or set a status.
- The rejected change and your note go back to the publishing agent only, until it acknowledges them.

Tests: 147 passing. New tests cover pending and rejected changes never appearing in `get_updates`, `get_details` or `ack_update` for other agents (in the core and over MCP), every CLI command and its errors, the approval prompt (only y or yes approves), refusals without a terminal, in an agent's shell and via the real binary with piped input, the absence of approve or reject tools, and the done criterion end to end: Claude Code publishes over MCP, the human rejects in the CLI, and Cursor's `get_updates` and `get_details` never show it, while an approved change does arrive.

Verified for real (2026-12-22, fresh demo, real terminal through a pty): `bridge pending` output as intended; `bridge reject` with a note, then Cursor's `get_updates` showed only the approved change and `get_details c1` was refused; Claude Code's `get_updates` showed the rejection and the note. `echo y | bridge approve c1` from Claude Code's shell was refused.

### How to try step 3
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-3` (or run `bridge init` again in an existing demo to refresh the rules).
2. Claude Code in `~/bridge-demo-3`: *Rename the user field `name` to `fullName` in the backend API. Only edit backend/.* It publishes and tells you the id (c1).
3. In **your own terminal** in `~/bridge-demo-3`: `bridge pending`, then `bridge reject c1 "Keep name; the mobile app still reads it"`.
4. Cursor, new Agent chat: *Add a "Loading users…" message to the users list.* It calls `get_updates` and finds nothing, so the frontend keeps using `name`.
5. Optional: ask Claude Code *Check bridge for updates.* It sees the rejection and your note.
6. Optional control: have Claude Code publish another change, run `bridge approve c2`, and check that Cursor picks that one up.

## Step 4: Less noise (2026-12-22)

**Done when:** only the final shape arrives.

Built:
- **Merged updates:** approved changes from one agent that share endpoints arrive as one update (`c1+c2+c3`) with only the final shapes. Each change's one-line summary stays as history.
- **Breaking changes never cut:** a merged endpoint is breaking if any change in it was, and shortened histories keep every breaking change.
- **Reverted changes dropped:** through a new optional `reverts` field, or detected when an endpoint ends exactly where it started. The reader is told what was skipped.
- **Replaced changes dropped:** older changes covered by a newer one the reader already handled.
- **Claims checked against git:** at publish, against a snapshot of the previous publish. Routes that changed but were not published, listed files that did not change, and "no changes at all" are reported to the agent and in `bridge pending` and `show`. These are advice, not errors.
- Rules and tool descriptions now explain merged ids and `reverts`.

Tests: 182 passing. New tests cover route detection, the git check (matching claims, unpublished, new and removed routes, unchanged files, no diff, committed changes, "since the previous publish", undoing an uncommitted change, frontend code ignored), merging (chains, publishers kept apart, pending excluded, merged ids for details and acks), never cutting a breaking change, declared and detected reverts, replaced changes, refused `reverts`, the database upgrade, and end to end over MCP: three iterations reach Cursor as one update with only the last shape; a change and its undo never reach Cursor; an unpublished route is reported to the agent and in `bridge pending`.

Verified for real (2026-12-22, fresh demo): Claude Code's rename produced no warnings, so there were no false alarms on a real edit. Asked to undo it, Claude Code published `reverts: ["c1"]` without being told to. After both were approved, Cursor's `get_updates` returned nothing, with "c2 undid c1, which you never applied". That run also exposed a false "no changes" warning, which is now fixed (DECISIONS #50).

### Second pass: matching the step 4 brief in prompt.md (2026-12-22)

prompt.md's step 4 asks for more than the first pass did: one *pending* change per endpoint with the net difference from what the other agent last received, no-net-change changes dropped, and short `get_updates` items (endpoint, what changed, new shape, files to read). Added:
- **One pending change per endpoint:** a new publish absorbs the same agent's older pending changes for the same endpoints as drafts. Approving it sends the drafts too; a draft cannot be approved alone (DECISIONS #52–#54).
- **Net change in `bridge pending`,** per endpoint, against the last approved version: "response removes name; adds displayName, avatarUrl (compared with c1, the last version they got)" (#55).
- **No net change, dropped:** a rename and its undo leave nothing to approve and send nothing (#56).
- **Short updates:** "Changed since c1: response: removed name; added displayName: string", the new shape, and the files to read. Summaries appear only when shapes cannot be compared. History and reasons are in `get_details` (#57, #58).
- Rules and tool descriptions now say to call `get_details` only for reasons or history. Migration 4 (#59).

Tests: 197 passing (was 182). New tests cover the brief's list: a field renamed twice, a change reverted (pending and approved), an unpublished route (already covered), and many changes at once (40 changes across 5 endpoints, plus another publisher and a pending change, become 5 short updates with all 3 breaks kept). There are also tests for shape comparison, drafts and approval, refusing to approve a draft, rejecting a merged change, never dropping shape-preserving changes, partial overlap, and the v3 to v4 upgrade.

**Before and after** (same script, real MCP server and CLI). Cursor has `{ id, name, email }` from c1. Claude Code then renames `name`→`fullName`, adds `avatarUrl`, and renames `fullName`→`displayName`:

- Before (step 3): `bridge pending` listed 3 changes. Cursor got one update, `c4 ... Renamed fullName to displayName`, which is wrong for code that still has `name`.
- After: `bridge pending` lists 1 change (c4, drafts c2 and c3, "response removes name; adds displayName, avatarUrl (compared with c1)"). Cursor gets:
  ```
  c2+c3+c4  BREAKING  from claude-code, branch main, commit 6efd9f3 (3 changes merged)
      GET /api/users/:id  BREAKING
        Changed since c1: response: removed name; added displayName: string, avatarUrl: string
        New response: { id: number; displayName: string; email: string; avatarUrl: string }
      Files to read: backend/app.js
  ```

Verified for real (fresh demo): Claude Code made the three edits as three separate `claude -p` requests and published each. It read bridge's reply and told the user the edits had been merged. `bridge pending` showed one change; `bridge approve c1` (in a terminal) was refused with "merged into c3"; `bridge approve c3` sent all three. A Claude stand-in connected as Cursor called `get_updates` (not `get_details`), used `displayName` and `avatarUrl` in the frontend, and acknowledged `c1+c2+c3`. Correction: a harness bug meant this stand-in got no rule text, only bridge's own tool descriptions and server instructions (see Step 5).

### How to try step 4
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-4`.
2. Claude Code, as three separate requests, without approving in between: *Rename the user field `name` to `fullName` in the backend API.*, then *Add an `avatarUrl` string to users in the backend API.*, then *Rename the user field `fullName` to `displayName` in the backend API.* (each time: "Only edit files in backend/").
3. Your terminal: `bridge pending`. It shows **one** change (c3) listing c1 and c2 as drafts. `bridge approve c3`.
4. Cursor, new Agent chat: *Show each user's avatar next to their name.* It should get **one** update, `c1+c2+c3`, with the final shape only, and use `displayName`.
5. No net change: ask Claude Code *Rename `displayName` to `nickname` in the backend API*, then *Undo that rename*. `bridge pending` shows nothing, and `bridge log` shows both as `merged` / `dropped`.
6. Unpublished route: change a route in `backend/app.js` by hand, then ask Claude Code to publish a change that doesn't list it. `bridge pending` shows "Check against git".

## Step 5: Evaluation guide (2026-12-22)

[EVAL.md](EVAL.md) describes 5 frontend tasks on the demo app: a renamed field, a new field plus an unrelated change, a new endpoint with a changed request, pagination, and a new error format. Each task is run once with Cursor reading the backend itself (through a matching "explore the backend" rule) and once with bridge, recording Cursor tokens, whether it worked, hand corrections, and publish quality. Run it now that step 4 is built; record the bridge commit in the guide.

### Open items
- DECISIONS #3 (the server starts on setup errors) and #23 (stricter superseding): decided, both kept as built (DECISIONS #117). SPEC.md "Superseding" updated to match.
- prompt.md: Steps 0–4 and the EVAL guide are done. You started Feature 1 (the dashboard) and Feature 2 (contract check) on 2026-12-22. The other features (lane lock, third agent, skills, vector store) still wait, as prompt.md says, until the EVAL.md runs show a real saving and other developers use bridge again on their own.

### Stand-in runs (2026-12-22)
All 5 EVAL.md tasks were run in two setups, with Claude (`claude -p`, Sonnet 5.5) standing in for Cursor and automatic checks in jsdom (`eval/standin/`, DECISIONS #61). Full tables are in EVAL.md under "Stand-in results".
- **Same checkout:** with bridge **+32% tokens, +11% cost**. The demo backend is tiny, and the stand-in still re-read it to double-check the update.
- **Separate branch** (the frontend agent's checkout does not have the backend change): with bridge **−30% tokens, −16% cost, cheaper in all 5 tasks**.
- **"Trust the update" rule** (DECISIONS #64): separate branch **−39% tokens, −23% cost**; shared checkout +21% tokens, +11% cost. Adopted.
  - It stops the agent re-reading the backend code, and runs got faster.
  - The improvement over the old rule is within single-run noise (EVAL.md, "Analysis").
  - With the rule, the separate branch was cheaper than no bridge in all 5 tasks.
- **Correctness:** 30/30 runs passed every check. **Publishing:** Claude Code published correctly and unprompted in all 5 tasks.
- **Fixed along the way:**
  - a false git-check warning when one set of edits is published as two changes (#60);
  - "Files to read" pointing at stale files in a separate checkout (#62);
  - a harness bug that voided the first stand-in run (#63).

  Tests: 200 passing.

## Feature 1: Dashboard (2026-12-22)

`bridge dashboard` serves a review page on 127.0.0.1 (SPEC.md, "Feature 1"; DECISIONS #65–#73).
- **Waiting:** each pending change is a declaration in plain English, in numbered boxes: what changed, why, requirement, net change for the other agents, what could break, your decision. A strip shows published → drafts merged → stamped → applied by each agent. Approving or rejecting takes one tick ("I have read this change") and one click. Code is only in a closed "Show code" section.
- **History, Agents, Requirements:** every change with its decision and requirement. What each agent published, applied or skipped. Requirements you record and link to changes; agents never see them (migration 5).
- **Protection:**
  - it starts only from your own terminal and prints a one-time link;
  - one browser session;
  - Host, Origin and form-token checks, plus the tick box;
  - no JavaScript, with a strict CSP.

  As with the CLI, this is not a boundary against a hostile local program.
- **Design:** "customs form" look, which you picked from three sketches. Recorded in DESIGN.md, with screenshots in `.impeccable/review/`.
- **Tests:** 226 passing. New: `test/dashboard.test.ts` (20 tests: access, headers, CSRF and Origin, the tick box, approve and reject, drafts, code hidden, escaping, requirements, history, agents, the command, and the "done when" flow) and `test/requirements.test.ts` (6).
- **Design review:** I applied its fixes:
  - linker folded;
  - boxes 4 and 5 side by side, so Approve is on the first screen at 1280×800 too;
  - neutral note placeholder;
  - "Not yet stamped" in the empty slot;
  - a tighter mobile bar.

### How to try Feature 1
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-f1`.
2. Claude Code (in the demo): *Rename the user field `name` to `fullName` in the backend API. Only edit files in backend/.*
3. **Your own terminal** (not an agent's): `cd ~/bridge-demo-f1 && node ~/Desktop/Bridge/bin/bridge.js dashboard`. Open the printed link.
4. Read the change on the Waiting page without opening "Show code". In box 3, record a requirement (for example *Profile page shows full names*). Tick **I have read this change**, then click **Approve and send to Cursor**. The stamp appears.
5. Cursor, new Agent chat: *Show each user's full name.* It gets the update. Reload **Agents** to see "applied the update", and **History** to see the decision next to the requirement.
6. Check the protection: open the same link in another browser (refused), and `curl -X POST http://127.0.0.1:PORT/c/c1/decide` (refused).

## Feature 2: Contract check (2026-12-22)

`bridge check` compares the frontend's `fetch` and `axios` calls with the backend's routes (paths, methods) and with the approved bridge shapes (field names). It prints problems as `file:line` in plain English, plus what it could not check (SPEC.md "Feature 2"; DECISIONS #74–#80).
- **Done when:** on the demo app, after a rename of `name` to `fullName` is approved, it reports both lines that still read `name`: `frontend/app.js:33` and `:84`. Each report lists what the backend sends now, and the command exits with 1. When an earlier version of the endpoint was approved, it also names the change that removed the field, for example "c2 removed it and added "fullName"". On the demo as shipped it finds no problems and lists the endpoints it could not check yet.
- **Dashboard:**
  - a new **Check** page;
  - on each waiting change, box 5 lists "Breaks in the frontend as it is now: frontend/app.js line 33 uses "name" from GET /api/users".
- **New dependency:** `@babel/parser` 7 (#75).
- **Tests:** 242 passing. New: `test/contract.test.ts` (14: scanning, matching, not-checked reasons, file split, and the demo "done when") and 2 dashboard tests.

### How to try Feature 2
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-f2` and `cd ~/bridge-demo-f2`.
2. `node ~/Desktop/Bridge/bin/bridge.js check`. It finds no problems and says GET /api/users, GET /api/orders and POST /api/orders are not checked, because no approved change describes them yet.
3. Ask Claude Code: *Rename the user field `name` to `fullName` in the backend API. Only edit files in backend/.* Don't ask Cursor to do anything yet.
4. `node ~/Desktop/Bridge/bin/bridge.js dashboard` (your own terminal). On the waiting change, box 5 should list the frontend lines that still use `name`. Approve it.
5. `node ~/Desktop/Bridge/bin/bridge.js check`. It reports `frontend/app.js:33` and `:84` ("reads "name" ... but the backend does not send it. It sends: id, fullName, email") and exits with 1 (`echo $?`). The dashboard's **Check** page shows the same.
6. Ask Cursor to apply the update, then run `bridge check` again. It should find no problems.

## Feature 3: Lane lock (2026-12-22)

`bridge.config.json` assigns folders to agents. When a change touches another agent's folder, bridge warns in `bridge pending`, `bridge show`, `bridge log`, in the dashboard (box 5, History, and the Agents page) and in the agent's own publish reply. It never blocks (SPEC.md "Feature 3"; DECISIONS #81–#87).
- **Two sources:**
  - files the change lists: the author is known;
  - files git shows edited but not listed: the warning says "bridge cannot tell who edited it".
- **`bridge lanes`:** shows the lanes, config problems, and each worktree's uncommitted edits by lane.
- **Done when:** Cursor publishes a change that lists `backend/app.js`. It is stored as pending with the warning "backend/app.js is in Claude Code's lane (backend/), and this change lists it". The warning shows in `bridge pending` and on the dashboard ("It changes 1 file in backend/, which belongs to Claude Code.").
- **Database:** migration 6 widens the warning kinds and keeps existing rows.
- **Tests:** 263 passing. New: `test/lanes.test.ts` (21 tests): the "done when", git-found edits and unknown authors, the owner's own published edits, config validation, broken config not blocking, `bridge lanes`, the Agents page, and the migration from version 5.
- **Fixed on the way:** none.

### How to try Feature 3
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-f3` and `cd ~/bridge-demo-f3`.
2. Run `node ~/Desktop/Bridge/bin/bridge.js lanes`. With no config yet, it prints an example. Save it as `bridge.config.json` (`claude-code` gets `backend`, `cursor` gets `frontend`), then run `bridge lanes` again.
3. Ask Cursor: *Add a `total` count to the GET /api/users response in backend/app.js, and show it on the users page. Publish the change.*
4. `node ~/Desktop/Bridge/bin/bridge.js pending`. The change is waiting, with **Outside its lane: backend/app.js is in Claude Code's lane**. `bridge log` marks it `[outside its lane]`.
5. `node ~/Desktop/Bridge/bin/bridge.js dashboard`. Box 5 says "It changes 1 file in backend/, which belongs to Claude Code". The **Agents** page lists the lanes and the uncommitted edits.
6. Optional, to check unknown authors: edit a file in `backend/` yourself, then ask Cursor to change only `frontend/` and publish. The warning says git shows the backend file changed and that **bridge cannot tell who edited it**.
7. Optional: break the config (for example `"codex": ["x"]`). Publishing still works, and `bridge pending` starts with "Lanes are not checked" and the fix.

## Feature 4: Antigravity, and one adapter per agent (2026-12-22)

Antigravity is the third agent. Its adapter writes `.agents/mcp_config.json` and `.agents/rules/bridge.md` (`trigger: always_on`), following antigravity.google/docs/mcp and /docs/rules. Claude Code's environment variables (`CLAUDE_PROJECT_DIR`, `CLAUDECODE`) moved from the core and the CLI into its adapter. A test now fails if any file outside `src/adapters/` names an agent (SPEC.md "Feature 4"; DECISIONS #88–#94).
- **Done when:** in `test/agents.test.ts`, three MCP servers start from the config files `bridge init` wrote: `.mcp.json`, `.cursor/mcp.json` and `.agents/mcp_config.json`.
  - Claude Code publishes, and the human approves.
  - Cursor and Antigravity both receive the change.
  - Cursor acknowledges it. Antigravity still has it, and `bridge show` says "Handled by: Cursor (…)" and "Not yet: Antigravity".
  - Then Antigravity acknowledges it too.
  - The dashboard has one "Applied by" step per agent.
- **Existing setups:** re-running `bridge init` on a two-agent setup changes only Antigravity's two new files. Data and Cursor's acknowledgements stay. `bridge init --agents claude-code,cursor` keeps a project at two agents.
- **Wording:** messages name every receiver ("Cursor and Antigravity").
- **Tests:** 272 passing. New: `test/agents.test.ts` (9 tests): the "done when", the Antigravity config and rule, re-running init, upgrading from two agents, `--agents`, and the neutral-core check. 9 existing expectations were updated, because they now name three agents.
- **Not tested here:** a real Antigravity install. I followed its docs but have not run it.

### How to try Feature 4
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-f4` and `cd ~/bridge-demo-f4`. `ls .agents .agents/rules` shows `mcp_config.json` and `bridge.md`.
2. Open the folder in Antigravity and trust the workspace. Check that bridge is under **… > MCP Servers > Manage MCP Servers** (CLI: `/mcp`). Ask it to **call the bridge ping tool**. It should say `You are: antigravity (Antigravity)`.
3. Ask Claude Code: *Rename the user field `name` to `fullName` in the backend API. Only edit files in backend/.*
4. `node ~/Desktop/Bridge/bin/bridge.js approve c1` (your terminal). It names both receivers and says it tracks each of them separately.
5. Ask Cursor, then Antigravity, to get and apply bridge updates. Between the two, `bridge show c1` lists "Handled by: Cursor" and "Not yet: Antigravity". The dashboard change page shows "Applied by Cursor" done and "Applied by Antigravity: not yet".
6. Existing setup: in your Feature 3 demo (`~/bridge-demo-f3`), run `node ~/Desktop/Bridge/bin/bridge.js init`. It lists both MCP configs as `unchanged` and creates the two `.agents/` files. `CLAUDE.md` and `.cursor/rules/bridge.mdc` show `updated` once, because the shared guidance now says "other agents" (DECISIONS #94). Your changes and history stay.

## Feature 5: Skill suggestions (2026-12-22)

`bridge skills` suggests Agent Skills from sources you approved. For each one it shows what the skill does, where it comes from, why it fits this project, and which files it would add, in which folders and for which agents. `bridge skills install <name>` copies one only after you answer `y` in your own terminal, and nothing in the skill is run. `bridge skills agents` shows which agent has which skill and the skills used in its changes (`skills_used` in `publish_change`). See SPEC.md "Feature 5"; DECISIONS #95–#102.
- **Done when:** in `test/skills.test.ts`:
  - The answers `n`, empty, `maybe` and `yes please` each write nothing and record nothing.
  - A piped terminal, `CLAUDECODE=1` and `BRIDGE_AGENT` are refused before any question is asked.
  - Approving a source needs a `y` too.
  - With `y`, 6 files land in `.claude/skills/` and `.agents/skills/`. The skill's script (which would create a marker file) is never run.
- **Database:** migration 7 adds `skill_sources`, `skill_installs` and `change_skills`.
- **Tests:** 289 passing. New: `test/skills.test.ts` (17 tests): the "done when", suggestions and their reasons, the Agents page, git sources and fetch, choosing folders, refusing to overwrite, `skills_used`, frontmatter parsing, and the migration.
- **Not tested here:** a real agent loading an installed skill, and fetching a real GitHub repository. The tests use a local git repository over `file://`.

### How to try Feature 5
1. `cd ~/Desktop/Bridge && npm run build`, then `npm run demo -- ~/bridge-demo-f5` and `cd ~/bridge-demo-f5`.
2. Make a test source:
   `mkdir -p ~/my-skills/api-design/scripts && printf -- '---\nname: api-design\ndescription: Design REST API endpoints for Express servers.\n---\n# API design\n' > ~/my-skills/api-design/SKILL.md && printf 'echo ran > /tmp/skill-ran\n' > ~/my-skills/api-design/scripts/check.sh`
   Or use a skills repository you trust.
3. `node ~/Desktop/Bridge/bin/bridge.js skills`. It says no source is approved. Then run `... skills sources add ~/my-skills` and answer `y`. For a git URL, also run `... skills fetch`.
4. `... skills`. You should see api-design: what it does, from where, "Fits because: express (package.json); API (… routes in backend/app.js)", and the files under `.claude/skills/api-design/` and `.agents/skills/api-design/`, with `scripts/check.sh (script)`.
5. `... skills install api-design` and answer `n`. Nothing is written (`ls .claude .agents/skills`). Run it again and answer `y`. The files appear, and `/tmp/skill-ran` does not exist.
6. `... skills agents` lists the skill for each agent. Ask Claude Code to use the skill while making an API change and to say so in `skills_used`. Then `bridge pending` shows "Skills used: api-design".

## Roadmap (ROADMAP.md, from 2026-12-23)

| Phase | What | Status |
| ----- | ---- | ------ |
| 1 | No silent misses | Done |
| 2 | What the person asked against what the agent did | Done |
| 3 | Handoff and `get_context` | Done |
| 4 | Delivery: notifications, auto-refresh, hook delivery, lanes in check | Done |
| 5 | Any agent, and a Codex adapter | Done |
| 6 | Any language, agents that run by themselves, manual and automatic modes | Done |
| 7 | Ready to ship: renamed changehop, one-command install and remove | **Done and published (0.1.0); waiting for your check of the real agents on a clean machine** |
| 8 | Prove it in the real apps: Grok Build, `changehop doctor`, checklists, root-proof tests, Known limits | **Built; waiting for your checklist results (CHECKLISTS.md)** |
| 9 | Never start from zero: turns saved by hooks, agents' notes, solo mode, a short brief, memory you control, the continue benchmark | **Built; waiting for your check in the real apps, and your benchmark run** |
| 10 | Agents working together: changes sent only to agents they affect, contradictions as questions, one warning per shared file, `changehop status` | **Built; waiting for your check in the real apps** |
| 11 | Plain-language visibility: what needs you, what happened since you last looked, each session in the same rows, a searchable timeline, brief sizes | **Built; waiting for your check in the real apps** |
| 12 | Product quality: guided setup, errors with a next step, faster hooks, crash and upgrade safety, export and import, a security review, pages for new users | **Built; waiting for someone new to follow the quickstart** |

## Phase 12: Product quality (2026-12-24)

**Done when:** a developer who has never seen it follows the quickstart without my help. **Not proven yet:** nobody new has tried it.

**Built** (DECISIONS #138; SPEC "Phase 12" and "as built"):
- **Guided setup:** the first `changehop init` asks a few plain questions, suggests the agents it finds, and writes the folders file for you.
- **Errors:** permissions, full or read-only disk, a busy or damaged database, a missing git and a folder another user owns now each say what to do. A test finds errors thrown without a next step.
- **Hook speed,** 6,000 files, on this Mac: the end-of-turn hook went from 750-820 ms to 445-490 ms, with one run of 766 ms among 20; the others take under 200 ms. In a small project it went from 400-470 ms to about 250 ms. `changehop doctor` shows each hook's times.
- **Dashboard speed,** 6,000 files: Home went from 1.8 s to about 0.25 s, Waiting from 5.1 s to about 0.65 s.
- **Reliability:** a backup before each database upgrade; config files are never left half written; a run whose changehop was killed no longer shows as running for ever.
- **`changehop memory export` and `import`.**
- **Security:** six holes found and closed. The worst: a database committed inside a cloned repository could bring its own commands, which `changehop verify` then ran. The others: links out of the project, terminal control codes in the approval prompt, the dashboard's cookie reaching other local servers, a data folder other users could read, and file names with accents being skipped.
- **Pages:** `docs/QUICKSTART.md`, `docs/TROUBLESHOOTING.md`, `docs/PRIVACY.md`, `SECURITY.md`.

**Tests:** 663 (63 files), all passing on 2026-12-24 on macOS, and on Linux with Node 22.13. The full type check (`npm run typecheck`) passes. It found one mistake in a Phase 11 test, which I had missed because I ran a check that leaves the tests out. New: `test/security.test.ts`, `test/reliability.test.ts`, `test/setup-guide.test.ts`, `test/backend-fast.test.ts`, `test/docs.test.ts`.

**Checked by hand:**
- a database made by the published 0.1.1 upgrades, and its approved change still reaches the other agent;
- the dashboard under its new address, in Chrome;
- install, setup, ping through every agent's config, the quickstart's commands and `uninstall` on Linux (Docker, Node 22.13 and 22.24): nothing is left behind;
- install, setup and ping on macOS.

**Not checked:**
- the quickstart with a new person, and any of this in the real agent apps;
- hook speed on a slower computer. Up to 490 ms leaves little room under 500.

**Published as 0.2.0** on 2026-12-24 at 07:47 UTC, and pushed to GitHub (both your choice). It is the first npm version with Phases 8 to 12.
- The file on npm is the one that was tested (shasum d29b552…, 195 files), and matches the repository at c9f3296.
- Installed from npm into an empty HOME, all agents' configs answered `pong`, on macOS and on Linux with Node 22.13. On Linux, `uninstall` left nothing.
- `changehop uninstall` on macOS: you ran the clean-machine check in your own terminal on 2026-12-24. It removed everything changehop had made. The empty HOME kept `.claude` and `.claude.json`: Claude Code makes them itself when `changehop doctor` runs `claude auth status`. They are not changehop's, so uninstall leaves them.
- npm reviewed the version for about five minutes ("Validating") before it could be installed.
- GitHub's push protection flagged a made-up Stripe key in a Phase 9 test. You allowed it, and the test now builds the key from two pieces.
- GitHub's private vulnerability reporting is off, so SECURITY.md's first way to report a problem does not work until you turn it on.

**Published as 0.2.1** on 2026-12-24 at 08:26 UTC, and pushed to GitHub (your choice). It holds the fixes from the real-app check below; the database is unchanged.
- The file on npm is the one that was tested (shasum b3b6f97…, 195 files), packed from 2e4a8d0.
- Tested before publishing on macOS and on Linux with Node 22.13; installed again from npm on macOS, all agents' configs answered `pong`.
- Do not request the package file before npm lists the version: npm's servers keep the "not found" for five minutes.

**Published as 0.2.2** on 2026-12-24 at 08:45 UTC, and pushed to GitHub (your choice). It holds the fixes from the second half of the check below; the database and the agents' setup files are unchanged.
- The file on npm is the one that was tested (shasum 0d166d2…, 195 files), packed from 15af53e.
- Tested before publishing on macOS and on Linux with Node 22.13; installed again from npm on macOS, all agents' configs answered `pong`.

**Published as 0.2.3** on 2026-12-24 at 09:14 UTC, and pushed to GitHub (your choice). It holds the fixes from the cut-off and continue check below; the database and the agents' setup files are unchanged.
- The file on npm is the one that was tested (shasum 4b0364d…, 195 files), packed from dd85fea.
- Tested before publishing on macOS and on Linux with Node 22.13; installed again from npm on macOS, all agents' configs answered `pong`.

### Real-app check: Claude Code and Antigravity (2026-12-24)
Run by Claude for you, with the real `claude` 2.1.350 on your sign-in, in a new demo project `~/changehop-check`. It used `claude -p` (no window), so the app's own questions (trust the folder, allow the server) were not seen. Checklist 1, steps 1 to 4:
- **Ping:** `pong: changehop 0.2.0 is connected.`, `You are: claude-code (Claude Code)`.
- **Hooks:** MCP server, deliver, stop and guard all ran. The first deliver took 522 ms, later ones about 136 ms.
- **Rename `name` to `fullName`:** it published `c1` without being told to, gave the id, and did not touch `frontend/`. The changed backend answers correctly.

You approved `c1`, and ran checklist 4 in Antigravity IDE 2.9.0 (its agent is `agy` 1.6.4) in the same project:
- **Ping:** `You are: antigravity (Antigravity)`. Its session-start hook had already told it about `c1`.
- **"Make the user list page work with the current backend.", in a new conversation:** it picked up `c1` by itself, changed the two places in `frontend/app.js`, acknowledged `c1`, saved its progress and reported its work. It says it did not read `backend/`.
- **Checked apart from what it says:** `changehop show c1` has "Handled by: Antigravity"; `changehop check` verifies all 3 API calls; the page shows all three names in Chrome; the MCP server and the deliver, guard and stop hooks ran.

**The other way, Antigravity to Claude Code:**
- Asked to rename `unitPrice` to `price` in the order items, Antigravity did it in both folders and published `c2` without being told to. The changed backend answers correctly. You approved it.
- A new Claude Code session, asked only for a curl command that creates an order, used `price` and named `c2` and Antigravity: the hook had told it. Asked to check for updates, it found that the code already matched and acknowledged `c2`.
- **Not shown:** a change that Claude Code still had to apply in code (Antigravity had done both sides), and anything in Grok Build (no subscription).

**One agent is cut off, the other continues** (new project `~/changehop-continue`, solo mode on):
- The real Claude Code was asked to let people cancel an order, backend first, and stopped once the backend could. It had saved no notes and published nothing.
- You typed `continue` in Antigravity. It finished the feature: a Cancel button on the orders page, switched off for shipped orders.
- Checked in Chrome: cancelling order 1 works and says so, the shipped order's button is off, and the API refuses it (409). `eval/continue/check.mjs` finds no failures.
- **At first, Antigravity called no changehop tool,** so it did not report its work or save notes. It said the tools were not loaded, only the hooks. Antigravity loads them in the background, and your message came first. Asked to look again in the same conversation, it found them, reported and saved.
- Fixed: the brief, the updates and the stop hook now tell the agent to look again (DECISIONS #144). You then reopened the project and typed a new task straight away ("Ask for confirmation before cancelling an order."): Antigravity did it, reported its work and saved notes without being asked. The dialog works in Chrome, for both answers. This does not prove that the new text made the difference: the tools may simply have loaded in time.
- Fixed on the way, in 0.2.3 like the reminder above: a false alarm in `doctor`, and the demo script now sets up every agent (DECISIONS #143).

**Found and fixed there, in 0.2.2** (DECISIONS #140 to #142):
- Claude Code said `c1` was still waiting for approval, from an old note. Notes now come with what happened to the change since. Asked again in the same project, it no longer says so.
- The check on `c2` blamed Antigravity for the route Claude Code had changed in `c1`.
- An update that needs no edit was left open.

670 tests and the type check pass.

**Found and fixed in 0.2.1:** with prompt capture off (the default), work was shown as "Not part of any request" and "Work nobody asked for", although changehop did not know (DECISIONS #139). The demo script also no longer copies `.DS_Store`. `changehop log | head` ends quietly instead of with a stack trace. The directions to Antigravity's MCP menu, which its newer panel does not have, now say that the ping is enough. 666 tests and the type check pass.

### How to try Phase 12
1. **Install it the way a user would:**

   ```sh
   npm install -g changehop
   ```

   If you made an alias for an earlier phase, run `unalias changehop` first.
2. **Follow `docs/QUICKSTART.md` from step 2,** in a project that has never had changehop. Time it.

   **Expect:** it suggests the agents you have, asks at most a few questions, and ends with one step per agent.
3. **Check the hooks:** after one small task in each agent, run `changehop doctor`.

   **Expect:** each hook shows "took … ms". Tell me any that is over 500.
4. **Move notes:** `changehop memory export /tmp/notes.json`, open the file, then in another project `changehop memory import /tmp/notes.json`.

   **Expect:** it lists what it would add, and asks.
5. **The dashboard:** `changehop dashboard`. The address now has a long secret part. Approve something in it.
6. **Clean removal on macOS,** in your own terminal. It uses only a temporary folder, not your real setup:

   ```sh
   cd ~/Desktop/Bridge && scripts/clean-machine.sh changehop@latest "$PWD/scripts/ping-configs.mjs" "$(mktemp -d)/w"
   ```

   **Expect:** four times "pong", and under "left over" only empty brackets. If Claude Code is installed, `home` also shows its own `.claude` and `.claude.json`. **Passed on 2026-12-24.**
7. **The real test:** give someone who has never seen changehop the link to the quickstart, and do not help. Write down where they stop.

## Phase 11: Plain-language visibility (2026-12-24)

**Done when:** someone who has not read the code can say what each agent did. **Not proven yet:** no such person has tried it, and no real agent has filled the pages. It needs your run (below).

**Built** (DECISIONS #137; SPEC "Phase 11" and "as built"):
- **Home** is the dashboard's new first page: what needs you, then what happened since you pressed "I have seen this".
- **Sessions:** per session, what you asked, what the agent says it did, what git confirms, what you did not ask for, and what is unfinished. When changehop cannot tell, it says so and why.
- **Timeline:** changes, decisions and handoffs, with search and filters.
- **Brief sizes** in each session, for handoffs, and in `changehop memory brief` and `changehop handoff`. No savings are claimed, because the benchmark has not been run.
- **The review forms moved** from the first page to **Waiting**. History is linked from Timeline, and Asked from Sessions.

**Tests:** 610 (58 files), all passing on 2026-12-24, and the type check passes. New: `test/story.test.ts`, and five in `test/dashboard.test.ts`.

**Checked by hand:** Home, Sessions and Timeline in Chrome with a made-up project of three agents, and Home at a narrow width (500 px) too. The installed Claude Code hook commands, fired by a script, produced a correct session entry; the end-of-turn hook took 0.26 s with 6,000 files.

**Not checked:**
- the pages with sessions from real agents. They depend on the Phase 8 and 9 hooks, which are not proven in the real apps either;
- whether a person who has not read the code understands them.

**Known to be slow:** with 6,000 files, Home takes about 2 seconds and Waiting about 5, because they read the code. Phase 12 covers speed.

### How to try Phase 11
1. **Use this copy, and make a demo:**

   ```sh
   cd ~/Desktop/Bridge && npm run build && alias changehop="node ~/Desktop/Bridge/bin/changehop.js"
   npm run demo -- ~/changehop-p11 && cd ~/changehop-p11
   changehop capture on
   ```

   In a project you already use, restart the agents. Its database is upgraded the first time, and an older changehop cannot open it afterwards.
2. **Give an agent one job.** In Claude Code (`claude` in that folder): `Rename the user field name to fullName in the backend API. Only edit files in backend/.` Wait until it finishes.
3. **Open the dashboard:** `changehop dashboard`, in your own terminal, and open the link.

   **Expect on Home:**
   - under "What needs you": "c1 from Claude Code (breaking) waits for your yes: …";
   - under "Since you last looked": one entry for Claude Code with your request, what it says it did, and "… files changed" from git.
4. **Work nobody asked for.** Ask Claude Code: `Add a comment above the users route. Also add a file backend/notes.md with anything you like, and report that file as work I did not ask for.` Reload Home when the strip says there is something new.

   **Expect:** the notes file in red under "You did not ask for".
5. **Mark it seen:** press **I have seen this**.

   **Expect:** "Nothing new since you last looked". What needs you is still there.
6. **A second agent, cut off.** Open the folder in Grok Build, turn **changehop** on in **Customize**, ask `Write a guide to every file in this project in docs/guide.md`, and stop it halfway.

   **Expect on Sessions:** an entry for Grok Build. In the desktop app, whether it says "you stopped it" depends on a hook I could not test there, so please tell me what it says.
7. **Decide and search.** Approve c1 on **Waiting**, then run `changehop decision add "Names are one field" --why "Some people have one name"`. On **Timeline**, search for `fullName`, then for `one name`.

   **Expect:** the first finds c1 being published and approved. The second finds your decision.
8. **Brief size:** `changehop memory brief --agent claude-code`.

   **Expect:** "(… characters, roughly … to … tokens)".
9. **The real test:** show **Sessions** to someone who has not seen the code, and ask them what each agent did. Tell me any row they misread.

## Phase 10: Agents working together (2026-12-24)

**Done when:** a backend rename by one agent becomes a tested frontend update by another, and two contradicting changes produce a question to you instead of an overwrite. **Reached with stand-in agents only.** It needs your run in the real apps (below).

**Built** (DECISIONS #136; SPEC "Phase 10" and "as built"):
- **Changes travel both ways, only to the agents they affect.** You see who gets a change and why, before you approve.
  - `changehop approve c3 --to all` and `changehop send c3 <agent>` override it.
  - The stop hook also asks once about packages, variable names and schema files nobody published.
- **How each agent gets a change** is shown per agent: changehop starts it, you can start it, or it cannot be started and why. In automatic mode you get a notification for the last kind.
- **Why a change waits,** in one sentence, in `pending`, `status`, the dashboard and the notification.
- **Contradictions are questions.** Nothing approves either change, in either mode, until you choose (`--over`, or the dashboard's "Use c2 and refuse c1").
- **Two agents on one file:** a hook before each edit stops the second agent once, and tells it why.
- **`changehop status`** and the top of the dashboard's Agents page: what each agent is doing, what is unfinished and what is blocked.
- **Limits, stop and undo** are unchanged, and tested again with the parts above.

**Fixed on the way:**
- Grok Build's desktop app also runs Claude Code's hooks, and changehop took them for Claude Code. They now do nothing there.
- README said changehop cannot read Next.js routes or routes over several lines. It can.

**Tests:** 591 (57 files), all passing on 2026-12-24, and the type check passes. New: `test/conflicts.test.ts`, `test/affects.test.ts`, `test/guard.test.ts`, `test/status.test.ts`, and three in `test/dashboard.test.ts`.

**Checked by hand:** the hook before an edit, run as its installed command in a new demo project (it stopped the second agent once, then let it go on), and the two dashboard pages in Chrome.

**Not checked:**
- the hook before an edit in any real agent. The docs of Grok Build and Codex do not name the field that holds the file;
- whether Grok Build's desktop app names itself when it runs Claude Code's hooks;
- a run that changehop starts with a real agent. On this computer it can start none: Claude Code is signed in with a subscription, and `grok` and `agy` are not installed.

### How to try Phase 10
1. **Use this copy, and make a demo with lanes:**

   ```sh
   cd ~/Desktop/Bridge && npm run build && alias changehop="node ~/Desktop/Bridge/bin/changehop.js"
   npm run demo -- ~/changehop-p10 && cd ~/changehop-p10
   echo '{ "lanes": { "claude-code": ["backend"], "cursor": ["frontend"], "antigravity": ["docs"] } }' > changehop.config.json
   mkdir docs && echo "# Guide" > docs/guide.md
   ```

   In a project you already use, run `changehop init` again and restart the agents: the hook before an edit is new.
2. **A rename travels.** In Claude Code (`claude` in that folder): `Rename the user field name to fullName in the backend API. Only edit files in backend/.`
3. **Review it:** `changehop pending`.

   **Expect:**
   - "Why it waits: the project is in manual mode, so every change waits for your yes.";
   - "Goes to: Grok Build", naming `frontend/app.js`;
   - "Not sent to: Antigravity".
4. **Approve it:** `changehop approve c1`.

   **Expect:** one line on how Grok Build gets it.
5. **The other agent updates the frontend.** Open the folder in Grok Build, turn **changehop** on in **Customize**, and ask in a new chat: `Add a "Loading users…" message to the users list.` Then run `changehop check`.

   **Expect:** Grok Build also changed `name` to `fullName`, and `changehop check` ends with exit code 0.
6. **Two changes that contradict.**
   1. Claude Code: `In the backend API, add a field phone (string) to users. Only edit files in backend/.` Do not approve it.
   2. Grok Build: `Publish a changehop change for GET /api/users/:id that adds a field phoneNumbers (a list of strings) to the response. Do not edit any files.`
   3. Run `changehop pending`, then `changehop dashboard` and open the link.

   **Expect:** both show "Which one is right?", and neither change is approved until you choose. Choose one; the other is refused.
7. **Two agents, one file.** While Claude Code is busy with `Add a comment above every function in frontend/app.js, one edit at a time`, ask Grok Build: `In frontend/app.js, change the text "Orders for" to "Purchases by".`

   **Expect:** Grok Build says changehop stopped its edit once, and why. `changehop status` lists it.
8. **What is everyone doing:** `changehop status`, then `changehop doctor`.

   **Expect:** "guard hook: last ran …" for each agent that edited a file. **A `?` there after an edit is a bug for me to fix**, so please paste it back.
9. **Optional, costs money:** the automatic version needs an `ANTHROPIC_API_KEY`, since changehop may start Claude Code only with a key. See README, "Manual and automatic modes".

## Phase 9: Never start from zero (2026-12-24)

**Done when:** you stop an agent halfway, open a different one, type only "continue", and it finishes correctly. **Not reached yet:** checked with stand-in hooks and a stand-in agent only. It needs your run in the real apps (below).

**Built** (DECISIONS #135; SPEC "Phase 9" and "as built"):
- **Saved after every turn, from hooks and git, with no model call:**
  - every stop hook records the turn first;
  - a new `checkpoint` hook records turns cut short or stopped:
    - Claude Code: `StopFailure` (e.g. `rate_limit`) and `Interrupt`;
    - grok: `StopFailure` and `StopCancelled`;
  - Grok Build's desktop app and Antigravity report it in their stop hook's input;
  - **a session stopped before any turn ended** (Esc, a crash) still counts: what it changed is measured against the code as it is now;
  - **where a hook is missing,** `changehop doctor` and the brief say so.
- **The agents' own notes,** with the new `save_progress` tool: goal, done, next, decisions and why, failed approaches, open questions.
  - The rules ask for them as the agent goes.
  - The stop hook asks once per session.
  - Notes that look like secrets are refused.
- **Solo mode** (`changehop solo on`) is your approval for every agent's notes to reach every agent's next session.
  - It turns capture on.
  - It stops the publish reminder.
  - Publishing still needs your approval.
- **A short brief** at the start of each session, at most 3,000 characters (under 1,000 tokens), through the deliver hooks. In the benchmark's replayed session it was 1,430 characters.
- **Only what matters:** full-text search (SQLite FTS5) and file matching pick the decisions, failed approaches and questions for the task. When the task is "continue", that means the goal.
- **Outdated notes are marked** when a file they name changes.
- **Your commands:** `changehop memory` lists, searches, shows, edits, keeps and deletes notes. `changehop memory brief` shows exactly what a session would get.
- **The project's own instructions:** the brief quotes the lines of `CLAUDE.md`, `AGENTS.md` and the agents' rule files that match the task. It points an agent to the instruction files it does not load itself.
- **The benchmark:** `eval/continue/bench.mjs` finishes the same half-done task (cancelling an order in the demo) three ways: repo only, `HANDOFF.md`, and changehop. It records time, tokens, cost, correctness from a hidden check, and how often you had to explain again.

**Fixed before the commit:** the snapshot taken at each request and turn copied an un-ignored `.env` into `.git/objects`. `.env` and key files are now left out (DECISIONS #135). Copies made earlier belong to no branch, and git deletes them by itself, normally after two weeks.

**Tests:** 550 (53 files), all passing on 2026-12-24, and the type check passes. New:
- `test/memory.test.ts` (25);
- `test/continue-bench.test.ts` (4), with a stand-in `claude` that runs the changehop arm's real SessionStart hook;
- `save_progress` over stdio in `test/tools.e2e.test.ts`.

**Checked by hand:** the benchmark's `--dry-run`. Its changehop arm's brief was printed and read: the goal, two steps done, two left, both decisions with reasons, and the approach not to repeat.

**Not checked:**
- the real agents with these hooks:
  - Claude Code's `StopFailure` and `Interrupt`;
  - grok's `StopFailure` and `StopCancelled`;
- the benchmark with the real Claude Code: it costs money, so it is yours to run;
- a real usage-limit cut-off.

### How to try Phase 9
1. **Use this copy:**

   ```sh
   cd ~/Desktop/Bridge && npm run build && alias changehop="node ~/Desktop/Bridge/bin/changehop.js"
   ```
2. **Make a demo:**

   ```sh
   npm run demo -- ~/changehop-p9 && cd ~/changehop-p9 && changehop solo on
   ```

   Answer `y`.
3. **Start in Claude Code:**
   1. Run `claude` in `~/changehop-p9`.
   2. Ask: `Let people cancel an order from the orders page. Shipped orders cannot be cancelled. Do the backend first, then the frontend.`
   3. When it has changed `backend/` but not `frontend/`, press **Esc** to stop it, and quit.
4. **Check what was saved:**

   ```sh
   changehop memory
   changehop memory brief --agent grok-build
   ```

   **Expect:** the brief names Claude Code's session, the goal, the backend files it changed, and what is left. If Claude Code called `save_progress`, its notes are there too.
5. **Continue in Grok Build** (the done-when):
   1. Open `~/changehop-p9` in Grok Build and turn **changehop** on in **Customize**.
   2. In a new chat, type only: `continue`.

   **Expect:** it finishes the frontend Cancel button without asking what to do, and does not delete orders.
6. **Check the result:** `node ~/Desktop/Bridge/eval/continue/check.mjs ~/changehop-p9`.
   - The check was written for the benchmark's exact task.
   - It may flag details your run did not ask for: the API comment, and hiding the button for cancelled orders.
7. **Optional, and it costs money:** the benchmark, with `ANTHROPIC_API_KEY` set:

   ```sh
   cd ~/Desktop/Bridge && node eval/continue/bench.mjs --runs 3
   ```

   It shows the number of runs and the most it can cost, and asks first. The results go to `eval/continue/results/`.

## Phase 8: Prove it in the real apps (2026-12-24)

**Done when:** a change made in real Claude Code is approved and used by real Grok Build, without you explaining it. **Not reached yet:** that needs your run of [CHECKLISTS.md](CHECKLISTS.md).

**Built** (1478a42, 9a86b58, 8cb01ca, 88b26ba and the commit after them; DECISIONS #134):
- **Cursor is now Grok Build** (docs checked 2026-12-24):
  - **The desktop app** reads Cursor's files unchanged, so existing setups keep working with no change.
  - **The terminal, `grok`:** `changehop init` now also writes `.grok/config.toml`, `.grok/rules/changehop.md` and `.grok/hooks/changehop.json`.
  - **Names:** type `grok-build` or `grok` anywhere an agent is named. The stored id stays `cursor`, so signed approvals stay valid.
  - **No double runs:** grok also runs Claude Code's and the desktop app's hooks. changehop's hooks notice this and do nothing there.
  - **Wording:** "Grok Build" in the README, TRYING, ADAPTERS, the demo, PRODUCT and the help.
- **`changehop run grok-build`:** only with `XAI_API_KEY`, as its docs and terms allow.
  - It runs in an empty settings folder of its own, so grok never sees your login.
  - It has no shell and no web tools, and a 40-turn limit.
  - **Untested** with the real grok.
- **`changehop doctor`:**
  - **What it checks:**
    - Node and the command the agents start;
    - the database and `.gitignore`;
    - each agent's config against what `init` would write;
    - when each agent last called the MCP server;
    - when each hook last ran, or failed, or was skipped in another program;
    - whether `run` can start each agent.
  - **Fixes:** each problem has a Fix line.
  - **Exit codes:** 0 when all is fine, 1 when something is broken, 2 when something has not run yet.
  - **It changes nothing:** a test checks the files and `git status`.
- **[CHECKLISTS.md](CHECKLISTS.md):** one checklist for each of Claude Code, the Grok Build desktop app, `grok`, Antigravity and Codex. Each covers:
  - install;
  - ping;
  - hooks (via doctor);
  - renaming a field;
  - the other app receiving it;
  - removing it.

  Each ends with a block to paste back.
- **Tests as root:** the three tests that relied on `chmod` now fail reads by mocking `node:fs`, which root cannot bypass. **Not run as root here:** Docker is not running.
- **README "Known limits":**
  - which agents changehop can start;
  - what is untested;
  - mid-chat delivery;
  - agent shells;
  - which languages changehop reads.
- **Fixed along the way:** a stale `dist/adapters/cursor.js` from before the rename made changehop refuse to start. The build now empties `dist/` first, and a test checks it.

**Tests:** 520 passing (51 files), and the type check passes. New:
- `test/grok-build.test.ts` (10);
- `test/doctor.test.ts` (7);
- `test/build.test.ts` (1);
- a Grok Build run in `test/runs.test.ts`.

**Checked by hand:**
- **doctor:** on a fresh `init`, it gave a readable report with exit 2.
- **ping-configs:** `scripts/ping-configs.mjs` started all four configs, including grok's TOML. Each answered pong.

**Not checked:**
- real Grok Build, desktop or terminal (neither is installed here);
- grok's capture fields and runner flags against the real program;
- the suite as root;
- Antigravity and Codex runs.

### How to try Phase 8
1. **Run the checklists:** open [CHECKLISTS.md](CHECKLISTS.md) and go through them in order. Paste each **Paste back** block to me, and I will fix what fails.
2. **The done-when test:** checklist 1 step 4 (Claude Code renames `name` to `fullName`), then `changehop approve c1`, then checklist 2 step 3. In a new Grok Build chat, type only `Make the user list page work with the current backend.` It should get `c1`, change `frontend/app.js` and acknowledge `c1`, with no explaining from you.
3. **Optional, tests as root** (needs Docker Desktop running):

   ```sh
   cd ~/Desktop/Bridge && docker run --rm -v "$PWD":/src:ro node:22 sh -c 'cp -r /src /w && cd /w && rm -rf node_modules && npm ci && npm test'
   ```

   **Expect:** `520 passed`.

## Phase 7: Ready to ship, as changehop (2026-12-24)

**The name:**
- **You chose changehop** from five names that were free on npm, as a GitHub user or organisation, and as .com and .dev domains (checked 2026-12-24, through each registry's public lookup).
- **The other four:** apiherald, contracthop, handoffwire and shapeherald.
- **No GitHub repository** uses the name. **Trademarks were not checked.**
- Older entries below still say "bridge": they record what was built under that name.

**Built** (edc09ce and the commit after it; DECISIONS #133):
- **Renamed everywhere:**
  - the `changehop` command and MCP server, so tools show as `mcp__changehop__*`;
  - `.changehop/changehop.db`;
  - `CHANGEHOP_*` variables;
  - markers, run branches `changehop/…`, `~/.changehop`, `~/.config/changehop`.
- **Existing data keeps working.** A project bridge set up:
  - keeps `.bridge/bridge.db` where it is;
  - its old agent configs still start the server (`bin/bridge.js` is a shim, and `BRIDGE_*` variables are read);
  - `changehop init` replaces bridge's MCP entries, hooks, rules sections, rule files and Codex block, so each agent has one of each.
  - Approval keys and approvals from bridge still hold.
- **Install with one command:** `npm install -g changehop`. Until it is published, `npm install -g ./changehop-0.1.0.tgz`.
- **Remove with one command:** `changehop uninstall`.
  1. It takes changehop's setup out of every folder `init` set up, and those files go back to exactly what they were.
  2. It asks separately before deleting run worktrees, data and approval keys.
  3. It runs `npm uninstall -g changehop`.

  `changehop remove` does the same for one repository.
- **Windows:** not supported, and it says so.
  - npm refuses to install it (`"os": ["darwin", "linux"]`).
  - `changehop` exits with the reason if started there.
  - WSL is untested.
- **The package:** `changehop` 0.1.0, MIT (your choice), with a `LICENSE` file. 147 files and 428 kB packed: bin, dist, assets, the demo, README and LICENSE.
  - **Still `"private": true`,** so it cannot be published by mistake.
  - **The LICENSE copyright line** uses the name in this repository's git config. Change it if you want another.
- **`prompt.md`** is in `.gitignore` (your choice). Every other file is committed.
- **Docs:** README (Install, Remove, Renamed from bridge, Windows), TRYING.md (install and removal), SPEC.md, ADAPTERS.md (the adapter's `remove`).

**Checked:**
- **A fresh clone** (`git clone` of this repository into an empty folder): `npm ci`, all 500 tests, the type check and `npm pack` all worked.
- **The clean-machine check on macOS** (`scripts/clean-machine.sh`, with an empty HOME and npm prefix):
  1. One command installed the packed file.
  2. `changehop init` set up a new repository.
  3. **Claude Code's, Cursor's and Antigravity's written configs each started the server, and each answered `pong`** with its own name.
  4. `changehop uninstall`:
     - cleaned 9 files;
     - deleted the data on "y";
     - removed `~/.changehop` and the package.
  5. Afterwards there was nothing in the prefix and nothing in HOME, and `git status --ignored` was empty.
- **Tests** (`test/legacy.test.ts`, `test/install.test.ts`):
  - **an old bridge project:**
    - its data is read in `.bridge/`;
    - its old Cursor config answers ping;
    - its old hook runs;
    - after `changehop init` there are no duplicates, the data is untouched, and a second init changes nothing;
  - **the Codex block** is replaced;
  - **`BRIDGE_*` variables and bridge's key folder** are still found;
  - **`changehop remove`** leaves a repository exactly as before `init` and keeps your own MCP servers, hooks and text;
  - **`changehop uninstall`** across two repositories leaves both clean, and changes nothing on "n" or from an agent's shell.

**Not checked:**
- **Linux:** the Docker daemon was not running here, and I did not start Docker Desktop. The command is in README, "Development".
- **Real Claude Code, Cursor and Antigravity after the install:** that is your step below.
- **Publishing:** not done, as you asked.

**Tests:** 500 passing (was 492). Type check clean. New:
- `test/legacy.test.ts` (4);
- `test/install.test.ts` (4).

**Published** (2026-12-23, after your "yes"): `changehop` 0.1.0 is on npm, `latest`, maintainer ashishnanda19.
- **How it went:**
  - My `npm publish` was refused: npm needs two-factor authentication to publish.
  - You turned it on and published.
  - npm first put up a placeholder, `0.0.0-stage` (its staged publishing for a new package name), then released 0.1.0 at 21:49 UTC.
  - Your second `npm publish` was refused only because 0.1.0 was already out.
- **Checked:**
  - the published file's checksum is the one the dry run built (719a38a…);
  - `scripts/clean-machine.sh changehop …` installed it from npm into an empty HOME and npm prefix;
  - all three agents' configs answered `pong`;
  - uninstall left nothing.
- **The placeholder stays** in the version list, since npm does not remove it. `npm deprecate changehop@0.0.0-stage "placeholder"` marks it.
- **On GitHub** (2026-12-24, public, your choice): https://github.com/ashishnanda19/changehop, with all commits.
  - GitHub's push protection flagged two made-up Stripe keys in old test commits. You allowed them as "used in tests".
  - The tests now build those keys from two pieces, so new commits don't trip the scanner.
  - package.json now links the repository. npm shows that link from the next version published.
- **0.1.1** (2026-12-24) changes nothing but the repository link npm shows.
  - A new test, `test/version.test.ts`, checks that the version `ping` reports matches package.json.
  - Dry run: shasum db026c5…, 147 files. The clean-machine check passed on the packed file.
- **Your installed npm (10.9.2)** has no `npm stage` commands. `npx npm@11 stage …` works with your Node 22.16; npm 12 needs a newer Node.

### How to try Phase 7
1. **It is on npm now,** so no package file is needed.
2. **A clean machine:**
   - Use another Mac or a new macOS user account (System Settings > Users & Groups), with Node 22.13+, git and the three agents.
   - Install with one command: `npm install -g changehop`.
   - If npm says `EACCES`, your Node's global folder needs root. Run `npm config set prefix ~/.npm-global`, add `~/.npm-global/bin` to PATH, and install again.
3. **Set up a project:**

   ```sh
   mkdir ~/hop-test && cd ~/hop-test && git init && git commit --allow-empty -m first && changehop init
   ```

4. **Ping all three agents (the "done when"):**
   - **Claude Code:**
     1. Run `claude` in `~/hop-test` and approve the "changehop" server.
     2. Ask "call the changehop ping tool". It should answer "pong: changehop 0.1.0 is connected. You are: claude-code".
   - **Cursor:**
     1. Open `~/hop-test` and turn **changehop** on under MCP.
     2. Ask the same. It should answer "You are: cursor".
   - **Antigravity:**
     1. Open `~/hop-test` and trust the workspace.
     2. Ask the same. It should answer "You are: antigravity".
5. **An old bridge project** (for example `~/bridge-p6`, on your own machine):
   1. Before running anything, ask one agent to ping. It should still work, and now say "changehop".
   2. Run `changehop init`, then restart the agents.
      - Each should list one server, **changehop**, and no longer "bridge".
      - `changehop log` should still show your old changes.
6. **Remove cleanly:**
   1. In `~/hop-test`, run `changehop remove` and answer `y` to delete the data. `git status --ignored` should show nothing.
   2. Then run `changehop uninstall`. It should end with "Removed the changehop package", and `which changehop` should find nothing.
7. **Linux, optional** (with Docker running): `cd ~/Desktop/Bridge && npm pack && docker run --rm -v "$PWD":/src:ro node:22 /src/scripts/clean-machine.sh /src/changehop-0.1.0.tgz /src/scripts/ping-configs.mjs /tmp/w`
8. **To publish,** tell me "yes, publish". I will:
   1. remove `"private": true`;
   2. run `npm publish --dry-run` and show you the result;
   3. ask you to run `npm login` yourself (I never handle your npm login);
   4. run `npm publish`.

   A published version cannot be reused, and npm lets you unpublish only within 72 hours.

## Phase 6: Any language, and agents that run by themselves (2026-12-24)

**Built:**
- **A. Any language** (c347ad4; DECISIONS #130):
  - git finds changed files in any language. A changed file that looks like API code in a language bridge cannot read (Python, Go, Java, Ruby, PHP, Rust, C#, Elixir…) is flagged in the stop hook, `pending` and `check`.
  - **Your own test, build and type-check commands:** `bridge commands detect` suggests them; `bridge commands set` saves only the ones you choose. Agents cannot set them.
  - `bridge verify` runs them and says **"could not verify"** for changed files that no command covers.
- **B. Run the other agent** (fdca65f; DECISIONS #131):
  - `bridge run <agent> [<change>]` starts that agent's own CLI, non-interactively, on an approved change. It uses its own branch (`bridge/<agent>-c<N>`) and a worktree under `~/.bridge/worktrees`.
  - Then it commits what the agent changed, runs your commands there and reports.
  - **The plan and the cost show before anything starts.** The first run of each agent needs you to type `yes`.
  - bridge never merges or pushes, and never reads, copies or stores a login.
  - `bridge runs` lists every run; `bridge run --clean r1` removes one.
- **C. Manual and automatic modes** (c24954d; DECISIONS #132):
  - **`bridge mode`:** manual is the default. `bridge mode automatic` shows the rules, limits and costs and needs `yes`.
  - **In automatic mode,** fixed rules in code (`src/core/auto.ts`) send risky changes to you: deleting data, the schema, auth, payments, secrets, dependencies, anything that cannot be verified, changes from inside a run, past 6 runs an hour, or a passphrase set.
  - **Ordinary changes** are approved, and each receiving agent bridge can start runs once, in the background.
  - **The first run whose tests fail switches the project back to manual** and tells you.
  - **The rest:**
    - `bridge auto` logs every decision;
    - `bridge stop` works from any shell;
    - `bridge undo c3` takes back an automatic approval;
    - `bridge pending` and the dashboard show the mode and why a change waits.

**Vendor terms, checked 2026-12-23. What you decided:**

| Agent | Can bridge start it? | Why |
| ----- | -------------------- | --- |
| Claude Code | **Only with an API key** (your choice) | Scripting `claude -p` is documented. Anthropic's terms bar third-party tools from routing work through Pro, Max or Ultra logins. With your subscription login, bridge refuses and says why. |
| Cursor | **No** (your choice) | Its CLI docs now redirect to "Grok Build", and the command and its headless flags could not be confirmed. I'll add it when you can show me its `--help`. |
| Antigravity | Yes, **untested** | Its terms explicitly allow `agy -p` headless from another tool. It needs `--dangerously-skip-permissions` to edit without asking, and the plan shows that. |
| Codex | Yes, **untested** | `codex exec --sandbox workspace-write`. Its docs describe it for scripts. |

**The cost shows before the first run:**
- Claude Code: billed to your API key, capped at $2.00 a run with `--max-budget-usd` (an estimate; a run can go a little over).
- Antigravity: your Google plan's quota.
- Codex: your ChatGPT plan, or API pricing with a key.

**"Done when", checked by tests with a stand-in CLI** (a fake `claude` on PATH that reports an API-key login and edits the frontend as told):
- `test/auto.test.ts`: in automatic mode, Cursor renames `name` to `fullName` and publishes. bridge approves it by itself. Claude Code updates `frontend/app.js` on `bridge/claude-code-c1` and the test command passes. Nothing is merged.
- When the test fails, bridge switches to manual, logs "bridge stopped automatic mode: r1 … your commands failed", notifies, and keeps the branch.

**Also checked, on the real path:**
- A real MCP server, started as Cursor, received `publish_change` for the rename.
  - It approved the change by itself and started `bridge auto-run` in the background. The stand-in Claude Code updated the frontend on its branch, and the test passed.
  - `main` kept one commit and the old frontend.
  - Antigravity was logged as "could not start: `agy` is not on your PATH".
- With your real `claude` (a subscription login), the same publish **waited for you**: "it cannot be verified: bridge can start none of the agents that receive it". bridge read only the login kind, never the email.
- Part A, on a Python project:
  - the stop hook and `check` flagged `backend/app.py`;
  - `verify` showed the failing unittest, then passed after the fix;
  - `pending` showed "Your commands … passed".

**Not checked:**
- **A real paid run.** It needs an API key and costs money. It is your step below.
- **Antigravity and Codex runs:** neither is installed here.
- **Cursor:** cannot be started at all.

**Limits, said plainly:**
- **The API key must reach bridge.** Automatic runs start from the MCP server of the agent that published, with that agent's environment:
  - if Cursor or Antigravity was opened from the Dock, `ANTHROPIC_API_KEY` from your terminal is not there;
  - quit the app, then start it from a terminal where the key is set;
  - if it still cannot see the key, bridge says "bridge can start none of the agents" and the change waits.
- **If Claude Code publishes with your subscription login,** nothing can be started for it unless Antigravity or Codex is installed. Its changes wait for you.
- **The rules lean towards asking.** Words such as "token", "session" or "role" anywhere in a change make it wait, even when harmless.
- **When a run is stopped at its time limit,** a background process started by one of your commands may live on.
- **Windows:** no desktop notifications. Use `bridge auto`.

**Tests:** 492 passing (was 458). Type check clean. New:
- `test/languages.test.ts` (6);
- `test/verify.test.ts` (10);
- `test/runs.test.ts` (6);
- `test/auto.test.ts` (11);
- 1 in `test/dashboard.test.ts`.

One slow test (`noise.test.ts`, about 14 s alone) got its own 90 s limit, because the full suite is heavier now.

### How to try Phase 6

**What you need:** a fresh demo, and an Anthropic API key for the paid steps. Each Claude Code run costs real money, at most about $2.

1. **Setup:**

   ```sh
   cd ~/Desktop/Bridge && npm run demo -- ~/bridge-p6 && cd ~/bridge-p6 && alias bridge="node ~/Desktop/Bridge/bin/bridge.js"
   ```

   Ping in Claude Code, Cursor and Antigravity as before.
2. **A: any language (free).**
   1. Ask Cursor: "add `backend/report.py` with a FastAPI route `GET /api/report` that returns `{ total: 0 }`".
   2. Run `bridge check`. It should say "bridge reads JavaScript and TypeScript only. Not read: 1 Python file (backend/)" and exit 2.
   3. Run `bridge commands detect`, then set a test yourself. The demo has no tests, so use this check for the rename in step 4:

      ```sh
      bridge commands set test "grep -q user.fullName frontend/app.js && ! grep -q 'user\.name' frontend/app.js"
      ```

   4. Run `bridge verify`. It should fail now, and list `backend/report.py` as "could not verify".
   5. Delete `report.py` again.
3. **B: one manual run** (costs money).
   1. In this terminal, run `export ANTHROPIC_API_KEY=...`. `claude auth status` should now show an API key.
   2. First, the refusal: in a terminal without the key, `bridge run claude-code` should refuse and say why.
   3. In Cursor, ask: "rename the user field `name` to `fullName` in the backend only, then publish it". Then run `bridge approve c1`.
   4. Run `bridge run claude-code`. Check the plan: the branch, the worktree, the command, "billed as API usage, capped at $2.00". Type `yes`.
   5. The report should show the cost, "Changed on the branch: frontend/app.js" and "test: passed".
   6. Run `git diff main..bridge/claude-code-c1`, then `bridge run --clean r1`.
4. **C: automatic mode** (costs money). This is the "done when".
   1. Quit Cursor completely. From the terminal that has the key, run `cursor ~/bridge-p6` (Cursor's shell command), so its MCP server sees the key.
   2. Run `bridge mode automatic` and read what it shows. It should list Claude Code as startable and Cursor as not. Type `yes`.
   3. Reset the test for this rename:

      ```sh
      bridge commands set test "grep -q user.emailAddress frontend/app.js && ! grep -qw 'user\.email' frontend/app.js"
      ```

      Then ask Cursor: "rename `email` to `emailAddress` for users in the backend only, and publish it".
   4. Cursor's publish reply should say bridge approved it automatically. A notification follows when the run ends.
   5. `bridge auto` should show `approved`, then `ran … Your commands passed on bridge/claude-code-c2`.
   6. Check `git diff main..bridge/claude-code-c2`. `main` is untouched.
5. **C: when a test fails, it stops.**
   1. Run `bridge commands set test "exit 1"`.
   2. Ask Cursor for another plain rename and to publish it.
   3. You should get "bridge stopped automatic mode: r… your commands failed". `bridge mode` should say Manual.
   4. Turn automatic mode on again with `bridge mode automatic`.
6. **C: risky changes wait.**
   1. Ask Cursor to add `DELETE /api/users/:id` and publish it.
   2. Cursor's reply should say it waits for you. `bridge pending` should show "Automatic mode left it for you: It may delete data (DELETE /api/users/:id)".
7. **C: stop and undo.**
   1. While a run is going, `bridge stop` from any terminal (even an agent's) ends it.
   2. `bridge undo c2` asks first. Then it rejects c2, removes its branch and worktree, and names any agent that already applied it.
8. **Antigravity as the publisher:** repeat step 4 with Antigravity instead of Cursor, started from the terminal that has the key. If you have `agy` installed, `bridge mode automatic` also lists Antigravity as startable (untested): tell me what its run does.
9. **Claude Code as the publisher:** publish a change from Claude Code (your subscription login) in automatic mode. Unless Antigravity or Codex is installed, it should wait with "bridge can start none of the agents that receive it".

## Phase 5: Any agent (2026-12-23)

**Built** (4e2b6fe; DECISIONS #129):
- **One file adds an agent.** `src/adapters/index.ts` now finds adapters by itself: every module in its folder whose default export is an adapter. Nothing lists the agents by hand.
- **`bridge connect <id> [--name "Name"]`** sets up any MCP agent that has no adapter. It registers the agent and writes bridge's rules to `AGENTS.md`. It prints the MCP server entry to paste into the agent, as JSON, as TOML and as a bare command. It also says what such an agent misses: no stop reminder, no delivery at task start, no prompt capture, and no shell detection.
- **Codex adapter, marked untested and opt-in** (`bridge init --agents codex`):
  - the MCP server in `.codex/config.toml`, in a marked block that keeps your settings;
  - rules in `AGENTS.md`;
  - hooks in `.codex/hooks.json`: the stop reminder, delivery at `SessionStart` and `UserPromptSubmit`, and capture of prompts and `apply_patch` files.

  `bridge init` and the help say it is untested. The README gives a fallback in case your Codex does not read MCP servers from the project file.
- **ADAPTERS.md** documents the neutral format (the MCP tools, the update text, the environment variables), the hook protocol, the adapter interface field by field, an example, and a checklist.

**Docs checked 2026-12-23:** Codex's MCP, config, hooks, AGENTS.md and skills pages. They moved to learn.chatgpt.com/docs, and developers.openai.com/codex redirects there.

**"Done when", checked by a test (`test/any-agent.test.ts`):**
- A copy of the built bridge got **one new file**, `dist/adapters/nova.js`, for a made-up agent. Nothing else in the copy changed.
- That copy's `bridge help` listed it, and `bridge init --agents claude-code,nova` wrote Nova's config and rules.
- The MCP server started from Nova's config answered `ping` as Nova.
- After Claude Code published a change and it was approved, Nova's `get_updates` and its installed deliver hook (run through `sh`) both gave it c1.

**Also checked:**
- On a demo copy, `bridge init --agents codex`, then a publish and an approval: Codex's installed `SessionStart` hook returned the update in Codex's `additionalContext` format.
- A later plain `bridge init` kept Codex.
- The written `config.toml` parses with a real TOML parser (Python's tomllib), with the person's settings kept and a path containing quotes, spaces and backslashes read back exactly.

**Not checked:**
- **Codex itself.** I cannot run it: the Codex adapter is built from its docs only.
- **A real agent through `bridge connect`.**

**Limits, said plainly:**
- **Codex project trust:** Codex loads project `.codex/` files only in trusted projects, and runs new hooks only after you trust them in `/hooks`.
- **Codex MCP servers:** its docs do not say outright that a project `config.toml` may add MCP servers. The README has the user-level fallback.
- **Codex's shell:** bridge cannot tell it from yours, so `bridge approve` cannot refuse Codex. Use the passphrase.
- **Agents set up with `bridge connect`** get updates only when they call `get_updates`.
- **Duplicate rules:** Cursor and Antigravity may also read `AGENTS.md`, so with Codex or `bridge connect` they can see the rules twice.

**Tests:** 458 passing (was 443). Type check clean. New:
- `test/any-agent.test.ts` (1);
- `test/codex.test.ts` (10);
- `test/connect.test.ts` (4).

### How to try Phase 5
1. Make a fresh demo:

   ```sh
   cd ~/Desktop/Bridge && npm run demo -- ~/bridge-p5 && cd ~/bridge-p5 && alias bridge="node ~/Desktop/Bridge/bin/bridge.js"
   ```

   Open `~/bridge-p5` in Claude Code, Cursor and Antigravity and ping in each, as before. Nothing about them changed in this phase, so they are a quick regression check.
2. **Codex, if you have it** (untested, so this is the real test):
   1. Run `bridge init --agents codex`. Check that `.codex/config.toml`, `.codex/hooks.json` and `AGENTS.md` appear, and that the output starts with "Codex: untested".
   2. Run `codex` in `~/bridge-p5` and trust the project.
   3. Type `/hooks` and trust bridge's hooks.
   4. Type `/mcp`: `bridge` should be listed. If it is not, use the `codex mcp add` line under "Codex (untested)" in the README, and tell me.
   5. Ask "call the bridge ping tool". It should say `You are: codex (Codex)`.
   6. In Claude Code, ask for an API change and publish it. Approve it with `bridge approve c1`.
   7. Start a **new** Codex session and ask something unrelated. It should mention c1 without being asked, apply it, and call `ack_update`.
   8. Run `bridge pending`. It should show "Its hook delivered it …" until Codex acknowledges.
3. **Any other MCP agent** (for example one you use that bridge has no adapter for):
   1. Run `bridge connect my-agent --name "My Agent"` and paste the printed entry into that agent's MCP settings.
   2. Ask it "call the bridge ping tool". It should say `You are: my-agent (My Agent)`.
   3. After you approve a change from another agent, ask it to "call the bridge get_updates tool". It should show the change.
4. **One file adds an agent:** read [ADAPTERS.md](ADAPTERS.md), then run `npx vitest run test/any-agent.test.ts`. That test adds one file to a copy of bridge and runs the new agent end to end.

## Phase 4: Delivery and control (2026-12-23)

**Built** (a5b3491; DECISIONS #128):
- **Desktop notifications.** Each publish that leaves a change waiting shows one notification: "bridge: a change is waiting. c1 from Claude Code (breaking): …".
  - macOS uses `osascript` and Linux `notify-send`; Windows is not supported yet.
  - `bridge notify on|off|test` controls them.
  - `bridge pending` says when the last one failed.
- **The dashboard refreshes by itself, still without JavaScript.**
  - Pages with nothing to type in reload every 5 s.
  - Pages with a form keep what you typed. A small strip checks every 5 s and says "New since this page loaded: … Reload".
- **Delivery at the next task.** `bridge init` installs a `deliver` hook for each agent:
  - Claude Code: `SessionStart` and `UserPromptSubmit`;
  - Cursor: `sessionStart` and `postToolUse`;
  - Antigravity: `SessionStart` and `PreInvocation`.

  After you approve a change, each other agent's hook hands it the update once per session, with "change your code to match, then call ack_update". Only approved changes go out, never an agent's own. `bridge pending` shows "Its hook delivered it …; not acknowledged yet". `bridge delivery on|off` controls it.
- **`bridge check` uses lanes.** With lanes in `bridge.config.json`, an agent whose folders hold server code is the backend, and the other agents' folders are the frontend. The report says so. The dashboard's Check page does the same.

**Docs checked 2026-12-23:** Claude Code hooks (`SessionStart`, `UserPromptSubmit`, `additionalContext`), Cursor hooks (`sessionStart`, `postToolUse`, `additional_context`; `beforeSubmitPrompt` cannot add context), Antigravity hooks (`SessionStart`, `PreInvocation`, `injectSteps`).

**"Done when", checked on a fresh demo copy.** Scripts stood in for Claude Code's publish and for your approval. The hook commands were the exact ones `bridge init` wrote, run through `sh` with the input each agent sends:
1. Claude Code published c1 (breaking: `GET /api/users/:id` now returns `fullName`). One notification was sent, with the text above.
2. Before approval, Cursor's `postToolUse` hook returned `{}`.
3. After approval, the same hook returned `additional_context` with c1, its new shape and the ack instruction. Run again in the same session, it returned `{}`.
4. Antigravity's `SessionStart` hook returned `injectSteps` with c1. Its `PreInvocation` hook in the same conversation returned `{}`.
5. Claude Code's `UserPromptSubmit` hook returned nothing, because c1 is its own change. The prompt text it was sent is not in the database.
6. `bridge pending` showed, for Cursor and Antigravity: "Its hook delivered it just now; not acknowledged yet."
7. A real `osascript` notification exited with success. I cannot see your screen, so whether the banner showed depends on macOS's notification settings: check it with `bridge notify test` (step 2 below).

**Not checked:** a real agent session acting on a delivered update. Only you can run that (steps below).

**Limits, said plainly:**
- **Cursor:** an update approved in the middle of a chat arrives after the agent's next tool call. Cursor's prompt hook cannot add text, and its docs call `sessionStart` fire-and-forget. If your Cursor version ignores `sessionStart`'s context, the first tool call still delivers it.
- **Antigravity:** runs these hooks only after you trust the folder.
- **Claude Code:** the hook reads your message from its input, as every `UserPromptSubmit` hook does, but stores none of it.
- **Delivery never acknowledges.** Each new session gets an update again until the agent calls `ack_update`.
- **Notifications:** none on Windows.

**Fixed along the way:** `bridge accept` treated an error message from taking the snapshot as success. It now stops with that message. **This fix has no test of its own.**

**Tests:** 443 passing (was 421). Type check clean. New:
- `test/notify.test.ts` (5);
- `test/delivery.test.ts` (10);
- `test/check-lanes.test.ts` (3);
- 4 in `dashboard.test.ts`.

Updated: the hook-file tests in `requests.test.ts` and `stophook.test.ts`, and `schema.test.ts`.

### How to try Phase 4
1. Make a fresh demo:

   ```sh
   cd ~/Desktop/Bridge && npm run demo -- ~/bridge-p4 && cd ~/bridge-p4 && alias bridge="node ~/Desktop/Bridge/bin/bridge.js"
   ```

   Open `~/bridge-p4` in Claude Code, Cursor and Antigravity. Trust the folder in Antigravity, and ping in each, as in earlier phases.
   - **Claude Code:** check that `/hooks` lists the bridge `SessionStart` and `UserPromptSubmit` hooks.
   - **Cursor:** check that `.cursor/hooks.json` has `sessionStart` and `postToolUse` entries. If your Cursor shows hooks in its settings or in an Output panel channel, they should be listed there too.
2. **Notification:** in your own terminal, run `bridge notify test`.
   - A banner "bridge: test" should appear.
   - If not, allow notifications for Script Editor in System Settings > Notifications, then run it again.
   - `bridge notify` shows the last result.
3. **Dashboard:** run `bridge dashboard` and open the link on the History page. Leave it open for the next step.
4. **Claude Code publishes:** ask it to "Rename `name` to `fullName` in GET /api/users/:id in the backend, and publish it with bridge." Check three things:
   - a notification "bridge: a change is waiting" appears;
   - within about 5 s, the dashboard shows the change without a reload (on History, or as the strip on Waiting);
   - `bridge pending` shows it.
5. **Approve it:** `bridge approve c1`, then `y`.
6. **Cursor, the plan's test:** in a chat open since before step 5, or a new one, ask something unrelated to bridge, such as "Add a loading message to the orders list."
   - It should mention c1 or update `frontend/app.js` to read `fullName` without being asked about bridge. In a running chat this starts after its first tool call.
   - It should call `ack_update` for c1.
   - Before it acks, `bridge pending` shows "Its hook delivered it …; not acknowledged yet".
7. **Antigravity:** start a new conversation and ask it something unrelated, such as "Explain what the backend does." Check that it mentions c1, or that its first steps show the bridge system message.
8. **Claude Code:** it gets nothing, because c1 is its own change. To see Claude Code receive an update, ask Cursor to publish a frontend-facing change and approve it. Claude Code's next message then carries it.
9. **Lanes in the check:**
   - Add `bridge.config.json` with `{"lanes": {"claude-code": ["backend"], "cursor": ["frontend"]}}`.
   - Run `bridge check`. It should print "Backend and frontend from the lanes in bridge.config.json: backend = claude-code (backend), frontend = cursor (frontend)."
   - The dashboard's Check page shows the same line.
10. **Turn things off:** run `bridge delivery off` and answer `y`; the deliver hooks are gone from all three hook files. Then run `bridge notify off`. Turn both back on with `on`.

## Phase 3: Handoff and project map (2026-12-23)

**Built** (078c056; DECISIONS #127):
- **`get_context`, a new MCP tool.** It gives a short brief that points to files and lines and pastes no code. The brief has:
  - branch and commit;
  - what is built;
  - the API map from the code, with `file:line` and response shapes;
  - key files with line counts;
  - decisions and why;
  - approved items beyond APIs;
  - the agent's own unfinished work.

  The agent asks for more with `endpoint`, `file` or `section`. A `task` puts the matching routes and files first.
- **`bridge handoff <agent> [--from A] [--task "..."]`.** It shows you the brief, plus what you asked the other agent and its unfinished work, and asks `[y/N]`. On yes, the next agent's first `get_context` returns it once, and `get_updates` says a handoff is waiting.
- **Decision log:** `bridge decision add "…" --why "…"` and `bridge decisions`. Agents add decisions in `publish_change`; they count once you approve the change.
- **Updates beyond APIs:** `publish_change` takes `schema`, `types`, `dependencies` and `env` (names only; a value is refused). A change may have no endpoints. The items show in `bridge pending`, `show`, the dashboard and `get_updates`. They are signed with the approval, and never dropped or merged away. A new publish warning lists packages, environment variable names and schema files that changed but are not in the change.
- **Agent rules** now say to call `get_context` in a fresh chat, and to publish these items and decisions. Run `bridge init` again to rewrite the rule files.

**"Done when", checked on a fresh demo copy over the real MCP server (as Cursor):**
- The brief for the task "Add a payment feature: pay for an order" is **42 lines and 2,266 characters**; the demo backend is 4,769. It lists first:
  - `GET/POST /api/orders` and `GET /api/orders/:id` with their line ranges in `backend/app.js`;
  - the frontend calls at `frontend/app.js:34` and `:57`.

  Its key files: `backend/app.js`, `frontend/app.js`, `backend/store.js` (the data the handlers use), `frontend/index.html` and `package.json`. The decision "Money is stored as integer cents" is in it.
- `get_context` with `endpoint: "POST /api/orders"` gives lines 69–76, the request and response from the code, the caller at `frontend/app.js:57`, and `backend/store.js`.
- A change from Claude Code with no endpoints, adding `STRIPE_SECRET_KEY` (a name), the `stripe` package and a decision, was approved. Cursor's `get_updates` showed the items and "The person handed work to you". Its first `get_context` returned the handoff, with Claude Code's request; the second returned the normal brief. `STRIPE_SECRET_KEY=sk_live_…` was refused.
- **Not checked: a real Cursor chat building the payment feature from the brief.** That is the plan's test and only you can run it (steps below). The demo backend is only three files, so "without reading the whole backend" is easy to meet there. The thing to watch is whether Cursor opens just the files the brief names.

**Fixed while checking:**
- The brief listed bridge's own setup files as unfinished work. They are now counted apart.
- A git status parsing slip cut the first letter of a file name.
- The backend reader showed `userId: undefined` for `POST /api/orders`. It now says `unknown`, and `bridge check` benefits too.
- A false "adds the dependency express" warning appeared in a one-commit repository.

Each fix has a test.

**Tests:** 421 passing (was 395). Type check clean. New: `test/context.test.ts` (14) and `test/items.test.ts` (10), plus tests in `backend.test.ts`, `dashboard.test.ts`, `schema.test.ts` and `tools.e2e.test.ts`.

### How to try Phase 3
1. Make a fresh demo:

   ```sh
   cd ~/Desktop/Bridge && npm run demo -- ~/bridge-p3 && cd ~/bridge-p3 && alias bridge="node ~/Desktop/Bridge/bin/bridge.js"
   ```

   Open `~/bridge-p3` in Claude Code, Cursor and Antigravity. Trust the folder in Antigravity, and ping in each, as in earlier phases.
2. Record a decision: `bridge decision add "Money is stored as integer cents" --why "No float rounding in totals"`, then `bridge decisions`.
3. **Claude Code**, items beyond APIs: ask it to "Add `"stripe": "^14.0.0"` to package.json dependencies (do not install) and read `process.env.STRIPE_SECRET_KEY` in backend/app.js, then publish it with bridge." Then check:
   - `bridge pending` should show a "Beyond the API" list with the package and the variable name, and no value.
   - If Claude Code leaves one out, the warning "…does not list it in dependencies/env" should say so.
   - Approve it with `bridge approve c1`.
4. **Hand off to Cursor:** run `bridge handoff cursor --from claude-code --task "Add a Pay button to each order that marks it paid"`. Read the brief, then answer `y`.
5. **Cursor, the plan's test:** open a **new chat** and say "Call the bridge get_context tool and continue from the handoff."
   - Check that its first tool call returns "Handoff from the person…".
   - Check that it opens only a few of the files the brief names, not every backend file.
   - Check that the Pay button works: `npm start`, then open http://localhost:3000.
   - Afterwards, `bridge requests` and `bridge pending` show what it did and published.
6. **Antigravity and Claude Code:** run `bridge handoff antigravity --from cursor` (or `claude-code`). In a new chat in that agent, say the same sentence. Each should show the handoff once; a second `get_context` gives the normal brief.
7. **Ask for more:** in any agent, say "Use bridge get_context for the endpoint POST /api/orders" and "…for the file backend/store.js".
8. **Dashboard:** run `bridge dashboard`. A pending change with items shows them under "What … will get", and a breaking item shows under "What could break".

## Phase 2: What I asked vs what the agent did (2026-12-23)

**Built:**
- **Requests** (`q1`, `q2`…). They are captured through each agent's prompt hook, only after `bridge capture on`, or typed with `bridge request add` or the dashboard form. Secrets are removed before storing.
- **File edits from edit hooks**, and **git evidence**: a tree of the whole worktree at each request and each report.
- **The new MCP tool `report_work`.** The agent gives one sentence per change, the files, and the request it serves, or null. `get_updates` lists the agent's open requests. The stop hook reminds it once to report. The rules say to report.
- **Flags:** work nobody asked for, files changed but not reported, and requests with no work. They show in `bridge requests`, on the dashboard's new **Asked** page, and as "Work nobody asked for" on the Waiting page.
- **Agent shells:** `bridge requests` hides the person's prompts there.

**Docs checked 2026-12-23:** Claude Code `UserPromptSubmit` and `PostToolUse`, Cursor `beforeSubmitPrompt` and `afterFileEdit`, Antigravity `PreInvocation` and `PostToolUse` (DECISIONS #126).

**"Done when", run on a demo copy:**
1. Capture was turned on as the person.
2. The installed Claude Code prompt hook was run through `sh`. It recorded q1 and told the agent its id.
3. The "agent" added `nickname` in `store.js` and also changed the page title in `frontend/index.html`, then reported only the nickname over the real MCP server.
4. The reply said "Not reported: frontend/index.html changed since your request q1…". The stop hook asked once to report it, and to publish the API change.
5. The dashboard's Waiting page shows "Work nobody asked for: frontend/index.html changed after q1, but Claude Code did not say why." That needs no code reading. Screenshots of the Waiting and Asked pages were checked.

**Fixed while checking:** file paths on the Asked page were links to change pages that do not exist (regression test added).

**Tests:** 395 passing (was 375). Type check clean. New: `test/requests.test.ts` (19), plus tests in `dashboard.test.ts`, `schema.test.ts` and `tools.e2e.test.ts`.

**Not verified in the real apps:** the prompt and edit hooks, and whether each agent calls `report_work` on its own.

## Phase 1: No silent misses (2026-12-23)

All 9 items are built and tested. **Tests: 375 passing** (was 309). Type check clean. Commits aa3b5b7 … c90ca09.

1. **Unpublished backend changes, found from the code** (c702f63, 5133015; DECISIONS #120).
   - bridge records the API as the code has it at `bridge init`, at each publish and at `bridge accept`.
   - `bridge pending`, `check`, `log` and the dashboard list every difference nobody published. That includes field changes in files with no routes, such as `demo/backend/store.js`. A renamed route shows as one gone and one new.
   - Where bridge cannot read a route's response, it says it cannot tell.
2. **`bridge check` against the backend code itself** (aa3b5b7, 0a55e75; #118, #119).
   - It reads routes across several lines, routers mounted with a prefix and Next.js file routes.
   - It works out response and request fields by following handlers into other files.
   - What it cannot read is listed as "could not verify", with the reason.
3. **Exit codes:** 0 only when everything was verified and clean, 1 for problems or unpublished changes, 2 for could not verify. A check with no calls at all now says "Nothing was checked", not "No problems found".
4. **Stop hooks through `bridge init`** (43eea67; #124).
   - Hooks: Claude Code `Stop` in `.claude/settings.local.json`, Cursor `stop` in `.cursor/hooks.json`, Antigravity `Stop` in `.agents/hooks.json`. Each is in the format from its current docs.
   - They ask the agent once to publish. They never ask while it is already continuing because of a hook, and they keep existing hooks.
   - Verified by running each installed command through `sh` on the demo: each answered in its agent's format, then stayed quiet. **Not verified in the real apps** (steps below).
5. **Routes bridge could not read are listed:** files it cannot parse, computed paths, routers it never sees mounted, and Next.js handlers for every method.
6. **Approved but not picked up** (c174a74; #121): per agent, with how long ago you approved it and when the agent last connected.
7. **Pending changes stay with you** (3c431fd; #122).
   - In an agent's shell, or with no terminal on input, the CLI shows only how many changes are waiting.
   - Known gap: Cursor and Antigravity document no shell marker (README).
8. **Approval passphrase** (c388287, c90ca09; #123).
   - Approvals are signed with an Ed25519 key derived from it. The public key is kept in the database and in `~/.config/bridge/approval-keys.json`.
   - A forged or edited approval reaches no agent. It is listed under "Approvals that do not hold" and never shown as cleared.
   - README states what this still does not protect against.
9. **Audit** (2944b9e; #125). Nine places where bridge stayed quiet or said all was well are fixed. Examples: git, lanes, unreadable `.env` files and the API snapshot at publish now give a `not-checked` warning, and readers are no longer told their files match when bridge cannot tell. Five places were checked and kept, with reasons.

**"Done when", checked with the built CLI on fresh copies of the demo:**
- Renaming `name` to `fullName` in `store.js` without publishing gives three "changed in the code … No published change says so" lines and 2 problems at `frontend/app.js:33` and `:84`. Exit code 1.
- Renaming `GET /api/orders` to `/api/purchases` without publishing gives "gone from the code" and "new in the code", and the problem "calls GET /api/orders, but the backend only has POST for that path". Exit code 1.

**Dashboard:** screenshots of the Waiting page show these sections clearly and in the existing style: unpublished changes, approvals that do not hold, and the passphrase field. The forged approval has no stamp.

### How to try Phase 1
See the reply that ended Phase 1 (the same steps are below, shortened).
1. `cd ~/Desktop/Bridge && npm run demo -- ~/bridge-p1 && cd ~/bridge-p1 && alias bridge="node ~/Desktop/Bridge/bin/bridge.js"`.
2. Without publishing, rename `name` to `fullName` in `backend/store.js`. Run `bridge check; echo $?` and `bridge pending`.
3. In each agent, ask it to make a small backend change and stop without publishing. Its stop hook should ask it once to publish.
4. `bridge passphrase set`, then mark a change approved with `sqlite3 .bridge/bridge.db "UPDATE changes SET status='approved', approved_at=datetime(), decided_at=datetime() WHERE seq=1"`. `bridge pending` should list it under "Approvals that do not hold", and no agent should get it.

## Feature 6: Vector store, only if needed (2026-12-22)

Measured, nothing built. `eval/bench/bench.mjs` times bridge's real code and checks its results on 1,000 changes (several months of heavy use) and 10,000 (ten times). Full tables are in EVAL.md "Feature 6"; raw numbers are in `eval/bench/results-2026-12-22.json`.
- **Answer: no vector store.** Every lookup is exact and correct at both sizes: `get_updates` returns 100% of the right changes and nothing else, and no unapproved change leaks.
- **Speed at 10,000 changes:** `get_updates` takes 0.25 s for an up-to-date agent and 1.0 s, once, for one that joined late. Publishing takes 0.37 s, almost all of it git, at any size. `bridge pending` takes 0.18 s, and the slowest dashboard page 0.3 s.
- **Why `get_updates` slows down:** it loads every approved change in full (15 ms to select, 259 ms to load). SQL fixes that; a vector store would not.
- **Weak spot:** skill fit scores 60% precision and 60% recall on 40 labelled skills, because of vocabulary. Better word matching reached 100% and 93% in an experiment, as an upper bound. Even embeddings would need no index here: brute-force over 100,000 vectors takes 35 ms.
- **The C++ engine is not proposed.** It becomes worth it only for a semantic search over about a million items.
- **Fixes found, not made (DECISIONS #105):**
  - (a) load less in `get_updates`;
  - (b) normalise endpoint spelling;
  - (c) better skill word matching, checked on a held-out set.

### Fixes (a) and (b) (2026-12-22)
- **Faster `get_updates`:** the reader's view loads only approved changes on the endpoints still open for that reader, and loads their parts in bulk. At 10,000 changes: up-to-date agent 246 → 8 ms, late joiner 1,017 → 151 ms, `get_details` 274 → 7.5 ms, `ack_update` 217 → 8 ms. `bridge log` and `pending` roughly halved (DECISIONS #106).
- **One endpoint, any parameter spelling:** `/api/users/:id`, `{id}`, `:userId` and `:id/` are the same endpoint for merging, superseding and "compared with". Migration 8 adds `route_key` and fills it in for existing changes. A change listing one endpoint twice under two spellings is refused (DECISIONS #107).
- Quality is unchanged: 100% precision and recall, nothing unapproved leaked. Fix (c), skill matching, is not made.
- **Tests:** 296 passing. New: `test/endpoints.test.ts` (7 tests): one key for every spelling, "compared with" across spellings, merging drafts and superseding across spellings, one update and one acknowledgement, the duplicate refusal, the migration 8 fill-in, and bulk loading keeping each change's parts with that change.

### Fix (c): skill matching, judged on a held-out set (2026-12-22)
- A new held-out set of 56 skills labelled for three projects (the demo app, a TypeScript React/Fastify monorepo, a Python FastAPI service) was committed before the matcher changed. The matcher was tuned on the original 40 skills only.
- **Held-out result:** precision 55% → **94%**, recall 46% → **69%**. Tuning set: 60%/60% → 93%/93%.
- **What changed:** plurals; a few more words for an API and for web pages; skills about a stack the project does not use are left out (`bridge skills` counts them, `--all` says why); Python dependencies and npm package scopes are read (DECISIONS #108–#110).
- **Still missed:** a third of the relevant skills, mostly ones that say "backend", "server" or "UI" instead of API or web page. Fixing that needs a new held-out set, because this one has now been looked at (EVAL.md "Skill fit with a held-out set").
- **Tests:** 301 passing. New in `test/skills.test.ts` (5): plurals and new words, leaving out other stacks (and keeping them for a project that uses them), everyday words that are not stacks, reading Python dependencies and package scopes, and the left-out lines in `bridge skills`.

### Real skills as a second held-out set (2026-12-22)
- `eval/bench/skills-real.json`: 195 skills by other people from 15 public repositories (MIT and Apache-2.0 only, each with repository, commit and license), labelled yes, no or any for the same three projects and committed (fad18de) before scoring. Part A is a random draw per repository; part B is whole web-development categories as the authors grouped them (DECISIONS #111).
- **Result:** the new matcher scores **38% precision and 46% recall** (Feature 5's matcher: 25% and 51%). My own held-out set had flattered it (94% and 69%). In a random real catalog, 7% of suggestions fit.
- **Why:** real descriptions are long and mention products bridge has no word for (Cloudflare, Vercel, Hugging Face…), several stacks at once, and words like "CI/CD", "UI" and "database" that bridge does not link to the project. Details: EVAL.md "Skill fit on real skills".
- Nothing in bridge changed. You then chose to patch the word matching and check it on a new set (next section).
- **Tests:** 303 passing. New: `test/eval-data.test.ts` (2): every skill labelled for every project, and real skills quoted only from listed MIT or Apache-2.0 sources.

### Word matching patched, and checked on a third held-out set (2026-12-22)
- **The patch (9e55284, DECISIONS #112),** made only from the real-skill set's mistakes:
  - the project's database from ORM and driver dependencies;
  - "CI/CD", "UI" and "backend" words;
  - products, databases, test runners and package managers as stacks;
  - kinds of stack, so a skill that also names the project's own stack is kept;
  - phrases like "plugin API" no longer count.
- **The check (fc27a22, DECISIONS #113):** 219 new real skills from 27 repositories not used before, labelled and committed after the patch was frozen and before scoring.
- **Result on the new set:** **38% precision and 72% recall**, from 26% and 46% before the patch (Feature 5's matcher: 23% and 61%). On the set the patch was built from it scores 80% and 92%, which is optimistic. In a random real catalog, 18% of suggestions fit.
- **What is left:** 65 of the 88 wrong suggestions are about products bridge has no word for (n8n, Neon, PlanetScale, Sanity…). Every catalog brings new ones, so another word list will not fix it. Details: EVAL.md "Skill fit after patching the word matching".
- Matching 400 skills takes 41 ms (was 27 ms).
- **Tests:** 308 passing. New:
  - `test/skills.test.ts` (4): finding the database, package manager, CI and frontend; database, CI, UI and JavaScript words; phrases that only look like facts; keeping skills that name the project's own stack or a whole kind, and products as stacks.
  - `test/eval-data.test.ts` (1): no skill appears in two sets.

### Skills about unknown product names left out, checked on a fourth held-out set (2026-12-22)
- **The rule (295f456, DECISIONS #114):** a skill whose subject is a product name bridge does not know is left out, like one about another stack.
  - A product name is mixed case (PlanetScale), has letters around digits (n8n), or is a ".js" library. A capitalised everyday word counts only when it is also in the skill's name (Neon).
  - The name must be in the skill's name, in the first sentence, or used twice, and not one item in a list next to something bridge knows.
- **The check (ae5a23b, DECISIONS #115):** 154 new real skills from 27 repositories not used before, labelled and committed after the rule was frozen.
- **Result:** precision **25% → 37%**, recall **82%** either way. Suggestions went from 114 to 75, and no relevant skill was lost. In a random real catalog, 15% of suggestions fit (was 8%).
- **Two bugs the new set showed, now fixed:** common words from multi-word names ("the" in "the Anthropic API") counted as known facts, and "WebMCP" counted as known because of "web page". After the fix the set scores 42%/82%, but it has now been looked at.
- **What is left:** products written as plain words or in lowercase (Zoom, Google Apps Script), tools for AI agents, and other kinds of work that use web words. Words alone can't rule these out. Details: EVAL.md "Leaving out skills about unknown product names".
- **Tests:** 309 passing. New: one in `test/skills.test.ts`, covering products left out, names mentioned in passing kept, and both bugs.
- **Decision:** skill matching stops here (DECISIONS #116). Embeddings are not built.

### Fresh-install check before handing bridge to other developers (2026-12-22)
- **Fresh clone:** cloned the repo into an empty folder, as another developer would get it, and ran `npm ci`, `npm run build`, `npm test` (309 passed), `npm run typecheck` and `npm run demo`. All passed with no other setup.
- **Demo flow, run as an agent through the demo's own `.mcp.json`:**
  - `ping` reported the right agent and paths.
  - A real rename (`name` to `fullName`) was published as c1.
  - `bridge pending` showed it as breaking, in plain English.
  - Cursor's `get_updates` returned nothing before approval.
  - `bridge check` ran.
  - `bridge approve` and `bridge dashboard` both refused to run from the agent's shell and said to run them yourself.
- **Fixed:** the README setup used this machine's path (`~/Desktop/Bridge`); it now says `path/to/bridge`.
- **Needs you:** approving in your own terminal, real Cursor and Antigravity runs (EVAL.md), and giving bridge to other developers.
- **For the developers you give it to:** [TRYING.md](TRYING.md) covers:
  - who bridge is for;
  - setup on their own project;
  - what to do during a week;
  - 7 questions to answer afterwards, including whether they turned it on again without being reminded;
  - how to remove it.

  The README's status line now says Features 1–6 and links to TRYING.md.

### How to check Feature 6
1. `cd ~/Desktop/Bridge && npm run build && node eval/bench/bench.mjs`. It takes about 45 s and prints the tables. `BENCH_SIZES=500,5000` changes the sizes.
2. Spelling: in a scratch repo, approve a change to `GET /api/users/:id`, then publish one to `GET /api/users/{id}`. `bridge pending` says "compared with c1", not "new to the other agents".
3. Skill fit: `node eval/bench/skillfit.mjs` prints every set (`dev`, `heldout`, `real`, `real2`, `real3`; or one of them), with what was missed and what was wrongly suggested. `real3` is the newest: only the two bug fixes in DECISIONS #115 came after it. Labels you disagree with can be edited in the JSON files; the scores move accordingly.
4. Edit the labels in `eval/bench/skills.json` if you disagree with them, and run it again to see the skill-fit numbers move.

## Phase 13, step 13a: the Mac app's core (2026-12-24)

**Status: done, waiting for your check.** No app screens yet; those start with 13b.

Built:
- The Secure Enclave spike: an app without a developer signature made a key, macOS refused to use it without a person, it signed after a fingerprint, and Node accepted the signature. The spike is not in the repository.
- `changehop app serve`: JSON lines for the app, with one-time signed challenges, pairing, unlocking, events and notifications.
- `changehop app` and `changehop app unpair`; the pairing in `changehop doctor`.
- `changehop decision edit` and `decision delete`.
- `doctor`, memory search and correction, and agent status existed since Phases 8 to 12 and are reused.

Found and fixed on the way:
- The preview of removing changehop would have deleted JSON config files.
- A call named after a built-in JavaScript function was not refused as unknown.
- After the app had answered a notification, the next one reused its number, and the app would have skipped it.

Tests: 45 new ones in `test/app-approval.test.ts` and `test/app.test.ts`. They cover the spec's check for 13a: an agent shell cannot read waiting contents or approve, a changed change is refused, and the passphrase is enforced.

Not checked: the real app with this interface (it does not exist yet), the Mac password instead of a fingerprint, an Intel Mac, macOS 14.

## Phase 13b: the Mac app's first screens (2026-12-24)

**Status: done, waiting for your check.** It shows changes; it does not approve or reject yet (13c).

**Done when:** the numbers match `changehop pending`.

Built:
- `app/macos/`: a Swift package with no third-party code. Menu bar icon with the number waiting, its popover, and a window with Home, Changes (Waiting and History) and one change in full: before and after field by field, what could break, who gets it, what was checked, and the code.
- Locked until you prove you are there: first pairing with Touch ID or the Mac password, then once per launch. While locked it shows counts only.
- `build.sh`, `test.sh`, and `demo.sh` (a made-up project with its own keys and settings).
- In the core: field-by-field comparison, `failed` in the counts, and a fix: "What could break" now also lists code that is broken already by the saved backend. The dashboard had that fault too.

Checked:
- 719 tests and the type check pass. 15 app tests pass against the real core; one compares the app's numbers with `changehop pending`.
- Pictures of a debug build with a test key: Home, a change, its code, History, the popover, the locked screens, an empty project, light and dark (not every screen in both), and the smallest window.
- CPU when idle: about 0.3% for the app and its core together, window open or hidden.
- The release build starts locked, shows 2 waiting in the demo, as the CLI does, and does not contain the test key. The npm package has no app files.

Not checked:
- Touch ID and the Mac password in the app itself: that needs you.
- Clicking through the buttons, and opening the popover from the menu bar. The popover was only seen in a test window.
- Reduce Motion, VoiceOver, an Intel Mac, macOS older than 27, and a project with more than three agents.

### How to try 13b
1. `cd ~/Desktop/Bridge && npm run build && app/macos/build.sh && app/macos/demo.sh`
2. The menu bar and Home say 2. Click **Turn on Touch ID here** and use your fingerprint.
3. In a terminal: `~/Desktop/Bridge/app/macos/demo.sh pending`. It lists c3 (breaking) and c4, as the app does.
4. Open c3: `name` becomes `fullName`, and two lines in `frontend/app.js` could break.
5. In the terminal: `~/Desktop/Bridge/app/macos/demo.sh reject c4 "not now"`. The app goes to 1 by itself.
6. Quit from the menu bar icon. When done, delete `~/changehop-mac-demo`.

## Phase 13c: approve, reject, mode, stop, undo and handoff in the app (2026-12-24)

**Status: done. The real check passed on 2026-12-24** in `~/changehop-check`: Claude Code published c3 (`itemCount` in GET /api/orders/:id), it was approved for Antigravity only, and Antigravity acknowledged it 94 seconds later. The app had been paired there 3 minutes before. changehop's records show the pairing, the choice of agents and the acknowledgement. They do not show whether an approval came from the app or the terminal. The frontend needed no edit, because it does not call that endpoint.

Built:
- Approve and Reject with a note, who gets the change, and which side to keep when two changes contradict. A sheet shows changehop's own sentence, then macOS asks for the fingerprint or password.
- After the core has confirmed: the hop, with how each agent gets the change.
- Mode: manual or automatic, the rules, what changehop did by itself with Undo, and the runs with their reports.
- Stop all, for every project, also while locked. Handoff, with the brief exactly as it is sent.
- The app finds agents and test commands through the PATH of your terminal.

Found and fixed on the way:
- Opened from Finder, the app would have said that `claude` is not installed.
- A brief warned an agent about its own waiting change.
- The rule about automatic runs did not read as a sentence, in the app or in `changehop mode`.

Checked:
- 720 tests and the type check pass.
- 31 app tests pass against the real core, with a test key instead of a fingerprint. Among them: a change approved in the app is received by a second agent through the real MCP server; only ticked agents get it; a rejected one goes back with the note; a change that is different by then is refused; a cancelled fingerprint sends nothing; Stop works while locked, in two projects; automatic mode with a stand-in for `claude`.
- Pictures of the new screens in a debug build, light or dark, and Mode, Handoff and an approval at the smallest window size.
- The release program has no test key in it. The npm package has no app files.
- CPU of the app and its core: 0.09 s (Mode) and 0.12 s (Home) in 25 s, about 0.5% at most. The window was on another desktop then, so this is not proof for a window in view.

Not checked:
- The Mac password instead of a fingerprint.
- Reject, Undo, Handoff, Stop and Mode by hand, and the keys. The tests call what the buttons call.
- A picture of the sheet that turns on automatic mode: changehop can start none of the agents on this Mac. The refusal was seen, and turning it on is tested without a picture.
- Reduce Motion, VoiceOver, an Intel Mac, and macOS older than 27.

### How to try 13c

First quit the app from its menu bar icon (two copies may be open), then build:

1. `cd ~/Desktop/Bridge && npm run build && app/macos/build.sh`

With the made-up project:

2. `~/Desktop/Bridge/app/macos/demo.sh`, then **Turn on Touch ID here** (or **Unlock with Touch ID**).
3. Open c3, press **Approve and send**, then **Confirm**, and use your fingerprint. It says "c3 is approved" and how each agent gets it.
4. `~/Desktop/Bridge/app/macos/demo.sh log` shows c3 as approved.
5. Quit the app.

With real agents, in `~/changehop-check`:

6. `open ~/Desktop/Bridge/app/macos/build/changehop.app`. Choose **changehop-check** at the top left, then **Turn on Touch ID here**.
7. In Claude Code, in that folder: "In the backend only, add an itemCount number to what GET /api/orders/:id returns, and publish the change with changehop."
8. The app shows one more change. Open it, untick Grok Build, approve it and use your fingerprint.
9. In Antigravity, with that folder open, start a new conversation: "Apply the latest changehop update to the frontend." It should name the change and use `itemCount`.
10. In the terminal: `cd ~/changehop-check && node ~/Desktop/Bridge/bin/changehop.js log`. The change is approved, and applied by Antigravity.

## Phase 13d: requests, memory, projects, setup, settings and notifications in the app (2026-12-24)

**Status: built and tested; waiting for your check in the real app.**

Built:
- **Asked and done:** each request, a line to what the agent says it did, what git shows for each file, and work you did not ask for, without a line. You can open its change, copy a message to undo it, or add a request yourself.
- **Memory:** search, add, correct and delete decisions and notes, and "Still right" for a note whose files changed.
- **Projects:** add one after seeing every file, add an agent, switch, find a moved folder, take a deleted one off the list, remove.
- **Setup:** what `changehop doctor` says, with Fix for what changehop can repair and the steps for the rest; your test commands.
- **Settings:** open at login, light or dark, three kinds of notifications, saving what you ask, the passphrase, the limits of approval, and the keys.
- **Notifications** by the app itself. A click opens the change or the run.

Found and fixed on the way:
- A reload asked for while another was going on returned too early, with old data.
- Adding an agent to a project that saves your requests could show too few files beforehand.

Checked:
- 731 tests and the type check pass.
- 47 app tests pass against the real core, with a test key instead of a fingerprint and a stand-in for macOS's notifications. They cover every action on the new screens.
- Pictures of the new screens and sheets in a debug build, light or dark, at the smallest window size, with and without data.
- The release program has no test key in it. The npm package has no app files.
- CPU of the app and its core: 0.20 to 0.23 s in 25 s (under 1%), with three copies open and their windows not in front.

Not checked:
- **Real notifications,** and whether macOS allows them for an app signed only for this Mac. If it does not, changehop shows them itself; that path is tested.
- **Open at login.** It changes your Mac's settings, so I did not switch it on.
- Clicking through the new screens by hand, the keys, and the folder chooser. The tests call what the buttons call.
- The pictures do not show movement: the lines being drawn, and Reduce Motion. Also VoiceOver, an Intel Mac, and macOS older than 27.

### How to try 13d

First quit the app from its menu bar icon. This version upgrades the database of each project it opens, so also start new sessions in your agents afterwards.

1. `cd ~/Desktop/Bridge && npm run build && app/macos/build.sh`
2. `CHANGEHOP_DEMO=~/changehop-mac-demo-2 app/macos/demo.sh` makes a new made-up project and opens the app. Press **Turn on Touch ID here**. macOS should then ask about notifications: allow them.
3. **Asked and done** (⌘4): the newest request has three results, and "Added a list of every customer" has no line. Press **Copy undo message**.
4. **Memory** (⌘5): search for "cents", press **Correct**, change a word, then **Save** and your fingerprint.
5. **Setup:** every row is fine or waits for its first use. In a terminal: `rm ~/changehop-mac-demo-2/shop-demo/.mcp.json`. Press **Check again**, then **Fix** beside Claude Code.
6. **Settings:** try **Open at login** on and off.
7. A notification: `cd ~/Desktop/Bridge && CHANGEHOP_DEMO=~/changehop-mac-demo-2 app/macos/demo.sh notify test`. It should carry changehop's name and icon, and a click should open the app. The command says who showed it. If macOS did not allow the app, it goes out under Script Editor instead: tell me which.
8. **Projects,** **Add project:** choose a git folder of your own. Read the files, then press **Cancel**; or **Add** if you want it there.
9. Quit the app.

## Phase 13e: packaging and the first run (2026-12-24)

**Status: built and tested. changehop 0.3.0 is on npm and the disk image is on GitHub as a pre-release, both since 2026-12-24. "Done when" is not met until someone has tried it on a Mac without Node, git and changehop.**

Built:
- **The first run.** The window shows five steps: Node, git, changehop, your first project, Touch ID. It ticks what is there and notices by itself when an installer is done.
- **changehop without a terminal.** The app downloads its own copy from npm when you press the button, and uses it only after it has started once.
- **A disk image** with `app/macos/build.sh package`, for Apple silicon and Intel, 2.9 MB.
- **Version 0.3.0** in this repository, and README with how to install, open and remove the app.

Checked:
- 731 tests and the type check pass, and 61 app tests.
- One of them goes the whole way: a real `npm install` of the packed 0.3.0 into an empty home folder with a space in its name, add a project, pair, a change published through the MCP server as the project's own config starts it, approve, received by a second agent, hand off, and every Claude Code hook in a shell. It uses a test key instead of a fingerprint, and this Mac's own Node and git.
- The packaged app itself, with an empty home folder: it finds Node and git and asks to install changehop.
- What npm really answers for a version that is not published, which the app then says.
- macOS rejects the packaged app, as README says it will.
- Pictures of the steps on pretended Macs: everything missing, everything too old, git missing, changehop missing, no project, Touch ID.
- **The button Install changehop, pressed by you:** the app's own copy is there, starts, and is the same as 0.3.0 on npm, file by file.
- **The disk image on GitHub,** downloaded without a login: the same file as the one checked before.
- **0.3.0 from npm, after it was published:** the file has the checksum of the one checked before (`1702a964…`, 217 files). The whole-way test passes with it, downloaded from npm into an empty home folder.
- The first half of `scripts/clean-machine.sh` with 0.3.0, also from npm: the install, and a ping through the config of each agent.

Not checked:
- **A Mac that really has no Node or git.** This one has both, and there is no virtual Mac here. The buttons **Download Node** and **Install git** were not pressed.
- The other half of that script: the questions and `changehop uninstall`. changehop refuses both to an agent's shell, so this part is yours (step 5 below).
- **Open Anyway.** You reported that it worked, but the app in Applications came from the disk image built on this Mac (copied at 17:12, before the release at 17:37), and has no mark of a download. macOS blocks only downloaded apps, so this is not proof yet. Also not checked: the app on an Intel Mac or on macOS older than 27.

### How to try 13e now

Quit the app from its menu bar icon first.

1. `cd ~/Desktop/Bridge && npm run build && app/macos/build.sh package`
2. `open app/macos/build/changehop-0.3.0.dmg` and look at it. The app in it should open, because this Mac made it: macOS blocks only what was downloaded.
3. It ticks Node and git, and asks to install changehop. Press **Install changehop**. The third step gets its tick, and changehop opens.
4. Quit it and eject the disk image.
5. `npm pack && scripts/clean-machine.sh "$PWD/changehop-0.3.0.tgz" "$PWD/scripts/ping-configs.mjs" "$(mktemp -d)/w"`. It works in a temporary folder only. At the end, "left over" should list nothing of changehop.

### The clean-Mac check, after the release

On a Mac without Node, git and changehop, with two agents installed and signed in, and a project folder that is a git repository. Do not open a terminal for changehop.

1. Install the app as README says, with **Open Anyway**.
2. Follow the five steps. Write down anything that was unclear or did not go on by itself.
3. Turn changehop on in both agents, as the app tells you.
4. Ask the first agent to change an API and publish it. Approve it in the app with your fingerprint.
5. Ask the second agent to apply the latest changehop update.
6. In **Handoff**, send the second agent a task, and check that it knows it.
