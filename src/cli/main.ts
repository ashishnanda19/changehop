import { relative } from "node:path";
import { BridgeError, describeError } from "../core/errors.js";
import { init, type InitResult } from "../core/init.js";
import { BRIDGE_VERSION } from "../core/version.js";

const HELP = `bridge ${BRIDGE_VERSION}: short, human-approved updates between coding agents

Usage: bridge <command>

Commands:
  init       Set bridge up in this git repository (safe to run again)
  mcp        Run the MCP server over stdio (your agents start this, not you)
  help       Show this help

Coming in later steps: pending, show, approve, reject, log.
`;

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: string;
}

const defaultIo: Io = {
  out: (t) => process.stdout.write(t),
  err: (t) => process.stderr.write(t),
  cwd: process.cwd(),
};

function show(path: string, base: string): string {
  const rel = relative(base, path);
  return rel && !rel.startsWith("..") ? rel : path;
}

export function formatInit(result: InitResult): string {
  const lines: string[] = [];
  lines.push(
    result.databaseCreated
      ? `Set up bridge in ${result.root}`
      : `bridge was already set up in ${result.root}; refreshed the agent configs.`,
  );
  if (result.worktree !== result.root) {
    lines.push(`This is a linked worktree (${result.worktree}); it shares the main checkout's database.`);
  }
  lines.push("");
  lines.push(`  database   ${show(result.dbPath, result.worktree)}${result.databaseCreated ? " (created)" : ""}`);
  lines.push(`  .gitignore ${result.gitignore.action === "unchanged" ? "already ignores .bridge/" : `${result.gitignore.action}, now ignores .bridge/`}`);
  for (const f of result.files) {
    lines.push(`  ${show(f.path, result.worktree)} ${f.action}`);
  }
  lines.push("");
  lines.push(`Registered agents: ${result.adapters.map((a) => a.id).join(", ")}`);
  lines.push("");
  lines.push("Next steps:");
  let n = 1;
  for (const adapter of result.adapters) {
    for (const step of adapter.afterInstall) lines.push(`  ${n++}. ${adapter.displayName}: ${step}`);
  }
  lines.push(`  ${n}. Each agent should answer "pong" and name itself. If not, the reply says what to fix.`);
  lines.push("");
  lines.push("The agent configs contain absolute paths to this copy of bridge and to Node.");
  lines.push("If you move either, or create a new git worktree, run `bridge init` again there.");
  return lines.join("\n") + "\n";
}

/** Run one CLI command and return the process exit code. */
export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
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
        io.out(`${BRIDGE_VERSION}\n`);
        return 0;
      case "init":
        if (rest.length > 0) {
          throw new BridgeError(`\`bridge init\` takes no arguments (got: ${rest.join(" ")}).`, "Run `bridge init` from inside your repository.");
        }
        io.out(formatInit(init({ cwd: io.cwd })));
        return 0;
      case "mcp": {
        const { runStdioServer } = await import("../mcp/server.js");
        await runStdioServer(io.cwd);
        return 0;
      }
      default:
        throw new BridgeError(`Unknown command "${command}".`, "Run `bridge help` to see the commands.");
    }
  } catch (err) {
    io.err(describeError(err) + "\n");
    if (process.env.BRIDGE_DEBUG && err instanceof Error && !(err instanceof BridgeError)) {
      io.err((err.stack ?? "") + "\n");
    }
    return 1;
  }
}
