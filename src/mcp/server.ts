import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { listAgents, markSeen, resolveAgent, type AgentRecord } from "../core/agents.js";
import { decideAutomatically } from "../core/auto.js";
import { publishChange, publishInputSchema } from "../core/changes.js";
import { ackUpdate, getDetails, getUpdates } from "../core/updates.js";
import { openDatabase, type Db } from "../core/db.js";
import { cleanDeep } from "../core/plaintext.js";
import { describeError } from "../core/errors.js";
import { currentBranch } from "../core/git.js";
import { resolveLocation, type Location } from "../core/location.js";
import { projectDirHints } from "../adapters/index.js";
import { CHANGEHOP_VERSION } from "../core/version.js";
import { readerHasFiles } from "../core/diffcheck.js";
import { formatAck, formatDetails, formatOpenRequests, formatProgress, formatPublished, formatReport, formatSuggested, formatUpdates } from "./format.js";
import { openRequests, reportInputSchema, reportWork } from "../core/work.js";
import { contextInputSchema, getContext, handoffWaiting } from "../core/context.js";
import { suggestInputSchema, suggestPast } from "../core/past.js";
import { progressInputSchema, saveProgress } from "../core/memory.js";
import { ensurePhone } from "../core/phoneprocess.js";

/** Everything a tool needs: who is calling and where the shared data is. */
export interface ToolContext {
  db: Db;
  agent: AgentRecord;
  location: Location;
}

/**
 * The server starts even when setup is wrong (missing CHANGEHOP_AGENT, no
 * database, ...). Every tool then returns the setup error, so the agent can
 * show the person what to fix instead of the server silently failing.
 */
export type Setup = { ok: true; ctx: ToolContext } | { ok: false; error: string };

export interface ServerEnv {
  CHANGEHOP_AGENT?: string | undefined;
  CHANGEHOP_ROOT?: string | undefined;
  CHANGEHOP_WORKTREE?: string | undefined;
  /** Anything else the agent sets; adapters may read it (AgentAdapter.projectDir). */
  [name: string]: string | undefined;
}

export function setUp(cwd: string, env: ServerEnv): Setup {
  let db: Db | undefined;
  try {
    const location = resolveLocation(cwd, env, projectDirHints(env));
    db = openDatabase(location.dbPath);
    const agent = resolveAgent(db, env.CHANGEHOP_AGENT);
    return { ok: true, ctx: { db, agent, location } };
  } catch (err) {
    db?.close();
    return { ok: false, error: describeError(err) };
  }
}

export function pingText(ctx: ToolContext): string {
  const others = listAgents(ctx.db).filter((a) => a.id !== ctx.agent.id);
  const otherLines = others.length
    ? others.map((a) => `  - ${a.id} (${a.displayName}): ${a.lastSeenAt ? `last seen ${a.lastSeenAt}` : "not connected yet"}`)
    : ["  - none registered"];
  return [
    `pong: changehop ${CHANGEHOP_VERSION} is connected.`,
    `You are: ${ctx.agent.id} (${ctx.agent.displayName})`,
    `Repo root: ${ctx.location.root}`,
    `Your checkout: ${ctx.location.worktree} (branch ${currentBranch(ctx.location.worktree)})`,
    `Shared database: ${ctx.location.dbPath}`,
    "Other agents:",
    ...otherLines,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

interface ToolDef {
  tool: Tool;
  run: (ctx: ToolContext, args: Record<string, unknown>) => string;
}

function jsonSchema(schema: z.ZodType): Tool["inputSchema"] {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  return rest as Tool["inputSchema"];
}

const idSchema = z
  .object({
    id: z.union([z.string(), z.number()]).describe('The update id from get_updates, e.g. "c12" or "c3+c5".'),
  })
  .strict();

export const TOOLS: ToolDef[] = [
  {
    tool: {
      name: "ping",
      title: "Ping changehop",
      description:
        "Check that changehop is connected. Returns which agent you are, the repo root changehop sees, your checkout and branch, the shared database, and the other agents.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx) => pingText(ctx),
  },
  {
    tool: {
      name: "publish_change",
      title: "Publish an API change",
      description:
        "Tell the other agents about a change they may depend on, in the frontend or the backend: API routes, request or response shapes, database schema, shared types, packages, or environment variable names (never values). " +
        "Call it after making such a change. Give the complete shapes after the change, because the reader may not have your files. " +
        "A human approves the change before other agents see it, and changehop sends it only to the agents it affects.",
      inputSchema: jsonSchema(publishInputSchema),
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) =>
      formatPublished(
        publishChange(
          {
            db: ctx.db,
            agentId: ctx.agent.id,
            worktree: ctx.location.worktree,
            root: ctx.location.root,
            decide: (change) => decideAutomatically(ctx.db, change, { root: ctx.location.root, worktree: ctx.location.worktree, env: process.env }),
          },
          args,
        ),
      ),
  },
  {
    tool: {
      name: "get_updates",
      title: "Get updates from other agents",
      description:
        "List approved changes from other agents that you have not acknowledged yet, breaking changes first. " +
        "Each update gives the endpoints, what changed since the version you had and the complete new shapes; trust them instead of re-reading other agents' code. " +
        "Repeated changes to the same endpoints are merged into one update with an id like c1+c3; changes that were undone are skipped. " +
        "Call it before starting a task, and always before frontend work. For each update: update your code, then ack_update with the same id. Call get_details only for the reasons or full history.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx) =>
      (handoffWaiting(ctx.db, ctx.agent.id) ? "The person handed work to you: call get_context first.\n\n" : "") +
      formatUpdates(getUpdates(ctx.db, ctx.agent.id), ctx.agent.id, (change) => readerHasFiles(ctx.location.worktree, change)) +
      formatOpenRequests(openRequests(ctx.db, ctx.agent.id, ctx.location.worktree)),
  },
  {
    tool: {
      name: "get_context",
      title: "Get the project brief",
      description:
        "A short brief to start work from: branch and commit, what is built, the API map from the code (method, path, file:line, response shape), key files with line counts, decisions to keep and why, and your unfinished work. " +
        "It points to files and lines instead of pasting code: open only the files you need. " +
        "Call it at the start of a fresh chat (if the person handed work to you, the first call returns their handoff). " +
        "Ask for more with endpoint (e.g. \"POST /api/orders\": where it is, its shapes, who calls it), file (e.g. \"backend/store.js\"), or section (api, files, decisions, work, changes, past). Give task to put the matching routes and files first.",
      inputSchema: jsonSchema(contextInputSchema),
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) => getContext({ db: ctx.db, root: ctx.location.root, worktree: ctx.location.worktree, agentId: ctx.agent.id }, args),
  },
  {
    tool: {
      name: "get_details",
      title: "Get one change in full",
      description:
        "Return one update in full: what changed and why, every endpoint with its complete final request and response shape, files, branch and commit. Accepts an id like c3 or c1+c3.",
      inputSchema: jsonSchema(idSchema),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run: (ctx, args) => formatDetails(getDetails(ctx.db, ctx.agent.id, args.id), ctx.agent.id),
  },
  {
    tool: {
      name: "ack_update",
      title: "Mark an update as handled",
      description:
        "Mark an update as handled after your code matches it, using the id from get_updates (e.g. c3 or c1+c3). It then no longer appears in get_updates. Do not acknowledge an update you have not applied.",
      inputSchema: jsonSchema(idSchema),
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) => formatAck(ackUpdate(ctx.db, ctx.agent.id, args.id)),
  },
  {
    tool: {
      name: "report_work",
      title: "Report what you did",
      description:
        "When you finish a task, say what you did and which of the person's requests each change serves. " +
        "Each item: one plain-English sentence (did), the files you changed for it, and the request id it serves (like q3; get_updates lists your open requests), or null if nobody asked for it. " +
        "Report everything you changed, including small extras. The person sees it next to what they asked and what git shows changed.",
      inputSchema: jsonSchema(reportInputSchema),
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) => formatReport(reportWork({ db: ctx.db, agentId: ctx.agent.id, worktree: ctx.location.worktree }, args)),
  },
  {
    tool: {
      name: "save_progress",
      title: "Save your progress",
      description:
        "Save short notes so the next session (yours or another agent's) does not start from zero, even if this one is cut off. " +
        "Call it after each step that matters, after a decision, after giving up an approach, and before you stop. All fields are optional; send only what changed: " +
        "goal (once per piece of work), done, next (replaces your last list), decisions with why, failed (what you tried and why it did not work), questions, files, finished. " +
        "One sentence each. Never include secrets or .env values.",
      inputSchema: jsonSchema(progressInputSchema),
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) => formatProgress(saveProgress({ db: ctx.db, agentId: ctx.agent.id, worktree: ctx.location.worktree }, args)),
  },
  {
    tool: {
      name: "suggest_past",
      title: "Suggest lines about the project's past",
      description: "Only when the person pastes a request from `changehop learn ask`: what was built and decided before changehop came, each line with its source. The person checks every line.",
      inputSchema: jsonSchema(suggestInputSchema),
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    run: (ctx, args) => formatSuggested(suggestPast({ db: ctx.db, agentId: ctx.agent.id, root: ctx.location.root, worktree: ctx.location.worktree }, args)),
  },
];

const INSTRUCTIONS =
  "changehop passes short, human-approved updates between the coding agents on this repo. " +
  "Before a task (always before frontend work), call get_updates; apply each update (it has the new shapes and files; get_details has the reasons), then ack_update. " +
  "After changing an API route, request or response, or a table, shared type, package or environment variable name another agent uses, call publish_change with the complete new shapes (if it undoes an earlier change of yours, list that id in reverts). " +
  "At the start of a fresh chat, call get_context for a short brief of the project (it points to files; open only those you need). " +
  "When you finish a task, call report_work: what you did, the files, and the request each change serves. " +
  "As you work, call save_progress with short notes (goal, done, next, decisions and why, failed approaches, questions), so the next session can continue without the person explaining again. " +
  "Never run `changehop approve` or `changehop reject`; approval is the human's job.";

function text(body: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: body }], ...(isError ? { isError: true } : {}) };
}

/** Run one tool call. Every failure becomes a tool error that says what to do next. */
export function callTool(setup: Setup, name: string, args: unknown): CallToolResult {
  const def = TOOLS.find((t) => t.tool.name === name);
  if (!def) {
    return text(
      `There is no changehop tool called "${name}".\nWhat to do next: use one of ${TOOLS.map((t) => t.tool.name).join(", ")}.`,
      true,
    );
  }
  if (!setup.ok) return text(setup.error, true);
  try {
    markSeen(setup.ctx.db, setup.ctx.agent.id);
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? (cleanDeep(args) as Record<string, unknown>) : {};
    return text(def.run(setup.ctx, safeArgs));
  } catch (err) {
    return text(describeError(err), true);
  }
}

export function createServer(setup: Setup): Server {
  // The low-level Server is used on purpose: McpServer validates input
  // itself and returns raw zod errors, but changehop must name the missing
  // field and say what to do next.
  const server = new Server({ name: "changehop", version: CHANGEHOP_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS.map((t) => t.tool) }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    callTool(setup, request.params.name, request.params.arguments ?? {}),
  );
  return server;
}

/** Entry point for `changehop mcp`: serve over stdio until the client disconnects. */
export async function runStdioServer(cwd = process.cwd(), env: ServerEnv = process.env): Promise<void> {
  const setup = setUp(cwd, env);
  if (!setup.ok) {
    // stdout belongs to the MCP protocol; diagnostics go to stderr.
    process.stderr.write(`[changehop] setup problem, every tool will report it:\n${setup.error}\n`);
  }
  if (setup.ok) ensurePhone(env, setup.ctx.location.root);
  const server = createServer(setup);
  await server.connect(new StdioServerTransport());
  server.onclose = () => {
    if (setup.ok) setup.ctx.db.close();
  };
}
