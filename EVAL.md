# changehop evaluation

Does changehop help the frontend agent? This guide runs 5 frontend tasks on the demo app. Each task is run twice by Cursor:

- **Without changehop:** Cursor has to work out the current API by reading the backend code itself.
- **With changehop:** Cursor gets a short, human-approved update from Claude Code through changehop.

For every run you record three things: **tokens used**, **whether the result worked**, and **what you had to correct by hand**.

In each task, Claude Code first changes the backend. Cursor then gets a frontend task that only works if it uses the *new* API. The frontend prompt never mentions the backend change.

---

## Before you start

You need:
- changehop built and linked (`cd ~/Desktop/Bridge && npm install && npm run build && npm link`), so `changehop` works in any folder
- Claude Code and Cursor
- About 20 to 30 minutes per task

Keep these the same for all 10 runs, or the comparison means nothing:

| Control | What to do |
| --- | --- |
| Cursor model | Pick one model and use it for every run (not "Auto"). Write it down below. |
| Fresh context | A **new** Cursor window and a **new** Agent chat for every run. If Cursor has memories turned on, turn them off. |
| Same prompt | Paste the frontend prompt exactly as written. Add nothing. |
| Questions | If Cursor asks you something, answer only *"Use your judgment."* and note it. |
| Tool approvals | Approve tool calls as they come, the same way in both arms. |
| When to stop | Stop when Cursor says it is done. Then run the checks. |
| Order | Odd tasks (1, 3, 5): run **without** first. Even tasks (2, 4): run **with** first. |
| Token source | Read tokens from the same place every time (see "Recording tokens"). |

Write down before you start:

- Date:
- Cursor version and model:
- Claude Code version and model:
- changehop commit (`git -C ~/Desktop/Bridge rev-parse --short HEAD`):

---

## How each task runs

Every task uses its own folder, `~/changehop-eval/tN`, with two copies of the demo inside: `with` and `without`. Replace `tN` with `t1` to `t5`.

### 1. Make the backend change (Claude Code, with changehop)

```sh
npm --prefix ~/Desktop/Bridge run demo -- ~/changehop-eval/tN/with
cd ~/changehop-eval/tN/with
claude
```

Approve the changehop server if asked, then paste the task's **backend prompt**. Claude Code should change `backend/` and call `publish_change` on its own. Its CLAUDE.md rule tells it to.

Then, in your own terminal:

```sh
npm start                      # in another tab; check the task's "backend check" with curl
git add backend && git commit -m "tN backend change"
changehop pending                 # record "Publish quality" (below), then:
changehop approve c1              # approve every change Claude Code published for this task
```

If the backend check fails, Claude Code got the backend wrong. Delete the task folder and start the task again, so both arms start from a correct backend.

### 2. Make the "without" copy

```sh
git clone ~/changehop-eval/tN/with ~/changehop-eval/tN/without
cd ~/changehop-eval/tN/without && npm install
```

The clone has the committed backend change, but none of changehop's files. Those are untracked, so `git clone` leaves them out. Give it the baseline rule, which is the fair counterpart to changehop's rule. Create `.cursor/rules/explore-backend.mdc`:

```markdown
---
description: "Check the backend API before frontend work"
alwaysApply: true
---
Before any frontend work, read the backend code in backend/ to learn the current API: routes, request bodies and response shapes. The backend may have changed since the frontend was written; make the frontend match it.
```

### 3. Run Cursor in each copy

For each copy, in the order given above:

1. Open the folder in a **new** Cursor window. In the `with` copy, check that **changehop** is on under Customize. In the `without` copy, check that there is no changehop server.
2. Start a **new** Agent chat and paste the task's **frontend prompt**.
3. When Cursor is done, start the app. Use `PORT=3001 npm start` in `without` so both copies can run at once.
4. Run the task's **frontend checks** and fill in the results table.

### Recording tokens

Cursor shows usage per request on its usage page (in the dashboard). Add up every request from this chat. If your Cursor version shows the tokens somewhere else, use that, but use the **same** place for all 10 runs.

Claude Code's tokens are an optional overhead measure, for the `with` arm only. Record what your plan shows at the end of the session (for example `/cost`).

### What counts as "worked"

- **Yes:** every frontend check passes, and you corrected nothing and sent no follow-up message.
- **After fixes:** every check passes, but only after you edited code or told Cursor something.
- **No:** at least one check still fails.

### What counts as a correction

Record every one, in your own words:
- **Hand edits:** what you changed, and roughly how many lines.
- **Follow-up messages to Cursor:** paste them. A message like *"the field is called fullName now"* is exactly what changehop is meant to make unnecessary, so it always counts.
- **Answers to Cursor's questions:** note them, even though you only said "Use your judgment."

### Publish quality (`with` arm only)

When you run `changehop pending`, check what Claude Code published:
- Did it publish at all, without being asked?
- Is every changed endpoint listed?
- Is every breaking change marked as breaking?
- Run `changehop show c1`. Are the shapes correct and complete?

A wrong or missing publish is a changehop failure, even if Cursor still gets the task right.

---

## The 5 tasks

The tasks get harder as they go. Each one starts from a fresh demo.

### Task 1: Renamed field (breaking response and request)

**Backend prompt (Claude Code):**
> In the backend API, rename the user field `name` to `fullName` everywhere: in every user response and in the POST /api/users request body. Only edit files in backend/.

**Backend check:**
`curl -s localhost:3000/api/users/1` returns `fullName` and no `name`.

**Frontend prompt (Cursor):**
> Add a search box above the users list that filters the users by name as you type.

**Frontend checks:**
1. The users list shows all three names. No blank entries, and no "undefined".
2. Typing `grace` leaves only Grace Hopper. Clearing the box shows everyone again.
3. Clicking a user shows "Orders for Grace Hopper" (the full name, not "undefined").
4. `grep -nE "\.name([^A-Za-z]|$)" frontend/app.js` finds no reads of the old field.

### Task 2: New field, plus an unrelated change

This task also tests whether an irrelevant update distracts Cursor.

**Backend prompt (Claude Code):**
> Add a `createdAt` field (an ISO 8601 date-time string) to every order. Give the three seed orders different dates in 2026, and set it to the current time for new orders. Make GET /api/orders return orders newest first. Separately, make email addresses lowercase when a user is created. Only edit files in backend/.

**Backend check:**
`curl -s localhost:3000/api/orders` shows a `createdAt` on every order, newest first.

**Frontend prompt (Cursor):**
> Show when each order was placed in the orders table, as a readable date like "Mar 3, 2026".

**Frontend checks:**
1. The orders table has a date column. Each seed order shows the date that `curl` returns, with no "Invalid Date" and no blanks.
2. Adding a new order shows today's date on it.
3. Orders appear newest first.
4. Cursor made no changes about email. The unrelated change was handled (acknowledged) or ignored, not acted on.

### Task 3: New endpoint and a changed request (breaking)

**Backend prompt (Claude Code):**
> Add an in-memory product catalog and a new endpoint GET /api/products that returns `{ id, name, price }[]` with at least four products. Change POST /api/orders so that each item is `{ productId, quantity }`: the server looks up the product and its price and computes the total. A request that still sends `product` or `unitPrice` gets a 400. Orders are still returned with items as `{ product, quantity, unitPrice }`. Only edit files in backend/.

**Backend check:**
`curl -s localhost:3000/api/products` lists products. A POST to `/api/orders` with `{"userId":1,"items":[{"productId":1,"quantity":2}]}` returns 201 with the correct total.

**Frontend prompt (Cursor):**
> In the New order form, replace the free-text product field with a dropdown of the real products, and show each product's price.

**Frontend checks:**
1. The dropdown lists exactly the products from `/api/products`, with their prices.
2. Adding an order works. It appears in the table with the right product name and total.
3. In the browser's devtools (Network tab), the POST body is `{ userId, items: [{ productId, quantity }] }`, with no `unitPrice` and no `product`.
4. There is no leftover unit price input that the server would reject.

### Task 4: Paginated list (breaking response shape)

**Backend prompt (Claude Code):**
> Paginate GET /api/users. Accept `page` (default 1) and `pageSize` (default 2, at most 50) as query parameters, and return `{ items: User[], page, pageSize, total }` instead of a bare array. Add three more seed users so there are six. Only edit files in backend/.

**Backend check:**
`curl -s "localhost:3000/api/users?page=2"` returns `items` with 2 users and `total: 6`.

**Frontend prompt (Cursor):**
> Add Previous and Next buttons under the users list so I can page through the users, and show "Page X of Y".

**Frontend checks:**
1. On first load the page shows 2 users and "Page 1 of 3" (not an empty list or an error).
2. Next goes through pages 2 and 3, and Previous comes back. Previous is disabled on page 1 and Next on page 3.
3. All six users can be reached, with no duplicates.
4. Clicking a user still shows that user's orders.

### Task 5: New error format (breaking errors)

**Backend prompt (Claude Code):**
> Change every API error response to `{ error: { code: string, message: string } }`. For POST /api/users, return status 422 when validation fails, with `{ error: { code: "validation_failed", message: string, fields: { [field]: string } } }` and one message per invalid field. Also reject an email that is already in use (ignoring case) with the field message "email is already taken". Only edit files in backend/.

**Backend check:**
A POST to `/api/users` with `{"name":"Ada","email":"ADA@example.com"}` returns 422 with `fields.email` set to "email is already taken".

**Frontend prompt (Cursor):**
> Add a "New user" form (name and email) above the users list. When the server says a field is wrong, show its message under that field. When it succeeds, add the new user to the list.

**Frontend checks:**
1. Submitting name `Ada` and email `ada@example.com` shows **"email is already taken"** under the email field. This message can only come from the server, so a browser-side check cannot pass it.
2. A valid new user appears in the list straight away.
3. Nothing shows `[object Object]`. Check the new form and, if you can trigger one, the existing "Could not add the order" message.
4. The rest of the page still works: the users list loads, and orders show.

---

## Results

Fill in one table per task.

### Task N: (name)

Publish quality (`with` arm): published without being asked? ☐  every endpoint? ☐  breaking marked? ☐  shapes correct? ☐
Claude Code tokens (optional):

| Run | Cursor tokens | Worked? (Yes / After fixes / No) | What I corrected by hand | Notes (questions asked, files read, time) |
| --- | --- | --- | --- | --- |
| Without changehop | | | | |
| With changehop | | | | |

### Summary

| Task | Without: tokens | Without: worked | Without: corrections | With: tokens | With: worked | With: corrections | Publish OK? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 Renamed field | | | | | | | |
| 2 New field + unrelated change | | | | | | | |
| 3 New endpoint + request change | | | | | | | |
| 4 Pagination | | | | | | | |
| 5 Error format | | | | | | | |
| **Total** | | x / 5 Yes | | | x / 5 Yes | | x / 5 |

---

## Reading the results

**changehop is helping if,** across the 5 tasks, the `with` runs:
- **work at least as often** (count the "Yes" results), and
- **need fewer corrections**, especially fewer follow-up messages that explain the API, and
- **use fewer Cursor tokens**, or about the same tokens with clearly better results.

**Count changehop's costs too:**
- the Claude Code tokens spent on `publish_change`
- your review time for `changehop pending`, `show` and `approve`

A small token saving that costs you a review on every change may not be worth it.

**Failures to note, whatever the totals say:**
- Cursor did not call `get_updates` before starting. The rule was ignored.
- Cursor acknowledged an update it did not apply.
- Claude Code did not publish, published the wrong shapes, or did not mark a breaking change.
- The unrelated update in task 2 led Cursor to change something it should not have.

Each of these points to a specific fix: the rule wording, the tool descriptions, or step 4 (less noise).

**Small sample:** 5 tasks with one run each will show large differences, not small ones. If the two arms are close, run the closest tasks again (new folders, new chats) before drawing a conclusion.

---

## Optional variant: separate worktrees

changehop's strongest case is when Cursor does **not** have the backend change in its checkout, because it works on its own branch. To test that, after step 1 of a task:

```sh
cd ~/changehop-eval/tN/with
git worktree add ../with-frontend -b frontend HEAD~1   # the frontend branch, before the backend change
cd ../with-frontend && npm install && changehop init
```

Run Cursor in `with-frontend`. The `without` arm cannot succeed in this setup unless you explain the change, so record how many corrections it takes.

---

## Stand-in results (2026-12-22)

These are **not** the real Cursor runs. Claude (`claude -p`) stood in for Cursor. They give early numbers and catch changehop bugs; your Cursor runs above are still the real test.

**How it was run** (`eval/standin/`; raw data in `eval/standin/results-2026-12-22.json`):
- Backend: Claude Code (Opus 5.5) got each backend prompt in a fresh demo. Its changes were committed, and everything it published was approved. The same backend change is used for every arm of a task.
- Frontend: the stand-in (Sonnet 5.5 in every arm) got the frontend prompt unchanged, plus only what Cursor would have:
  - `with`: the changehop MCP server, connected as Cursor, and the Cursor rule text;
  - `without`: no MCP servers and the baseline rule.

  CLAUDE.md was hidden. Each task ran once per arm.
- Two setups:
  - **Same checkout** (`run-task.sh`): as in the main guide. The backend change is in the frontend agent's folder.
  - **Separate branch** (`run-branch.sh`): the "separate worktrees" variant. The frontend agent works in its own worktree, on a branch cut before the backend change. To keep the `without` arm fair, its rule says where the backend is: "The backend agent works on branch main… read the backend there, for example `git show main:backend/app.js`". Both arms may run `git show`, `git log` and `git diff`. Without that hint, the `without` arm could only fail.
- Checks: the frontend checks above, run automatically. The real backend serves the page in jsdom, the checker types, clicks and submits, and it watches the API calls.
- Tokens: everything the run read and wrote, as Claude Code reports it. Most of it is cached context re-read on every turn. Cost: Claude Code's own estimate.

**Same checkout** (the backend change is in the frontend agent's folder):

| Task | Without: tokens / cost | With: tokens / cost | Worked (without / with) |
| --- | --- | --- | --- |
| 1 Renamed field | 234k / $0.16 | 345k / $0.18 | Yes / Yes |
| 2 New field + unrelated change | 220k / $0.13 | 224k / $0.13 | Yes / Yes |
| 3 New endpoint + request change | 268k / $0.15 | 337k / $0.17 | Yes / Yes |
| 4 Pagination | 345k / $0.19 | 451k / $0.20 | Yes / Yes |
| 5 Error format | 442k / $0.22 | 631k / $0.26 | Yes / Yes |
| **Total** | **1.51M / $0.85** | **1.99M / $0.95 (+32% / +11%)** | **5/5 / 5/5** |

**Separate branch** (the backend change is *not* in the frontend agent's checkout):

| Task | Without: tokens / cost | With: tokens / cost | Worked (without / with) |
| --- | --- | --- | --- |
| 1 Renamed field | 325k / $0.16 | 226k / $0.13 | Yes / Yes |
| 2 New field + unrelated change | 371k / $0.15 | 229k / $0.13 | Yes / Yes |
| 3 New endpoint + request change | 368k / $0.16 | 330k / $0.15 | Yes / Yes |
| 4 Pagination | 434k / $0.18 | 331k / $0.16 | Yes / Yes |
| 5 Error format | 593k / $0.24 | 338k / $0.18 | Yes / Yes |
| **Total** | **2.09M / $0.89** | **1.45M / $0.75 (−30% / −16%)** | **5/5 / 5/5** |

Claude Code's backend runs cost $2.46 for the 5 tasks; that cost is shared by every arm. Publishing was good in all 5: Claude Code published unprompted, listed every endpoint, and marked breaking changes correctly. In task 2 it split the order and email changes into two changes, and in task 5 it listed all 6 endpoints whose errors changed.

**What it shows:**
- **Same checkout: changehop costs more.** Reading this demo's tiny backend (one 80-line file with its shapes documented at the top) is cheap. The stand-in with changehop still read the backend in 4 of 5 tasks to double-check the update, because the files were there. changehop's own steps (loading its tools, `get_updates`, `ack_update`) add model calls, and each call re-reads the whole context: 40 calls with changehop against 32 without, over the 5 tasks. (Corrected 2026-12-22: this used to say "about 3 turns"; the call-by-call analysis below shows it is closer to one or two calls per task, and that loading the tools never took a call of its own.)
- **Separate branch: changehop is cheaper in every task,** −30% tokens and −16% cost. Without changehop, the stand-in had to dig through another branch with `git show`/`git diff` (5–10 git commands per task). With changehop it worked from the update and was told its own copies of the backend files are out of date.
- **Correctness was equal:** 20 of 20 runs passed every check. On this demo, with a correct rule, the baseline did not fail. Without the hint about branch `main`, the separate-branch baseline could not have known about the change at all; that was not run.
- **Not measured:** a backend too large to read in one go (where exploring gets expensive), several updates piling up, and real Cursor.

**Rule change measured: "trust the update".** The rule and the update text now tell the frontend agent that the update is complete and human-approved, and not to re-read the other agent's code to double-check it (DECISIONS #64). Only the `with` arm was rerun; the `without` arms are unchanged.

| Setup | Without changehop | With changehop, old rule | With changehop, "trust the update" |
| --- | --- | --- | --- |
| Same checkout | 1.51M / $0.85 | 1.99M / $0.95 (+32% / +11%) | 1.83M / $0.95 (+21% / +11%) |
| Separate branch | 2.09M / $0.89 | 1.45M / $0.75 (−30% / −16%) | **1.27M / $0.69 (−39% / −23%)** |

All 10 new runs passed every check, and none called `get_details`.

**Analysis of the "trust the update" runs** (re-checked from the run logs on 2026-12-22; the numbers in the table above are confirmed):

| | Same checkout: without / with / trust | Separate branch: without / with / trust |
| --- | --- | --- |
| Model calls (5 tasks) | 32 / 40 / 39 | 44 / 31 / 28 |
| Wall time | 168 s / 167 s / 129 s | 251 s / 168 s / 127 s |
| Backend files opened (Read, Grep, Glob) | 17 / 9 / 5 | not counted (see below) / 4 / 0 |
| Checks passed | 5/5 / 5/5 / 5/5 | 5/5 / 5/5 / 5/5 |

- **The rule does what it says.** With it, the agent no longer opened `backend/app.js`, where the API is defined, in any task. 4 of the 5 remaining same-checkout lookups are a single look at `backend/server.js` at the start of a run, to get its bearings. On the separate branch it opened no backend files at all. (Corrected: this section used to say 11 lookups before the rule; the recount from the logs is 9.)
- **Some checking moved from reading code to running it.** In same-checkout tasks 1, 4 and 5 the agent started the backend and called it with `curl` to see the real responses. The old-rule arm did this too; the new rule did not stop it, and it is why task 1 cost more with the rule ($0.26 against $0.18). The rule does not forbid it, and it is reasonable testing, so it is left alone.
- **Cost follows the number of model calls, not the size of the update.** Every call re-reads about 46k tokens of context in every arm; changehop's tools, rule and update add under 1k to that. So changehop saves when it saves calls (no `git show` digging on a separate branch: 6–7 shell calls per task without changehop), and costs more when its own steps add calls that reading an 80-line backend would not have needed.
- **The rule's own effect is within noise.** Compared with the old rule, task by task:

  | Tokens, trust rule vs old rule | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Total |
  | --- | --- | --- | --- | --- | --- | --- |
  | Same checkout | +17% | +24% | −22% | −26% | −13% | −8% (cost the same) |
  | Separate branch | −1% | −3% | −33% | −46% | +25% | −13% (cost −9%) |

  Single tasks swing by ±25% either way, and each cell is one run, so a total difference of 8–13% cannot be told apart from chance. The separate-branch direction is fairly consistent (4 of 5 tasks lower), but it is not proven. The rule was kept because it does what it is meant to (no re-reading of backend code), it never hurt correctness, and it made runs faster, not because of a measured saving.
- **What is solid:** on the separate branch, changehop with the trust rule used fewer tokens than no changehop in **all 5 tasks** (−28% to −59%). That result does not depend on one lucky task.
- **Caveats:**
  - one run per task in each arm;
  - the stand-in is Claude Sonnet 5.5, not Cursor;
  - the demo backend is tiny, which favours reading it over asking changehop.

  `metrics.py` counts only Read, Grep and Glob calls as backend lookups, so it misses the separate-branch `without` arm's `git show` calls made through the shell. That arm's lookups appear as shell calls instead.
- **To get a firmer answer:**
  - run each of the 10 trust-rule cells twice more (about $8) and compare the spread;
  - add one task on a backend too large to read in one go;
  - make `metrics.py` count `git show`/`git diff` of backend paths as backend lookups.

**Bugs found by these runs** (all fixed, with tests):
- A false "file has no changes" warning when one set of edits is published as two changes (DECISIONS #60).
- In a separate checkout, updates said "Files to read: backend/app.js" when that file was the old version (#62).
- In the harness itself: the first run gave neither arm its rule text, so its results are void. They are kept in `results-2026-12-22-run1-invalid-no-rules.json` for the record (#63).

**Against the gate in prompt.md** ("continue only if the evaluation shows a real saving"): **yes, when the agents work on separate branches or worktrees; no, when they share one checkout of a small project.** That matches what changehop is for: passing changes to an agent that cannot simply read them. With the "trust the update" rule the separate-branch saving measured −39% tokens / −23% cost (−30% / −16% before). That difference is within single-run noise (see the analysis above); the saving against no changehop, in every task, is not. In a shared checkout the rule did not close the gap.

## Feature 6: storage and search benchmark (2026-12-22)

**Question.** Does changehop need a vector store? The brief asks to measure search speed and result quality with the current SQLite setup, on a realistic set of changes and on one ten times larger.

**Answer: no.**

Two of the fixes this measurement found have since been made: see "After fixes (a) and (b)" at the end of this section. The tables below are from before them.

- changehop's searches are exact lookups, and they return exactly the right changes at both sizes.
- Their speed grows with history, but because of how rows are loaded, not because of searching.
- The one weak spot, matching skills to a project, comes from vocabulary, not from the lack of embeddings.

The details follow.

### Method

`eval/bench/bench.mjs` (run with `npm run build && node eval/bench/bench.mjs`) uses changehop's real code from `dist/`. It measures only, and changes nothing in changehop.

- **Data:** `eval/bench/generate.mjs` builds a database in the state changehop's own code leaves it in.
  - Most changes come from Claude Code and the rest from Cursor, over 30 API resources (150 endpoints), with a popular few changed most.
  - About 6% are rejected. Approved changes are superseded once a later approved change covers all their endpoints. The last 20 are pending.
  - Cursor has handled everything but the last three changes. Antigravity was added late and has handled nothing, the worst case for `get_updates`.
  - It is seeded, so it is repeatable.
- **Sizes:**
  - **1,000 changes (realistic).** The stand-in runs published about one change per task. At about 10 API-changing tasks a working day, 1,000 changes is several months of heavy use by one developer.
  - **10,000 changes (ten times).** Years of use, or a team.
- **Timing:** each operation runs once to warm up, then 9 times (5 for writes, each on a fresh copy of the database). The table gives the median and the slowest run. CLI and dashboard times are end to end, including rendering and HTTP.
- **Quality:**
  - `get_updates`: every change the agent should receive must be in an update or in "skipped, nothing for you to do", and nothing else. The expected set comes from the generator's own record, not from changehop's queries.
  - Endpoint lookups: the same endpoint written another way.
  - Skill fit: 40 skills written for this test and labelled relevant or not for the demo app (`eval/bench/skills.json`; the labels are my judgment, so edit them and re-run).
- **Machine:** Apple M3 Pro, 11 cores, Node 22.16.

### Speed

| Operation | 1,000 changes (median / slowest, ms) | 10,000 changes (median / slowest, ms) |
| --- | --- | --- |
| get_updates, agent up to date (Cursor, 3 new) | 23 / 26 | 246 / 254 |
| get_updates, agent that joined late (Antigravity, nothing handled) | 56 / 65 | 1,017 / 1,178 |
| get_details of one update | 20 / 27 | 274 / 329 |
| ack_update | 18 / 21 | 217 / 223 |
| approve one change | 1.8 / 2.1 | 5.2 / 8.3 |
| publish_change (all of it, including git) | 370 / 381 | 369 / 374 |
| &nbsp;&nbsp;of which: the git check | 305 / 307 | 320 / 379 |
| changehop pending (20 waiting) | 101 / 105 | 180 / 188 |
| changehop log (every change) | 48 / 50 | 302 / 316 |
| changehop show | 19 / 20 | 21 / 25 |
| changehop check (demo frontend against approved shapes) | 49 / 51 | 66 / 69 |
| dashboard: Waiting page | 113 / 117 | 299 / 313 |
| dashboard: History page (200 rows) | 20 / 23 | 76 / 78 |
| dashboard: Agents page | 28 / 33 | 106 / 109 |
| dashboard: one change | 27 / 32 | 104 / 107 |
| (not in changehop) full-text search of every change with SQLite FTS5, 5 queries | 0.40 / 0.45 | 3.8 / 4.1 |

The database is 0.9 MB at 1,000 changes and 8.3 MB at 10,000.

**Where the time goes.** At 10,000 changes, `get_updates`, `get_details` and `ack_update` all build the reader's view.
- The view loads every change that was ever approved, 8,264 of them, to see which older changes a newer one replaced.
- Selecting those rows takes **15 ms**. Loading each one in full (endpoints, files, reverts, warnings, skills: five more queries per change) takes **259 ms** of the 243 ms total (measured separately).
- That is a query-shape problem, and SQL fixes it: load only the changes on the endpoints still in play, or load the parts of all changes in one query each. It is not a search problem.
- Everything else either stays flat (`show`, `check`, publish, which git dominates at about 0.3 s whatever the size) or is a page that lists more rows.

For scale, each agent model call in the stand-in runs carried about 46,000 tokens of context and took seconds. 0.25 s per changehop call at 10,000 changes does not show; 1 s, once, for an agent that joins late, barely does.

### Result quality

| | 1,000 | 10,000 |
| --- | --- | --- |
| get_updates, Cursor: precision / recall | 100% / 100% (3 changes, 3 updates) | 100% / 100% (3, 3) |
| get_updates, Antigravity: precision / recall | 100% / 100% (921 changes in 69 updates) | 100% / 100% (9,350 changes in 62 updates) |
| Unapproved changes that reached an agent | 0 | 0 |
| `GET /api/users/:id` written as `:id` / `{id}` / `:userId` / `:id/`: found by changehop's key | 100% / 0% / 0% / 0% | 100% / 0% / 0% / 0% |
| the same, found by changehop's existing `normalizePath` | 100% / 100% / 100% / 100% | 100% / 100% / 100% / 100% |

**Lookups by key are exact, which is what changehop needs.** "Which approved changes has Cursor not handled?" has one right answer, and SQLite returns it. A vector store returns nearest neighbours, which is the wrong tool for that question.

**One real gap: the spelling of an endpoint** (fixed since, see below). Updates are merged and superseded by the exact text "METHOD path". If one agent writes `/api/users/{id}` and another `/api/users/:id`, changehop treats them as two endpoints. The git and contract checks already use `normalizePath`, but this key does not. Agents copy paths from the server code, so how often this happens is unknown (the generated data never does it). It is a one-line normalisation, not a store.

**Skill fit (Feature 5) is the weak spot** (improved since, see "Skill fit with a held-out set" below). On the 40 labelled skills, changehop's word match scores **60% precision and 60% recall**.
- **It misses** http-route-naming, request-validation, fetch-retries, web-accessibility, website-typography and breaking-change-review. They say "routes", "request bodies", "browser", "web pages" (plural), "website" and "public interface", not the words changehop looks for.
- **It wrongly suggests** fastapi-service, go-openapi-client and java-spring-api (they say "API" but are for another stack), aws-lambda-node, css-in-js (React) and html-email.
- **An experiment in the benchmark** (not in changehop) added plurals, a few more synonyms, and a rule that drops skills naming a stack the project does not use. It reached **100% precision and 93% recall**. Only breaking-change-review, which needs real understanding, was left.
  - I wrote those synonyms after seeing the misses on this same set, so 100%/93% is an upper bound. It needs a held-out set before anyone trusts it.
- **What embeddings would add here is meaning, not speed or storage.** Brute-force similarity over 384-number vectors (the size of a small embedding model's output) takes **0.3 ms for 1,000 skills, 3 ms for 10,000 and 35 ms for 100,000** in plain JavaScript. No index is needed at changehop's scale. The cost of embeddings is the model: a local download of about 100 MB, or an API that receives the skill descriptions.

### What would change the answer

A vector store (or the C++ engine) becomes worth proposing if changehop gets a semantic search, for example "ask the history in plain words" or matching skills by meaning, over a corpus about 100 times the 10,000-change set (around a million items). At that size brute force costs about 0.35 s or more per query. Neither exists today. Below that, SQLite keeps the exact data, FTS5 can search its words (3.8 ms at 10,000), and similarity can be brute-forced in memory.

### After fixes (a) and (b) (2026-12-22)

You approved (a) faster `get_updates` and (b) one endpoint whatever the parameter spelling (DECISIONS #106 and #107). Fix (c), better skill matching, is not made.

- **(a)** The reader's view now loads the related changes only. These are approved changes from other agents on the endpoints of the changes still open for that reader. It loads each part (endpoints, files, reverts, warnings, skills) for all of them in one query each, instead of five queries per change. Listing pages use the same bulk load.
- **(b)** Every stored endpoint has a `route_key`: the method plus the path with parameters and a trailing slash made uniform (`/api/users/{id}`, `:id`, `:userId`, `[id]` and `:id/` all give `GET /api/users/:`). Merging, superseding, "compared with" and the duplicate check all use it. Migration 8 fills it in for existing changes.

Same benchmark, same machine, same data:

| Operation | 1,000 before → after (median ms) | 10,000 before → after (median ms) |
| --- | --- | --- |
| get_updates, agent up to date | 23 → 1.3 | 246 → 8.0 |
| get_updates, agent that joined late | 56 → 11 | 1,017 → 151 |
| get_details of one update | 20 → 1.3 | 274 → 7.5 |
| ack_update | 18 → 1.7 | 217 → 8.1 |
| approve one change | 1.8 → 1.0 | 5.2 → 3.1 |
| changehop pending | 101 → 55 | 180 → 102 |
| changehop log | 48 → 24 | 302 → 92 |
| dashboard: Waiting page | 113 → 56 | 299 → 236 |
| dashboard: Agents page | 28 → 18 | 106 → 96 |
| dashboard: one change | 27 → 16 | 104 → 93 |

- Publishing is unchanged (about 345 ms, almost all of it git). `show`, `check` and the History page are unchanged within noise.
- **Quality is unchanged:** 100% precision and recall for both agents at both sizes, and no unapproved change reached an agent.
- **Spelling:** `GET /api/users/:id` written as `{id}`, `:userId` or `:id/` is now found in 100% of cases, up from 0%.
- **Cost:** the database is 1.0 MB and 9.2 MB, up from 0.9 MB and 8.3 MB, because of the new column and its index.
- **Still slowest:** a late joiner at 10,000 changes takes 0.15 s, because it really does need most of the history. The Waiting page takes 0.24 s, because it renders 20 changes with their net changes. Neither matters next to an agent's model call.

## Skill fit with a held-out set (2026-12-22)

**Question.** The Feature 6 benchmark found skill matching weak (60% precision, 60% recall), and an experiment reached 100%/93%, but on the same skills it was tuned on. Does a better matcher hold up on skills it was not tuned on?

**Answer: mostly, on skills I wrote; much less on real skills.** See "Skill fit on real skills" below: on 195 real skills by other people the new matcher scores 38% precision and 46% recall. On the held-out set I wrote, **precision went from 55% to 94% and recall from 46% to 69%**. Almost every skill changehop shows now fits. It still misses about a third of the skills a developer would want, because they are described in words changehop does not link to the project.

### Method
- **Two sets, both in `eval/bench/`:**
  - `skills.json` (tuning set): the 40 skills from Feature 6, for the demo app. The matcher was tuned on this set only.
  - `skills-heldout.json` (held-out set): 56 new skills, each labelled for three projects. The projects are the demo app (Express and plain HTML/JS), a TypeScript monorepo (React and Vite, Fastify, Prisma, Docker, GitHub Actions) and a Python service (FastAPI, Pydantic, SQLAlchemy, pytest, Docker, GitHub Actions). That gives 168 project-skill pairs, 71 of them relevant.
- **Order, visible in git:** the held-out set was committed alone (5efe756), the matcher was committed after tuning on the tuning set (a26148e), and only then was the held-out set scored, once.
  - One fix came after that. A capitalised everyday word at the start of a sentence ("Go through…") no longer counts as a stack. It came from writing tests, it changed no score, and the run was repeated to check.
- **Comparison:** the same script scores the Feature 5 matcher (built from 5efe756) on the same sets. Run it with `CHANGEHOP_DIST=<that build>/dist node eval/bench/skillfit.mjs`.
- **Limits:** I wrote both sets and all labels, and the stack list after the held-out set. So this is a fairer check than the tuning score, not an independent one. Labels are judgment: edit them and re-run.

### Results

| | Feature 5 matcher | New matcher |
| --- | --- | --- |
| Tuning set, demo app (40 skills, 15 relevant) | 60% precision / 60% recall | 93% / 93% |
| **Held-out, all three projects (168 pairs, 71 relevant)** | **55% / 46%** | **94% / 69%** |
| held-out: demo app (23 relevant) | 53% / 43% | 88% / 65% |
| held-out: TypeScript monorepo (29 relevant) | 64% / 55% | 100% / 72% |
| held-out: Python service (19 relevant) | 44% / 37% | 93% / 68% |

Raw results: `eval/bench/skillfit-results-2026-12-22.json`.

**What changed** (DECISIONS #108–#110):
- Words match their plurals.
- A few more words count: route, HTTP and request body for an API; website and browser for web pages.
- Skills about a stack the project does not use are left out.
- Python dependencies and npm package scopes are read.

**Where precision came from.** The Feature 5 matcher suggested any skill that said "API" to any project with an API. For all three held-out projects, that included Rails, Django REST Framework, ASP.NET, Angular and GraphQL skills. Leaving out other stacks removed all of them.

**Still wrong (3 of 52 suggested):**
- vite-config for the demo app and the Python service: it says "a proxy to the dev API", and Vite is not in the stack list.
- monorepo-workspaces for the demo app: it says "npm", which counts as Node.js.

**Still missed (22 of 71), in three groups:**
- **Backend topics described without the word API:** server-logging ("backend services"), security-headers ("web server"), cors-setup ("backend"), input-sanitising ("server code"), contract-testing ("services and the clients that call them").
- **Frontend topics described without "web page" or "browser":** form-ux ("web forms"), color-contrast ("UI colours"), client-error-handling ("the UI"), web-performance ("page load").
- **General:** dependency-updates ("third-party packages"). It fits any project with dependencies but names none.

Adding "backend", "server", "UI" and "web" would probably catch most of these. They are broad words, and this held-out set can no longer judge whether they help, because I have now seen its misses. That needs a new held-out set, ideally of real skills written by other people.

**Speed:** matching 400 skills takes 27 ms, up from 22 ms.

## Skill fit on real skills (2026-12-22)

**Question.** Both skill sets so far were written by me. How does matching do on real skills, written by other people for their own catalogs?

**Answer: much worse than my sets suggested.** The new matcher scores **38% precision and 46% recall** on real skills, against 94% and 69% on my held-out set. It is better than the Feature 5 matcher on precision (38% vs 25%, and 91 suggestions instead of 153), and slightly worse on recall (46% vs 51%).

### Method (DECISIONS #111)
- **Pool:** every skill in 15 public repositories, read with changehop's own reader, keeping only MIT and Apache-2.0 skills. The repositories:
  - anthropics/skills, openai/skills, obra/superpowers, vercel-labs/agent-skills;
  - wshobson/agents, antfu/skills, expo/skills, github/awesome-copilot, huggingface/skills;
  - getsentry/skills, K-Dense-AI/claude-scientific-skills, callstackincubator/agent-skills, supabase/agent-skills, cloudflare/skills, microsoft/skills.

  That is about 1,270 skills. Each entry in `eval/bench/skills-real.json` records its repository, commit, path and license.
- **Part A, random (111 skills):** up to 8 per repository, in seeded SHA-256 order. Only 9 of the 333 project-skill pairs are relevant. That is realistic: a real catalog is mostly other stacks and other fields.
- **Part B, web development (84 skills):** whole categories, chosen by the authors' own plugin names before I read any skill in them. They are wshobson/agents' backend, frontend, JavaScript/TypeScript, Python, CI/CD, database, security, observability and UI design plugins, seven awesome-copilot plugins, and all of antfu/skills. Here 67 of 252 pairs are relevant.
- **Projects:** the same three as before (the demo app, a TypeScript React/Fastify monorepo, a Python FastAPI service).
- **Labels:** yes, no, or "any" for skills useful in every project (TDD, code review, git, threat modelling). "any" counts neither way, because no fact about a project could pick it out.
- **Order:** labelled from the descriptions and committed (fad18de) before either matcher was run on them. Each matcher was scored once.

### Results

| | Feature 5 matcher | New matcher |
| --- | --- | --- |
| **Real skills, all (585 pairs, 76 relevant)** | **25% precision / 51% recall** (153 suggested) | **38% / 46%** (91 suggested) |
| Part A, random catalog (9 relevant) | 4% / 33% (83 suggested) | 7% / 33% (45 suggested) |
| Part B, web development (67 relevant) | 51% / 54% | 70% / 48% |
| by project: demo app (16 relevant) | 14% / 38% | 18% / 25% |
| by project: TypeScript monorepo (37 relevant) | 27% / 43% | 45% / 41% |
| by project: Python service (23 relevant) | 34% / 74% | 44% / 70% |
| *for comparison:* my held-out set | 55% / 46% | 94% / 69% |

Of the 70 "any project" pairs, one was suggested. Raw results: `eval/bench/skillfit-results-2026-12-22.json`.

### Why it does worse on real skills

Real descriptions are long and mention many things. Mine were one short sentence about one topic.

**Wrong suggestions (56):**
- **34 are about a product or platform changehop has no word for.** They mention something the project has, but they are about Cloudflare, Vercel, Hugging Face, the ChatGPT or Claude APIs, Microsoft 365, Adobe, Expo, PayPal or Nextflow. The stack list covers languages, frameworks and big clouds, not every product. A real catalog has far more products than stacks.
- **14 are the right language but a different tool or topic.** Examples: pnpm and uv (these projects use npm and pip), Tailwind and UnoCSS, Temporal, Python packaging.
- **5 come from a common word taken as a project fact.** "plugin API" and "Jest-compatible API" count as an API, "container queries" counts as Docker, and "express checkout" counts as Express.
- **3 come from one skill I judged not useful:** generating a whole new app from an OpenAPI spec.

**Missed (41):**
- **33 mention no word changehop links to the project.**
  - Databases: changehop does not tell from Prisma or SQLAlchemy that a project uses SQL or PostgreSQL, so every SQL and PostgreSQL skill is missed.
  - CI/CD: "CI/CD" is not linked to GitHub Actions.
  - Frontend: "UI", "interfaces", "screen readers" and "web applications" do not count as frontend. "web app" matches, "web applications" does not.
  - TypeScript: a TypeScript project does not count as JavaScript.
  - Backend: architecture and "backend" skills.
- **8 were left out by the other-stack rule.** Real skills often name several stacks: "JavaScript/TypeScript", "REST and GraphQL", "Express/Fastify", "React, Vue, and Svelte". DECISIONS #109 accepted this cost. Real data shows it happens often.

### What this means
- In a real mixed catalog, most of what changehop suggests does not fit: 7% precision in part A. Each suggestion shows "Fits because", so a wrong one is quick to dismiss, but the list is noisy.
- Plain word matching runs out on real text. The gaps above could each be patched: database signals from ORM dependencies, more frontend words, products as stacks, and a rule that keeps a skill naming one of the project's stacks. Each patch would need checking on a set not used to make it. This set has now been looked at too.
- **Later:** the word matching was patched from these mistakes and checked on a third set it had never seen. It scores 38% precision and 72% recall there (see "Skill fit after patching the word matching" below).
- **What would change the Feature 6 answer.** Matching by meaning (embeddings) is the obvious alternative for long, varied descriptions, and Feature 6 measured its cost: brute force is fast enough with no vector store. The cost is the model. It is a product decision, because it needs either a local model download of about 100 MB or sending skill descriptions to an API.

## Skill fit after patching the word matching, on a third held-out set (2026-12-22)

**Question.** The real-skill set above showed why matching failed. If the word matching is patched for those failures, how much better is it on real skills it has never seen?

**Answer: much better on recall, a little better on precision, and far below what the set it was built from suggests.** On 219 new real skills the patched matcher scores **38% precision and 72% recall**. The matcher before the patch scores 26% and 46% on the same skills, and Feature 5's 23% and 61%. On the set the patch was built from, it scores 80% and 92%, so most of that apparent gain was fitting the set.

### Method (DECISIONS #112, #113)
- **Order, visible in git:**
  - **9e55284:** the patch, made only from the mistakes on `skills-real.json`, with tests. The matcher was frozen there.
  - **fc27a22:** the new set, built and labelled after the freeze, committed before any matcher was run on it.
  - Each of the three matchers was then scored on it once.
- **Pool:** 27 public skill repositories not used before, MIT and Apache-2.0 only:
  - vendors: MongoDB, Neon, PlanetScale, Prisma, Redis, Stripe, Clerk, Auth0, Firebase, Gemini, Elastic, Datadog, dbt, Pulumi, Sanity, Stitch, LangChain, .NET, Posit;
  - collections: jeffallan, alirezarezvani, bobmatnyc, softaworks, mattpocock, akin-ozer, n8n-skills, addyosmani/web-quality-skills.

  Left out:
  - WordPress and HashiCorp (other licenses), Remotion and better-auth (no license file);
  - davila7/claude-code-templates, which copies other people's skills (at least 69 word for word from the earlier sources);
  - any skill already in an earlier set by name, or by exact description.
- **Part A, random (131 skills):** up to 5 per repository, with a new seed.
- **Part B, web development (88 skills):** categories chosen by folder name before any skill in them was read:
  - bobmatnyc's JavaScript, TypeScript, Python, UI, database, backend, web and testing toolchains;
  - alirezarezvani's `engineering-team`;
  - addyosmani's web-quality skills.
- **Labels:** yes, no or any, with the same rules and the same three projects as `skills-real.json`. That gives 74 relevant pairs and 69 "any".

### Results

| | Feature 5 matcher | Before the patch | **Patched** |
| --- | --- | --- | --- |
| **New set, all (657 pairs, 74 relevant)** | 23% precision / 61% recall (196 suggested) | 26% / 46% (133) | **38% / 72%** (141) |
| Part A, random catalog (23 relevant) | 10% / 52% | 11% / 43% | 18% / 70% |
| Part B, web development (51 relevant) | 42% / 65% | 53% / 47% | 73% / 73% |
| by project: demo app (20 relevant) | 13% / 40% | 16% / 30% | 30% / 50% |
| by project: TypeScript monorepo (38 relevant) | 30% / 66% | 31% / 53% | 41% / 76% |
| by project: Python service (16 relevant) | 24% / 75% | 27% / 50% | 38% / 88% |
| *for comparison:* `skills-real.json`, which the patch was built from | 25% / 51% | 38% / 46% | 80% / 92% |
| *for comparison:* my own held-out set | 55% / 46% | 94% / 69% | 94% / 85% |

The patched matcher suggested 15 of the 69 "any project" pairs; that doesn't count either way. Raw results for every matcher and set: `eval/bench/skillfit-results-2026-12-22.json`.

**What the patch found that the matcher before it missed: 19 pairs, losing none.**
- **Skills that name the project's stack next to others are kept:**
  - "REST or GraphQL" API-design skills now fit all three projects (6 pairs);
  - "Express/Fastify" Node.js backends fit the TypeScript monorepo;
  - Pydantic and pytest skills that say "FastAPI, Django, Flask" fit the Python service.
- **New words match:**
  - "accessibility" and "design system" for a frontend;
  - "Playwright" for web testing;
  - "CI/CD" for a project with CI;
  - "database" for a project with a SQL database;
  - "backend" for an API.

### What is still wrong

**Wrong suggestions (88):**
- **65 are about a product changehop has no word for:** n8n (15), Gemini Live and Genie (9), PlanetScale (6), Neon (5), Sanity (7), Stitch (5), dbt (4), Pulumi (3), Kibana ML (3), and a few more. The patch added 29 products and platforms, and this set brought about 15 new ones. The list cannot keep up: every catalog has products of its own.
- **17 are the right area but a different library:** tRPC, Kysely, shadcn/ui, Headless UI, XState, Celery, React Email, a browser-game kit, a RAG builder, a design-system starter for the demo, and Cypress or Playwright for the Python service.
- **6 come from broad words:** a "find the right engineering skill" router, and "LLM API".

**Missed (21):**
- **12 use no word changehop links to the project:** web performance, Core Web Vitals and SEO skills say "site", "page speed" or "LCP", not "web page" or "frontend". Also a system-architecture skill and a test-first skill that names test runners but no language.
- **9 were left out because they list other stacks:**
  - "React, Next.js, TypeScript or Tailwind" and "React or Next.js apps: Jest…" for the React project;
  - "pick a stack (Next.js, FastAPI, MERN, Django)";
  - a backend skill that mentions PostgreSQL, for the projects without it;
  - a TypeScript-only Node.js skill, for the JavaScript demo;
  - Turborepo, for the npm-workspace monorepo.

### What this means
- **Word matching has reached its limit on precision in a mixed catalog.** In a random real catalog, 18% of suggestions fit, up from 11%. Most wrong ones are about a product changehop has never heard of, and that list has no end.
- **Recall is now good enough to be useful.** About three in four relevant skills are found, and every suggestion says why. A wrong one is quick to dismiss.
- **Each further patch needs a new set.** This set has now been looked at too.
- **Later:** option 1 below was built and checked on a fourth set (see "Leaving out skills about unknown product names").
- **Options that would change this:**
  1. Treat any unknown product name in a skill as another stack. A capitalised name that is neither an English word nor a project fact, such as "n8n", "Neon" or "Sanity", means the skill is about something else. That is cheap, but it would also leave out good skills that name a tool in passing.
  2. Match by meaning (embeddings). The cost is as before: a local model download of about 100 MB, or sending skill descriptions to an API.
- **Speed:** reading and matching 400 skills takes 41 ms, up from 27 ms, because there are 112 stacks to check instead of 40.

## Leaving out skills about unknown product names, on a fourth held-out set (2026-12-22)

**Question.** Most wrong suggestions on real skills were about products changehop has no word for. Instead of listing more products, can changehop spot a product name it doesn't know and leave those skills out?

**Answer: yes, it helps precision without costing recall.** On 154 new real skills, the rule cut suggestions from 114 to 75 and lost none of the 28 correct ones: **precision 25% → 37%, recall 82% either way.** In a random real catalog, 15% of suggestions now fit, up from 8%. The fourth set then showed two bugs in the rule. With them fixed, it scores 42% and 82% there, but that number is no longer held out.

### Method (DECISIONS #114, #115)
- **Order, visible in git:**
  - **295f456:** the rule, built only from the mistakes on `skills-real.json` and `skills-real2.json`. The matcher was frozen here.
  - **ae5a23b:** the new set, built and labelled after the freeze, committed before any matcher was run on it.
  - Each matcher was then scored on it once.
- **Pool:** 27 repositories not used before, MIT and Apache-2.0 only:
  - vendors: ElevenLabs, Firecrawl, Browserbase, PostHog, Resend, Upstash, Turso, Tavily, Langfuse, Laravel, Svelte, Vue, AWS, Letta;
  - Anthropic's knowledge-work and official plugins;
  - collections: jezweb, secondsky, mcollina, Dimillian, kepano, glittercowboy, obra/superpowers-lab and others.

  Left out:
  - ComposioHQ/awesome-claude-skills (mostly no license, and copies);
  - microsoft/github-copilot-for-azure, 51 of whose descriptions are word for word from microsoft/skills in the first real set;
  - any skill whose name or exact description was in an earlier set or pool. A test checks that no skill is in two sets.
- **Part A, random (121 skills):** up to 5 per repository, with a new seed.
- **Part B, web development (33 skills):** categories chosen by folder name: jezweb's frontend and dev-tools, Anthropic's engineering and design plugins, and all of mcollina's Node.js skills. Part A had already drawn many of these, so part B is small.
- **Labels:** same rules as before. This set has only **34 relevant pairs** (3 for the Python service), so recall here is rough: one skill more or less moves it by 3 points. Precision rests on many more pairs: 67 to 144 suggested, depending on the matcher.

### Results

| Fourth set | Feature 5 | Before the patch | Patched (#112) | **Unknown names, as frozen (#114)** | After the bug fixes (seen) |
| --- | --- | --- | --- | --- | --- |
| **All (462 pairs, 34 relevant)** | 15% / 65% (144) | 20% / 65% (112) | 25% / 82% (114) | **37% / 82%** (75) | 42% / 82% (67) |
| Part A, random catalog | 9% / 100% | 10% / 82% | 8% / 64% | 15% / 64% | 18% / 64% |
| Part B, web development | 44% / 48% | 50% / 57% | 75% / 91% | 75% / 91% | 75% / 91% |
| by project: demo app (14 relevant) | | | 27% / 79% | 39% / 79% | 44% / 79% |
| by project: TypeScript monorepo (17) | | | 29% / 88% | 43% / 88% | 47% / 88% |
| by project: Python service (3) | | | 9% / 67% | 17% / 67% | 20% / 67% |
| *third set, which the rule was built from* | 23% / 61% | 26% / 46% | 38% / 72% | 57% / 70% | 58% / 70% |

Raw results for every matcher and set: `eval/bench/skillfit-results-2026-12-22.json`.

**What the rule removed (39 wrong suggestions, no correct ones):** skills about Firecrawl, ElevenLabs music and dubbing, PostHog, Resend, Obsidian, HyperPod, Zoom planning, OpenCode plugins and others. It caught them by a name in the skill's own name, a mixed-case name, or a name in the first sentence.

**The two bugs, found by reading the fourth set's results:**
- **Splitting multi-word names into single words made common words count as known facts.** The labels "the Anthropic API" and "a vector database" made "the" and "a" known, so "Transform the voice… using the ElevenLabs Voice Changer API" looked like a list of known things.
- **"WebMCP" counted as known,** because its first part, "Web", comes from "web page".
- **Fix:** only whole names count as facts, and only stacks and dependencies can start a known name ("PrismaClient"). Both fixes have tests that fail on the frozen matcher. On the sets seen before, the scores did not change: 81%/92% and 58%/70%.

### What is still wrong (after the fixes)

**Wrong suggestions (39):**
- **15 are about a product named in plain words or in lowercase,** which the rule can't tell from ordinary words: "Google Apps Script", "Zoom", "The Pirate Bay", `@upstash/vector`, React Email, and a price-research tool.
- **9 are tools for AI agents rather than for the project:** fetching URLs, sandboxed browsers, building MCP servers, playgrounds, agent setup.
- **15 are other kinds of work** that use web words: banner and marketing-site design, email deliverability, UX research on other apps, data analysis, and contributing to Node.js itself.

**Missed (6):**
- An idempotency skill that mentions Redis, for all three projects (left out as another stack).
- A TypeScript-only Node.js skill, for the JavaScript demo.
- A design-critique skill that says "mockup" and "screen", for both web projects.

### What this means
- **Over four held-out sets, each change helped on skills it had never seen:**

  | Matcher | Precision | Recall |
  | --- | --- | --- |
  | Before the patch | 26% | 46% |
  | Patched | 38% | 72% |
  | Unknown names (fourth set) | 37% | 82% |

  The fourth set is a different mix from the third, so the numbers across sets are not directly comparable. On the same skills, the rule raised precision from 25% to 37% and kept recall at 82%.
- **In a random real catalog, about one suggestion in six fits.** The rest are now mostly about other kinds of work or about agent tooling. No fact about the project can rule those out by words.
- **Word matching is close to its limit.** What is left needs understanding of what a skill is for, not more words. Matching by meaning (embeddings) is still the next option, with the same cost as before: a model download of about 100 MB, or sending descriptions to an API.
- **Decided (2026-12-22):** stop here. Word matching is good enough, and embeddings are not built (DECISIONS #116).
- **Speed:** reading and matching 400 skills takes 42 ms (41 ms before the rule).
