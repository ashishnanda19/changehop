import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BridgeError } from "../src/core/errors.js";
import { resolveLocation } from "../src/core/location.js";
import { addWorktree, makeRepo, tempDir } from "./helpers.js";

describe("resolveLocation", () => {
  it("uses the repo top level as both worktree and root", () => {
    const repo = makeRepo();
    const loc = resolveLocation(repo, {});
    expect(loc.worktree).toBe(repo);
    expect(loc.root).toBe(repo);
    expect(loc.dbPath).toBe(join(repo, ".changehop", "changehop.db"));
  });

  it("finds the top level from a subfolder", () => {
    const repo = makeRepo();
    const sub = join(repo, "src", "deep");
    mkdirSync(sub, { recursive: true });
    expect(resolveLocation(sub, {}).root).toBe(repo);
  });

  it("points a linked worktree at the main checkout's database", () => {
    const repo = makeRepo();
    const wt = addWorktree(repo, "feature");
    const loc = resolveLocation(wt, {});
    expect(loc.worktree).toBe(wt);
    expect(loc.root).toBe(repo);
    expect(loc.dbPath).toBe(join(repo, ".changehop", "changehop.db"));
  });

  it("prefers CHANGEHOP_WORKTREE over the current folder", () => {
    const repo = makeRepo();
    const elsewhere = tempDir();
    expect(resolveLocation(elsewhere, { CHANGEHOP_WORKTREE: repo }).worktree).toBe(repo);
  });

  it("falls back to a folder the agent names (an adapter hint), then cwd", () => {
    const repo = makeRepo();
    expect(resolveLocation(tempDir(), {}, ["/no/such/folder", repo]).worktree).toBe(repo);
    expect(resolveLocation(repo, {}, ["/no/such/folder"]).worktree).toBe(repo);
  });

  it("lets CHANGEHOP_ROOT override the database location", () => {
    const repo = makeRepo();
    const root = tempDir();
    expect(resolveLocation(repo, { CHANGEHOP_ROOT: root }).root).toBe(root);
  });

  it("explains what to do outside a git repo", () => {
    const dir = tempDir();
    expect(() => resolveLocation(dir, {})).toThrow(BridgeError);
    expect(() => resolveLocation(dir, {})).toThrow(/git init/);
  });

  it("explains what to do when CHANGEHOP_WORKTREE no longer exists", () => {
    expect(() => resolveLocation(tempDir(), { CHANGEHOP_WORKTREE: "/no/such/folder" })).toThrow(/changehop init/);
  });
});
