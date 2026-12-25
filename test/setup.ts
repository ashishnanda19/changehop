// Give git a fixed identity and keep the developer's own config out of tests.
process.env.GIT_AUTHOR_NAME = "changehop test";
process.env.GIT_AUTHOR_EMAIL = "test@changehop.invalid";
process.env.GIT_COMMITTER_NAME = "changehop test";
process.env.GIT_COMMITTER_EMAIL = "test@changehop.invalid";
process.env.GIT_CONFIG_NOSYSTEM = "1";
delete process.env.CHANGEHOP_AGENT;
delete process.env.CHANGEHOP_ROOT;
delete process.env.CHANGEHOP_WORKTREE;
delete process.env.CLAUDE_PROJECT_DIR;

// Approval keys go to a throwaway folder, never the developer's ~/.config/changehop.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.CHANGEHOP_KEYS_DIR = mkdtempSync(join(tmpdir(), "changehop-keys-"));
// The list of set-up projects goes there too, never the developer's ~/.changehop.
process.env.CHANGEHOP_STATE_DIR = mkdtempSync(join(tmpdir(), "changehop-state-"));
for (const key of Object.keys(process.env)) if (key.startsWith("BRIDGE_")) delete process.env[key];

// Same filter as bin/changehop.js: hide node:sqlite's expected experimental warning.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
  const message = typeof warning === "string" ? warning : warning?.message;
  if (typeof message === "string" && message.includes("SQLite is an experimental feature")) return;
  return (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
} as typeof process.emitWarning;

// Tests never show real desktop notifications: `true` succeeds and does nothing.
process.env.CHANGEHOP_NOTIFY_COMMAND = "true";
// A receipt's own process (Phase 20) would outlive the test that started it: those that want one say so.
process.env.CHANGEHOP_NO_BACKGROUND = "1";
