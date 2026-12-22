# bridge evaluation

Does bridge help the frontend agent? This guide runs 5 frontend tasks on the demo app. Each task is run twice by Cursor:

- **Without bridge:** Cursor has to work out the current API by reading the backend code itself.
- **With bridge:** Cursor gets a short, human-approved update from Claude Code through bridge.

For every run you record three things: **tokens used**, **whether the result worked**, and **what you had to correct by hand**.

In each task, Claude Code first changes the backend. Cursor then gets a frontend task that only works if it uses the *new* API. The frontend prompt never mentions the backend change.

---

## Before you start

You need:
- bridge built and linked (`cd ~/Desktop/Bridge && npm install && npm run build && npm link`), so `bridge` works in any folder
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
- bridge commit (`git -C ~/Desktop/Bridge rev-parse --short HEAD`):

---

## How each task runs

Every task uses its own folder, `~/bridge-eval/tN`, with two copies of the demo inside: `with` and `without`. Replace `tN` with `t1` to `t5`.

### 1. Make the backend change (Claude Code, with bridge)

```sh
npm --prefix ~/Desktop/Bridge run demo -- ~/bridge-eval/tN/with
cd ~/bridge-eval/tN/with
claude
```

Approve the bridge server if asked, then paste the task's **backend prompt**. Claude Code should change `backend/` and call `publish_change` on its own. Its CLAUDE.md rule tells it to.

Then, in your own terminal:

```sh
npm start                      # in another tab; check the task's "backend check" with curl
git add backend && git commit -m "tN backend change"
bridge pending                 # record "Publish quality" (below), then:
bridge approve c1              # approve every change Claude Code published for this task
```

If the backend check fails, Claude Code got the backend wrong. Delete the task folder and start the task again, so both arms start from a correct backend.

### 2. Make the "without" copy

```sh
git clone ~/bridge-eval/tN/with ~/bridge-eval/tN/without
cd ~/bridge-eval/tN/without && npm install
```

The clone has the committed backend change, but none of bridge's files. Those are untracked, so `git clone` leaves them out. Give it the baseline rule, which is the fair counterpart to bridge's rule. Create `.cursor/rules/explore-backend.mdc`:

```markdown
---
description: "Check the backend API before frontend work"
alwaysApply: true
---
Before any frontend work, read the backend code in backend/ to learn the current API: routes, request bodies and response shapes. The backend may have changed since the frontend was written; make the frontend match it.
```

### 3. Run Cursor in each copy

For each copy, in the order given above:

1. Open the folder in a **new** Cursor window. In the `with` copy, check that **bridge** is on under Customize. In the `without` copy, check that there is no bridge server.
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
- **Follow-up messages to Cursor:** paste them. A message like *"the field is called fullName now"* is exactly what bridge is meant to make unnecessary, so it always counts.
- **Answers to Cursor's questions:** note them, even though you only said "Use your judgment."

### Publish quality (`with` arm only)

When you run `bridge pending`, check what Claude Code published:
- Did it publish at all, without being asked?
- Is every changed endpoint listed?
- Is every breaking change marked as breaking?
- Run `bridge show c1`. Are the shapes correct and complete?

A wrong or missing publish is a bridge failure, even if Cursor still gets the task right.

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
| Without bridge | | | | |
| With bridge | | | | |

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

**bridge is helping if,** across the 5 tasks, the `with` runs:
- **work at least as often** (count the "Yes" results), and
- **need fewer corrections**, especially fewer follow-up messages that explain the API, and
- **use fewer Cursor tokens**, or about the same tokens with clearly better results.

**Count bridge's costs too:**
- the Claude Code tokens spent on `publish_change`
- your review time for `bridge pending`, `show` and `approve`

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

bridge's strongest case is when Cursor does **not** have the backend change in its checkout, because it works on its own branch. To test that, after step 1 of a task:

```sh
cd ~/bridge-eval/tN/with
git worktree add ../with-frontend -b frontend HEAD~1   # the frontend branch, before the backend change
cd ../with-frontend && npm install && bridge init
```

Run Cursor in `with-frontend`. The `without` arm cannot succeed in this setup unless you explain the change, so record how many corrections it takes.

---

## Stand-in results (2026-12-22)

These are **not** the real Cursor runs. Claude (`claude -p`) stood in for Cursor. They give early numbers and catch bridge bugs; your Cursor runs above are still the real test.

**How it was run** (`eval/standin/`; raw data in `eval/standin/results-2026-12-22.json`):
- Backend: Claude Code (Opus 5.5) got each backend prompt in a fresh demo. Its changes were committed, and everything it published was approved. The same backend change is used for every arm of a task.
- Frontend: the stand-in (Sonnet 5.5 in every arm) got the frontend prompt unchanged, plus only what Cursor would have:
  - `with`: the bridge MCP server, connected as Cursor, and the Cursor rule text;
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
- **Same checkout: bridge costs more.** Reading this demo's tiny backend (one 80-line file with its shapes documented at the top) is cheap. The stand-in with bridge still read the backend in 4 of 5 tasks to double-check the update, because the files were there. bridge's own steps (loading its tools, `get_updates`, `ack_update`) add model calls, and each call re-reads the whole context: 40 calls with bridge against 32 without, over the 5 tasks. (Corrected 2026-12-22: this used to say "about 3 turns"; the call-by-call analysis below shows it is closer to one or two calls per task, and that loading the tools never took a call of its own.)
- **Separate branch: bridge is cheaper in every task,** −30% tokens and −16% cost. Without bridge, the stand-in had to dig through another branch with `git show`/`git diff` (5–10 git commands per task). With bridge it worked from the update and was told its own copies of the backend files are out of date.
- **Correctness was equal:** 20 of 20 runs passed every check. On this demo, with a correct rule, the baseline did not fail. Without the hint about branch `main`, the separate-branch baseline could not have known about the change at all; that was not run.
- **Not measured:** a backend too large to read in one go (where exploring gets expensive), several updates piling up, and real Cursor.

**Rule change measured: "trust the update".** The rule and the update text now tell the frontend agent that the update is complete and human-approved, and not to re-read the other agent's code to double-check it (DECISIONS #64). Only the `with` arm was rerun; the `without` arms are unchanged.

| Setup | Without bridge | With bridge, old rule | With bridge, "trust the update" |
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
- **Cost follows the number of model calls, not the size of the update.** Every call re-reads about 46k tokens of context in every arm; bridge's tools, rule and update add under 1k to that. So bridge saves when it saves calls (no `git show` digging on a separate branch: 6–7 shell calls per task without bridge), and costs more when its own steps add calls that reading an 80-line backend would not have needed.
- **The rule's own effect is within noise.** Compared with the old rule, task by task:

  | Tokens, trust rule vs old rule | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Total |
  | --- | --- | --- | --- | --- | --- | --- |
  | Same checkout | +17% | +24% | −22% | −26% | −13% | −8% (cost the same) |
  | Separate branch | −1% | −3% | −33% | −46% | +25% | −13% (cost −9%) |

  Single tasks swing by ±25% either way, and each cell is one run, so a total difference of 8–13% cannot be told apart from chance. The separate-branch direction is fairly consistent (4 of 5 tasks lower), but it is not proven. The rule was kept because it does what it is meant to (no re-reading of backend code), it never hurt correctness, and it made runs faster, not because of a measured saving.
- **What is solid:** on the separate branch, bridge with the trust rule used fewer tokens than no bridge in **all 5 tasks** (−28% to −59%). That result does not depend on one lucky task.
- **Caveats:**
  - one run per task in each arm;
  - the stand-in is Claude Sonnet 5.5, not Cursor;
  - the demo backend is tiny, which favours reading it over asking bridge.

  `metrics.py` counts only Read, Grep and Glob calls as backend lookups, so it misses the separate-branch `without` arm's `git show` calls made through the shell. That arm's lookups appear as shell calls instead.
- **To get a firmer answer:**
  - run each of the 10 trust-rule cells twice more (about $8) and compare the spread;
  - add one task on a backend too large to read in one go;
  - make `metrics.py` count `git show`/`git diff` of backend paths as backend lookups.

**Bugs found by these runs** (all fixed, with tests):
- A false "file has no changes" warning when one set of edits is published as two changes (DECISIONS #60).
- In a separate checkout, updates said "Files to read: backend/app.js" when that file was the old version (#62).
- In the harness itself: the first run gave neither arm its rule text, so its results are void. They are kept in `results-2026-12-22-run1-invalid-no-rules.json` for the record (#63).

**Against the gate in prompt.md** ("continue only if the evaluation shows a real saving"): **yes, when the agents work on separate branches or worktrees; no, when they share one checkout of a small project.** That matches what bridge is for: passing changes to an agent that cannot simply read them. With the "trust the update" rule the separate-branch saving measured −39% tokens / −23% cost (−30% / −16% before). That difference is within single-run noise (see the analysis above); the saving against no bridge, in every task, is not. In a shared checkout the rule did not close the gap.
