# Decisions

Small technical decisions, made without asking, with the reason. Newest at the bottom of each step.

## Step 1: Foundation (2026-12-22)

1. **The database lives in the main checkout, found with `git worktree list --porcelain`.** The first entry is always the main worktree. This is more reliable than taking the parent of `--git-common-dir`, which gives the wrong folder inside submodules. Bare repositories are an error that tells you to set `BRIDGE_ROOT`.

2. **The MCP configs use absolute paths for Node and bridge, plus `BRIDGE_WORKTREE`.** Cursor and Claude Code may start MCP servers with a different `PATH` (and so an older `node`) and in an unknown working folder. `init` writes `process.execPath`, the absolute path of `bin/bridge.js`, and the worktree path. The cost is that you must run `init` again after moving bridge, changing Node, or creating a worktree, and the README and `init` output both say so.

3. **The server starts even when setup is wrong, and every tool returns the error.** *This differs from the accepted default ("refuse to start").* A server that refuses to start shows up only as a red dot in an MCP log that people rarely open. Answering every tool call with "X is wrong; do Y" means the agent shows the fix in the chat. The error is also written to stderr. Nothing works until the setup is fixed, so the safety intent is unchanged. **Kept (decided 2026-12-22, see #117).**

4. **`.mcp.json` and `.cursor/mcp.json` are not gitignored.** They are the normal place for project MCP config, and you may want to commit them. They contain machine-specific paths, which is fine for one developer working locally. This will be revisited if bridge is ever shared.

5. **Migrations use `PRAGMA user_version` inside `BEGIN IMMEDIATE`.** IMMEDIATE takes the write lock up front, so two processes starting at once cannot both run a migration. Tables are `STRICT`. A database from a newer bridge is refused with "update bridge".

6. **Concurrency uses WAL mode with `busy_timeout = 5000`.** Readers never block the writer, and writers wait up to 5 seconds instead of failing.

7. **The `node:sqlite` "experimental" warning is hidden.** It is printed on every start and would confuse people. Only that one warning is filtered, in `bin/bridge.js` and in the test setup.

8. **`bin/bridge.js` is plain JavaScript and checks the Node version before importing anything.** On an old Node, you get a clear message instead of an import error.

9. **The CLI has no argument-parsing dependency.** There are only a few commands, so a `switch` is enough. `node:util` `parseArgs` will be added when flags arrive (`log --status`).

10. **Toolchain: TypeScript 7 (native `tsc`), Vitest 5, zod 4, MCP SDK 1.32.** These were the latest at the time. The output is ES modules targeting ES2023.

11. **The end-to-end tests run the built `dist/` through `bin/bridge.js`, exactly as an agent does.** `npm test` builds first.

12. **The demo is a template that gets copied into its own repo.** It is not run inside the bridge repo. If it were, `init` would write `.mcp.json` into bridge's own source tree and attach bridge to every Claude Code session used to develop bridge. The demo has no dependencies and commits its own `.gitignore` with `.bridge/`, so `init` leaves the demo's working tree clean apart from the two MCP configs.

13. **`ping` records `last_seen_at`, so it is not read-only.** This lets each agent see whether the other has connected, and it will feed the dashboard later.

14. **Agent identity is a registry in the database, filled by adapters.** `init` registers each adapter's id. A new agent (Antigravity, for example) means one new adapter file and no core changes.

15. **Committed straight to `main`.** The repo is brand new and has no other history to protect.

### Step 1 revision (2026-12-22, after the detailed step 1 brief)

16. **Configs follow the docs I checked today, not memory.** Claude Code: `.mcp.json` at the project root. Cursor: `.cursor/mcp.json`. Both use `{"mcpServers": {"bridge": {"type": "stdio", "command", "args", "env"}}}`. Claude Code reads a missing `type` as stdio, and Cursor's field table marks `type` as required, so bridge always writes it. Note: `cursor.com/docs/mcp` now redirects to `docs.grok.com/build/agents-window/mcp` (branded "Grok Build"). That page documents the same `.cursor/mcp.json` format, the **Customize** sidebar for turning servers on, and Output > **MCP Logs**.

17. **"Without overwriting existing entries":** other servers and settings in the configs are always kept. An existing entry named `bridge` is only replaced if bridge wrote it (it runs `.../bin/bridge.js mcp`). Otherwise `init` stops and tells you to rename or remove it. This lets `init` refresh its own paths without ever clobbering a stranger's config.

18. **Absolute paths are kept instead of `${workspaceFolder}` / `${CLAUDE_PROJECT_DIR:-.}` interpolation.** Both tools document interpolation, but in different syntaxes, and older Cursor builds may not support it. Absolute paths work everywhere and are allowed by both docs. The server also accepts `CLAUDE_PROJECT_DIR`, which Claude Code's docs say it sets for every server, as a fallback when `BRIDGE_WORKTREE` is missing.

19. **The full schema from SPEC.md is in place now (migration 2), but nothing writes to it until step 2.** Tables: `changes`, `change_endpoints`, `change_files` and `acks` (per-agent read state). Endpoints and files have their own tables rather than JSON columns, so later features (contract check, file ownership) can query them. CHECK constraints enforce the four statuses, HTTP methods, paths starting with `/`, 0/1 flags and length limits. Branch, commit and a dirty flag are stored because updates must name the branch and commit. It is a new migration rather than an edit to migration 1, so a demo database you already created upgrades in place.

20. **The demo uses Express 5 with an in-memory store and a plain HTML and JS frontend.** `createApp()` is separate from `server.js` so tests can start it on a random port. Each app gets a fresh store. Express is a devDependency of bridge only so the demo's tests can run; the demo has its own `package.json`. `npm run demo` runs `npm install` in the new folder (`--skip-install` exists for tests). The demo's `.gitignore` also ignores `package-lock.json`, so the working tree stays clean.

## Step 2: The four tools (2026-12-22)

21. **The MCP server uses the SDK's low-level `Server` instead of `McpServer`.** `McpServer` validates tool input itself and returns raw zod errors. bridge must name each missing field and say what to do next, so it validates itself. The SDK marks `Server` as deprecated except "for advanced use cases", and this is one. Tool schemas are still published as JSON Schema generated from the same zod schemas, so agents see the required fields.

22. **Every `publish_change` field is required.** `request_shape` is required even for GET requests; the agent writes `"none"`. At least one endpoint and one file are required. Limits: summary 400 characters, reason 1000, each shape 2000, at most 20 endpoints and 100 files. Methods must be in capitals. Unknown fields are refused with a "did you mean" hint (for example `response` becomes `response_shape`). All problems are listed at once.

23. **Superseding is stricter than the first SPEC.md wording.** *Kept (decided 2026-12-22, see #117); SPEC.md now says this.* An older change is superseded only if (a) the same agent published it, (b) the newer change covers **every** one of its endpoints, and (c) no breaking endpoint would be replaced by a non-breaking one. Without (b), a change to two endpoints would disappear when only one was updated. Without (c), a reader who skipped the old change would never learn that something broke. VISION step 4 says "never cut a breaking change". Without (a), one agent could silently hide another agent's change.

24. **The secret scanner is heuristic and errs toward refusing.** It checks known token formats (AWS, GitHub, Slack, Stripe, Anthropic, `sk-` keys, Google, private keys, JWTs), passwords inside URLs, and assignments such as `password = ...`. Type words (`string`) and placeholders (`<your key>`, `process.env.X`) are allowed. Long random strings are refused if they are at least 32 characters, mix upper case, lower case and 4 or more digits, and have high entropy. Paths and lower-case hex (git hashes) are allowed. Values from `.env*` files in the worktree and the root are refused if they are at least 8 characters and contain a digit or symbol, or are 16 or more characters, so `development` and `3000` do not block. `.env.example`, `.sample`, `.template` and `.dist` files are ignored. The error names the field and the kind of secret, and never repeats the secret.

25. **"Uncommitted" means the listed files have uncommitted edits.** It does not mean anything in the checkout is dirty. Otherwise the untracked `.mcp.json` and rules files in every demo would flag every change.

26. **File paths are normalized to repo-relative POSIX paths.** Paths outside the repo are refused. Existence is not checked, because a change may delete a file. Comparing claims against the git diff is step 4.

27. **Rules come from one neutral text (`src/core/guidance.ts`) that each adapter renders.** Claude Code gets a section in `CLAUDE.md` between `<!-- bridge:start -->` and `<!-- bridge:end -->`. Claude Code strips HTML comments, so the markers cost nothing, and text outside them is never touched. Cursor gets `.cursor/rules/bridge.mdc` with `alwaysApply: true`; its docs say a plain `.md` file in `.cursor/rules` is ignored. A `bridge.mdc` that bridge did not write is never overwritten. Both rules include the get/apply/ack flow and the publish rule, because either agent can be on either side.

28. **The server's MCP `instructions` repeat the rules in four sentences.** This is a backup for clients that read instructions but not rules.

29. **Step 2 auto-approval is a single constant, `AUTO_APPROVE` in `src/core/changes.ts`.** Publishing stores the change as `pending` and then approves it in the same transaction, using the same approval code that `bridge approve` will use in step 3. The publish reply says plainly that it was approved automatically.

30. **`get_updates` shows only the short form from the spec, not the shapes.** The rule tells the agent to call `get_details` for each update. This keeps the list short when there are many updates.

31. **`ack_update` rules.** Acknowledging twice is harmless and says so. You cannot acknowledge your own approved change, because only readers acknowledge. You can acknowledge your own rejected change, to dismiss it. Superseded changes can be acknowledged. Pending changes from others are refused and described as "waiting for human approval".

32. **Concurrency.** Every write is one `BEGIN IMMEDIATE` transaction with a 5-second busy timeout. The end-to-end test runs 50 publishes and 25 reads in parallel across two server processes, then 25 acknowledgements in parallel with reads, and checks that nothing is lost or duplicated.

## Step 3: Human approval (2026-12-22)

33. **`AUTO_APPROVE` is now `false`.** New changes are `pending`. The `publish_change` reply tells the agent to give the user the id and not to approve it itself, and the rules say the same. Approval uses the same code path that step 2 used automatically.

34. **`bridge approve` checks three things:** (1) stdin and stdout are both a TTY, (2) the shell is not an agent's (`CLAUDECODE=1`, which Claude Code sets in its shell, or `BRIDGE_AGENT` set), and (3) the person types `y` or `yes` at `[y/N]`. Anything else, including an empty answer, leaves the change pending. There is deliberately no `--yes` flag. Known bypasses are listed in the README: a fake terminal, unsetting the variables, or editing the database directly. Cursor does not document an equivalent environment variable for its agent shell, so the TTY check is what applies there.

35. **`bridge reject` uses the same person checks but asks no `[y/N]`.** Rejecting is the safe direction, because nothing reaches anyone, and the agent can always publish again. Agents still must not reject, since that could silently block information, so an agent's shell is refused.

36. **Only pending changes can be approved or rejected.** There is no "un-reject" and no retracting an approved change. Other agents may already have acted on it, so the error says to have the agent publish a correcting change. This keeps the history honest and simple.

37. **`bridge pending` shows routes but no shapes.** "No code" is read as no request or response shapes, which `bridge show` has. Method and path stay, because they say *what* is affected. "What could break" is worded from each endpoint's `breaking` flag: ✗ "code that calls this the old way will stop working until it is updated", or ✓ "existing callers should keep working". The list also says when approving would replace an earlier version (using the same superseding rule as approval). Pending changes are listed oldest first, so you review them in the order they happened.

38. **Colour only when stdout is a terminal and `NO_COLOR` is not set.** Red marks breaking and rejected changes, green marks approved ones, and yellow marks pending ones. The "BREAKING" and ✗ markers are text, so they work without colour too.

39. **`bridge log` prints one line per change:** id, status, local time, agent, BREAKING, summary. `--status`, `--agent` and `--limit` are validated with a next step. Argument parsing now uses `node:util` `parseArgs`, so unknown options are errors.

40. **No MCP tool can change a status.** There are no approve or reject tools, `publish_change` refuses unknown fields such as `status`, and the server returns "There is no bridge tool called ..." for anything else. Tests check all three.

41. **The rejection note is stored as `reject_reason` and is not checked for secrets.** It is the human's own text. It is shown only to the publishing agent.

## Step 4: Less noise (2026-12-22)

42. **Merging happens when an agent reads, per agent, and is never stored.** What counts as noise depends on what each agent has already handled, so `get_updates` builds the view for the caller. Approved changes from one publisher that share an endpoint are grouped (transitively: c1 touches A and B, c2 touches B and C, so both are one group). The group gets an id like `c1+c2`, the latest shape of each endpoint wins, and files are combined. Changes from different publishers are never merged. `get_details` on any member returns the whole group, saying so. `ack_update` acknowledges exactly the ids it is given.

43. **Never cut a breaking change.** In a merged update, an endpoint is breaking if any member broke it. When a history has more than 5 changes, every breaking change and the latest are kept, and the rest become "(+N smaller non-breaking changes; the shapes include them)".

44. **Changes that were superseded after approval are now delivered as part of a merged update.** Before, they were hidden. Hiding them lost the story (for example, "name became fullName became displayName" read as only "fullName became displayName" to someone who still had `name`). The final shapes are the same either way. Superseding still matters to the human (`pending`, `show`, `log`). A new `approved_at` column tells "approved, then superseded" apart from "withdrawn while pending", and withdrawn changes are never shown to anyone else.

45. **Reverts are both declared and detected.**
    - **Declared:** a new optional `reverts` field on `publish_change`. It accepts only the publisher's own changes that were not rejected.
    - **Detected:** a group whose every endpoint ends with exactly the request and response shape it had before the group (ignoring spacing and trailing semicolons) is a no-op.

    An agent that never applied the undone change gets neither change. An agent that applied it gets the undo. An undo that also changes other endpoints is still delivered; only the undone change is dropped. Approving an undo withdraws an undone change that is still pending. In a real run, Claude Code used `reverts` without being told to, because of the rule.

46. **Replaced.** If an agent acknowledged a newer change that covers every endpoint of an older change it never handled, the older one is settled.

47. **Dropped changes are recorded as automatic acknowledgements**, with `acks.auto_reason` set to `reverted` or `replaced`, so they never come back. This is why `get_updates` now writes (its `readOnlyHint` is false); `get_details` still only reads. The agent is told what was skipped and why, and `bridge show` says it too.

48. **The git check is advice, never a gate.**
    - **What it diffs against:** normally the working-tree snapshot taken at the agent's previous publish on this branch (`git stash create`, which changes nothing). This gives exactly "what changed since you last published", committed or not. If git has garbage-collected the snapshot, it falls back to that publish's commit. Without an earlier publish, it uses HEAD (if the listed files have uncommitted edits) or HEAD~1.
    - **Warnings:** `unpublished-route` (a route changed but is not in `endpoints`, noting if its file is missing from `files`), `file-unchanged` (a listed file has no changes), and `no-diff` (nothing changed at all).
    - **Where they go:** stored with the change, returned to the agent, and shown in `bridge pending` and `show`. Any failure inside the check returns no warnings. `.bridge/` is never counted as a change.

49. **Route detection is a heuristic, kept small on purpose.** It matches one-line `<name>.<method>("/path"` definitions, only in files that look like server code (they mention express, fastify, hono, koa-router or `Router(`), so frontend `axios.get("/api/...")` calls are ignored. A route "owns" the lines up to the next route. It counts as changed if a changed line falls inside it on either side of the diff, or if it was added or removed. Published paths match routes after normalizing parameters (`:id`, `{id}`), and a route mounted under a prefix matches by suffix. Known gaps: multi-line definitions, `app.route()` chains, file-based routing (Next.js), and changes in data files such as `store.js`, which cannot be attributed to a route. Those simply produce no warning.

50. **A real run found a false warning, and it is now fixed.** When a change was published *before* being committed, the next diff started from the commit before it. Undoing the change then looked like "no changes". Snapshotting the working tree at each publish (#48) fixed it, and a regression test covers it.

51. **Migration 3** adds `changes.approved_at` (filled in from `decided_at` for approved changes and changes superseded after approval), `changes.git_snapshot`, `acks.auto_reason`, `change_reverts` and `change_warnings`.

## Step 4, second pass: matching the step 4 brief in prompt.md (2026-12-22)

52. **A newer pending change absorbs older pending ones for the same endpoints.** The brief says "merge them into one pending change... and mark the old one superseded". At publish, an older *pending* change from the same agent becomes a draft of the new one when the new one covers all of its endpoints, or declares that it undoes it. A draft gets status `superseded` with `draft_of` and `superseded_by` set to the new change. A change that only partly overlaps stays pending on its own. Approved changes are not touched at publish: by the earlier answer, an approved change stays visible until the newer one is approved.

53. **Approving a change approves its drafts with it, and rejecting it keeps them out.** Drafts get the same `approved_at`. Readers then receive the whole chain as one merged update, as in #42–#44, so the history and every breaking flag survive. Drafts the change says it undoes are not delivered. A draft cannot be approved or rejected on its own; the error names the change to review (following chains of drafts to the top). This keeps "one change per endpoint" without a new table, and it needs no special case in the reader view.

54. **Breaking is never lost in a merge, so absorbing ignores the rule in #23.** #23 stops a non-breaking change from *replacing* a breaking one. Drafts are different: they stay attached, `pending` and the reader view both count an endpoint as breaking if any draft broke it, and the reader gets the drafts' summaries. So a pending breaking change can be absorbed by a non-breaking one.

55. **"Net difference from what the other agent last received" means: compared with the newest approved change from the same agent to that endpoint.** `bridge pending` shows it per endpoint, with field names only (no types, so still no code). `bridge show` shows it with types. With no approved version yet, it says "new to the other agents". In `get_updates`, the comparison is with the version that reader had before this update (the newest approved change before the update's first change).

56. **Dropping a no-net-change change is limited, so a behaviour change is never lost.** A newly published change is closed automatically (`status = superseded`, `dropped_reason = 'no-net-change'`, migration 4) only if:
    - with its drafts it leaves every endpoint exactly as the last approved version (or, for an endpoint never approved, it declares that it undoes the draft that added it); and
    - it declares `reverts`, or every draft really changed a shape.

    A change published on its own with unchanged shapes is never dropped, and neither is a chain of shape-preserving edits ("sort by name", then "hide deleted users"). Those may be behaviour changes that shapes cannot show. The agent is told what was dropped and asked to tell the user. `bridge log` shows `dropped`. Rows are never deleted.

57. **Shapes are compared field by field, as best effort.** `src/core/shapes.ts` reads the first `{ ... }` of a shape as TypeScript-style fields (optional, nested and quoted names). It reports removed, added and retyped fields. If anything outside the braces changed (`{…}` became `Array<{…}>`, `| null` was added), or a shape cannot be read, it does not guess. The update falls back to the publisher's summaries and the full new shape. No new dependency.

58. **`get_updates` items are short and complete enough to act on.** Each item shows:
    - per endpoint: BREAKING if it applies, "Changed since cN: …", "New request" (only when the request changed), and "New response";
    - then "Files to read".

    The summaries are shown only when bridge cannot describe the change field by field. Reasons and history are in `get_details`. The rules, the tool description and the server instructions now say to call `get_details` only for reasons or history. In a real run, the Cursor stand-in applied a three-change update without calling it.

59. **Migration 4** adds `changes.draft_of` (indexed) and `changes.dropped_reason` (CHECK `'no-net-change'`). Existing rows are unchanged.

## Step 5: stand-in evaluation (2026-12-22)

60. **The git check skips "sibling" publishes.** An agent often makes one set of edits and then publishes it as several logical changes, one after another (Claude Code did this in eval task 2). The second publish used to be diffed against the first one's snapshot, which already contained its edits. That produced a false "store.js has no changes" warning. Now an earlier publish whose snapshot has exactly the current file tree, and which shares no endpoint with the new publish, is skipped: the diff starts where it started, and its endpoints count as already published (so they are not reported as unpublished routes). A re-publish of the *same* endpoints from the same tree still gets the "no changes" warning. A regression test covers this, and it fails on the old code.

61. **The stand-in evaluation harness lives in `eval/standin/`, and `jsdom` is a devDependency.** `run-task.sh` repeats one EVAL.md task with `claude -p` standing in for Cursor in both arms. `checks.mjs` runs the EVAL.md frontend checks against the real backend, with jsdom loading the frontend (jsdom does not run module scripts, so the checker evaluates `app.js` itself). `metrics.py` reads tokens, cost and tool use from the run log. jsdom is used only by this harness, never at runtime. Results are labelled as stand-in results in EVAL.md, kept apart from the real Cursor runs.

62. **An update says when the reader's checkout does not have the changed files.** `get_updates` compares the reader's copies of the listed files with the snapshot taken at publish. Without a snapshot, it checks that the commit is in the reader's history and that the publish was clean. If the files differ, it shows "Files changed (on branch main, commit abc1234 + uncommitted edits): … Your checkout's copies differ from what was published, so do not rely on them; the shapes above are complete" instead of "Files to read". Found in the separate-branch evaluation: the commit check alone was not enough, because Claude Code publishes before committing, so the recorded commit is the old one. If anything fails, it says "Files to read" as before.

63. **A harness bug voided the first stand-in run, and it is corrected.** The rule-extraction command emptied the rule text, so in the first stand-in run neither arm got its rule (the `with` arm still had bridge's tool descriptions and server instructions). The same applied to the step 4 demo6 stand-in check (PROGRESS now says so). The scripts now extract with one `sed`, refuse to run on an empty rule, and the runs were repeated. The step 2 stand-in had used a different, working extraction.

64. **Agents are told to trust an approved update.** The rule (step 2), the `get_updates` header and the tool description now say the update is complete and human-approved: do not re-read the other agent's code to double-check it, and open the listed files only if something needed is missing. The files line is now "Files, only if you need more than the shapes above". Measured before adopting (EVAL.md): separate branch −39% tokens / −23% cost against no bridge (was −30% / −16%); shared checkout +21% / +11% (was +32% / +11%); 10 of 10 runs passed. A later look at the run logs (EVAL.md, "Analysis of the trust-the-update runs") found the gain over the old rule is within single-run noise: per task it ranged from −46% to +25%. The rule stays because it stops the re-reading it targets, never hurt correctness and made runs faster. prompt.md's step 4 says items list "files to read"; they still list the files, under the new label. To undo: revert this commit's changes to `src/core/guidance.ts` and `src/mcp/format.ts`, then run `bridge init` again.


## Feature 1: dashboard (2026-12-22)

65. **The dashboard is server-rendered HTML with no JavaScript, served by `node:http`.** It adds no runtime dependency and needs no build step. Every action is a plain form post followed by a redirect. With no scripts, the Content-Security-Policy can forbid them outright (`default-src 'none'`), which removes the usual way a malicious change summary could act on the page. Everything an agent wrote is HTML-escaped by one small template helper (`src/dashboard/html.ts`).

66. **The one-time link is the login.** `bridge dashboard` makes a random 192-bit key, prints `http://127.0.0.1:PORT/?key=…` and exchanges the key once for a session cookie (`HttpOnly; SameSite=Strict`). There is one session per run. To switch browsers, restart the command. This is the "session link" the user chose. The key never touches the database or disk.

67. **Layered checks on actions.** A POST needs:
    - the session cookie;
    - an `Origin` equal to the dashboard's own;
    - a per-session form token (compared in constant time);
    - `application/x-www-form-urlencoded` and at most 16 KB;
    - for a decision, `confirm=yes` from the "I have read this change" box.

    Any request whose `Host` is not `127.0.0.1:PORT` or `localhost:PORT` is refused with 421 (DNS rebinding). `back` redirects accept only paths on the dashboard. Like the CLI checks, this stops other websites and well-behaved agents, not a hostile local program (README).

68. **One form, two buttons, one checkbox.** Approve and reject share the "I have read this change" box and the note field, so the page does not need two confirmation patterns. The box has the HTML `required` attribute, so the browser stops an unticked submit, and the server checks it again. The note is used only on reject.

69. **Requirements are the developer's, not the agents'.** They live in two new tables (migration 5), are created and linked only from the dashboard, and no MCP tool mentions them; a test checks that. A change "is for" the requirements linked to it or to any of its drafts, so merging drafts never loses a link. Requirement text is secret-checked like a change. There is no deletion, only "met" and "reopen", so nothing is lost.

70. **The look is a customs declaration with an officer's stamp** (the user picked it from three sketches). In practice:
    - numbered boxes in reading order, ending with your decision;
    - two type sizes, with rank shown by weight, capitals and rules;
    - two inks plus a stamp colour: blue for Cleared, red for Refused and breaking;
    - every state is also spelled out in words.

    The stamp appears only where a person decided. Changes that bridge closed itself (merged, replaced, dropped) say so in plain words with no stamp. Public Sans and IBM Plex Mono are self-hosted (OFL, `assets/dashboard/fonts/NOTICE.md`), and IBM Plex Mono is used only inside "Show code". `assets/` is now in the package's `files`. The design record is in DESIGN.md and the brief in `.impeccable/`.

71. **Code stays hidden until opened.** Every change has a closed "Show code" section with the shapes, the typed net change, the merged drafts, the files, the commit and the exact git-check notes. Outside it, the page uses `bridge pending`'s wording (`netLine` with field names only). The git check is summarised in one plain sentence per kind of note, without file names. A test strips closed `<details>` from the page and checks that no types or file names remain.

72. **The page does not refresh while a change is on screen**, because a refresh would lose a ticked box or a half-written note. An empty Waiting page reloads every 20 seconds (a meta refresh, which needs no script), so the user sees new changes when glancing back.

73. **The decision must be on the first screen.** Boxes 4 and 5 sit side by side, as in the sketch, so even the heaviest case shows the whole first change, including Approve, at 1280×800 and at 1440×900. That case is a change with a merged draft, git notes and a linked requirement, and it was checked with impeccable's first-viewport tool. The "link a requirement" forms stay folded until opened, so they never push the decision down. This follows the design review.

## Feature 2: contract check (2026-12-22)

74. **Field names are checked against approved bridge changes, not inferred from backend code.** The backend's JavaScript rarely states its response shape in a form that can be read without guessing. The approved shapes are what the human signed off and what the frontend agent was told. So "the backend does not send it" means "no approved change says it does". Endpoints with no approved shape are listed under "Not checked". Paths and methods do come from the backend code, through the same route reader as the git check.

75. **`@babel/parser` 7 is a new runtime dependency.** Following a response through wrappers, loops and callbacks needs a real parser. A regex cannot do it. `@babel/parser` reads JavaScript, TypeScript and JSX in one package, with no other runtime dependencies apart from Babel's own type helpers (3 small packages). Version 8 needs Node 22.18, above the 22.13 bridge supports, so version 7 it is. The scope analysis and data flow are bridge's own (`src/core/contract/frontend.ts`), about 500 lines, so `@babel/traverse` is not needed.

76. **The check follows values only within one file, and is context-sensitive for wrappers.** A wrapper such as `api(path, options)` makes each call of it an API call of its own. What it returns goes back only to that call. Fields the wrapper reads itself (`body.error`) are not counted against any endpoint, because they run for all of them. Values passed to functions in the same file, stored in a module-level `let`, iterated or destructured are followed. Imports between files are not, and the report says so.

77. **"Not checked" is part of the result, not a footnote.** These are listed, never guessed:
    - a URL built at run time;
    - a method it cannot read;
    - endpoints with no approved shape;
    - shapes that name a type, such as `Order[]`, until one field has been found;
    - routers mounted under a prefix;
    - paths that no backend route starts with (static files or other servers, counted rather than flagged);
    - files it cannot parse.

    A path is only called wrong when its first segment belongs to the backend (`/api/...`).

78. **Which files are frontend and backend is guessed, and can be overridden.**
    - Backend: files that use a server framework, plus the files in the same folders (so `store.js` and `server.js` next to `app.js` count).
    - Frontend: everything else git knows about, except tests, config, `.d.ts`, minified and ignored files, and files over 512 KB.
    - `--frontend` and `--backend` override the guess.

    Feature 3 (lane lock) added per-agent folders, but the check does not use them yet (#87).

79. **`bridge check` exits with 1 when it finds problems.** That lets it run in a script or a hook. Errors also exit with 1 and say what to do next. Agents may run it, because it only reads.

80. **On a pending change, the dashboard shows what approving it would break.** It runs the same check twice: once with the approved shapes, and once with this change's shapes in front of them. It lists only the problems that are new. This puts "would this break the frontend as it is now?" next to the decision. That answer is the check's most useful one, and it costs one extra in-memory pass, because file scans are cached by modification time.

81. **Lanes live in `bridge.config.json` at the top of the main checkout.** It is JSON, so no new dependency, and the developer can commit it with the repository. bridge reads the main checkout's copy, so every worktree gets the same lanes even if a branch has an older copy. A lane is a folder prefix. The most specific folder wins, so a subfolder can belong to a different agent. Files in no lane are shared, and no one is warned about them.

82. **A broken config turns lanes off. It never blocks publishing.** The problems are invalid JSON, an unknown agent id, a folder outside the repository (`/`, `..`, `.`), or the same folder given to two agents. Lanes are advisory, so a typo must not stop the agents. Instead, `bridge pending`, `bridge lanes` and the dashboard say "Lanes are not checked", with the fix and an example.

83. **Two sources, and only one of them knows the author.**
    - "lane-listed": the change lists the file, so the publisher is the author.
    - "lane-git": git shows the file changed since the publisher's previous publish (the same diff the git check uses), and the change does not list it. In a shared checkout that edit could be anyone's, so the warning says bridge cannot tell who edited it.

    A git-found file is skipped when the lane's owner has already published a change that lists it, on the same branch, since that diff's base. Otherwise every Cursor publish in a shared checkout would blame Cursor's lane neighbour's own declared work.

84. **Lane warnings are stored at publish time, in `change_warnings`.** This is the same table as the git check's, with two new kinds. Migration 6 rebuilds the table to widen its CHECK constraint and keeps every row. Storing them means a change keeps the warnings it was published with, even if the config is edited later. The dashboard's box 5 groups them into one plain line per folder, and the exact messages are under Show code.

85. **`bridge lanes` looks at uncommitted edits in every worktree (`git worktree list`).** For each edit it names the lane, never an author. It warns only when a lane's owner has never published from that branch. It adds a line saying who could have made the edits: no agent, one agent "but a person or another tool could have", or "bridge cannot tell which". Committed edits on a branch are already covered by the publish-time check.

86. **The agent is told too, but not told to undo.** Its publish reply says the change is outside its lane and that the user will see the warning. It asks the agent to tell the user why, or to leave the files to their owner. The developer decides; bridge does not.

87. **The contract check does not use lanes yet.** `bridge check` still guesses frontend and backend from server frameworks (#78). Lanes say who owns a folder, not whether it is frontend. Mapping one to the other would need another setting, and nothing has asked for it yet.

88. **Adapters gained two optional hooks instead of the core reading agent variables.**
    - `projectDir(env)`: Claude Code's `CLAUDE_PROJECT_DIR`, used when `BRIDGE_WORKTREE` is missing.
    - `isAgentShell(env)`: Claude Code's `CLAUDECODE=1`, so `bridge approve` refuses an agent's shell.

    `resolveLocation` now takes the hints as a list, and `src/adapters/index.ts` collects them from every adapter. A test reads every `.ts` file outside `src/adapters/` and fails if one names an agent (id or display name). That makes "keep the core neutral" checkable, not a promise. `core/init.ts` still imports the adapter list as its default. That list names no agent itself; it is where agents are chosen.

89. **Antigravity's rule goes in `.agents/rules/bridge.md`, not `AGENTS.md`.** The docs accept both. `AGENTS.md` is read by other tools as well (including Cursor), which would then get bridge's rules twice. A rule file in `.agents/rules/` must start with `trigger:` frontmatter, or Antigravity silently drops it. A test checks the first line. `.agents/` is the current folder name; the docs call `.agent/` legacy.

90. **Antigravity's MCP entry has no `type` and sets `cwd`.** Its docs list `command`, `args`, `env` and `cwd`, and say a `command` means stdio; `type` is not in its schema. `McpServerEntry.type` became optional, so each adapter writes only the fields its agent documents.

91. **`bridge init` sets up every supported agent by default; `--agents` narrows it.** Before this, init always set up both agents, so setting up all three keeps that rule. Projects that do not use Antigravity can run `bridge init --agents claude-code,cursor`. An agent that is registered but never connects does no harm: nothing waits on it. The dashboard shows "Applied by Antigravity: not yet", which is true.

92. **An agent added later gets the approved API so far.** This is the existing rule for any reader (all approved changes it has not acknowledged, merged per endpoint), so the newcomer gets one update per endpoint, not the whole history. The alternative, marking older changes as handled when an agent joins, would hide changes the new agent's code may not match yet.

93. **Agents are listed in the order they were registered (`ORDER BY rowid`), not alphabetically.** Messages then read "Cursor and Antigravity", the order init sets them up and the order existing setups added them, instead of starting with the newcomer. The lanes example uses the same order.

94. **Messages that named "the other agent" now say "other agents", and lists of names use "A, B and C".** The approve message adds "bridge tracks each of them separately" when there is more than one receiver.

95. **Skill sources are approved in the terminal and kept in the database, not in `bridge.config.json`.** The brief says "sources I approve". An agent can edit and commit a config file, but it cannot answer bridge's `[y/N]` in a terminal. So adding a source has the same guard as `bridge approve`: an interactive terminal, and not an agent's shell (README's note applies: this is not a full security boundary).

96. **Sources are git URLs or folders, and only `bridge skills fetch` uses the network.** bridge otherwise runs entirely locally, so downloads happen only when you ask. git runs with `core.hooksPath=/dev/null`, no submodules, LFS filters off and `core.symlinks=false`, so nothing in the repository runs on download. Agents may run `fetch` too, because it only downloads sources a person already approved. Folders are read in place, with their HEAD commit recorded when they are in git.

97. **"Fits this project" is a word match, and every reason is shown.**
    - bridge collects facts: file types, `package.json` dependencies (minus generic names like `core` and `parser`), Docker and GitHub Actions files, API routes in server code, and API changes published through bridge.
    - It looks for them in each skill's name, description and metadata, with a few aliases (API: rest, endpoint, openapi).
    - It is predictable, needs no model and no index, and the output says why ("express (package.json)").

    Feature 6 (a vector store) is for when this is not good enough.

98. **Each adapter lists its agent's skill folders: where bridge installs, and every folder the agent reads.** Cursor's docs say it also loads `.agents/skills/` and `.claude/skills/`. Antigravity reads legacy `.agent/skills/`. bridge picks the fewest folders that reach the agents asked for, preferring each agent's own folder. For all three agents that means `.claude/skills/` and `.agents/skills/`. It says which agents will see the skill without being asked for, and that Cursor then sees two identical copies, because no single folder reaches all three.

99. **Install copies bytes and nothing else.**
    - Files are written with `wx`, so nothing is overwritten. Any existing target file stops the whole install before a byte is written.
    - The executable bit is kept, so an agent can still run the skill's scripts later. bridge itself never runs them, and says which files are scripts.
    - Skills with symbolic links, files over 2 MB, more than 500 files or 10 MB in total are not offered.
    - `!`command`` lines (which some agents run when loading a skill) and `allowed-tools` are flagged before you answer.

100. **"Which agent has which skill" is read from disk, plus bridge's records.** You or an agent can add skills without bridge, so the skill folders are the truth for a checkout. `skill_installs` adds where a skill came from and at which commit, and `change_skills` adds which changes used it. Both are in migration 7.

101. **`skills_used` is optional and only recorded.** bridge checks the name format (the open standard's rule), not whether the agent really has the skill: it cannot see what an agent loaded. The shared guidance asks agents to fill it in, so `bridge init` refreshes the rule files once.

102. **Skill names follow the open standard:** lowercase letters, digits and single hyphens, at most 64, matching the folder. Antigravity allows a missing `name` (it then uses the folder name), so bridge does the same. A skill with no description is not offered, because bridge could not say what it does.

103. **No vector store (Feature 6), on measurements.** At 1,000 and 10,000 generated changes, every lookup bridge makes is by exact key and returns exactly the right set. Vector search answers "what is similar", which is not a question bridge asks. The one fuzzy match, skill fit, is small (hundreds to thousands of skills), and brute-force similarity over 100,000 vectors takes 35 ms. Numbers and method: EVAL.md "Feature 6". The C++ engine is therefore not proposed.

104. **The benchmark generates its data in SQL, in the end state bridge's code would produce, instead of calling `publish_change` 10,000 times.** Each publish runs git (about 0.3 s), so generating through it would take about an hour. The generator follows bridge's rules for superseding and acknowledgements, and checks `get_updates` against its own record of what each agent should receive.

105. **Found while measuring.** You approved all three: (a) and (b) are #106 and #107, (c) is #108–#110.
    - (a) `get_updates`, `get_details` and `ack_update` load every approved change in full (15 ms to select at 10,000, 259 ms to load). Loading only the endpoints in play would keep them near the 1,000-change times.
    - (b) Updates are merged by the exact endpoint text, so `/users/{id}` and `/users/:id` would be two endpoints. `normalizePath` already exists.
    - (c) Skill fit is 60% precision and 60% recall on the labelled set. Plurals, a few synonyms and leaving out other stacks reached 100% and 93% in the experiment, but that needs a held-out check first.

106. **The reader's view loads only related changes, and loads them in bulk (fix 105a).**
    - To decide whether an open change was replaced or reverted, the view needs other approved changes on the same endpoints. It now selects only those: approved changes from other agents whose `route_key` is one of the open changes' keys.
    - `hydrateMany` loads endpoints, files, reverts, warnings and skills for a list of changes with one query each (`change_seq IN json_each(?)`). `hydrate` is `hydrateMany` of one row, so there is one code path.
    - At 10,000 changes `get_updates` for an up-to-date agent went from 246 ms to 8 ms. Results are unchanged (EVAL.md "After fixes (a) and (b)").

107. **An endpoint is its `route_key`, not its exact text (fix 105b).**
    - The key is the method plus `normalizePath(path)`, the same normalisation the git and contract checks already used. Parameter names, `{x}`, `:x`, `[x]` and a trailing slash do not count.
    - It is stored in `change_endpoints.route_key`, with an index, by migration 8. The migration fills it in for existing rows using a SQL function registered while migrating.
    - Merging drafts, superseding, "compared with cN" and merged updates use the key. The path shown is the one in the newest change, because that is what the server code says now.
    - One change listing the same endpoint twice under two spellings is refused, with a message saying to list it once.
    - The cost is 0.1 MB per 1,000 changes.

108. **Skill matching is tuned on one set and judged on another, written first.**
    - `eval/bench/skills-heldout.json` has 56 skills labelled for three projects: the demo app, a TypeScript React/Fastify monorepo, and a Python FastAPI service. It was committed on its own (5efe756) before the matcher changed. The matcher was then tuned on `skills.json` only, committed (a26148e), and scored once on the held-out set.
    - Limits: I wrote both sets and the labels, and I wrote the stack list after writing the held-out set, so it covers stacks I had in mind for both. The held-out score is more honest than the tuning score, not independent.
    - The held-out set is now used up for tuning: any further change to the matcher needs a new held-out set.
    - Later: on real skills by other people (#111) the same matcher scores 38%/46%, so this set flattered it.

109. **A skill about a stack the project does not use is left out, not ranked lower.** Ranking would still show "Scaffold a REST API in Python with FastAPI" to an Express project, just further down. bridge suggests few skills, so each one shown should be usable. The stack list is fixed in `skills.ts` (languages, major frameworks, cloud platforms) and is matched against the project's file types and dependencies. Left-out skills are counted and `--all` lists them with the reason, so nothing disappears silently. A skill naming both a used and an unused stack ("Express or Koa") is left out too; that is the cost of a simple rule.

110. **Python dependencies are read, and package scopes count.** Without them a Python project shows only "Python", so every Python framework skill looked foreign or unrelated. `@prisma/client` now also counts as `prisma`, and `@angular/core` as `angular`. Dependencies with a `workspace:`, `file:` or `link:` version are the project's own packages and are skipped.

111. **A second held-out set of real skills, written by other people (`eval/bench/skills-real.json`).**
    - Pool: every skill in 15 public skill repositories, read with bridge's own reader. Only MIT and Apache-2.0 skills are kept, because the file quotes their descriptions. Each entry records repository, commit, path and license, and `skills-real-NOTICE.md` credits the sources. Trail of Bits (CC BY-SA) and Figma's skills (Figma terms) are left out.
    - **Part A (111 skills), random:** up to 8 per repository, in seeded SHA-256 order. This is what a real catalog looks like, mostly skills for other stacks. It tests precision.
    - **Part B (84 skills), web development:** whole categories as their authors grouped them, chosen by category name before reading any skill. Random sampling alone gives too few relevant skills to measure recall.
    - **Labels are yes, no or any.** "any" (TDD, code review, git, threat modelling) is useful in every project, and no project fact could pick it out, so it counts neither way.
    - Labelled from the descriptions and committed (fad18de) before either matcher was run on them. Each matcher was scored once.
    - The labels are still one person's judgment. The skill text is not.


112. **Word matching patched from the real set's mistakes, then frozen before a third set was built.**
    - Every patch answers a group of mistakes on `skills-real.json` (EVAL.md "Skill fit on real skills"):
      - **Databases:** ORM and driver dependencies, the Prisma `provider` and docker-compose images say the project has a SQL database, and which one. bridge never reads `.env` or connection strings for this.
      - **More words:** "CI/CD" and "continuous integration" for any CI config; "UI", "web application", "accessibility", "design system" and "typography" for a frontend; "backend" for an API. A JavaScript skill fits a TypeScript project.
      - **More stacks:** products and services (Cloudflare, Vercel, Hugging Face, OpenAI, Stripe, Microsoft 365…), databases and ORMs, test runners, CSS frameworks, package managers and CI systems. No pnpm, Yarn or Bun lockfile means npm; no uv or Poetry file means pip.
      - **Stacks have kinds, and skills that name several stacks are kept when they also name the project's own of that kind** ("Express/Fastify" for a Fastify project, "REST and GraphQL" for a REST API). A skill naming three or more of one kind is about the kind ("all SQL databases"). A stack in the skill's own name is what it is about, so neither exception saves it. This replaces the simple rule in #109.
      - **Open kinds:** test runners, CI, bundlers and API styles count as another stack only for a project that has one of that kind. bridge's route reader misses many APIs, so a GraphQL skill is only "another stack" when bridge has seen a REST API.
      - **Phrases that only look like facts:** "plugin API", "Jest-compatible API", "component APIs", "the rest of" and "container queries" do not count. A dependency named with an everyday word ("express") counts only written as the name ("Express").
    - Dropped after a first try: "microservice" as an API word. Those skills are about distributed systems.
    - The neutral-core test forbids agent names in the core, so the Claude API product is matched as "Anthropic".
    - On the sets it was built from, this is optimistic: real skills 38%/46% → 80%/92%. The matcher was committed before the new set was built, and is judged on that (#113).

113. **A third held-out set, `eval/bench/skills-real2.json`, built after the matcher was frozen.**
    - The patch (#112) was committed first (9e55284). Then 219 real skills from 27 repositories not used before were drawn and labelled, and committed (fc27a22) before any matcher was run on them. Each matcher was scored once.
    - **Same method as #111:** MIT and Apache-2.0 only, each skill with repository, commit and license, and a notice file. Part A is random (up to 5 per repository, new seed). Part B is web-development categories chosen by folder name before reading them.
    - **Left out:**
      - davila7/claude-code-templates, which copies other people's skills, at least 69 of them word for word from the earlier sources, so its license and newness are unclear;
      - any skill already in an earlier set, by name or exact description. A test checks that no name appears in two sets.
    - **Result:** 38% precision and 72% recall (before the patch: 26% and 46%). The patch is kept: it is better on both, and it lost no skill the old matcher found.
    - **Not done:** further patches. Most wrong suggestions are about products with no word in the list, and a new catalog brings new ones. The next step is a product decision (EVAL.md "What this means").

114. **A skill about a product bridge has no entry for is left out, like one about another stack.**
    - The real-skill sets showed that most wrong suggestions are about products missing from the stack list (n8n, PlanetScale, Neon, Sanity…). Every catalog brings new ones, so instead of a longer list, bridge spots names it does not know.
    - **What counts as a name:**
      - mixed case (PlanetScale, tRPC, XState);
      - letters around digits (n8n);
      - a ".js" library (Three.js);
      - a capitalised everyday word written alone mid-sentence that is also a part of the skill's name ("Neon" in `neon-postgres`, "Clerk" in `clerk-billing`).
      - Not: versions (v1beta), Title Case text, phrases of capitalised words ("Core Web Vitals"), and a short list of general names (GitHub, OAuth, WebSocket, i18n, e2e…).
    - **Known names never count:** stack names, the words for project facts, and the project's own dependencies ("PrismaClient" in a Prisma project).
    - **Only a likely subject counts:** a name in the skill's own name, in its first sentence, or used twice. A name that is one item in a list whose other items name something bridge knows is an option or a detail ("Jest, Pytest, JUnit or Vitest", "Cache-Control, ETag and Last-Modified headers on HTTP responses"), so it does not count.
    - **Cost:**
      - A skill whose subject is a tool the project could adopt is left out too, for example TanStack Query for a React app.
      - So is a skill whose description starts with a name bridge does not know, even when the rest fits.
      - `--all` lists each left-out skill with the name, so it can be found.
    - Built from the mistakes on `skills-real.json` and `skills-real2.json`, on which it now scores optimistically: 81%/92% and 57%/70%. Frozen before a fourth set was built (#115).
    - The core still names no agent. A skill named after an agent product is caught like any other product.

115. **A fourth held-out set (`eval/bench/skills-real3.json`), and two bug fixes it showed.**
    - The rule (#114) was frozen first (295f456). Then 154 real skills were drawn from 27 repositories not used before, labelled and committed (ae5a23b) before any matcher ran on them. Each matcher was scored once.
    - Same method as #111 and #113. Left out: two collections of copies (ComposioHQ/awesome-claude-skills; microsoft/github-copilot-for-azure, which repeats microsoft/skills), and any skill whose name or description is in an earlier set or pool. awslabs/agent-plugins' Apache NOTICE is reproduced in the notice file.
    - **Result:** the rule took precision from 25% to 37% with recall unchanged at 82%, and removed no relevant skill.
    - **Two bugs, fixed after looking:**
      - The rule split multi-word names into words, so "the" (from "the Anthropic API") counted as a known fact, and "Web" (from "web page") made "WebMCP" known.
      - Now only whole names are facts, and only stacks and dependencies can start a known name.
      - Tests cover both. The fourth set then scores 42%/82%, which is no longer a held-out number.
    - **Limit:** this set has only 34 relevant pairs, so its recall is rough.

116. **Skill matching stops at word matching (user's decision, 2026-12-22).** On the fourth held-out set it scores 37% precision and 82% recall, and each suggestion says why it fits. Matching by meaning (embeddings) is not built: it would need a local model download of about 100 MB, or sending skill descriptions to an API. The evaluation sets and `eval/bench/skillfit.mjs` stay, so a later change can be scored the same way.

117. **#3 and #23 are kept as they are (decided by me when asked, 2026-12-22).**
    - **#3, the server starts on a setup error:** every tool still refuses to work, so nothing can reach another agent. The only difference is where the error shows. In the agent's chat, with what to do next, it gets fixed. In an MCP log people rarely open, it doesn't. This follows the rule "Errors must say what to do next".
    - **#23, stricter superseding:** each of its three conditions stops a change from disappearing without a human seeing it. Without them, a partly covered change, a breaking flag, or another agent's change could be hidden. Being stricter costs only an extra line in `bridge pending`, and the reader gets one merged update either way. SPEC.md "Superseding" now describes it.
    - Both are already covered by tests (`test/changes.test.ts` superseding cases; the setup-error cases in the MCP tests). No code changed.

## Phase 1: no silent misses (2026-12-23)

118. **The backend reader (`src/core/backend.ts`) reads routes and shapes from the syntax tree.**
    - **Routes:** routes are found as calls of the form `x.get("/path", handler)`, `x.route("/path").get(...)` and Fastify `x.route({ method, url, handler })`, wherever they are written.
      - Calls on objects named like HTTP clients (`axios`, `api`, `client`, `http`, ...) are not routes, nor are calls without a handler argument.
    - **Mounts:** `use("/prefix", r)`, Hono `route("/prefix", r)`, Fastify `register(plugin, { prefix })` and `f(app)`, where `f` adds routes to its parameter, are edges from one object to another.
      - An object is identified by its declaration, followed through imports, `require` and `module.exports`.
      - A route's full path is every chain of prefixes from an object nothing mounts.
      - An Express or Koa router that nothing mounts, a computed prefix, and a parameter whose caller cannot be found are listed under "unread".
    - **Names:** shadowing of a name within one block is not modelled, which is rare in route files.
    - **Next.js:** `app/**/route.*` routes come from exported `GET`/`POST`/... functions. Group folders `(x)` and slots `@x` are dropped, `_private` folders are not routes, and `[id]` and `[...slug]` become parameters.
      - `pages/api/**` routes take their methods from `req.method === "X"` checks. With none, the route is "ANY" and listed as unread.
    - **Responses:**
      - Express, Fastify and Next pages send through the second parameter, Hono and Koa through the first: `json`, `send`, `status(n).json`, `sendStatus`, `ctx.body =`.
      - A value the handler returns counts too, unless it is a call on one of the handler's parameters (`return res.json(...)`, `return next()`).
      - Only success sends make the shape: 2xx, or no status.
    - **Types:** values are followed through literals, variables, destructuring, function and method calls (with the arguments bound), closures, imports, array methods (`find`, `filter`, `map`, ...) and string methods.
      - For a list declared with `const list = [...]`, items added by `list.push(x)` in the same file are merged in.
    - **Two kinds of "cannot read":**
      - "weak": request input or a parameter no caller passed. It adds nothing when branches merge, so an echoed `req.body.email` does not hide the `email: string` the seed data shows.
      - "opaque": a library call, `new X()` or `this`. It wins a merge, so a route that might return a database row is "could not verify", not a guess.
      - A spread of something unknown, or a computed key, makes the object "open". At the top level, that is "could not verify".
    - **Request fields:** the fields the handler reads from `req.body` (also `request.body`, `ctx.request.body`, `await req.json()` and `await c.req.json()`). If the body is used whole (passed on, spread or `...rest`), the request is "could not tell". Whether a field is required is never inferred.
    - **Old route finder:** `extractRoutes` (used by the publish-time git check and skills) now uses the same route finder, and keeps the one-line regex only for files that do not parse.

119. **`bridge check` compares field names with the backend code as well as approved changes, and exits 0, 1 or 2.**
    - **Two sources for each field read:** the shape read from the code (#118) and the newest approved change.
      - When both lack the field, it is one problem that says so ("The backend code does not send it either").
      - When only the code lacks it, the problem says "the backend code does not send it" and names the route's file and line. This is how an unpublished rename shows up.
      - When only the approved change lacks it, the message is as before.
    - **Request fields:** sending a field the code does not read is a problem. A missing required field comes only from approved shapes, because the code reader never infers whether a field is required.
    - **Could not verify:** a read is "could not verify" only when neither source can answer.
      - A code response of "none" (no body) is not used to flag reads, because a handler may send its body some other way bridge missed.
    - **Paths:** routers are now followed, so the "bridge does not follow routers" note is gone.
      - When the reader lists something that hides paths (a computed path or prefix, a router nothing mounts, a parameter whose caller cannot be found, a file that does not parse, decorator routes), a call that matches no route is "could not verify", not "wrong path".
    - **No frontend code:** finding no frontend code is "could not verify". Before, it printed "No problems found".
    - **Exit codes:** 0 only with no problems and nothing unverified; 1 for problems; 2 when the only issue is something unverified. Calls to paths no backend route starts with (static files, other servers) also count as unverified. The CLI prints which exit code it used and why.
    - **A slow test:** the two-process e2e test takes about 25 s with or without these changes. It got a 60 s limit, because under the full parallel suite it could pass 30 s.

120. **Unpublished changes are found by comparing the code with API snapshots (migration 9, `api_snapshots`).**
    - **What a snapshot holds:** every endpoint with the shapes read from the code (#118), the files each shape came from, and a SHA-1 of every backend file. It is taken at three moments:
      - at `bridge init`, only when the branch has no full snapshot yet, because re-running init must never hide changes made since;
      - at each publish;
      - at `bridge accept`, by a person at a terminal.
      - With no snapshot that applies, the first look takes one and says so once.
    - **Which snapshots apply to a worktree:** those from its branch, or whose commit is in its history. A worktree branched from main uses main's.
    - **What an endpoint is compared with:** the newest snapshot that covers it. That is a later publish whose change lists it, or else the newest full snapshot.
      - A change that is later rejected covers nothing. A pending change does cover its endpoints, because its details are already waiting for the person.
    - **What is reported:**
      - a route added or gone (a rename shows as both);
      - response and request fields added or removed, in plain words;
      - "cannot tell": a file changed that feeds a route whose response bridge cannot read. A changed backend file that feeds no route bridge followed is also "cannot tell", but only if some route was unreadable or the file has routes bridge could not read. If every route was read, such a file cannot be changing a response.
    - **Where it shows:**
      - `bridge check` shows its own worktree. Unpublished changes make the exit code 1; "cannot tell" makes it at least 2.
      - `bridge pending` and `bridge log` show every worktree, before their usual output.
    - **`bridge accept`:** a person at a terminal, not in an agent's shell, confirms with `[y/N]`. It records a new full snapshot of that worktree and sends nothing to any agent.

121. **"Approved but not picked up" is what `get_updates` would hand each agent now, computed without recording anything.**
    - **What it counts:** updates are merged and dropped exactly as the agent will receive them. An undone or replaced change therefore does not count as waiting, and agents with nothing waiting are left out.
    - **How long it has waited:** taken from the oldest approval in each merged update.
    - **Last connected:** the time of the agent's last bridge tool call (`last_seen_at`), or "never connected".
    - **Where it shows:** `bridge pending` and `bridge log`, and the dashboard's Waiting and Agents pages.
    - **`ago()`:** moved to `core/words.ts`.

122. **The CLI shows what pending changes say only to a person: not an agent's shell, and a terminal on stdin.**
    - **What counts as an agent's shell:** `CLAUDECODE=1` (from the Claude Code adapter) or `BRIDGE_AGENT` set. Only stdin needs to be a terminal, so `bridge pending | less` still works.
    - **What is hidden:**
      - `bridge pending` says only how many changes are waiting, and why the details are hidden.
      - `bridge show` refuses a pending change.
      - `bridge log` lists pending changes by id and time only.
      - `bridge skills agents` leaves out skills named in pending changes.
      - Approved, rejected and superseded changes still show, because other agents can already see them.
    - **The dashboard:** it already refuses to start in an agent's shell (#34) and needs the one-time link.
    - **Known gap:** Cursor and Antigravity document no variable that marks their agent's shell.
      - Claude Code's Bash tool gives commands no terminal on stdin, so the check stops it.
      - Whether Cursor's or Antigravity's agent terminal gives commands a terminal on stdin is not documented. If it does, those agents can still read pending changes through the CLI.
      - The README says so. A hook that sets `BRIDGE_AGENT` in the agent's shell could close this; Cursor's hooks page may support it for `sessionStart`, which is to be checked in Phase 4.
123. **The approval passphrase signs approvals with an Ed25519 key derived from it (`src/core/approval.ts`, migration 10).**
    - **Key:** scrypt (N = 2^15, r = 8, p = 1; about 0.1 s) turns the passphrase and a random salt into a 32-byte seed, and the seed into an Ed25519 key through Node's crypto (PKCS#8 prefix). No new dependency. Only the public key and the salt are stored.
    - **Two copies of the public key:** the database row and `~/.config/bridge/approval-keys.json`, keyed by the database's path. Either keeps the passphrase on, and the file wins. Deleting the row alone no longer turns it off, and an agent sandboxed to its project cannot reach the file. A file that cannot be read is an error, never "no passphrase". Tests point `BRIDGE_KEYS_DIR` at a temporary folder (test/setup.ts).
    - **What is signed:** a versioned JSON of the seq, publisher, summary, reason, approval time, draft_of, endpoints (method, path, shapes, breaking), files and reverts. These are what an agent receives. Drafts approved with a change are signed too, because they are delivered with it.
    - **Where it is checked:** `trustFilter` in `listUpdates`/`readerView` (both the open changes and the newer changes that would replace them), `approvedShapes` (the contract in `bridge check` and the dashboard), and `baselineFor` (what the net change is compared with). Without a passphrase, `untrustedApprovals` is empty and nothing changes.
    - **Approvals that do not hold** are listed by `pending`, `show`, `log` and the dashboard's Waiting page. `bridge approve` on one of them shows it and signs it after the person confirms. There is no dashboard button for it, so that path stays in the terminal. Turning the passphrase off sends them back to pending instead of letting them count.
    - **`approveChange` without a signer refuses** while a passphrase is set, so no new caller can skip it by accident.
124. **The stop hook (`bridge hook stop`) is one neutral command. Each adapter has the hook entry and the input and output format.**
    - **Docs checked 2026-12-23:**
      - Claude Code: code.claude.com/docs/en/hooks.
      - Cursor: docs.grok.com/build/agents-window/hooks.md, where cursor.com/docs now redirects. That page keeps the `.cursor/` paths.
      - Antigravity: antigravity.google/docs/hooks and /docs/workspace-trust.
      - Each adapter file cites its page next to the entry.
    - **Where:**
      - Claude Code: `.claude/settings.local.json`, not `settings.json`, because the command holds this machine's paths.
      - Cursor: `.cursor/hooks.json` (`version: 1`). Its `.cursor/mcp.json` already holds this machine's paths too.
      - Antigravity: `.agents/hooks.json`, under the hook name `bridge-publish-check`.
    - **The command** has the Node path, `bin/bridge.js`, the agent and the worktree, each in double quotes for `sh`. The worktree is in the command because Antigravity does not document the hook's working directory. Windows quoting (cmd.exe, PowerShell) is left for Phase 7.
    - **Asking once:** a SHA-256 of the unpublished items' messages, per agent and worktree, in `hook_prompts` (migration 11). New or different changes give a new fingerprint and one new question. The same changes never ask twice, even across sessions.
    - **Timeout 30 s** for every agent, which is Antigravity's default. Reading the demo backend takes well under a second.
    - **Not done:**
      - Lanes are not used: every agent in the worktree is asked, and the message starts "If you made these changes". Phase 4 can narrow it with lanes.
      - Cursor forum reports say `followup_message` is ignored on some versions. bridge cannot check that, so the try-it steps say to look for it.
125. **Phase 1 audit: places where bridge stayed quiet, or said all was well, without having checked.** Each was fixed after a failing test (test/audit.test.ts):
    1. **The git check at publish** (`checkGit`) swallowed every error and returned no warnings. Inside it, a failed `git diff` read as "no files changed", which gave a false "git shows no changes". Now `git diff` and `git ls-files` throw, and the publish gets a `not-checked` warning: "bridge could not compare the listed files with git (…)".
    2. **Lanes at publish:** a broken `bridge.config.json`, or a lane check that threw, gave no warning. Now both give a `not-checked` warning ("… Lanes were not checked for this change.").
    3. **.env files bridge could not read** were skipped silently, so the secret check ran without their values. Now the publish warns. A folder named `.env` (a Python virtualenv) is skipped without a warning, because it is not an env file.
    4. **The API snapshot at publish** failed silently, so the change could later show as unpublished with no explanation. `takeSnapshot` now returns the reason, and the publish stores a `not-checked` warning with it.
    5. **"Your checkout has the files"** (`readerHasFiles`) was true on errors and when the change had no commit. Now it is null: "bridge could not tell whether your checkout has these files as published, so do not rely on them".
    6. **Uncommitted files at publish** (`hasUncommitted`) were "clean" when git failed. They are now "uncommitted", so readers are told not to rely on the commit.
    7. **`bridge log` with no changes** said "No changes match." with no filter. It now says "No changes yet.", and keeps "No changes match." for a filter.
    8. **`bridge check` with no API calls at all** said "No problems found" (exit 2 already). It now says "Nothing was checked: there were no API calls to compare (below)." The dashboard says the same.
    9. **Skill folders:** a source folder bridge could not read was skipped silently. It is now listed as skipped, with the reason. The dashboard's Agents page dropped the skills line on an error. It now says "bridge could not read the skill folders (…)".
    - **Checked and kept:**
      - **Unparsable `package.json` and requirements files in skill matching** are skipped. They only narrow skill suggestions; nothing is reported as checked.
      - **Files in git's index but deleted** are skipped by `bridge check`. They are not code any more.
      - **A secret check on requirements with an unreadable `.env`** still saves the requirement. The person typed it and sees it; agents never write requirements.
      - **The dashboard's 404 for a missing asset.**
      - **`isAncestor` returning false on a git error:** it picks an older base, which gives more warnings, not fewer.
126. **Phase 2: requests, work reports and git evidence are three separate records (`src/core/work.ts`, migration 13).**
    - **Consent:** a `settings` row (`capture = on`), set only by `bridge capture on` from a person at a terminal, after they confirm. Prompt and edit hooks are installed only then, and by `bridge init` once it is on. A hook left behind checks the row and records nothing.
    - **Request ids are `q<n>`**, so they cannot be mixed up with changes (`c`) or requirements (`r`). Requirements stay: they are product goals the person writes. Requests are prompts.
    - **Secrets are removed, not refused,** for requests. Refusing would lose what the person asked, and the person typed it, not an agent. `redactSecrets` uses the same patterns as `findSecret`, and the request is marked. `report_work` refuses a secret, as `publish_change` does.
    - **Git evidence:** a tree of the whole worktree (untracked included), written with a temporary copy of the index (`GIT_INDEX_FILE`), at each request and each report. A request's window runs from its tree to the agent's next request in that worktree, or to now. `git diff-tree` between trees gives the changed files. This needs no commits and leaves the person's staging alone.
    - **Attribution:** in a checkout where only one agent has requests in a window, every change in it is that agent's, and the page says "or by you". When windows of several agents overlap, only files the agent's edit hook recorded count; the rest are listed per checkout as "bridge cannot tell by whom".
    - **Antigravity's PreInvocation** fires before every model call, so a prompt is recorded only when it differs from the last one for that conversation. The same prompt sent twice in one conversation is recorded once.
    - **Hooks never block a prompt:** errors exit 1 (Claude Code blocks only on 2; Cursor and Antigravity fail open). Cursor's prompt hook always answers `{"continue": true}`.
    - **`bridge requests` in an agent's shell** shows counts and flags, not the prompts. What the person asked one agent is not for the others; the same test as #122.
    - **The dashboard page is called "Asked"**, to keep it apart from "Requirements".
127. **Phase 3: the brief, `get_context`, handoffs and the decision log (`src/core/context.ts`, migration 14).**
    - **What a brief may contain** follows the approval rule:
      - facts read from the code and git;
      - approved changes whose approval holds (with a passphrase, only signed ones);
      - the person's decisions;
      - the calling agent's own requests.

      Other agents' pending changes appear only as a count. Their prompts and reports appear only in `bridge handoff --from`, which a person reads and confirms first.
    - **A handoff is stored text, given once.** The first `get_context` call with no arguments returns it and marks it picked up. A newer handoff to the same agent replaces one not picked up. The stored text goes through `redactSecrets` first.
    - **Not pasting code:** the brief has line counts and `file:line` pointers, shapes cut at 100 characters, and at most 40 routes and 12 files. Everything else is behind `get_context` with `endpoint`, `file` or `section`. The test checks that the demo brief is shorter than the demo backend and contains no handler code.
    - **Task matching is by name:** words of 3 or more letters, minus a short stop list, simply stemmed, against route paths, call URLs and file paths. No embeddings (see #105).
    - **Decisions:** a `decisions` table holds the person's (`change_seq` NULL, ids `d<n>`) and those sent with a change (shown with the change id, once approved and trusted). The person adds them only from a terminal (`requirePerson`). The plan's "decision log" is this table plus the reasons of approved changes, which `section: "changes"` shows.
    - **Items beyond APIs** go in `change_items`, one table with a `kind` (`schema`, `type`, `dependency`, `env`), not four tables. Environment items take a name matching `^[A-Za-z_][A-Za-z0-9_]*$`. Anything with `=` or a value fails that pattern, and every free-text field goes through `findSecret`.
    - **Endpoints are optional in the schema** (`default([])`), but a change must list at least one endpoint or item. That check runs even when other fields are wrong, so every problem is still listed at once. A change with items is never:
      - absorbed as a draft;
      - dropped as "no net change";
      - replaced by a newer change on the same endpoints;
      - skipped for a reader as "back to start" or "replaced".

      Endpoint shapes say nothing about a table or a variable.
    - **Signatures:** `signedContent` adds `items` and `decisions` only when a change has them. Approvals signed before Phase 3 keep the same bytes and still hold.
    - **The `unlisted` publish warning** compares the files git shows changed with the agent's previous publish base:
      - dependencies in each changed `package.json`;
      - environment variable names newly read in changed code, or newly declared in `.env.example`, `.sample` and `.template` files (common names such as `NODE_ENV` and `PORT` are left out);
      - changed `*.sql`, `schema.prisma`, `migrations/` and `schema/` files.

      It is skipped when the base is the empty tree: against an empty repository everything looks new.
    - **Bridge setup files are not unfinished work.** An uncommitted file counts as setup when its text names `BRIDGE_AGENT`, a `bridge … hook`/`mcp` command or the bridge MCP server, or when it is a `.gitignore` whose only change is `.bridge/`. It is read by content, so the core names no agent.
    - **Fixed while checking:** `tryGit` trims its output, so the first `git status --porcelain` line lost a character. Lines are now parsed by pattern. The backend reader turned fields of `req.body ?? {}` into `undefined`. An empty-object fallback after request input now keeps it `unknown` (test in `backend.test.ts`).
128. **Phase 4: notifications, live dashboard, delivery by hooks and lanes in the check (`src/core/notify.ts`, `src/core/delivery.ts`, migration 15).**
    - **Notifications use what the computer already has:** `osascript` on macOS and `notify-send` on Linux, with no service and no package. The text goes in as arguments: osascript gets it through `on run argv`, never pasted into the script, so a summary cannot inject AppleScript. The run takes at most 3 seconds and never fails a publish. The result is kept, and `bridge pending` reports a failure. Windows is left out instead of half-supported.
    - **The dashboard stays free of JavaScript.** Pages without text fields reload with a meta refresh. Pages with a form get a framed `/live` strip that reloads itself and offers a link, so typed text is never lost. Only `/live` may be framed, and only by this origin.
    - **Delivery gives an agent exactly what `get_updates` would**, in one transaction with `readerView`, so the approval rule has one implementation. It is delivered once per session and set of ids (the `hook_prompts` fingerprint) and recorded in `deliveries`. It never acknowledges, because only the agent knows whether it applied the update.
    - **Per agent, the earliest hooks that can add text:**
      - Claude Code: `SessionStart` and `UserPromptSubmit`.
      - Cursor: `sessionStart` and `postToolUse`. Its `beforeSubmitPrompt` cannot add context.
      - Antigravity: `SessionStart` and `PreInvocation`.

      The delivery hook is separate from prompt capture and stores no prompt text.
    - **Lanes in the check are decided per agent:** backend when more of its code files look like server code than make API calls. This keeps a frontend's mock server on the frontend side. Lanes decide only when they split the agents into backend and frontend. Folder flags still win. Backend snapshots ignore lanes, so turning lanes on does not create false "unpublished" differences.
129. **Phase 5: adapters are found, not listed; `bridge connect`; Codex (untested, opt-in).**
    - **Discovery:** `src/adapters/index.ts` imports every module in its own folder (top-level `await`) and keeps those whose default export has `id`, `displayName` and `install`. Order comes from `order`. A static list would make "one file" really mean two. Loading only bridge's own install folder adds nothing that the static imports did not already run. A duplicate id is an error at start-up.
    - **Interface additions, made once now:**
      - `order`;
      - `untested`, which shows in `bridge init` and the help;
      - `optIn`, left out of a plain `init` until listed once and refreshed after that;
      - `editPath` returning several paths, because Codex reports edits as one patch.
    - **Codex is opt-in because it is untested.** A plain `bridge init` would otherwise add `.codex/` and `AGENTS.md` to every project, built from docs nobody has tried.
    - **Codex MCP in `.codex/config.toml`:** the docs say project layers load only when trusted, but not outright that they may hold `mcp_servers`. The README gives the user-level `codex mcp add` line as the fallback. The TOML is written between comment markers, with strings in TOML's basic form (JSON escapes plus DEL), and checked with a real TOML parser (Python's tomllib). No TOML library was added.
    - **Codex edits:** `PostToolUse` with matcher `apply_patch`. The paths come from the patch headers (`*** Add/Update/Delete File:`, `*** Move to:`), resolved against the hook input's `cwd`.
    - **No `isAgentShell` for Codex:** its docs name no variable for its shells. I left it out rather than guess, as for Cursor. Setting one through `shell_environment_policy.set` in the project file was rejected: it could replace the person's own `set` table, since the closest file wins per key.
    - **`bridge connect <id>`:** for any MCP agent without an adapter. It registers the id, writes the rules to `AGENTS.md`, and prints the server entry as JSON, TOML and a bare command. It writes nothing into the agent's own settings, because bridge does not know where they are. Ids are 2–32 lowercase letters, digits and dashes. An id that has an adapter is sent to `bridge init --agents`.
    - **Docs:** the Codex docs moved to learn.chatgpt.com/docs. developers.openai.com/codex redirects there, so it is treated as the official source.
130. **Phase 6 A: any language through git and the person's own commands (`src/core/languages.ts`, `src/core/projectcmds.ts`, migration 16).**
    - **Changed code in other languages rides on the existing snapshots.** A snapshot also records hashes of API-looking files in other languages, so publish, `accept`, the stop hook, `pending`, `check` and the dashboard all handle these files as they handle JavaScript. "API-looking" means route patterns from common frameworks, or API-named folders. Flagging every file would make each Dart or Swift frontend edit look unpublished. Snapshots from before have no hashes, so they compare nothing and raise no false alarm.
    - **Commands live in the database, set only by a person.** Part C runs them without asking. A repository file would let any agent change what bridge runs. Detection only suggests; each command is confirmed with `[y/N]`.
    - **Coverage is by folder.** That is the one rule a person can predict ("no command runs in frontend/"). Anything finer would be a guess.
    - **A run matches a change by tree:** the tree of the stash-style snapshot taken at publish and at verify. That way "passed on this code" means the same bytes.
    - **Output is redacted before it is stored.** Test output can print environment values, and the database never holds secrets.
131. **Phase 6 B: which agents bridge may start, decided by the person on 2026-12-24 after the terms check.**
    - **Claude Code runs only with an API key.** Anthropic's terms allow scripting your own CLI, but bar third-party products from routing work through subscription logins on their users' behalf. A shipped bridge may count as such a product. bridge checks only `authMethod` from `claude auth status --json`. That output also holds the account email, which is never kept or shown.
    - **Cursor is not started.** Its CLI docs now redirect to "Grok Build", and the command name and headless flags could not be confirmed. It will be added once the person can show its `--help`.
    - **Antigravity and Codex are started, marked untested.** Antigravity's terms explicitly allow its headless CLI to be called from another tool. Codex's docs encourage `codex exec` in scripts.
    - **Worktrees go under `~/.bridge/worktrees`, outside the repository.** A worktree inside the repository, even an ignored one, would be found by the person's own test runners in the main checkout.
132. **Phase 6 C: automatic mode (`src/core/auto.ts`, migration 18).**
    - **The rules are words and file names, matched in code.** A model's judgement can be argued with by the change it judges; a regular expression cannot.
      - Text is split into words first (`camelCase`, `snake_case`, paths), so `passwordHash` matches and `authorName` does not.
      - The rules lean towards asking: a false "ask" costs one approval, and a false "approve" can cost data.
    - **The decision is made in the publishing agent's MCP server, right after the change is stored.** The runs go to a detached `bridge auto-run` process, so `publish_change` returns at once. Its output goes to `.bridge/auto-run.log`, and every decision goes to `auto_decisions`.
    - **The tests run after the receiving agent's run, not before approval.** A rename leaves the frontend broken until the other agent has run, so a test before approval would fail on every breaking change. So "verified" means the person's commands pass on the run's branch. When no agent can be started, nothing would be verified, so the change waits.
    - **Ping-pong is stopped three ways:**
      - each agent runs at most once per change;
      - a change published from inside a run always waits for the person;
      - at most 6 automatic runs in any hour.
    - **The first failure switches the whole project to manual,** not just that change. A failing run usually means something the person should look at before more runs start.
    - **`bridge stop` and `bridge mode manual` work from any shell, including an agent's.** Turning things off is always safe. Turning automatic mode on, and `undo`, need the person.
    - **Undo is a rejection with a note,** not a deletion: the log keeps the history. What the approval replaced is restored from the statuses recorded in its `approved` log entry.
133. **Phase 7: the rename to changehop and the one-command install and remove.**
    - **The name:** the person chose changehop on 2026-12-24 from five names that were free on npm, as a GitHub user or organisation, and as .com and .dev domains (via the registries' RDAP; trademarks not checked).
    - **Old data is read where it is, never moved.** Agents' MCP servers keep the SQLite database open, so moving it (and its WAL files) under them can corrupt it. A project bridge set up keeps `.bridge/` for good, and nothing in it is renamed.
    - **Old configs keep working until the next init:**
      - `bin/bridge.js` stays as a two-line shim;
      - `BRIDGE_*` variables fill any `CHANGEHOP_*` that are not set, at the start of every command;
      - every recogniser (MCP entry, hook, markers, rule-file marker) accepts both names, so `changehop init` replaces bridge's entries instead of adding a second copy.
    - **No global `bridge` command.** It would collide with other tools named bridge; the shim exists only for the absolute paths in old configs.
    - **`bridge_route_key` keeps its name,** because migration 9 calls that SQL function.
    - **The package stays `"private": true`** until the person says publish: an `npm publish` by mistake then fails. Publishing means removing that line, then `npm publish`.
    - **Windows is refused, not half-supported.**
      - The hooks run through `sh`, runs are stopped by process group (`kill -pid`), and `ps` checks the process.
      - None of this has a tested Windows equivalent, and there is no Windows machine to check one on.
      - `"os": ["darwin", "linux"]` makes npm say so at install time.
    - **`changehop uninstall` asks once for setup, and separately for each kind of data.** Setup files are changehop's own and come back with one `changehop init`. Data, run branches and approval keys cannot come back.
    - **`prompt.md` is ignored, not committed,** as the person chose.
    - **MIT license,** as the person chose. The copyright line uses the name from the repository's git config.
134. **Phase 8: Grok Build, formerly Cursor, and `changehop doctor`.**
    - **The stored id stays `cursor`.** Approval signatures sign `from_agent`, so a new id would void every signed approval from that agent, and old databases would show two agents.
      - The name people see is "Grok Build".
      - `grok-build` and `grok` are aliases, accepted wherever a person names an agent.
      - Help shows `grok-build`.
    - **One agent, two programs.** The desktop app reads Cursor's files unchanged. The terminal, `grok`, reads `.grok/` and uses Claude-style hooks. So the terminal is a "surface" of the same agent: an MCP server, rules and hooks of its own, with the same id. Updates acknowledged in either program count once.
    - **A hook run by another program does nothing.** `grok` runs a project's `.claude/settings*.json` and `.cursor/hooks.json` hooks as well as its own.
      - Every hook it starts has `GROK_HOOK_EVENT` set. A hook that finds itself in another agent's program records "skipped" and prints nothing.
      - Without this, `grok` would receive Claude Code's updates and acknowledge them as Claude Code.
      - The check is generic (`runningSurface(env)` asks each adapter's surfaces), so the core names no agent.
    - **`changehop run grok-build` uses an xAI API key only, and is untested.**
      - **The terms:** xAI's Acceptable Use Policy (effective 2026-08-14) forbids "unauthorized automated or non-human means". Its docs authorise `XAI_API_KEY` for "CI and headless". So the key is the authorised route, as with Claude Code.
      - **Reading the terms:** the x.ai legal pages refuse automated fetches, so they were read through Internet Archive copies.
      - **The login:** a stored grok login wins over the key. So each run sets `GROK_HOME` to an empty folder of its own, removed afterwards. grok never sees the person's login, and changehop never reads `~/.grok`.
      - **Powers:** no shell (`run_terminal_cmd`) and no web tools. `--max-turns 40` stands in for a spending cap, which grok does not have.
    - **Doctor compares what init would write with the disk** (a dry run of init's own steps), instead of keeping a second list of files that could drift.
      - **Exit codes:** 0 when all is fine, 1 when something is broken, 2 when something has not run yet. A fresh setup is not broken, and scripts can tell the two apart.
      - **Hooks:** a hook's last run is recorded in `hook_runs` by the hook itself. An agent's hook help (`hookHelp`) says what to try when it has never run, for example trusting the folder in `grok`.
    - **Root-proof tests mock `node:fs`** instead of using `chmod`, which root ignores. Folders and links do not work instead (SPEC Phase 8 as built).
    - **The build empties `dist/` first.** A file left there from a renamed source is still loaded.
135. **Phase 9: memory, solo mode and the continue benchmark.**
    - **Facts and notes are kept apart.**
      - Facts come from the hooks and git: each session's start, every turn, how it ended, and the files and commits since the start.
      - Notes are the agent's own, saved with the new `save_progress` tool.
      - Hooks cannot know why something was done, so the reasons, failed approaches and open questions must come from the agent. A session cut off before any note still leaves the facts.
    - **A separate tool, not more fields on `report_work`.** `report_work` is what the person reads at the end of a task, tied to their requests. Progress notes are for the next session, written as the work goes, and many are never finished.
    - **The turn is recorded before anything else in the stop hook,** even when the hook then says nothing, and in a new `checkpoint` event that only records.
      - `checkpoint` is installed on Claude Code's `StopFailure` and `Interrupt`, and grok's `StopFailure` and `StopCancelled`. These run instead of `Stop` exactly when a usage limit or an error ends a turn.
      - Its output is ignored, so it must not use the stop hook's "ask once" record: an ask nobody sees would never be asked again.
    - **A session's starting tree is written when its deliver hook first runs.** The diff from there to the last turn shows what the session did, untracked files included, without storing any code. A session with no recorded start begins at the tree the last session ended on.
    - **The agent's last message is kept only while prompt capture is on,** the same consent as the person's prompts: it is text from the session, not a fact from git.
    - **Solo mode is the approval.** Without it, an agent's brief holds only its own sessions and notes, which is the rule for briefs since Phase 3.
      - **What it does:**
        - it turns capture on, because without it a cut-off session with no notes has no goal;
        - it stops the publish reminder, because no other agent is waiting.
      - **What it does not do:** `publish_change` still waits for approval, as the plan says ("elsewhere the approval rules stay").
    - **The brief is at most 3,000 characters.** At 3 to 4 characters a token, that is under 1,000 tokens, with no tokenizer to depend on. Sections are cut in a fixed order (least important first): the goal and where the work stopped are always kept.
    - **Text search is created in code, not in a migration,** and rebuilt from the table before each search.
      - If a Node's SQLite lacked FTS5, a migration would leave the database unopenable, and triggers on a missing table would break every save. Neither can happen this way.
      - Rebuilding costs milliseconds for the hundreds of notes a project has.
      - Without FTS5, search falls back to the word matching briefs already use.
    - **Only decisions, failed approaches and questions can be outdated.** They describe the code, so a change to a file they name may make them wrong. Goal, done and next describe the work as it was. Hashes are git blob hashes computed in Node, so no git process runs per file.
    - **"continue" is not a goal.** A short list of continuation phrases never replaces the last real request.
    - **The person's memory commands follow the `pending` rule.** From an agent's shell, `changehop memory` shows only a count, because solo-off notes of other agents must not leak through a shell command. Editing, keeping and deleting need a person.
    - **The benchmark uses an API key only,** like `changehop run`. The person runs it, but it is changehop's script, and the terms bar third-party tools from using subscription logins. Two choices keep the arms comparable:
      - `--setting-sources project,local` keeps the person's own settings and hooks out of every arm;
      - the changehop arm's memory is made by replaying the first session through the real hooks and MCP server, not by writing to the database.
    - **Snapshots never hold `.env` or key files** (`isSecretFile` in `src/core/secrets.ts`).
      - **The bug:** `git add` into the temporary index copied an un-ignored `.env` into `.git/objects`, at every request since Phase 2 and at every turn since Phase 9. A failing test came first.
      - **The rule:** these files are left out by name. A tracked one stays as it is in the person's index, so nothing new is written.
      - **The cost:** a change to such a file is not listed among what a session or request changed. Listing it would need a stand-in blob, which is more than this is worth.
      - **What is left:** the snapshot taken at publish is `git stash create`, which holds tracked files only. A `.env` the person committed to git is still in it.
      - **Copies already made** are objects no branch points to. git deletes them by itself, normally after two weeks.
136. **Phase 10: agents working together.**
    - **changehop withholds a change only when it can tell.** The decision is a text search in code, not a model's judgement. A change sent for nothing costs a few lines; one withheld by mistake breaks an agent's code. So every doubt (no lanes, a large file, a short name) means "send".
      - Names are compared without case or punctuation, so `order-items`, `orderItems` and `order_items` are one name.
      - A text search over git's file list is enough. An index would have to be kept up to date, and ten waiting changes in 6,000 files took about 0.5 s.
      - The withheld agent sees one line about it. Otherwise it could never notice a mistake.
    - **A contradiction needs the agent not to have applied the other version.** An acknowledgement before publishing is the only record that an agent knew what it was changing. With it, the change is a follow-up; without it, it is a question.
    - **The check is in `approveWithin`,** the one place every approval goes through. The terminal, the dashboard and automatic mode cannot skip it.
    - **Overrules are recorded against the winning change,** not by editing the losing one. When the winner is undone or rejected, the other version is in force again with nothing to restore.
    - **The guard denies once and is not a lock.**
      - "Ask the person" is not enforced by Grok Build's desktop app and not supported by Codex, so it would have worked in only some agents.
      - A lock would leave files blocked after a crash.
      - It answers "go ahead" on any failure. An agent that cannot edit because changehop broke is worse than a missed warning.
    - **An edit that was stopped leaves no claim.** Otherwise two agents could stop each other over an edit neither made.
    - **Which program runs a hook** is now decided from the environment and the hook's input. Grok Build's desktop app also runs Claude Code's hooks and names itself only in the input (`cursor_version`). Before this, its turns could be recorded as Claude Code's.
    - **The publishing agent hears that it contradicts another change, never which or how.** That change may not be approved yet.
    - **`changehop status` is for the person only,** like `pending`: it names waiting changes.
    - **Tests whose expectations changed on purpose:**
      - two agents publishing the same endpoint now give one update, not two (`test/noise.test.ts`);
      - in the 40-change test, the other publisher's change waits, because approving it is now a choice;
      - the log lists an agent that cannot be started before the runs.
137. **Phase 11: plain-language visibility.**
    - **"Looked" is a button, not a visit.** A tab left open, or a page that checks for news, would otherwise mark things as seen that nobody read. The button sends the time the page was made, so what arrived while you read stays new.
    - **Home replaced the review forms at `/`;** they are at `/waiting`. History and Asked keep their addresses, linked from Timeline and Sessions, so the bar stays at seven links.
    - **Nothing is guessed into a session.**
      - A request goes to its conversation's session, otherwise by time. What fits none stays on Asked.
      - If an agent has two sessions open at once, a report goes to its request's session, or else to the one started last.
      - Without a recorded request, "You did not ask for" says changehop cannot tell. An empty row would read as "nothing".
    - **A session's file list is stored at each turn** (names and line counts, at most 300), because git may delete the trees it comes from. It is worked out after the turn is saved, so a slow or failing git never loses the turn.
    - **A session with no finished turn** is compared with the next session's start in that folder, or with the code as it is now, and then says it can include your own edits.
    - **Sessions that did nothing are left out.** Opening an agent and closing it is not something it did.
    - **Briefs: only the size is stored,** never the text. Tokens are shown as a range because each model counts differently.
    - **No savings claim anywhere.** `eval/continue/results` is empty: the benchmark has not been run with a real agent.
    - **The timeline is built from the existing tables at each load,** with no event log to keep in step. It took about 13 ms on the demo.
    - **No cache for the unpublished-changes check,** which is nearly all of Home's time (1.7 s with 6,000 files). A wrong cache would hide a change nobody published. The old first page ran this check as well, so it is not slower than before. Speed is Phase 12's job.
    - **An empty Waiting page still reloads by itself.** It has nothing to read or type in.
    - **Tests whose expectations changed on purpose:** the review forms are fetched from `/waiting`, and `changehop memory brief` prints tokens after the characters.
138. **Phase 12, product quality (2026-12-24).**
    - **The guide runs only at the first `init`, in a person's terminal.** Scripts, `--agents`, `--yes` and agents' shells get the old behaviour, so nothing that calls `init` starts to wait for an answer.
    - **An answer it does not understand means the default, said out loud.** It never loops, and never reads one as a yes. Solo mode and prompt capture need a clear yes.
    - **Finding agents on the computer** looks only at whether a program or a folder exists (`detect` in the adapter). It is a suggestion, so a wrong guess costs one keystroke.
    - **After a guided init, plain `init` refreshes only the chosen agents.** Otherwise the next `init` would bring back the agents the person left out.
    - **Backend files are parsed only when they can matter,** instead of caching results. A cache that goes stale would hide a change nobody published. A test compares the result with parsing everything.
    - **A hook asks git each question once.** It lives under half a second and changes no files, so the answer cannot go stale. Long-lived programs do not do this.
    - **The database is refused when git tracks it,** in every command, hook and server start. It costs one git call each time (about 10 ms). Checking only in `init` would miss a database that arrives later with `git pull`. A database in a zip file or a copied folder cannot be recognised; SECURITY.md says so.
    - **Files are written to a temporary file and renamed.** A link inside the project is followed first, so `CLAUDE.md` linking to `AGENTS.md` stays a link.
    - **Control codes are removed twice:** from what agents send, and from everything printed. The second covers old databases, file names and code from the repository. Only the colours changehop itself uses get through.
    - **The dashboard's pages moved under `/d/<secret>/`,** with the cookie limited to that path. A different cookie name per port would not help: the browser would still send it to other ports. The pages are written with plain paths and the prefix is added as they are sent, so no page can forget it.
    - **The backup before an upgrade uses `VACUUM INTO`,** which copies a consistent database while others write. Only the newest is kept, because each is a full copy.
    - **Exported memory holds notes and decisions only.** Prompts are private, and an importable approval would be a way around the approval rule. File hashes go along, so a note about a file that differs on the other computer is marked as maybe outdated.
    - **Imported decisions count as the person's own.** They saw them and said yes.
    - **Tests whose expectations changed on purpose:** the dashboard tests add the secret path; three tests of the unguided `init` pass `--yes`; tests that looked for "c1" anywhere now look for it as a word, because a commit hash contained it once.
    - **No version change and no publish.** That is the person's decision.
139. **Work is "not asked for" only when changehop knows what was asked (2026-12-24).** With prompt capture off (the default), an agent has no request id to name, so every item it reported was shown as "Not part of any request", on the Waiting page too. Found with the real Claude Code. Now such an item is flagged only if a request was recorded; with capture off, only one made in the same session counts. The Sessions page already worked this way. The reply to the agent says that the request was not recorded, and no longer says that git could not be checked.
140. **A note that names a change comes with what happened to it since (2026-12-24).** A real Claude Code session told the person that c1 was "still waiting for your approval", 30 minutes after it was approved and applied: its own note said so, and was true when written. The brief and `get_context` (section "memory") now add the change's current state from the database. The notes themselves are not rewritten or closed. Another agent's change is named only once approved.
141. **A route another agent published is not blamed on this one (2026-12-24).** In a shared folder, the git check of c2 warned about a route that belonged to c1. It now stays quiet if another agent published that route and its code is still exactly as in that agent's snapshot. Any later edit is still reported.
142. **An update that needs no edit is acknowledged too (2026-12-24).** An agent left c2 open because its code already matched. Only the text that hands over updates changed, not the installed rules, so nobody has to run `changehop init` again.
143. **`doctor` ignores the order of hooks in a JSON config (2026-12-24).** Turning solo mode or capture on after `init` writes the same hooks in another order, and `doctor` called that a problem. The order depends only on what was turned on first. Other differences, such as a changed command, are still reported. The demo script now runs `init --yes`: its instructions are about several agents, and the questions let one be left out.
144. **Agents are told to look for changehop's tools again (2026-12-24).** Antigravity loads MCP servers in the background. In a project just opened, the person's first message was answered before changehop's tools were there, and the agent finished without reporting or saving notes, saying they were not loaded. Asked to look again in the same conversation, it found them. The brief, the delivered updates and the stop hook now say so. Hooks need no loading, so the handover itself worked. changehop cannot make another program wait for it.
145. **Phase 13a, the Mac app's way into changehop (2026-12-24).**
    - **The Secure Enclave spike passed with an app that has no developer signature.** The key's handle is kept in a file, not in the keychain, so no entitlement is needed.
    - **The interface never asks for less proof than the command line does.** What an agent's shell can do today (counts, Stop, manual, `init`, `verify`) needs no signature; the rest does. So `app serve` opens no new door, whoever starts it.
    - **A challenge is spent by its first try, right or wrong,** and lives only in the memory of the process that made it. Nothing has to be cleaned up, and an old one cannot be replayed.
    - **The hash covers who gets the change and what it contradicts,** not only its text. Both can change while the person reads, and both are part of the decision.
    - **One key per Mac, paired per project.** The copy outside the project means an agent limited to the project cannot swap the key. A new key never replaces an old one without `changehop app unpair` in a terminal.
    - **`app unpair` also cleans the known projects.** Otherwise each would report a mismatch later.
    - **A correction of a change's decision is a new entry.** Editing the original would break a passphrase signature and rewrite what was approved. Deleting the correction does not bring the original back.
    - **Notifications go to the app only while its process runs.** The process id in `app.json` is checked against the running program, because a crash leaves the file behind. If macOS did not show one, the app says so and changehop shows it itself.
    - **Run tests is a process of its own,** in its own group, so Stop answers meanwhile and closing the app stops the commands too.
    - **Removing setup had no safe preview:** the dry run skipped text files but would have deleted JSON configs. Fixed in `src/adapters/remove.ts`, with a test.
    - **Automatic mode's checks and prompt capture's switch moved from the CLI into the core,** so the app and the command line cannot differ.
    - **Astryx, Hairline, Hallmark and Unslop** are for web pages (React, HTML and CSS). The app is SwiftUI with no third-party packages, so none of them is a dependency of it. Hallmark and Unslop can be used to criticise the screens in 13b to 13d.
146. **Phase 13b, the app's first screens (2026-12-24).**
    - **Shapes are compared in the core, not in Swift.** A second parser would sooner or later disagree with `changehop pending`.
    - **"What could break" was silent about code that was already broken.** It compared the check before and after approval, so a line the saved backend had already broken was in both and dropped out. It is now listed when it is about the change's own endpoints. The dashboard had the same fault.
    - **Moving parts run in Core Animation, not `TimelineView`.** The debug app and its core used 0.08 s of CPU in 25 s with Home open and lights moving, and the same when hidden: about 0.3%. What macOS itself spends on drawing the window is not in that number.
    - **The process is read on a thread of its own.** Blocking reads in Swift's shared pool stopped other work, and `FileHandle` waits for a full buffer.
    - **No Approve or Reject buttons yet,** and no greyed-out ones. The change shows the terminal command instead.
    - **A debug build can take a key in memory,** so the screens can be checked without a fingerprint. The release build was searched for that code: it is not there.
    - **The demo has its own keys and settings folders,** so trying the app changes no real project. The Secure Enclave key's handle is still shared, in `~/Library/Application Support/changehop/`: there is one key per Mac.
147. **Phase 13c, approving in the app (2026-12-24).**
    - **The app asks the core twice.** Once for the sentence on the sheet, and again when the person confirms, so reading slowly does not use up the two minutes. If the sentence is different the second time, nothing is signed.
    - **The app takes PATH from the login shell, and nothing else.** Without it, changehop said that `claude` was not installed when the app was opened from Finder. Taking the whole environment would have put API keys into the app.
    - **"Stop all" covers every project,** because the menu bar icon does. It stays limited to automatic runs, like `changehop stop`.
    - **The belt on Mode is a labelled example.** A list of real changes moving by would look like a live log, and it is not one.
    - **The limit rule was reworded** to "there were 6 automatic runs in the past hour": the app and `changehop mode` both print it after "a change waits for you if" or "when".
    - **Debug builds have a folder of their own.** A test build must not replace the app that is open.
    - **The tests approve with a key in memory** and hand the change to an agent through the real MCP server. They start a stand-in for `claude`, never the real one, because that costs money.
148. **Phase 13d, the other screens (2026-12-24).**
    - **The core puts requests together, not the app** (`src/app/asked.ts`). What counts as extra, unexplained or shown by git is a rule, and the app has none of its own.
    - **It never says "done".** changehop sees files, not what a change means, so the tags say what git shows.
    - **A folder that is gone needs the unlock to leave the list, not a signature.** There is no project left to sign for, and nothing is deleted.
    - **"Not picked up" is off by default and works only while the app is open.** changehop has no background program, and an agent that is closed for the evening is normal.
    - **Schema 25** adds the run to a notice, so that a click opens it. What was said about late updates is a setting, so a restart does not repeat it.
    - **macOS is asked about notifications after the first pairing,** when the person knows what the app is for. Until it allows them, and whenever it does not take one, changehop shows them as before.
    - **Setup asks `changehop doctor` only when the person looks.** It starts the agents' programs, so it does not run on every change.
    - **A reload that is asked for while another runs is waited for.** Before, the caller could go on with old data.
149. **Phase 13e, packaging and the first run (2026-12-24).**
    - **The app and the npm package have one version,** taken from `package.json` when the app is built. The app installs exactly that one, so what was tested together is used together.
    - **A disk image, not a zip:** dragging the app to Applications also stops macOS from running it from a random read-only place, which would break "Open at login".
    - **npm downloads into a folder beside the old copy.** The copy has to start and say its version before it takes the old one's place.
    - **No install scripts.** None of changehop's dependencies needs one, and this keeps a bad package from running code while it is installed. It would still run when changehop starts.
    - **Looking again every four seconds,** and only while the window is visible and something is missing. Apple's and Node's installers do not tell other apps when they are done.
    - **The app never starts `/usr/bin/git` before it knows that Apple's tools are there,** because that opens their installer.
    - **0.3.0, not 0.2.4:** a new command (`changehop app`) and a database that older versions cannot open.
