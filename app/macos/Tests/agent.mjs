// Calls one MCP tool of `changehop mcp`, as an agent does. Usage: node agent.mjs <agent id> <tool> [JSON arguments]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const [id, tool, args = "{}"] = process.argv.slice(2);
const client = new Client({ name: "test", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../../../bin/changehop.js", import.meta.url)), "mcp"], cwd: process.cwd(), env: { ...process.env, CHANGEHOP_AGENT: id }, stderr: "inherit" }));
const answer = await client.callTool({ name: tool, arguments: JSON.parse(args) });
console.log(answer.content.map((c) => c.text).join("\n"));
await client.close();
