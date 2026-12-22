import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { listAgents, markSeen, resolveAgent, type AgentRecord } from "../core/agents.js";
import { openDatabase, type Db } from "../core/db.js";
import { describeError } from "../core/errors.js";
import { currentBranch } from "../core/git.js";
import { resolveLocation, type Location } from "../core/location.js";
import { BRIDGE_VERSION } from "../core/version.js";

/** Everything a tool needs: who is calling and where the shared data is. */
export interface ToolContext {
  db: Db;
  agent: AgentRecord;
  location: Location;
}

/**
 * The server starts even when setup is wrong (missing BRIDGE_AGENT, no
 * database, ...). Every tool then returns the setup error, so the agent can
 * show the person what to fix instead of the server silently failing.
 */
export type Setup = { ok: true; ctx: ToolContext } | { ok: false; error: string };

export interface ServerEnv {
  BRIDGE_AGENT?: string | undefined;
  BRIDGE_ROOT?: string | undefined;
  BRIDGE_WORKTREE?: string | undefined;
  CLAUDE_PROJECT_DIR?: string | undefined;
}

export function setUp(cwd: string, env: ServerEnv): Setup {
  let db: Db | undefined;
  try {
    const location = resolveLocation(cwd, env);
    db = openDatabase(location.dbPath);
    const agent = resolveAgent(db, env.BRIDGE_AGENT);
    return { ok: true, ctx: { db, agent, location } };
  } catch (err) {
    db?.close();
    return { ok: false, error: describeError(err) };
  }
}

function text(body: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: body }], ...(isError ? { isError: true } : {}) };
}

function withContext(setup: Setup, run: (ctx: ToolContext) => string): () => CallToolResult {
  return () => {
    if (!setup.ok) return text(setup.error, true);
    try {
      markSeen(setup.ctx.db, setup.ctx.agent.id);
      return text(run(setup.ctx));
    } catch (err) {
      return text(describeError(err), true);
    }
  };
}

export function pingText(ctx: ToolContext): string {
  const others = listAgents(ctx.db).filter((a) => a.id !== ctx.agent.id);
  const otherLines = others.length
    ? others.map((a) => `  - ${a.id} (${a.displayName}): ${a.lastSeenAt ? `last seen ${a.lastSeenAt}` : "not connected yet"}`)
    : ["  - none registered"];
  return [
    `pong: bridge ${BRIDGE_VERSION} is connected.`,
    `You are: ${ctx.agent.id} (${ctx.agent.displayName})`,
    `Repo root: ${ctx.location.root}`,
    `Your checkout: ${ctx.location.worktree} (branch ${currentBranch(ctx.location.worktree)})`,
    `Shared database: ${ctx.location.dbPath}`,
    "Other agents:",
    ...otherLines,
  ].join("\n");
}

export function createServer(setup: Setup): McpServer {
  const server = new McpServer({ name: "bridge", version: BRIDGE_VERSION });

  server.registerTool(
    "ping",
    {
      title: "Ping bridge",
      description:
        "Check that bridge is connected. Returns which agent you are, the repo root bridge sees, your checkout and branch, the shared database, and the other agents.",
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    withContext(setup, pingText),
  );

  return server;
}

/** Entry point for `bridge mcp`: serve over stdio until the client disconnects. */
export async function runStdioServer(cwd = process.cwd(), env: ServerEnv = process.env): Promise<void> {
  const setup = setUp(cwd, env);
  if (!setup.ok) {
    // stdout belongs to the MCP protocol; diagnostics go to stderr.
    process.stderr.write(`[bridge] setup problem, every tool will report it:\n${setup.error}\n`);
  }
  const server = createServer(setup);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  server.server.onclose = () => {
    if (setup.ok) setup.ctx.db.close();
  };
}
