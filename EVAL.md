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

These are **not** the real Cursor runs. They are a first pass where Claude (`claude -p`) stood in for Cursor. They give early numbers and catch bridge bugs; your Cursor runs above are still the real test.

**How it was run** (repeatable with `bash eval/standin/run-task.sh N`; raw data in `eval/standin/results-2026-12-22.json`):
- Backend: Claude Code (Opus 5.5) got each backend prompt in a fresh demo. Its changes were committed, and everything it published was approved.
- Frontend: the stand-in (Sonnet 5.5, same model for both arms) got the frontend prompt unchanged. The two arms differed only in what Cursor would have:
  - `with`: the bridge MCP server as Cursor, plus the Cursor rule text;
  - `without`: no MCP servers, plus the explore-backend rule.

  CLAUDE.md was hidden in both. Allowed tools: Read, Edit, Write, Grep, Glob (shell commands were refused in both arms).
- Checks: the frontend checks above, run automatically. The real backend serves the page in jsdom, the checker types, clicks and submits, and it watches the API calls. Each task was run once per arm.
- Tokens: everything the run read and wrote, as Claude Code reports it. Most of it is cached context re-read on every turn. Cost: Claude Code's own estimate (`total_cost_usd`).

| Task | Without: tokens | Without: cost | Without: worked | With: tokens | With: cost | With: worked | Publish OK? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 Renamed field | 174k | $0.22 | **No** (1/6 checks) | 262k | $0.24 | Yes (6/6) | Yes |
| 2 New field + unrelated change | 177k | $0.13 | Yes (5/5) | 278k | $0.15 | Yes (5/5) | Yes* |
| 3 New endpoint + request change | 414k | $0.17 | Yes (5/5) | 429k | $0.19 | Yes (5/5) | Yes |
| 4 Pagination | 314k | $0.15 | Yes (7/7) | 488k | $0.20 | Yes (7/7) | Yes |
| 5 Error format | 541k | $0.25 | Yes (6/6) | 498k | $0.22 | Yes (6/6) | Yes |
| **Total** | **1.62M** | **$0.91** | **4 / 5** | **1.95M (+21%)** | **$0.99 (+8%)** | **5 / 5** | **5 / 5** |

Claude Code's backend runs cost $2.46 in total. That cost is the same for both arms, except for the `publish_change` calls inside it (1 call per task, 2 in task 2).

**What happened:**
- **Correctness: bridge won task 1.** Without bridge, the stand-in ignored the "read the backend first" rule, never looked at the backend, and kept using `user.name`. The page showed blank names, search found nobody, and the title said "Orders for". With bridge it used `fullName` everywhere. Every other task worked in both arms.
- **Tokens: bridge cost more, not less,** in 4 of 5 tasks (+21% tokens, +8% cost overall). Why:
  1. **The demo backend is tiny.** One read of `backend/app.js` (about 80 lines, with the shapes documented at the top) tells the stand-in everything, so exploring is cheap.
  2. **The stand-in with bridge still read the backend** in 4 of 5 tasks "to check the update", because the files were right there.
  3. **bridge adds about 3 turns,** each re-reading the whole context: loading the MCP tools (a Claude Code step that Cursor may not need), `get_updates` and `ack_update`.
- **Publishing was good:** Claude Code published unprompted in every task, listed every endpoint, and marked breaking changes correctly. In task 2 it split the order change and the email change into two changes. In task 5 it listed all 6 endpoints whose errors changed.
- \***A bridge bug found:** in task 2, the second of two back-to-back publishes got a false warning ("store.js has no changes since your previous publish"). It is fixed, with a regression test (DECISIONS #60).
- Noise: one run (task 5, `with`) also restyled headings after a hook from the user's own global Claude Code setup flagged type sizes. It did not affect the checks.

**Reading it against the gate in prompt.md** ("continue only if the evaluation shows a real saving"): on this demo, **bridge improves correctness but does not save tokens.** In the setup that is cheapest for exploring (the same checkout and a tiny backend), it costs about 8% more. This does not yet show a real saving. bridge's case is stronger when the frontend agent *cannot* read the change: a separate worktree or branch (the optional variant above), or a backend too large to read in one go. Those were not measured here.
