import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { listAgents, markSeen, registerAgent, resolveAgent } from "../src/core/agents.js";
import { openDatabase, SCHEMA_VERSION } from "../src/core/db.js";
import { BridgeError } from "../src/core/errors.js";
import { tempDir } from "./helpers.js";

function freshDb() {
  return join(tempDir(), ".changehop", "changehop.db");
}

describe("openDatabase", () => {
  it("refuses to create a database unless asked, and says to run init", () => {
    expect(() => openDatabase(freshDb())).toThrow(/changehop init/);
  });

  it("creates the database in WAL mode at the current schema", () => {
    const db = openDatabase(freshDb(), { create: true });
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    db.close();
  });

  it("can be opened again without re-running migrations", () => {
    const path = freshDb();
    openDatabase(path, { create: true }).close();
    const db = openDatabase(path);
    expect(listAgents(db)).toEqual([]);
    db.close();
  });

  it("refuses a database from a newer changehop", () => {
    const path = freshDb();
    openDatabase(path, { create: true }).close();
    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => openDatabase(path)).toThrow(/Update changehop/);
  });

  it("lets two connections write to the same file", () => {
    const path = freshDb();
    const a = openDatabase(path, { create: true });
    const b = openDatabase(path);
    registerAgent(a, "claude-code", "Claude Code");
    registerAgent(b, "cursor", "Cursor");
    expect(listAgents(a).map((x) => x.id)).toEqual(["claude-code", "cursor"]);
    a.close();
    b.close();
  });
});

describe("agents", () => {
  it("registers agents idempotently and tracks last seen", () => {
    const db = openDatabase(freshDb(), { create: true });
    registerAgent(db, "cursor", "Cursor");
    registerAgent(db, "cursor", "Cursor");
    expect(listAgents(db)).toHaveLength(1);
    expect(listAgents(db)[0]!.lastSeenAt).toBeNull();
    markSeen(db, "cursor");
    expect(listAgents(db)[0]!.lastSeenAt).toMatch(/^\d{4}-/);
    db.close();
  });

  it("resolves a known agent", () => {
    const db = openDatabase(freshDb(), { create: true });
    registerAgent(db, "cursor", "Cursor");
    expect(resolveAgent(db, "cursor").displayName).toBe("Cursor");
    db.close();
  });

  it("rejects a missing CHANGEHOP_AGENT with a next step", () => {
    const db = openDatabase(freshDb(), { create: true });
    registerAgent(db, "cursor", "Cursor");
    expect(() => resolveAgent(db, undefined)).toThrow(BridgeError);
    expect(() => resolveAgent(db, "  ")).toThrow(/CHANGEHOP_AGENT is not set[\s\S]*changehop init/);
    db.close();
  });

  it("rejects an unknown name and spots a case typo", () => {
    const db = openDatabase(freshDb(), { create: true });
    registerAgent(db, "cursor", "Cursor");
    registerAgent(db, "claude-code", "Claude Code");
    expect(() => resolveAgent(db, "Cursor")).toThrow(/Did you mean "cursor"/);
    expect(() => resolveAgent(db, "copilot")).toThrow(/one of: cursor, claude-code/);
    db.close();
  });
});
