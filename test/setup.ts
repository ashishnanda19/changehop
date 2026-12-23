// Give git a fixed identity and keep the developer's own config out of tests.
process.env.GIT_AUTHOR_NAME = "bridge test";
process.env.GIT_AUTHOR_EMAIL = "test@bridge.invalid";
process.env.GIT_COMMITTER_NAME = "bridge test";
process.env.GIT_COMMITTER_EMAIL = "test@bridge.invalid";
process.env.GIT_CONFIG_NOSYSTEM = "1";
delete process.env.BRIDGE_AGENT;
delete process.env.BRIDGE_ROOT;
delete process.env.BRIDGE_WORKTREE;
delete process.env.CLAUDE_PROJECT_DIR;

// Approval keys go to a throwaway folder, never the developer's ~/.config/bridge.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.BRIDGE_KEYS_DIR = mkdtempSync(join(tmpdir(), "bridge-keys-"));

// Same filter as bin/bridge.js: hide node:sqlite's expected experimental warning.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
  const message = typeof warning === "string" ? warning : warning?.message;
  if (typeof message === "string" && message.includes("SQLite is an experimental feature")) return;
  return (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
} as typeof process.emitWarning;

// Tests never show real desktop notifications: `true` succeeds and does nothing.
process.env.BRIDGE_NOTIFY_COMMAND = "true";
