import { SHARING } from "../core/memory.js";
import { cleanForTerminal } from "../core/plaintext.js";
import { relative } from "node:path";
import { withLegacyEnv } from "../core/location.js";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { BridgeError, describeError } from "../core/errors.js";
import { connectAgent, init, type ConnectResult, type InitResult } from "../core/init.js";
import { tomlString } from "../adapters/toml-config.js";
import { ALLOWABLE } from "../core/bounds.js";
import { ADAPTERS, adaptersFor, agentList, typedName } from "../adapters/index.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import * as commands from "./commands.js";

const HELP = `changehop ${CHANGEHOP_VERSION}: short, human-approved updates between coding agents

Usage: changehop <command>

Review changes (you, not your agents):
  pending                  What is waiting for your approval, in plain English
  show <id>                One change in full, including request and response shapes
  status                   What each agent is doing now, what is unfinished and what is blocked
  approve <id> [--over <id>] [--to all|a,b]
                           Approve a change so the agents it affects get it (asks to confirm).
                           --over: choose it over a change it contradicts. --to: who gets it
  send <id> <agent>        Send an approved change to an agent it was not sent to
  reject <id> [note...]    Reject a change; only its publisher sees it, with your note
  log [--status S] [--agent A] [--limit N]
                           Every change, newest first
  check [--frontend DIR] [--backend DIR]
                           Do the frontend's API calls match the backend? Wrong paths,
                           methods and field names, with file and line
  fit [branch|worktree ...] [--into <branch>]
                           Do your branches fit together? What breaks when they are merged
                           although git has no complaint, with file and line. Works in any git
                           project, without init. Exit 1 (breaks), 2 (look at it) or 0
  github add               The same check on GitHub: one comment on a pull request that breaks
                           another open one, in your own GitHub Actions. Writes one workflow
                           file; you commit it. Delete the file to turn it off
  commands [detect|set|remove]
                           Your own test, build and type-check commands: changehop suggests
                           them, runs only those you confirm. set <kind> "<command>"
                           [--in <folder>] [--timeout <seconds>]
  verify [--only <kind>]   Run your commands and say which changed files they do not
                           cover ("could not verify"). Exit 0, 1 (failed) or 2 (not all verified)
  run <agent> [<change>] [--timeout s] [--budget usd]
                           Start that agent's own CLI on an approved change, on its own
                           branch and worktree, then run your commands. Shows the plan
                           and its cost first, and asks. Never merges or pushes
  next <agent> ["task"]    Who goes on in this folder when another agent says it is done.
                           changehop tells you when it is; nothing starts by itself
  next [--tries n] [--timeout s]
                           See what is handed over, and start that agent with one yes, on
                           its own branch. If your commands fail there, it gets the error and
                           tries again, 4 tries at most. Then what it changed, what is proven
                           and what is not. Exit 0, 1 (not done) or 2 (nothing changed or not covered)
  next off                 No next step here
  fix [on|off]             When an agent says it is done and your commands fail, send the
                           failure back to its open session, 3 times at most (${ADAPTERS.filter((a) => a.wake).map((a) => a.displayName).join(", ")})
  job "task" [--step ...]  A whole job: the steps, who does each, one yes. Then the agents go
                           from step to step by themselves, on a branch of its own
                           --step "<agent> [in <folder>] [after <step>]: <what>"; without it
                           changehop asks. --minutes, --tries, --per-hour: limits.
                           --allow: ${ALLOWABLE.join(", ")}
  job [<n>]                How far it is, and at the end one page about everything
  job continue             Go on with a paused job where it was, after a restart for example
  job --on <computer> ...  The same on another computer of yours, reached with your own ssh:
                           "task" sends the code there and starts it, fetch brings the
                           branch of the job back
  job allow <step>         Take a step's work that waits because it needs more than you allowed
  job stop                 End it now. job clean <n>: remove its folders
  runs                     Every run changehop started, and how it went
  run --clean <run>        Remove a run's worktree and branch (kept if merged)
  mode [manual|automatic]  Manual (the default): nothing is sent or run without you.
                           Automatic: changehop approves ordinary changes and starts the
                           agents that receive them, but asks you about risky ones
  auto                     The log of every automatic decision
  stop                     Back to manual now, and stop every automatic run and next step
  undo <change>            Take back a change changehop approved automatically
  dashboard [--port N]     The same review in your browser, on this computer only,
                           with history, each agent's activity and your requirements
  app [unpair]             Is the changehop Mac app paired, so it can approve with your
                           fingerprint or Mac password? unpair takes that back
  phone [on | off | test]  An alert on your phone when something needs you, and approving there
                           with its face or fingerprint check. Off until you turn it on
                           (needs Tailscale, or --address and --port for your own network)
  phone unpair             Take the phone back, in every project
  accept                   Say the backend code as it is now needs no publishing, so changehop
                           stops warning about changes nobody published (asks to confirm)
  passphrase [set | off]   An optional approval passphrase: with it, a change counts as
                           approved only if approved with it, not by editing the database
  receipt [<number> | list] When an agent says it is done: what you asked, what it says, which of
                           your commands passed, files nothing you asked points to, and what
                           is not proven. changehop makes it by itself
  receipt on | off         Let your commands run after an agent says it is done (asks first)
  requests [--agent A]     What you asked each agent, what it says it did, what git confirms,
                           and work that matches no request
  request add --agent A "text"
                           Record something you asked an agent, when no hook captured it
  capture [on | off]       Capture what you ask each agent through its hooks (asks you first)
  handoff <agent> [--from A] [--task "..."]
                           A short brief for the next agent: what is built, the API map,
                           key files, decisions, unfinished work. Shown to you first
  decision add "text" [--why "..."] [--files a,b]
                           Record a decision the agents should keep, with its reason
  decision edit <id> "text" [--why "..."] | delete <id>
                           Correct a decision or take it out. One that came with a change is
                           replaced or hidden; the change itself keeps what it said
  decisions                The decision log: yours, and those in approved changes
  story                    The project in one place: what it is, what is built, decisions and why,
                           what did not work, what is left, each with where it comes from.
                           Every new session of any agent starts with its short form
  story search <words> | edit <id> "text" [--why "..."] | keep <id> | delete <id>
                           Search it, correct a line, say it is still right, or take it out
  story pin <id> | unpin <id> | add <about|built|decision> "text" [--why "..."]
                           Put a line into every session's start, or add one of your own
  memory [--all]           What the agents noted as they worked (goals, steps, decisions,
                           failed approaches, questions), with outdated ones marked
  memory search <words> | show <id> | edit <id> "text" [--why "..."] | keep <id> | delete <id>
                           Search, correct, confirm or delete a note
  memory brief [--agent A] [--task "..."]
                           Exactly what an agent's next session here starts with
  memory export [file] | import <file>
                           Keep a copy of the notes and decisions, or bring them to another
                           computer. Import shows what it would add, then asks
  learn                    What was built and decided before changehop came, from git, the
                           documents and (asked separately) what you typed in earlier chats.
                           Shown to you first; no agent gets a line before you say yes
  learn show | edit <id> "text" [--why "..."] | keep <id>... | delete <id>... | approve
                           Look again, correct, confirm, delete, or let the lines through
  learn ask                A message for your own agent, so that it writes such lines
  solo [on | off]          One agent at a time: every new session of any agent starts from
                           where the last one left off, with nothing to approve (asks first)
  delivery [on | off]      Hand approved updates to each agent through its hooks when a
                           session or task starts (on by default)
  notify [on | off | test] A desktop notification when a change is waiting (on by default)
  lanes                    Which folders belong to which agent (changehop.config.json),
                           and uncommitted edits in each agent's folders

Skills (Agent Skills from sources you approve):
  skills [--all]           Skills from your approved sources that fit this project: what each
                           does, where it comes from and which files it would add
  skills install <name> [--agents a,b] [--source N]
                           Copy one skill into the agents' skill folders, after you say yes.
                           Nothing in it is run
  skills agents            Which agent has which skill, and the skills used in its changes
  skills sources [add <git URL or folder> | remove <N>]
                           The sources you approved (adding one asks you to confirm)
  skills fetch             Download your git sources (with git only; nothing in them is run)

Set up:
  init                     Set changehop up in this git repository. The first time it asks a few
                           short questions. Safe to run again: it then only refreshes the files
  init --agents a,b        Without questions, for these agents: ${agentList()}
  init --yes | --guided    Without questions, for every supported agent | ask the questions again
  connect <id> [--name "Name"] [--no-rules]
                           Set up any other MCP agent: registers it, writes changehop's rules
                           to AGENTS.md and prints the MCP server entry to paste into it
  doctor                   Check the install, each agent's config, and whether each hook and
                           MCP server has actually run; says how to fix what is broken.
                           Changes nothing. Exit 0 (fine), 1 (broken) or 2 (not checked yet)
  remove                   Take changehop out of this folder (agent configs, hooks, rules);
                           asks before deleting its data
  uninstall                Take changehop out of every folder it set up, ask about data,
                           then remove the package (npm uninstall -g changehop)
  mcp                      Run the MCP server over stdio (your agents start this, not you)
  hook stop|prompt|edit|deliver|checkpoint|guard|wait --agent A [--surface P] --worktree DIR
                           Run by an agent's hooks: asks it once to publish or report its
                           work, records your prompts and its edits, and stops an edit once when
                           another agent is on the same file (agents run this, not you)
  help                     Show this help
`;

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  interactive?: boolean;
  /** stdin is a terminal (stdout may be a pipe). Pending changes are shown only then. Defaults to `interactive`. */
  terminalInput?: boolean;
  ask?: (question: string) => Promise<string>;
  /** Like `ask`, without echoing what is typed (for the approval passphrase). */
  askSecret?: (question: string) => Promise<string>;
  color?: boolean;
  untilStopped?: () => Promise<void>;
  /** All of stdin, for hooks. */
  readInput?: () => Promise<string>;
  /** Milliseconds since the program started, to time hooks. */
  elapsed?: () => number;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function askOnTerminal(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Read a line from the terminal without showing it. */
async function askSecretOnTerminal(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return askOnTerminal(question);
  process.stdout.write(question);
  return await new Promise<string>((resolve, reject) => {
    let typed = "";
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      fn();
    };
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return done(() => resolve(typed));
        if (ch === "\u0003") return done(() => reject(new BridgeError("Stopped. Nothing was changed.", "Run the command again when you are ready.")));
        if (ch === "\u007f" || ch === "\b") typed = [...typed].slice(0, -1).join("");
        else if (ch >= " ") typed += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

const defaultIo: Io = {
  out: (t) => process.stdout.write(t),
  err: (t) => process.stderr.write(t),
  cwd: process.cwd(),
  env: process.env,
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  terminalInput: Boolean(process.stdin.isTTY),
  ask: askOnTerminal,
  askSecret: askSecretOnTerminal,
  readInput: readStdin,
  elapsed: () => performance.now(),
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
};

function show(path: string, base: string): string {
  const rel = relative(base, path);
  return rel && !rel.startsWith("..") ? rel : path;
}

export function formatInit(result: InitResult): string {
  const lines: string[] = [];
  lines.push(
    result.databaseCreated
      ? `Set up changehop in ${result.root}`
      : `changehop was already set up in ${result.root}; refreshed the agent configs and rules.`,
  );
  if (result.worktree !== result.root) {
    lines.push(`This is a linked worktree (${result.worktree}); it shares the main checkout's database.`);
  }
  lines.push("");
  lines.push(
    `  database   ${show(result.dbPath, result.worktree)}${result.databaseCreated ? " (created)" : ""}${/[\\/]\.bridge[\\/]bridge\.db$/.test(result.dbPath) ? " (made by bridge, changehop's old name; it stays there and keeps working)" : ""}`,
  );
  const dataDir = /[\\/]\.bridge[\\/]bridge\.db$/.test(result.dbPath) ? ".bridge/" : ".changehop/";
  lines.push(`  .gitignore ${result.gitignore.action === "unchanged" ? `already ignores ${dataDir}` : `${result.gitignore.action}, now ignores ${dataDir}`}`);
  for (const f of result.files) {
    lines.push(`  ${show(f.path, result.worktree)} ${f.action}`);
  }
  lines.push("");
  lines.push(`Registered agents: ${result.adapters.map(typedName).join(", ")}`);
  lines.push("");
  lines.push("Next steps:");
  let n = 1;
  for (const adapter of result.adapters) {
    if (adapter.untested) lines.push(`  ${n++}. ${adapter.displayName}: untested. changehop has not been tried with a real ${adapter.displayName}; tell me what fails.`);
    for (const step of adapter.afterInstall) lines.push(`  ${n++}. ${adapter.displayName}: ${step}`);
  }
  lines.push(`  ${n}. Each agent should answer "pong" and name itself. If not, the reply says what to fix.`);
  if (result.sharingOff) lines.push("", SHARING.off);
  lines.push("");
  lines.push("The agent configs contain absolute paths to this copy of changehop and to Node.");
  lines.push("If you move either, or create a new git worktree, run `changehop init` again there.");
  return lines.join("\n") + "\n";
}

/** What `changehop connect` did, and the MCP entry for the person to paste into the agent. */
function formatConnect(r: ConnectResult): string {
  const env = { CHANGEHOP_AGENT: r.id, CHANGEHOP_WORKTREE: r.worktree };
  const json = JSON.stringify({ changehop: { command: r.launch.command, args: r.launch.args, env } }, null, 2);
  const toml = [
    "[mcp_servers.changehop]",
    `command = ${tomlString(r.launch.command)}`,
    `args = [${r.launch.args.map(tomlString).join(", ")}]`,
    `env = { CHANGEHOP_AGENT = ${tomlString(r.id)}, CHANGEHOP_WORKTREE = ${tomlString(r.worktree)} }`,
  ].join("\n");
  const lines = [`changehop registered the agent "${r.id}" (${r.name}).`];
  if (r.init.databaseCreated) lines.push(`  Database created at ${show(r.init.dbPath, r.worktree)}`);
  for (const f of r.files) lines.push(`  ${show(f.path, r.worktree)} ${f.action} (changehop's rules; many agents read this file)`);
  lines.push(
    "",
    `Add changehop to ${r.name}'s MCP settings. Most agents take a local (stdio) server in this JSON form, under "mcpServers":`,
    "",
    json,
    "",
    "If it takes TOML:",
    "",
    toml,
    "",
    "Or, as a command and its environment:",
    `  ${[r.launch.command, ...r.launch.args].map((w) => (/\s/.test(w) ? JSON.stringify(w) : w)).join(" ")}`,
    `  CHANGEHOP_AGENT=${r.id} CHANGEHOP_WORKTREE=${r.worktree}`,
    "",
    `Then ask it: "call the changehop ping tool". It should answer "pong" and name itself as ${r.id}.`,
    ...(r.files.length ? [] : [`It needs changehop's rules to know when to call changehop: with --no-rules, put them where ${r.name} reads instructions (run \`changehop connect ${r.id}\` without it to see them in AGENTS.md).`]),
    "",
    `What ${r.name} does not get, because changehop knows none of its hooks:`,
    "  - no reminder to publish when it stops;",
    "  - updates only when it calls get_updates (the rules tell it to, at the start of each task), not handed over by a hook;",
    "  - no capture of what you ask it;",
    "  - changehop cannot tell its shell from yours, so `changehop approve` cannot refuse it. An approval passphrase (`changehop passphrase set`) still protects approvals.",
    "To support it fully, add an adapter for it: see ADAPTERS.md.",
  );
  return lines.join("\n") + "\n";
}

function parse<const T extends Record<string, { type: "string"; multiple?: boolean } | { type: "boolean" }>>(args: string[], options: T = {} as T) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw new BridgeError((err as Error).message, "Run `changehop help` to see the commands and their options.");
  }
}

function noArgs(command: string, rest: string[]): void {
  if (rest.length > 0) {
    throw new BridgeError(`\`changehop ${command}\` takes no arguments (got: ${rest.join(" ")}).`, "Run `changehop help` to see the commands.");
  }
}

/** Run one CLI command and return the process exit code. */
export async function main(argv: string[], partial: Io = defaultIo): Promise<number> {
  const io: Required<Omit<Io, "untilStopped" | "elapsed">> = {
    env: process.env,
    interactive: false,
    ask: async () => "",
    askSecret: async () => "",
    readInput: async () => "",
    color: false,
    ...partial,
    terminalInput: partial.terminalInput ?? partial.interactive ?? false,
  };
  // Agents wrote some of what is printed: no control codes but changehop's own colours (core/plaintext.ts).
  const { out, err, ask, askSecret } = io;
  io.out = (t) => out(cleanForTerminal(t));
  io.err = (t) => err(cleanForTerminal(t));
  io.ask = (q) => ask(cleanForTerminal(q));
  io.askSecret = (q) => askSecret(cleanForTerminal(q));
  // Old agent configs (from bridge, before the rename) pass BRIDGE_* variables.
  if (partial.env) io.env = withLegacyEnv({ ...partial.env });
  else withLegacyEnv(process.env);
  const cmdIo: commands.CommandIo = {
    out: io.out,
    cwd: io.cwd,
    env: io.env,
    interactive: io.interactive,
    terminalInput: io.terminalInput,
    ask: io.ask,
    askSecret: io.askSecret,
    color: io.color,
    ...(partial.untilStopped ? { untilStopped: partial.untilStopped } : {}),
  };
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case undefined:
      case "help":
      case "--help":
      case "-h":
        io.out(HELP);
        return 0;
      case "--version":
      case "-v":
        io.out(`${CHANGEHOP_VERSION}\n`);
        return 0;
      case "init": {
        const { positionals, values } = parse(rest, { agents: { type: "string" }, yes: { type: "boolean" }, guided: { type: "boolean" } });
        noArgs("init", positionals);
        const adapters = values.agents === undefined ? undefined : adaptersFor(values.agents.split(",").map((x) => x.trim()).filter(Boolean));
        if (adapters?.length === 0) throw new BridgeError("`--agents` needs at least one agent id.", `For example: changehop init --agents ${ADAPTERS.map(typedName).join(",")}`);
        const { guidedInit, wantsGuide } = await import("./setup.js");
        if (!adapters && wantsGuide(cmdIo, values)) {
          await guidedInit(cmdIo);
          return 0;
        }
        io.out(formatInit(init({ cwd: io.cwd, env: io.env, ...(adapters ? { adapters } : {}) })));
        return 0;
      }
      case "commands": {
        const { commands: projectCommands } = await import("./verify.js");
        await projectCommands(cmdIo, rest);
        return 0;
      }
      case "verify": {
        const { verify } = await import("./verify.js");
        return verify(cmdIo, rest);
      }
      case "receipt": {
        const { receipt } = await import("./receipt.js");
        await receipt(cmdIo, parse(rest).positionals);
        return 0;
      }
      case "job": {
        const { positionals, values } = parse(rest, { step: { type: "string", multiple: true }, minutes: { type: "string" }, tries: { type: "string" }, "per-hour": { type: "string" }, allow: { type: "string" }, on: { type: "string" } });
        const { job } = await import("./job.js");
        return await job(cmdIo, positionals, values);
      }
      case "job-run": {
        const { jobRun } = await import("./job.js");
        await jobRun(cmdIo, rest);
        return 0;
      }
      case "next-run": {
        const { nextRun } = await import("./next.js");
        return await nextRun(cmdIo, rest);
      }
      case "receipt-run": {
        const { receiptRun } = await import("./receipt.js");
        receiptRun(cmdIo, rest);
        return 0;
      }
      case "run": {
        const { run } = await import("./run.js");
        return await run(cmdIo, rest);
      }
      case "next": {
        const { positionals, values } = parse(rest, { timeout: { type: "string" }, tries: { type: "string" } });
        const { next } = await import("./next.js");
        return await next(cmdIo, positionals, values);
      }
      case "fix": {
        const { fix } = await import("./fix.js");
        await fix(cmdIo, parse(rest).positionals);
        return 0;
      }
      case "mode": {
        const { mode } = await import("./auto.js");
        await mode(cmdIo, rest);
        return 0;
      }
      case "auto": {
        noArgs("auto", rest);
        const { autoLog } = await import("./auto.js");
        autoLog(cmdIo);
        return 0;
      }
      case "stop": {
        noArgs("stop", rest);
        const { stop } = await import("./auto.js");
        stop(cmdIo);
        return 0;
      }
      case "undo": {
        const { undo } = await import("./auto.js");
        await undo(cmdIo, rest);
        return 0;
      }
      case "remove": {
        noArgs("remove", rest);
        const { remove } = await import("./install.js");
        await remove(cmdIo);
        return 0;
      }
      case "doctor": {
        noArgs("doctor", rest);
        const { runDoctor } = await import("./doctor.js");
        return runDoctor(cmdIo);
      }
      case "uninstall": {
        noArgs("uninstall", rest);
        const { uninstall } = await import("./install.js");
        await uninstall(cmdIo);
        return 0;
      }
      case "auto-run": {
        // Internal: started in the background by an automatic approval.
        const { autoRunCommand } = await import("./auto.js");
        return await autoRunCommand(cmdIo, rest);
      }
      case "runs": {
        noArgs("runs", rest);
        const { runs } = await import("./run.js");
        runs(cmdIo);
        return 0;
      }
      case "connect": {
        const { positionals, values } = parse(rest, { name: { type: "string" }, "no-rules": { type: "boolean" } });
        if (positionals.length !== 1) throw new BridgeError("`changehop connect <id>` needs one agent id.", "For example: changehop connect my-agent --name \"My Agent\".");
        io.out(formatConnect(connectAgent({ cwd: io.cwd, env: io.env, id: positionals[0]!, name: values.name, rules: !values["no-rules"] })));
        return 0;
      }
      case "mcp": {
        noArgs("mcp", rest);
        const { runStdioServer } = await import("../mcp/server.js");
        await runStdioServer(io.cwd, io.env);
        return 0;
      }
      case "pending":
        noArgs("pending", rest);
        commands.pending(cmdIo);
        return 0;
      case "show":
        commands.show(cmdIo, parse(rest).positionals);
        return 0;
      case "approve": {
        const { positionals, values } = parse(rest, { over: { type: "string" }, to: { type: "string" } });
        await commands.approve(cmdIo, positionals, values);
        return 0;
      }
      case "send":
        await commands.send(cmdIo, parse(rest).positionals);
        return 0;
      case "status": {
        noArgs("status", rest);
        const { status } = await import("./status.js");
        status(cmdIo);
        return 0;
      }
      case "reject": {
        const { positionals, values } = parse(rest, { note: { type: "string" } });
        const args = values.note ? [...positionals, values.note] : positionals;
        commands.reject(cmdIo, args);
        return 0;
      }
      case "log": {
        const { positionals, values } = parse(rest, { status: { type: "string" }, agent: { type: "string" }, limit: { type: "string" } });
        noArgs("log", positionals);
        commands.log(cmdIo, values);
        return 0;
      }
      case "check": {
        const { positionals, values } = parse(rest, { frontend: { type: "string" }, backend: { type: "string" } });
        noArgs("check", positionals);
        return commands.check(cmdIo, values);
      }
      case "fit": {
        const { positionals, values } = parse(rest, { into: { type: "string" } });
        const { fit } = await import("./fit.js");
        return fit(cmdIo, positionals, values.into);
      }
      case "github": {
        const { github } = await import("./github.js");
        return await github(cmdIo, parse(rest).positionals);
      }
      case "app": {
        const { app } = await import("./app.js");
        return await app(cmdIo, parse(rest).positionals);
      }
      case "phone": {
        const { positionals, values } = parse(rest, { address: { type: "string" }, port: { type: "string" } });
        const { phone } = await import("./phone.js");
        return await phone(cmdIo, positionals, values);
      }
      case "phone-serve": {
        noArgs("phone-serve", rest);
        const { phoneServe } = await import("./phone.js");
        await phoneServe(cmdIo);
        return 0;
      }
      case "accept":
        noArgs("accept", rest);
        await commands.accept(cmdIo);
        return 0;
      case "hook": {
        const { positionals, values } = parse(rest, { agent: { type: "string" }, surface: { type: "string" }, worktree: { type: "string" } });
        const event = positionals[0];
        if (positionals.length !== 1 || (event !== "stop" && event !== "prompt" && event !== "edit" && event !== "deliver" && event !== "checkpoint" && event !== "guard" && event !== "wait") || !values.agent || !values.worktree) {
          throw new BridgeError("Usage: changehop hook stop|prompt|edit|deliver|checkpoint|guard --agent <id> [--surface <program>] --worktree <dir>.", "Agents run this from the hooks changehop installs; run `changehop init` again to rewrite them.");
        }
        const { runHook } = await import("./hook.js");
        const reply = await runHook({ event, agent: values.agent, surface: values.surface, worktree: values.worktree, input: await io.readInput(), env: io.env, elapsed: event === "wait" ? undefined : partial.elapsed });
        // The hook that waits speaks through stderr and its exit code.
        if (event === "wait") {
          if (reply) io.err(`${reply}\n`);
          return reply ? (adaptersFor([values.agent])[0]!.wake?.exitCode ?? 0) : 0;
        }
        io.out(reply);
        return 0;
      }
      case "capture": {
        const { positionals } = parse(rest);
        const { capture } = await import("./work.js");
        await capture(cmdIo, positionals);
        return 0;
      }
      case "request": {
        const { positionals, values } = parse(rest, { agent: { type: "string" } });
        const { requestAdd } = await import("./work.js");
        requestAdd(cmdIo, positionals, values.agent);
        return 0;
      }
      case "requests": {
        const { positionals, values } = parse(rest, { agent: { type: "string" } });
        noArgs("requests", positionals);
        const { requests } = await import("./work.js");
        requests(cmdIo, values.agent);
        return 0;
      }
      case "handoff": {
        const { positionals, values } = parse(rest, { from: { type: "string" }, task: { type: "string" } });
        const { handoff } = await import("./context.js");
        await handoff(cmdIo, positionals, values);
        return 0;
      }
      case "decision": {
        const { positionals, values } = parse(rest, { why: { type: "string" }, files: { type: "string" } });
        const { decision } = await import("./context.js");
        await decision(cmdIo, positionals, values);
        return 0;
      }
      case "memory": {
        const { positionals, values } = parse(rest, { why: { type: "string" }, all: { type: "boolean" }, yes: { type: "boolean" }, agent: { type: "string" }, task: { type: "string" } });
        const { memory } = await import("./memory.js");
        await memory(cmdIo, positionals, values);
        return 0;
      }
      case "story": {
        const { positionals, values } = parse(rest, { why: { type: "string" }, yes: { type: "boolean" } });
        const { story } = await import("./projectstory.js");
        await story(cmdIo, positionals, values);
        return 0;
      }
      case "learn": {
        const { positionals, values } = parse(rest, { why: { type: "string" } });
        const { learn } = await import("./learn.js");
        await learn(cmdIo, positionals, values);
        return 0;
      }
      case "solo": {
        const { solo } = await import("./memory.js");
        await solo(cmdIo, rest);
        return 0;
      }
      case "decisions": {
        noArgs("decisions", rest);
        const { decisions } = await import("./context.js");
        decisions(cmdIo);
        return 0;
      }
      case "delivery": {
        const { positionals } = parse(rest);
        const { delivery } = await import("./work.js");
        await delivery(cmdIo, positionals);
        return 0;
      }
      case "notify": {
        commands.notify(cmdIo, parse(rest).positionals);
        return 0;
      }
      case "passphrase": {
        const { positionals } = parse(rest);
        await commands.passphrase(cmdIo, positionals);
        return 0;
      }
      case "lanes":
        noArgs("lanes", rest);
        commands.lanes(cmdIo);
        return 0;
      case "skills": {
        const { positionals, values } = parse(rest, { all: { type: "boolean" }, agents: { type: "string" }, source: { type: "string" } });
        const { skills } = await import("./skills.js");
        return await skills(cmdIo, positionals, values as { all?: boolean; agents?: string; source?: string });
      }
      case "dashboard": {
        const { positionals, values } = parse(rest, { port: { type: "string" } });
        noArgs("dashboard", positionals);
        await commands.dashboard(cmdIo, values);
        return 0;
      }
      default:
        throw new BridgeError(`Unknown command "${command}".`, "Run `changehop help` to see the commands.");
    }
  } catch (err) {
    io.err(describeError(err) + "\n");
    if (io.env.CHANGEHOP_DEBUG && err instanceof Error && !(err instanceof BridgeError)) {
      io.err((err.stack ?? "") + "\n");
    }
    return 1;
  }
}
