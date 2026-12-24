// Calls one MCP tool of `changehop mcp`, as an agent does. Usage: node agent.mjs <agent id> <tool> [JSON arguments]
// With CHANGEHOP_TEST_CONFIG (a JSON file with mcpServers) it starts the server exactly as that file says.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [id, tool, args = "{}"] = process.argv.slice(2);
const client = new Client({ name: "test", version: "1" });
const config = process.env.CHANGEHOP_TEST_CONFIG;
const server = config
  ? JSON.parse(readFileSync(config, "utf8")).mcpServers.changehop
  : { command: process.execPath, args: [fileURLToPath(new URL("../../../bin/changehop.js", import.meta.url)), "mcp"], env: { CHANGEHOP_AGENT: id } };
await client.connect(new StdioClientTransport({ command: server.command, args: server.args, cwd: process.cwd(), env: { ...process.env, ...server.env }, stderr: "inherit" }));
const answer = await client.callTool({ name: tool, arguments: JSON.parse(args) });
console.log(answer.content.map((c) => c.text).join("\n"));
await client.close();
