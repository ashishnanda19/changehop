/** What the page says about the download and the agents, in one place. test/site.test.ts checks it. */

const VERSION = "0.7.0";
export const REPO = "https://github.com/ashishnanda19/changehop";

export const RELEASE = {
  version: VERSION,
  dmg: `${REPO}/releases/download/v${VERSION}/changehop-${VERSION}.dmg`,
  bytes: 3_223_035,
  sha256: "f320c0d671a491b01627f282b0fced5376e76c76c867140d043bb91bb4838618",
  macos: "macOS 14",
  node: "22.13",
};

export const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export interface Agent {
  id: string;
  name: string;
  /** When an approved change reaches it, as its adapter in src/adapters sets it up. */
  hears: string;
  /** Tried with real changes in the real app. The page's questions say which are not. */
  tested: boolean;
}

export const AGENTS: Agent[] = [
  { id: "claude-code", name: "Claude Code", hears: "Told at your next prompt", tested: true },
  { id: "antigravity", name: "Antigravity", hears: "Told before its next step", tested: true },
  { id: "cursor", name: "Cursor (Grok Build)", hears: "Told after its next tool call", tested: false },
  { id: "codex", name: "Codex", hears: "Told at your next prompt", tested: false },
  { id: "other", name: "Any other MCP agent", hears: "Joins with one command", tested: false },
];
