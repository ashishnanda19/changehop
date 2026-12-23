import { ADAPTERS, adaptersFor } from "../adapters/index.js";
import type { FileChange } from "../adapters/types.js";
import { listAgents } from "../core/agents.js";
import { openDatabase } from "../core/db.js";
import { BridgeError } from "../core/errors.js";
import { resolveLocation } from "../core/location.js";
import { defaultLaunch } from "../core/self.js";
import { captureEnabled, checkoutChanges, recordRequest, setCapture, workView, type AgentWork, type RequestView } from "../core/work.js";
import { deliveryEnabled, setDelivery } from "../core/delivery.js";
import { personCanSee, requirePerson, withDb, type CommandIo } from "./commands.js";
import { localTime, makeStyle, type Style } from "./format.js";

const yes = (answer: string) => /^\s*y(es)?\s*$/i.test(answer);

function shownFiles(changes: FileChange[], worktree: string): string {
  const touched = changes.filter((f) => f.action !== "unchanged").map((f) => f.path.replace(worktree + "/", ""));
  return touched.length ? touched.join(", ") : "nothing (already set)";
}

/** `bridge capture [on|off]`: consent to capturing prompts through the agents' hooks. */
export async function capture(io: CommandIo, args: string[]): Promise<void> {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && action !== "on" && action !== "off")) {
    throw new BridgeError(`Unknown \`bridge capture\` arguments: ${args.join(" ")}.`, "Use `bridge capture`, `bridge capture on` or `bridge capture off`.");
  }
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const on = captureEnabled(db);
    if (action === undefined) {
      io.out(
        on
          ? "Capture is on: bridge records what you ask each agent, and the files its edit hooks see, in .bridge/bridge.db on this computer. Turn it off with `bridge capture off`.\n"
          : "Capture is off. bridge records only the requests you type with `bridge request add`. Turn it on with `bridge capture on`.\n",
      );
      return;
    }
    requirePerson(io, `capture ${action}`, action === "on" ? "turn on capturing what you ask the agents" : "turn capturing off");
    const agents = ADAPTERS.filter((a) => a.capture && listAgents(db).some((r) => r.id === a.id));
    if (action === "on") {
      io.out(
        [
          "With capture on, each agent's hooks send bridge:",
          "  - every prompt you give the agent, which bridge stores as a request (secrets are removed first);",
          "  - the path of each file the agent edits.",
          "Everything stays in .bridge/bridge.db on this computer. Nothing is sent anywhere.",
          `Hooks are added for ${agents.map((a) => a.displayName).join(", ")} in ${location.worktree}. Run \`bridge capture on\` in other worktrees too, or \`bridge init\` there.`,
          "",
        ].join("\n"),
      );
      if (!yes(await io.ask("Turn capture on? [y/N] "))) {
        io.out(`Nothing changed. Capture is ${on ? "on" : "off"}.\n`);
        return;
      }
      setCapture(db, true);
      const files = agents.flatMap((a) => a.capture!.install({ worktree: location.worktree, launch: defaultLaunch() }));
      io.out(`Capture is on. Updated: ${shownFiles(files, location.worktree)}. Restart the agents if they do not pick the hooks up.\n`);
      return;
    }
    if (!yes(await io.ask("Turn capture off and remove the prompt and edit hooks here? Requests already recorded are kept. [y/N] "))) {
      io.out(`Nothing changed. Capture is ${on ? "on" : "off"}.\n`);
      return;
    }
    setCapture(db, false);
    const files = agents.flatMap((a) => a.capture!.remove(location.worktree));
    io.out(`Capture is off. Updated: ${shownFiles(files, location.worktree)}. Hooks left in other worktrees record nothing now.\n`);
  } finally {
    db.close();
  }
}

/** `bridge request add --agent A "text"`: record what the person asked, by hand. */
export function requestAdd(io: CommandIo, args: string[], agent: string | undefined): void {
  const [sub, ...words] = args;
  if (sub !== "add") throw new BridgeError("Usage: bridge request add --agent <id> \"what you asked\".", "Use `bridge requests` to list them.");
  if (!agent) throw new BridgeError("`bridge request add` needs --agent.", `For example: bridge request add --agent ${ADAPTERS[0]!.id} "Add a nickname field to users".`);
  adaptersFor([agent]);
  const text = words.join(" ").trim();
  if (!text) throw new BridgeError("`bridge request add` needs the text of the request.", `For example: bridge request add --agent ${agent} "Add a nickname field to users".`);
  const location = resolveLocation(io.cwd, io.env);
  withDb(io, (db) => {
    const q = recordRequest(db, { agentId: agent, worktree: location.worktree, text, source: "typed" });
    const name = listAgents(db).find((a) => a.id === agent)?.displayName ?? agent;
    io.out(`Recorded ${q!.id} for ${name}${q!.redacted ? " (something that looked like a secret was removed)" : ""}. ${name} sees it in get_updates and reports against it with report_work.\n`);
  });
}

function fileList(files: Array<{ path: string; confirmed: boolean | null }>, s: Style): string {
  return files.map((f) => (f.confirmed === false ? `${f.path} ${s.yellow("(git shows no change)")}` : f.path)).join(", ");
}

export function formatRequests(view: AgentWork[], unattributed: Map<string, string[]>, s: Style): string {
  const lines: string[] = [];
  const shown = view.filter((a) => a.requests.length || a.unasked.length);
  if (!shown.length) {
    return "No requests recorded yet. Turn on `bridge capture on` to record what you ask each agent, or add one with `bridge request add --agent <id> \"text\"`.\n";
  }
  for (const a of shown) {
    lines.push(s.bold(a.name));
    if (a.flags.length) {
      for (const f of a.flags) lines.push(`  ${s.red("!")} ${f.text}`);
      lines.push("");
    }
    for (const q of a.requests.slice(0, 10)) {
      lines.push(`  ${s.bold(q.id)}  "${q.text}"  ${s.dim(`${localTime(q.createdAt)}, ${q.source === "hook" ? "captured" : "typed by you"}${q.redacted ? ", a secret was removed" : ""}`)}`);
      lines.push(`    ${a.name} says:${q.items.length ? "" : s.dim(" nothing reported for it yet")}`);
      for (const it of q.items) lines.push(`      - ${it.did}${it.files.length ? s.dim(` (${fileList(it.files, s)})`) : ""}`);
      lines.push(`    Git confirms: ${gitLine(q)}`);
      lines.push("");
    }
  }
  for (const [worktree, files] of unattributed) {
    if (files.length) lines.push(s.yellow(`Changed in ${worktree}, and bridge cannot tell by whom (several agents work there, and no edit hook saw these): ${files.join(", ")}`), "");
  }
  return lines.join("\n") + "\n";
}

function gitLine(q: RequestView): string {
  if (q.gitChanged === null) return "bridge could not compare this request with git.";
  if (!q.gitChanged.length) return "no file changed after it.";
  const mine = q.shared ? `${q.attributed.length ? q.attributed.join(", ") : "none"} by this agent's edits` : q.gitChanged.join(", ");
  return `${mine} changed after it${q.shared ? "" : " (by this agent, or by you)"}.`;
}

/** `bridge requests`: per agent, what was asked, what it says it did, and what git shows. */
export function requests(io: CommandIo, agent: string | undefined): void {
  withDb(io, (db) => {
    let view = workView(db);
    if (agent) {
      adaptersFor([agent]);
      view = view.filter((a) => a.agentId === agent);
    }
    const s = makeStyle(io.color);
    if (!personCanSee(io)) {
      // What the person asked one agent is not for the others: show the flags, not the prompts.
      const n = view.reduce((sum, a) => sum + a.requests.length, 0);
      const flags = view.flatMap((a) => a.flags.filter((f) => f.kind !== "no-work"));
      io.out(
        `${n === 1 ? "1 request is" : `${n} requests are`} recorded. What the person asked is hidden here, because this looks like a coding agent's shell, or it has no terminal on its input. The person can run \`bridge requests\` in a terminal.\n` +
          flags.map((f) => `  ${s.red("!")} ${f.text}\n`).join(""),
      );
      return;
    }
    const worktrees = [...new Set(view.flatMap((a) => a.requests.map((q) => q.worktree)))];
    const unattributed = new Map(worktrees.map((w) => [w, checkoutChanges(db, w).unattributed]));
    io.out(formatRequests(view, unattributed, s));
  });
}

/** `bridge delivery [on|off]`: hand approved updates to the agents through their hooks. */
export async function delivery(io: CommandIo, args: string[]): Promise<void> {
  const [action, ...extra] = args;
  if (extra.length || (action !== undefined && action !== "on" && action !== "off")) {
    throw new BridgeError(`Unknown \`bridge delivery\` arguments: ${args.join(" ")}.`, "Use `bridge delivery`, `bridge delivery on` or `bridge delivery off`.");
  }
  const location = resolveLocation(io.cwd, io.env);
  const db = openDatabase(location.dbPath);
  try {
    const on = deliveryEnabled(db);
    if (action === undefined) {
      io.out(
        on
          ? "Delivery is on: when an agent starts a session or a task, its hook hands it the approved updates it has not applied yet, so it does not have to remember to ask. The hook reads only the session id, never your prompt. Turn it off with `bridge delivery off`.\n"
          : "Delivery is off: agents get approved updates only when they call get_updates. Turn it on with `bridge delivery on`.\n",
      );
      return;
    }
    requirePerson(io, `delivery ${action}`, action === "on" ? "turn delivery on" : "turn delivery off");
    const agents = ADAPTERS.filter((a) => a.deliver && listAgents(db).some((r) => r.id === a.id));
    const question =
      action === "on"
        ? `Add delivery hooks for ${agents.map((a) => a.displayName).join(", ")} in ${location.worktree}? [y/N] `
        : "Turn delivery off and remove the delivery hooks here? Agents then get updates only when they call get_updates. [y/N] ";
    if (!yes(await io.ask(question))) {
      io.out(`Nothing changed. Delivery is ${on ? "on" : "off"}.\n`);
      return;
    }
    setDelivery(db, action === "on");
    const files = agents.flatMap((a) => (action === "on" ? a.deliver!.install({ worktree: location.worktree, launch: defaultLaunch() }) : a.deliver!.remove(location.worktree)));
    io.out(
      action === "on"
        ? `Delivery is on. Updated: ${shownFiles(files, location.worktree)}. Restart the agents if they do not pick the hooks up.\n`
        : `Delivery is off. Updated: ${shownFiles(files, location.worktree)}. Hooks left in other worktrees deliver nothing now.\n`,
    );
  } finally {
    db.close();
  }
}
