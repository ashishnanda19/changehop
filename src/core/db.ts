import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BridgeError } from "./errors.js";

export type Db = DatabaseSync;

/**
 * Schema migrations, applied in order. Never edit a shipped migration;
 * add a new one. PRAGMA user_version records how many have run.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE agents (
     id            TEXT PRIMARY KEY,
     display_name  TEXT NOT NULL,
     registered_at TEXT NOT NULL,
     last_seen_at  TEXT
   ) STRICT;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** How long a write waits for another process before giving up. */
export const BUSY_TIMEOUT_MS = 5_000;

export interface OpenOptions {
  /** Create the file if it is missing. Only `bridge init` does this. */
  create?: boolean;
}

export function openDatabase(dbPath: string, options: OpenOptions = {}): Db {
  if (!existsSync(dbPath)) {
    if (!options.create) {
      throw new BridgeError(
        `bridge is not set up for this repository (no database at ${dbPath}).`,
        "Run `bridge init` in the repository, then restart your agents.",
      );
    }
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  let db: Db;
  try {
    db = new DatabaseSync(dbPath);
  } catch (err) {
    throw new BridgeError(
      `Could not open the bridge database at ${dbPath}: ${(err as Error).message}`,
      "Check that the file is readable and writable. If it is damaged, move it aside and run `bridge init` again.",
    );
  }

  // Wait for other processes instead of failing at once, then use WAL so
  // readers never block the writer. Two agents plus the CLI share this file.
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db, dbPath);
  return db;
}

function userVersion(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

export function migrate(db: Db, dbPath = "the database"): void {
  if (userVersion(db) === SCHEMA_VERSION) return;

  // IMMEDIATE takes the write lock up front, so two processes starting at
  // once cannot both run the same migration.
  db.exec("BEGIN IMMEDIATE;");
  try {
    const current = userVersion(db);
    if (current > SCHEMA_VERSION) {
      throw new BridgeError(
        `${dbPath} was written by a newer version of bridge (schema ${current}, this bridge understands ${SCHEMA_VERSION}).`,
        "Update bridge to the latest version, then try again.",
      );
    }
    for (let i = current; i < SCHEMA_VERSION; i++) {
      db.exec(MIGRATIONS[i]!);
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function now(): string {
  return new Date().toISOString();
}
