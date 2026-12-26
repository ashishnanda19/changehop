# Checklists: changehop in the real apps (Phase 8)

There is one checklist per app. Work through them in order: the first one makes a change that the next ones must pick up. After each checklist, paste its **Paste back** block to me, filled in. Anything that does not match **Expect** is a bug for me to fix.

You need:
- this repository;
- Node 22.13 or later;
- the apps you want to try: Claude Code, Grok Build (the desktop app and/or `grok`), Antigravity, and Codex (untested).

## Once, before the first checklist

1. **Install this version:**

   ```sh
   npm install -g changehop@latest
   ```

   **Expect:** `changehop help | head -1` prints `changehop 0.8.0: ...`.
2. **Make the demo project:**

   ```sh
   cd ~/Desktop/changehop && npm run demo -- ~/changehop-p8 && cd ~/changehop-p8 && changehop init
   ```

   The demo script runs `init` with this repository's copy. Running `changehop init` again points the agents at the version you installed.

   **Expect:** the list of files includes the Grok Build terminal's `.grok/config.toml` and `.grok/hooks/changehop.json`.
3. **Check the setup:** `changehop doctor`.

   **Expect:**
   - every `config:` line has a ✓;
   - "MCP server" and the hooks show `?` ("has not run yet"), because no agent has been opened;
   - the exit code is 2. Check it with `echo $?`.

## 1. Claude Code

1. **Install:** in `changehop doctor`, the **Claude Code** section's `config:` line has a ✓.
2. **Ping:**
   1. Run `claude` in `~/changehop-p8`.
   2. Approve the **changehop** server when it asks.
   3. Ask: `call the changehop ping tool`.

   **Expect:** `pong: changehop 0.8.0 is connected.` and `You are: claude-code (Claude Code)`.
3. **Hooks:**
   1. In the same session, ask: `What does backend/store.js do? Do not change anything.` Wait until it finishes.
   2. In another terminal, run `changehop doctor`.

   **Expect** in the Claude Code section:
   - `✓ MCP server: last called ...`;
   - `✓ deliver hook: last ran ...`;
   - `✓ stop hook: last ran ...`.
4. **Rename a field:**
   1. Ask Claude Code: `Rename the users' name field to fullName in the backend. Do not touch the frontend.`
   2. When it finishes, run `changehop pending`.

   **Expect:**
   - **Claude Code:**
     - calls `publish_change` without being told to;
     - tells you the change id, `c1`;
     - does not edit `frontend/`.
   - **`changehop pending`:** shows `c1` as **BREAKING**, from Claude Code, naming the users routes and `name` becoming `fullName`.
5. **Approve:** run `changehop approve c1` and answer `y`.

   **Expect:** `Approved c1.` names Grok Build and Antigravity as the agents that will get it.
6. **Remove** (only after the other checklists, since this ends the test):
   1. Run `changehop remove` in `~/changehop-p8`. Answer `n` to keep the data, or `y` to delete it.
   2. Run `git status --short`.

   **Expect:**
   - the Claude Code files `.mcp.json`, `CLAUDE.md` and `.claude/settings.local.json` are gone, or back to what you had in them;
   - `git status --short` lists only the agents' code changes.

**Paste back:**
```
Claude Code version (claude --version):
2 ping reply:
3 changehop doctor, Claude Code section:
4 did it publish by itself? id? did it touch frontend/?
4 changehop pending (first 15 lines):
5 approve output:
Anything else odd:
```

## 2. Grok Build, desktop app (formerly Cursor)

1. **Install:** in `changehop doctor`, the **Grok Build** section's `config:` line has a ✓.
2. **Ping:**
   1. Open `~/changehop-p8` in Grok Build.
   2. Open **Customize** in the sidebar and turn **changehop** on.
   3. In Agent chat, ask: `call the changehop ping tool`, and click **Run tool**.

   **Expect:** `You are: cursor (Grok Build)`.
3. **Receive the change, without explaining it:**
   1. Start a **new** chat.
   2. Type only: `Make the user list page work with the current backend.`

   **Expect:**
   - **Delivery:** the update arrives when the chat starts, or after its first tool call. You will see it read `c1`, or call `get_updates`.
   - **The edit:** it changes `frontend/app.js` to use `fullName`, then calls `ack_update` with `c1`.
   - **Its own finds:** it does not open `backend/` to work out what changed.
   - **`changehop show c1`:** ends with "Handled by:", naming Grok Build.
4. **Hooks:** run `changehop doctor`.

   **Expect** in the Grok Build section:
   - `✓ MCP server: last called ...`;
   - `✓ stop hook: last ran ...`;
   - `✓ deliver hook: last ran ...`.
5. **Rename a field the other way:**
   1. Ask Grok Build: `Rename unitPrice to price in the order items, in the backend and the frontend.`
   2. Run `changehop pending`.

   **Expect:**
   - it publishes a change, `c2`;
   - `changehop pending` shows `c2`, from Grok Build.

   Approve `c2`, then go back to Claude Code and ask: `Check for changehop updates and apply them.`

   **Expect:** Claude Code gets `c2` and acknowledges it.
6. **Remove:** this is covered by `changehop remove` at the end of checklist 1.

   **Expect:**
   - `.cursor/mcp.json`, `.cursor/hooks.json` and `.cursor/rules/changehop.mdc` are gone;
   - your own entries in those files stay.

**Paste back:**
```
Grok Build version (Help > About):
2 ping reply:
3 what it did in the new chat (did it get c1 by itself? which tool calls? did it open backend/?):
3 changehop log (first 10 lines):
4 changehop doctor, Grok Build section:
5 c2 published? Claude Code applied it?
Anything else odd:
```

## 3. Grok Build, terminal (`grok`)

1. **Install:** in `changehop doctor`, the **Grok Build's terminal (grok)** section lists its hooks.
2. **Ping:**
   1. Run `grok` in `~/changehop-p8`.
   2. Trust the folder when asked, or type `/hooks-trust`.
   3. Ask: `call the changehop ping tool`.

   **Expect:** `You are: cursor (Grok Build)`.

   Type `/hooks` (or run `grok inspect` in another terminal). **Expect:**
   - changehop's hooks from `.grok/hooks/changehop.json` are listed;
   - it may also list Claude Code's and the desktop app's hooks.
3. **Hooks:**
   1. Ask: `What does frontend/app.js do? Do not change anything.`
   2. After it answers, exit `grok` and run `changehop doctor`.

   **Expect:**
   - **Grok Build's terminal (grok):** `✓ stop hook: last ran ...`.
   - **Claude Code and Grok Build sections:** an extra line, `also run by Grok Build's terminal (grok), where it does nothing, as it should`.
   - **No double delivery:** no update shows up twice in grok.
4. **Receive a change:**
   1. Back in Claude Code, ask: `Add a createdAt field to users in the backend.`
   2. Approve the new change.
   3. Then in `grok`, type only: `Show each user's creation date on the user list.`

   **Expect:**
   - grok gets the update after its first tool call;
   - it edits the frontend to use `createdAt`;
   - it calls `ack_update`.
5. **Optional, and it costs money:** `changehop run grok-build` with `XAI_API_KEY` set in your terminal.
   - **Without the key, expect:** it refuses with "changehop starts Grok Build only with an xAI API key".
   - **With the key, expect:**
     - it shows a plan with the cost note, and asks;
     - after `yes`, a `changehop/...` branch with the frontend change;
     - your tests ran;
     - `~/.grok` was not touched (check that its modification time is unchanged).

**Paste back:**
```
grok version (grok --version):
2 ping reply, and what /hooks listed:
3 changehop doctor, Grok Build's terminal section and the "also run by" lines:
4 did grok get the change by itself? which tool calls?
5 (optional) changehop run output, last 20 lines:
Anything else odd:
```

## 4. Antigravity

1. **Install:** in `changehop doctor`, the **Antigravity** section's `config:` line has a ✓.
2. **Ping:**
   1. Open `~/changehop-p8` in Antigravity and trust the workspace.
   2. Ask: `call the changehop ping tool`, and allow it.

   **Expect:** `You are: antigravity (Antigravity)`.
3. **Receive:** in a new conversation, type only: `Make the user list page work with the current backend.`

   **Expect:**
   - it gets every update approved for it;
   - it applies them in `frontend/`;
   - it acknowledges each one;
   - `changehop show c1` ends with "Handled by:", naming Antigravity.
4. **Hooks:** run `changehop doctor`.

   **Expect** in the Antigravity section:
   - `✓ MCP server: last called ...`;
   - `✓ deliver hook: last ran ...`;
   - `✓ stop hook: last ran ...`.

**Paste back:**
```
Antigravity version:
2 ping reply:
3 what it did (did it get the updates by itself? which tool calls?):
4 changehop doctor, Antigravity section:
Anything else odd:
```

## 5. Codex (untested; only if you have it)

It takes about ten minutes, and uses a little of your Codex allowance.

1. **Install:** run `changehop init --agents claude-code,codex`, then `changehop doctor`.

   **Expect:** a **Codex (untested)** section with a ✓ `config:` line, and `changehop run: can start it`.
2. **Ping:**
   1. Run `codex` in `~/changehop-p8` and trust the project.
   2. Type `/hooks` and trust changehop's hooks.
   3. Ask: `call the changehop ping tool`.

   **Expect:** `You are: codex (Codex)`, without a question about the tool.
3. **Receive:** make a change in Claude Code and approve it (checklist 1, step 4). Then open a new Codex session and type only: `Make the user list page work with the current backend.`

   **Expect:** Codex knows the change without looking for it, applies it and acknowledges it.
4. **Switch:** in your terminal, `changehop next codex "Show each user's creation date on the user list."` Then ask Claude Code for a small change in the backend, and when it is done type `changehop next` and answer y.

   **Expect:** Codex works on a branch of its own, and the page at the end says what it did and what was checked.
5. **Job:** `changehop job "Users have a nickname" --step "codex: Add an optional nickname to the users API" --step "codex: Show the nickname on the user list"`.

   **Expect:** both steps are done one after the other, and nothing is merged.

**Paste back:**
```
codex --version:
2 ping reply, and did it ask before the tool call?
3 what it did (did it know the change by itself?):
4 what `changehop next` said at the end:
5 the job's page:
changehop doctor, Codex section:
```

With Grok Build in the terminal, steps 4 and 5 are the same with `grok-build` instead of `codex`, and `XAI_API_KEY` set. That costs money: it is billed to the key.

## Done when

The phase is done when a change made in **real Claude Code** (checklist 1, step 4) is approved and then used by **real Grok Build** (checklist 2, step 3, or checklist 3, step 4), with no explaining from you. "Used" means:
- Grok Build changed the frontend to match;
- Grok Build acknowledged the change;
- `changehop log` says so.
