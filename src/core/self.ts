import { fileURLToPath } from "node:url";

/**
 * Absolute path of bin/bridge.js. Works from both src/core (tests) and
 * dist/core (built), since both sit two levels below the package root.
 */
export function bridgeBinPath(): string {
  return fileURLToPath(new URL("../../bin/bridge.js", import.meta.url));
}

/** How an agent should start the bridge MCP server. */
export interface LaunchCommand {
  command: string;
  args: string[];
}

export function defaultLaunch(): LaunchCommand {
  // Use the Node that ran `bridge init`, not whatever `node` is on the
  // agent's PATH, which may be older than 22.13.
  return { command: process.execPath, args: [bridgeBinPath(), "mcp"] };
}
