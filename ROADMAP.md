# bridge — Roadmap (from 2026-12-23)

This is the current plan. Where it conflicts with VISION.md or prompt.md, this wins. SPEC.md is updated before each phase is built.

Skip the developer trial and the evaluation gate for now. Build the whole product first.

## HOW TO WORK
Do one phase at a time, in order. For every fix, first write a test that fails, then fix it. Run all tests and the type check, commit, update PROGRESS.md, give me exact steps to try the phase in real Claude Code, Cursor and Antigravity, then stop and wait for "continue". Check current official docs before using any agent's hooks, rules or config. If an agent cannot do something, say so instead of pretending. Do not add paid API calls, cloud services or telemetry. Ask me before anything that deletes data, adds cost or is hard to undo.

## RULES THAT DO NOT CHANGE
Nothing reaches another agent without my approval, unless I have turned on automatic mode (Phase 6). Never store secrets or .env values. Never report success for something that was not checked.

## PHASE 1: NO SILENT MISSES
Do not start Phase 2 until every item passes.
1. "bridge pending", "bridge check", "bridge log" and the dashboard must detect backend changes that were never published, without waiting for a publish. Include field changes in files with no route lines, such as demo/backend/store.js. If you cannot tell whether the API changed, say so.
2. "bridge check" must also compare frontend field names with the backend code itself, not only with approved changes. Where it cannot read a shape, report "could not verify".
3. Exit codes: 0 only when everything was verified and clean, 1 for problems, 2 for could not verify.
4. Add a Claude Code Stop hook through "bridge init" that asks the agent to publish when backend files changed and nothing was published. No repeat loops, keep existing hooks. Do the same for Cursor and Antigravity if their docs support it.
5. Read routes written across several lines, routers mounted with a prefix, and Next.js file routes. List every file or route you still cannot read.
6. Show me approved changes that an agent has not picked up, and for how long.
7. An agent's shell must not be able to read another agent's pending changes through the bridge CLI or dashboard.
8. Add an optional approval passphrase, so that editing the database directly does not count as approval. State in README what this still does not protect against.
9. Audit the whole codebase for other places where bridge stays quiet or says all is well without having checked. List them, then fix them.

Done when: in the demo, renaming name to fullName without publishing, and renaming a route without publishing, both produce clear warnings and a non-zero exit from "bridge check".

## PHASE 2: WHAT I ASKED VS WHAT THE AGENT DID
Capture what I asked each agent, with my consent, through hooks where supported, and let me type it in otherwise. Keep it local and scan it for secrets. Record the files each agent changed, not only API changes. Each agent reports in plain English what it did and which request each change serves. Show what git confirms separately from what the agent claims. Flag changes that match no request, and requests with no work.

Done when: I ask for one thing, the agent also changes something else, and the dashboard shows the extra change without my reading code.

## PHASE 3: HANDOFF AND PROJECT MAP
Add "bridge handoff" (for example "bridge handoff cursor") and a get_context tool. Give the next agent a short brief: what is built, the API map, key files, decisions and reasons, unfinished work, branch and commit. It points to files instead of pasting the project, and the agent can ask for more. Keep a decision log. Extend updates beyond APIs to database schema, shared types, new dependencies and new environment variable names, never values.

Done when: a fresh Cursor chat can add a payment feature to the demo using the brief and a few targeted files, without reading the whole backend.

## PHASE 4: DELIVERY AND CONTROL
Notify me on the desktop when a change is waiting. Refresh the dashboard by itself. Where hooks support it, deliver approved updates to an agent when its session or task starts, without it having to remember. Make the contract check use the lane config to tell backend from frontend.

Done when: I approve a change and the other agent receives it at its next task without being asked.

## PHASE 5: ANY AGENT
Document the neutral format and the adapter interface. Add a generic setup for any MCP agent, and a Codex adapter. I cannot test Codex, so mark it untested.

Done when: a new agent can be added with one adapter file and no core changes.

## PHASE 6: ANY LANGUAGE, AND AGENTS THAT RUN BY THEMSELVES
Build these three parts in order. Do not start one until the one before it passes.

A. Any language. Find changed files with git, whatever the language. Let me set my project's test, build and type-check commands; you may detect them, but run only the ones I confirm. Where bridge cannot read the code, rely on these commands, and say "could not verify" when they do not cover a change.

B. Run the other agent. After an approved change, bridge starts the affected agent through its official command-line tool in non-interactive mode, with a short brief, on a separate git branch and worktree. It then runs my commands and reports the result. Check current docs for Claude Code, Cursor, Antigravity and Codex (mark Codex untested). Check each vendor's current terms allow another tool to do this, and tell me if not. Use only the CLI I have already signed in to, and never read, copy or store its login. This uses my plan's limits or API credits, so show that before the first run.

C. Two modes, chosen per project. Manual is the default: nothing is sent or run without my approval. Automatic: bridge approves and runs ordinary changes itself, but still asks me before anything that deletes data, changes the database schema, touches authentication, payments, secrets or dependencies, or cannot be verified. Decide this with rules in code, not only the model's judgement. Limit agent runs per change and time per run so agents cannot keep waking each other. Keep a log of every automatic decision, give me a stop command and an undo, and never merge into my main branch without me.

Done when: I rename a field through one agent in automatic mode, the other updates the frontend on a new branch and my tests pass. When a test fails, it stops and tells me.

## PHASE 7: READY TO SHIP
Suggest five new product names, check npm, GitHub and domains, and let me choose. Rename the product, keeping existing data working. Make it install with one command and remove cleanly with one command. Support Windows or state clearly that it does not. Update README, SPEC.md and TRYING.md. Commit untracked files. Test from a fresh clone. Prepare the package but do not publish it until I say yes.

Done when: on a clean machine, one command installs it and all three agents pass ping.
