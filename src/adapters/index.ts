import { claudeCode } from "./claude-code.js";
import { cursor } from "./cursor.js";
import type { AgentAdapter } from "./types.js";

/** Version 1 supports exactly these two agents. */
export const ADAPTERS: readonly AgentAdapter[] = [claudeCode, cursor];

export type { AgentAdapter } from "./types.js";
