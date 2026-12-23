// Start changehop's MCP server exactly as each agent's written config says, and call ping.
// Usage: node scripts/ping-configs.mjs <repo> <path to @modelcontextprotocol/sdk/dist/esm>
import { readFileSync } from "node:fs";
import { join } from "node:path";
const [repo, sdk] = process.argv.slice(2);
const { Client } = await import(join(sdk, "client/index.js"));
const { StdioClientTransport } = await import(join(sdk, "client/stdio.js"));
let failed = 0;
for (const [agent, file] of [["Claude Code", ".mcp.json"], ["Cursor", ".cursor/mcp.json"], ["Antigravity", ".agents/mcp_config.json"]]) {
  try {
    const entry = JSON.parse(readFileSync(join(repo, file), "utf8")).mcpServers.changehop;
    const client = new Client({ name: "ping", version: "0" });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...entry.env }, cwd: entry.cwd ?? repo, stderr: "pipe" }));
    const text = (await client.callTool({ name: "ping", arguments: {} })).content[0].text;
    console.log(`${agent} (${file}): ${text.split("\n").slice(0, 2).join(" | ")}`);
    if (!text.startsWith("pong")) failed++;
    await client.close();
  } catch (e) {
    failed++;
    console.log(`${agent} (${file}): FAILED ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
