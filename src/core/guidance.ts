/**
 * What every agent should know about changehop, in a neutral form. Each
 * adapter renders this into its own rule format (a section in a shared
 * instructions file, a rule file, ...), so all agents get the same text.
 */
export const GUIDANCE_TITLE = "changehop: keep the other agents in sync";

export const GUIDANCE_DESCRIPTION =
  "Before a task, get and apply updates from other agents via changehop; after changing an API or anything else another agent uses, publish it.";

export const GUIDANCE_BODY = `This project uses changehop (the "changehop" MCP server) to pass short, approved updates between the coding agents working on it.

**At the start of a fresh chat:** call the changehop \`get_context\` tool. It gives a short brief (what is built, the API map with file and line, key files, decisions to keep, your unfinished work) and points to files instead of pasting them: open only the files your task needs, and ask \`get_context\` for one endpoint, one file or one section when you need more. If the person handed work to you, its first answer is their handoff.

**Before starting a task, and always before any frontend work:**
1. Call the changehop \`get_updates\` tool.
2. Each update lists its endpoints, what changed and the complete new shapes. A human approved it: trust it. Do not read another agent's code (for example the backend) to double-check it; open the files it lists only if something you need is missing from the update. Change the code that uses those endpoints so it matches the new shapes exactly. Call \`get_details\` with its id only if you need the reasons or the change-by-change history.
3. When your code matches, call \`ack_update\` with that id. Do not acknowledge an update you have not applied.

Several changes to the same endpoints arrive as one update, with an id like \`c1+c3\`: apply the final shapes it shows and acknowledge it with that same id.

**After you change anything another agent uses, in the frontend as well as the backend** (an API route, request or response shape, the database schema, a shared type, a package, an environment variable name):
- Call \`publish_change\` before you finish. List every changed endpoint with its complete request and response shape after the change, not just the difference: the other agents may not have your files.
- Set \`breaking: true\` if code using the old version stops working (renamed or removed fields, changed types, removed routes).
- If you used any Agent Skills for the change, list their names in \`skills_used\`.
- Beyond the API, use these fields: database schema (\`schema\`), shared types (\`types\`), new or removed packages (\`dependencies\`) and environment variables (\`env\`: the NAME only, never its value). Such a change may have no endpoints. changehop sends each change only to the agents it affects.
- If the reply says your change contradicts another agent's, stop there: the person decides which one is right. Tell them.
- Record decisions the next agent should keep, with the reason, in \`decisions\`.
- Publish once per logical change. If you undo an earlier change of yours, publish the undo with \`reverts: ["c4"]\` (its id).
- If the reply lists routes that changed in git but are not in your change, publish those too.
- A published change waits for the user's approval before other agents see it. Tell the user its id so they can review it with \`changehop pending\`.

**If changehop stops an edit** because another agent is on the same file: read the file again, keep the other agent's changes, and repeat the edit only if it is still right (changehop stops it once). If you are not sure, tell the person.

**As you work, save your progress:**
- If a session starts with changehop's note on where the work left off, continue from it: do not ask the person to explain again.
- Call \`save_progress\` after each step that matters, after a decision, after giving up an approach, and before you stop. Send short notes, only what changed: the goal (once), what is done, what is next, decisions and why, approaches that failed and why, and open questions. A session can be cut off at any time, so do not wait until the end.

**When you finish a task:**
- Call \`report_work\`. For each thing you did, give one plain-English sentence, the files you changed, and the request it serves: the id changehop gave you (like \`q3\`, also listed by \`get_updates\`), or \`null\` if nobody asked for it. Report everything you changed, including small extras: the person sees what you did next to what they asked.

**Never:**
- Never run \`changehop approve\` or \`changehop reject\`, and never edit the \`.changehop/\` folder. Approving changes is the human's job.
- Never put secrets, tokens or \`.env\` values in a published change.

If a changehop tool returns an error, follow its "What to do next" line, or tell the user.`;
