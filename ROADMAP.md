# changehop — Roadmap (from 2026-12-23; Phases 8 to 13 added 2026-12-24)

This is the current plan. Where it conflicts with VISION.md or prompt.md, this wins. SPEC.md is updated before each phase is built. Phases 1 to 7 are done (the product was called bridge until Phase 7).

## WHAT I WANT changehop TO BE
The shared project brain between my coding agents. I can work on one project with Claude Code, Grok Build (formerly Cursor), Antigravity and Codex, or with only one of them. No new session or agent starts from zero. A change made by one reaches the others that need it, in both directions, and gets applied. I stay in control, in manual or automatic mode. It works for any programming language, stays light on tokens, explains everything in plain language and runs on my own machine.

## HOW TO WORK (from Phase 8)
One phase at a time, in order. Update SPEC.md first. Write a failing test before each fix. Run all tests and the type check, commit, update PROGRESS.md, give me exact steps to try the phase in the real apps, then stop and wait for "continue". Check current official docs and terms before using any agent's config, hooks or command line. Decide small technical questions yourself and record them in DECISIONS.md. Ask me before anything that adds cost, deletes data or is hard to undo.

## RULES (from Phase 8)
Never store or send secrets, .env values, keys or customer data. Never report success for something that was not checked. Never merge, push or publish to npm without my yes. Never read or copy an agent's login. If an agent cannot do something, say so instead of pretending.

Still in force from the earlier plan: nothing reaches another agent without my approval, unless I have turned on automatic mode (Phase 6) or, from Phase 9, solo mode for briefs to my own next session or agent. Do not add paid API calls, cloud services or telemetry.

## Earlier plan (Phases 1 to 7)

### HOW TO WORK (Phases 1 to 7)
Do one phase at a time, in order. For every fix, first write a test that fails, then fix it. Run all tests and the type check, commit, update PROGRESS.md, give me exact steps to try the phase in real Claude Code, Cursor and Antigravity, then stop and wait for "continue". Check current official docs before using any agent's hooks, rules or config. If an agent cannot do something, say so instead of pretending. Do not add paid API calls, cloud services or telemetry. Ask me before anything that deletes data, adds cost or is hard to undo.

### RULES THAT DO NOT CHANGE (Phases 1 to 7)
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

## PHASE 8: PROVE IT IN THE REAL APPS
1. Cursor was renamed Grok Build on 2026-11-30. Check its current MCP config, rules, hooks and headless command (grok -p). Update the adapter and all wording. Existing Cursor setups must keep working.
2. If its docs and terms allow it, add Grok Build to "changehop run" and mark it untested until I run it.
3. Add "changehop doctor": check the install, each agent's config and whether each hook has actually run, and say how to fix what is broken.
4. Give me one checklist per real app: install, ping, hooks, rename a field, check the other app receives it, remove. I will paste back the results. Fix what fails.
5. Make the full test suite pass when run as root.
6. Add a "Known limits" section to README: which agents can be started automatically, which are untested, and which languages can be read.

Done when: a change made in real Claude Code is approved and used by real Grok Build without me explaining it.

## PHASE 9: NEVER START FROM ZERO
1. Save progress through hooks after every turn, so a brief exists even if an agent hits its usage limit mid-task. Build it from saved events and git, without an extra model call. Say where a hook is missing.
2. Remember the goal, what is done, what is unfinished, decisions and why, approaches that failed, and open questions.
3. Add a solo mode for one agent, with no approval queue. Turning it on is my approval for briefs to my own next session or agent. Elsewhere the approval rules stay.
4. Give a new session a short brief automatically, under 1,000 tokens. Let the agent ask get_context for more.
5. Send only what matters to the task. Work on payments should bring payment decisions and files, not the whole project.
6. Mark a memory as outdated when the code behind it changed. Let me see, search, correct and delete what is remembered. Use SQLite text search; do not add a vector store unless measurements show it is needed.
7. Start from what the project already has: CLAUDE.md, AGENTS.md and agent rules.
8. Add a repeatable benchmark that finishes the same half-done task three ways: repo only, a handwritten HANDOFF.md, and changehop. Record time, tokens, correctness and how often I had to explain again.

Done when: I stop an agent halfway, open a different one, type only "continue", and it finishes correctly.

Before Phase 10, remind me to run the benchmark and use this myself.

## PHASE 10: AGENTS WORKING TOGETHER
1. Changes travel both ways: API, database schema, shared types, dependencies and environment variable names (never values). Send each only to agents whose work it affects.
2. Where an agent can be started under its terms, run it on its own branch and run my tests. Where it cannot, deliver at its next session or prompt and notify me. Show this per agent.
3. Check manual and automatic modes end to end. For every change that waits for me, say why in one plain sentence.
4. Prevent silent conflicts: warn before two agents edit the same file, and ask me when two changes contradict each other, such as two different shapes for one endpoint.
5. Show what each agent is doing now, what is unfinished and what is blocked.
6. Keep the limits on agent runs, the stop command and undo, so agents cannot keep waking each other.

Done when: a backend rename by one agent becomes a tested frontend update by another, and two contradicting changes produce a question to me instead of an overwrite.

## PHASE 11: PLAIN-LANGUAGE VISIBILITY
1. The dashboard opens on what happened since I last looked and what needs me.
2. For each session show: what I asked, what the agent says it did, what git confirms, what I did not ask for, and what is unfinished.
3. Add a searchable timeline of changes, decisions and handoffs.
4. Show the size of each brief. Claim token or time savings only when the benchmark measured them.

Done when: someone who has not read the code can say what each agent did.

## PHASE 12: PRODUCT QUALITY
1. A new user gets value within five minutes: a guided init in plain words and no config file to write.
2. Every error says what to do next.
3. Hooks must not slow the agents: aim under 500 ms and measure it.
4. Test two agents writing at once, crash recovery and database upgrades. Add export and import of project memory.
5. Review security: secrets, hook command injection, commands coming from the repo, and the dashboard. Write what it does not protect against.
6. Write a quickstart, troubleshooting and privacy page. Check clean install and removal on macOS and Linux.

Done when: a developer who has never seen it follows the quickstart without my help.

## PHASE 13: MACOS MENU BAR APP
A native window onto the changehop core. Same database, same rules. Approval stays a human act. Built in steps 13a to 13e (SPEC.md, "Phase 13"); stop after each one.

Done when: the app is installed on a clean Mac and a person sets up a project, approves a real change and hands off to another agent without opening a terminal.

## NOT NOW
Team sync, accounts, cloud, payments and a custom vector store.
