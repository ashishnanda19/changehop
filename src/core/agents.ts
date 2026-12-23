import { BridgeError } from "./errors.js";
import { now, type Db } from "./db.js";

export interface AgentRecord {
  id: string;
  displayName: string;
  registeredAt: string;
  lastSeenAt: string | null;
}

interface AgentRow {
  id: string;
  display_name: string;
  registered_at: string;
  last_seen_at: string | null;
}

function toRecord(row: AgentRow): AgentRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
  };
}

/** Add an agent, or refresh its display name if it is already registered. */
export function registerAgent(db: Db, id: string, displayName: string): void {
  db.prepare(
    `INSERT INTO agents (id, display_name, registered_at) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name`,
  ).run(id, displayName, now());
}

export function listAgents(db: Db): AgentRecord[] {
  const rows = db.prepare("SELECT * FROM agents ORDER BY rowid").all() as unknown as AgentRow[];
  return rows.map(toRecord);
}

export function markSeen(db: Db, id: string): void {
  db.prepare("UPDATE agents SET last_seen_at = ? WHERE id = ?").run(now(), id);
}

/**
 * Check the CHANGEHOP_AGENT value an MCP server was started with. A typo here
 * would silently create a second identity that never gets updates, so an
 * unknown or missing name is always an error.
 */
export function resolveAgent(db: Db, name: string | undefined): AgentRecord {
  const known = listAgents(db);
  const knownList = known.map((a) => a.id).join(", ") || "none yet";

  if (!name || name.trim() === "") {
    throw new BridgeError(
      "CHANGEHOP_AGENT is not set, so changehop does not know which agent is calling.",
      `Run \`changehop init\` in the repository to rewrite the agent configs, or add "CHANGEHOP_AGENT" to the env of the changehop server in your MCP config. Known agents: ${knownList}.`,
    );
  }
  const match = known.find((a) => a.id === name);
  if (!match) {
    const caseOnly = known.find((a) => a.id.toLowerCase() === name.toLowerCase());
    const hint = caseOnly ? ` Did you mean "${caseOnly.id}"? Names are case-sensitive.` : "";
    throw new BridgeError(
      `CHANGEHOP_AGENT is "${name}", which is not a registered agent.${hint}`,
      `Set CHANGEHOP_AGENT to one of: ${knownList}, in the env of the changehop server in your MCP config. Running \`changehop init\` rewrites the configs for you.`,
    );
  }
  return match;
}
