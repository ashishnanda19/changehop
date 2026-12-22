# bridge — Vision and Plan

## END PRODUCT

One control room for a developer running Claude Code, Cursor, Antigravity and other agents on one project. It shows in plain English what each agent did and why, compared with what I asked for. Agents get short, relevant updates from each other instead of full history. Important changes wait for my approval.

Later features, in order:
1. Plain-language dashboard
2. API contract check
3. File ownership per agent
4. A third agent
5. Skill suggestions, installed only after asking me
6. Our own memory or vector store, only if SQLite is not enough

It must work with any agent through a neutral format plus a small adapter per agent. Keep version 1 small, but do not block these.

## PLAN FOR VERSION 1

1. **Foundation:** project setup, database, ping tool, `bridge init`, demo app, README. Done when both agents can call ping.
2. **Tools:** publish_change, get_updates, get_details, ack_update and agent rules. Done when Cursor picks up a renamed field without my explanation.
3. **Approval:** CLI with plain-English pending list, approve, reject, log. Done when a rejected change never reaches Cursor.
4. **Less noise:** check claims against git diff, warn about unpublished routes, merge repeated changes, drop reverted ones, never cut a breaking change. Done when only the final shape arrives.
5. **EVAL.md:** 5 frontend tasks, each with and without bridge, recording tokens, success and manual fixes.

## HOW TO WORK

- Do one step at a time.
- Write tests, run them, commit, and update PROGRESS.md.
- Then stop, tell me how to try it, and wait for "continue".
- Decide small technical questions yourself and record them in DECISIONS.md.
- Ask me only if a choice changes what the product does, adds cost, deletes data or is hard to undo.
