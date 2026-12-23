// Start changehop's MCP server exactly as each agent's written config says, and call ping.
// Usage: node scripts/ping-configs.mjs <repo> <path to @modelcontextprotocol/sdk/dist/esm>
import { readFileSync } from "node:fs";
import { join } from "node:path";
const [repo, sdk] = process.argv.slice(2);
const { Client } = await import(join(sdk, "client/index.js"));
const { StdioClientTransport } = await import(join(sdk, "client/stdio.js"));
/** changehop's entry from a written config: JSON mcpServers, or changehop's own marked [mcp_servers.changehop] block in TOML. */
function entryIn(file) {
  const text = readFileSync(file, "utf8");
  if (!file.endsWith(".toml")) return JSON.parse(text).mcpServers.changehop;
  const block = text.slice(text.indexOf("# changehop:start"), text.indexOf("# changehop:end"));
  const value = (key) => block.match(new RegExp(`^${key} = (.+)$`, "m"))?.[1];
  // changehop writes basic strings, which read as JSON; env is an inline table of them.
  const env = Object.fromEntries([...value("env").matchAll(/([A-Z_]+) = ("(?:[^"\\]|\\.)*")/g)].map((m) => [m[1], JSON.parse(m[2])]));
  return { command: JSON.parse(value("command")), args: JSON.parse(value("args")), env };
}
let failed = 0;
for (const [agent, file] of [["Claude Code", ".mcp.json"], ["Grok Build", ".cursor/mcp.json"], ["Grok Build terminal", ".grok/config.toml"], ["Antigravity", ".agents/mcp_config.json"]]) {
  try {
    const entry = entryIn(join(repo, file));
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
