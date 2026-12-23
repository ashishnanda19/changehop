// Phase 5 "done when": a new agent can be added with one adapter file and no core changes.
// A copy of the built changehop gets one new adapter file and nothing else; that copy must
// set the agent up, serve it over MCP, pass it approved changes and run its deliver hook.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { makeRepo } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const clients: Client[] = [];

beforeAll(() => {
  if (!existsSync(join(ROOT, "dist/cli/main.js"))) throw new Error("dist/ is missing. Run `npm test` (it builds first) or `npm run build`.");
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

/** The whole adapter for a made-up agent, "Nova": its MCP config file, its rules file and a deliver hook. */
const NOVA = `
import { join } from "node:path";
import { GUIDANCE_BODY } from "../core/guidance.js";
import { hookCommand, listAt, objectAt, setKey, str, updateJsonFile, withEntry } from "./hooks.js";
import { upsertMcpServer } from "./json-config.js";
import { upsertSection } from "./text-files.js";

const hooksFile = (worktree) => join(worktree, ".nova", "hooks.json");
const deliverHooks = (worktree, entry) =>
  updateJsonFile(hooksFile(worktree), worktree, (config, shown) => {
    const hooks = objectAt(config.hooks, '"hooks"', shown);
    return { ...config, hooks: setKey(hooks, "taskStart", withEntry(listAt(hooks.taskStart, '"hooks.taskStart"', shown), "deliver", entry)) };
  });

export default {
  id: "nova",
  displayName: "Nova",
  order: 90,
  install: ({ worktree, launch }) => [
    upsertMcpServer(join(worktree, ".nova", "mcp.json"), "changehop", { ...launch, env: { CHANGEHOP_AGENT: "nova", CHANGEHOP_WORKTREE: worktree } }, worktree),
    upsertSection(join(worktree, "NOVA.md"), GUIDANCE_BODY, worktree),
  ],
  afterInstall: ["Open this folder in Nova."],
  skills: { install: ".nova/skills", reads: [".nova/skills"] },
  deliver: {
    install: ({ worktree, launch }) => [deliverHooks(worktree, { command: hookCommand(launch, "deliver", "nova", worktree) })],
    remove: (worktree) => [deliverHooks(worktree, null)],
    session: (input) => str(input.task),
    reply: (text) => JSON.stringify(text ? { context: text } : {}),
  },
};
`;

/** A copy of the built changehop with one more file: dist/adapters/nova.js. */
function bridgeWithNova(): string {
  const copy = mkdtempSync(join(tmpdir(), "changehop-copy-"));
  for (const part of ["bin", "dist", "assets", "package.json"]) if (existsSync(join(ROOT, part))) cpSync(join(ROOT, part), join(copy, part), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
  writeFileSync(join(copy, "dist", "adapters", "nova.js"), NOVA);
  return copy;
}

function run(copy: string, cwd: string, args: string[], input?: string) {
  const r = spawnSync(process.execPath, [join(copy, "bin", "changehop.js"), ...args], { cwd, input, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CHANGEHOP_NOTIFY_COMMAND: "true", CHANGEHOP_STATE_DIR: process.env.CHANGEHOP_STATE_DIR ?? "" } });
  return { code: r.status, out: r.stdout + r.stderr };
}

describe("done when: a new agent needs one adapter file and no core changes", () => {
  it("a copy of changehop with only nova.js added sets Nova up, serves it, and delivers it approved changes", async () => {
    const copy = bridgeWithNova();
    const repo = makeRepo();

    expect(run(copy, repo, ["help"]).out).toContain("nova");
    const init = run(copy, repo, ["init", "--agents", "claude-code,nova"]);
    expect(init.code, init.out).toBe(0);
    expect(init.out).toContain("Nova: Open this folder in Nova.");
    expect(readFileSync(join(repo, "NOVA.md"), "utf8")).toContain("get_updates");

    // Nova starts the server exactly as its config says.
    const entry = JSON.parse(readFileSync(join(repo, ".nova", "mcp.json"), "utf8")).mcpServers.changehop;
    const client = new Client({ name: "nova", version: "0" });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH ?? "", ...entry.env }, stderr: "pipe" }));
    clients.push(client);
    const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text;
    expect(await call("ping")).toMatch(/Nova/);

    // Another agent publishes; the person approves; Nova gets it both ways.
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    const c = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: "Users now have fullName instead of name.", reason: "Full names.", endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string }", breaking: true }], files: ["backend/app.js"] },
    ).change;
    approveChange(db, c.seq);
    db.close();
    expect(await call("get_updates")).toContain("c1");

    const hook = JSON.parse(readFileSync(join(repo, ".nova", "hooks.json"), "utf8")).hooks.taskStart[0].command as string;
    const delivered = spawnSync("sh", ["-c", hook], { input: JSON.stringify({ task: "t1" }), encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    expect(JSON.parse(delivered.stdout).context).toContain("c1");
  });
});
