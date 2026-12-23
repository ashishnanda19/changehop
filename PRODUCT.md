# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One developer running several coding agents (today Claude Code on the backend and Grok Build, formerly Cursor, on the frontend) on one git repository. They review what the agents changed, locally, in a browser window next to their terminal and editor, usually between agent tasks. Their job: understand each change in plain English, decide whether it may reach the other agents, and check it against what they asked for.

## Product Purpose
changehop passes short, human-approved updates between coding agents so each agent gets what it needs instead of the whole history. The long-term goal is one control room that shows, in plain English, what each agent did and why, compared with what the developer asked for. Success: the developer can understand and approve a change without reading code, and agents need fewer corrections.

## Positioning
Every update between agents passes a human, and the human sees it in plain English next to the requirement it was meant to meet. It works with any agent through a neutral format plus a small adapter per agent.

## Operating Context
- Local only: a Node CLI (`changehop`), a stdio MCP server per agent, and a SQLite database in the repository's main checkout (`.changehop/changehop.db`). No accounts, no telemetry, no cloud.
- The developer approves in the terminal (`changehop pending`, `show`, `approve`, `reject`, `log`) or, from Feature 1, in the dashboard (`changehop dashboard`, bound to 127.0.0.1).
- Agents have shell access, so anything they could run or fetch is treated as reachable by them.

## Capabilities and Constraints
- Changes (ids like `c12`) are pending, approved, rejected or superseded. Earlier pending versions are merged into the newest as drafts; changes with no net effect are dropped.
- Nothing reaches another agent without human approval. Agents must never be able to approve or reject.
- Never store secrets or `.env` values. Errors say what to do next. Every feature has tests.
- Requirements are recorded and linked to changes by the developer only (decided 2026-12-22). Agents do not see or set them.
- Dashboard approval: the dashboard starts only from an interactive terminal that is not an agent's shell, prints a one-time secret link, and only that browser session may approve or reject, each time after confirming "I have read this change" (decided 2026-12-22). This is not a full security boundary.
- Code (request and response shapes, files, commits) stays hidden unless the developer opens it.
- Terminology: change, pending, approved, rejected, superseded, draft (merged into a newer change), dropped (no net change), breaking, update (what an agent receives), acknowledge (an agent applied an update), requirement.

## Brand Commitments
Name: `changehop`, lower case. Voice: plain English, short sentences, no jargon beyond the terms above; errors end with "What to do next".

## Evidence on Hand
Demo app in `demo/`; stand-in evaluation results in `EVAL.md` and `eval/standin/`. No user testimonials or usage data exist; do not invent any.

## Product Principles
1. A human decides; the tool makes deciding fast and safe.
2. Plain English first; code only on request.
3. Never hide a breaking change to save space.
4. Local and quiet: no accounts, no telemetry, nothing leaves the machine.
5. Neutral core, small adapter per agent.

## Accessibility & Inclusion
WCAG 2.2 AA baseline: keyboard operable, visible focus, sufficient contrast, meaning never carried by colour alone (for example "BREAKING" is written, not only red).
