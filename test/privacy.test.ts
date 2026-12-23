// Phase 1, item 7: an agent's shell cannot read pending changes through the CLI.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, publishChange } from "../src/core/changes.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { makeRepo } from "./helpers.js";

const launch = { command: process.execPath, args: ["changehop", "mcp"] };
const SECRET_SUMMARY = "Users now have fullName instead of name.";

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  const publish = (summary: string) =>
    publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary, reason: "Profile page.", files: ["README.md"], endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ fullName: string }", breaking: true }] },
    ).change;
  return { repo, db, publish };
}

async function run(repo: string, args: string[], extra: Partial<Io>) {
  let out = "";
  const code = await main(args, { cwd: repo, env: {}, interactive: false, color: false, out: (t) => (out += t), err: (t) => (out += t), ...extra });
  return { code, out };
}

const agentShells: Array<[string, Partial<Io>]> = [
  ["a Claude Code shell", { env: { CLAUDECODE: "1" }, terminalInput: true }],
  ["a shell with CHANGEHOP_AGENT set", { env: { CHANGEHOP_AGENT: "cursor" }, terminalInput: true }],
  ["a command with no terminal on its input", { terminalInput: false }],
];

describe("pending changes stay with the person", () => {
  for (const [label, io] of agentShells) {
    it(`hides what a pending change says from ${label}`, async () => {
      const { repo, publish } = setup();
      const c = publish(SECRET_SUMMARY);
      const pending = await run(repo, ["pending"], io);
      expect(pending.out).toContain("1 change is waiting for approval.");
      expect(pending.out).toContain("Its details are hidden here");
      expect(pending.out).not.toContain(SECRET_SUMMARY);
      expect(pending.out).not.toContain("/api/users");

      const show = await run(repo, ["show", c.id], io);
      expect(show.code).toBe(1);
      expect(show.out).toContain(`${c.id} is waiting for approval, and its details are hidden here`);
      expect(show.out).not.toContain(SECRET_SUMMARY);

      const log = await run(repo, ["log"], io);
      expect(log.out).toContain(`${c.id}`);
      expect(log.out).toContain("pending, details hidden");
      expect(log.out).not.toContain(SECRET_SUMMARY);
    });
  }

  it("still shows approved changes there, and everything to a person at a terminal", async () => {
    const { repo, db, publish } = setup();
    const approved = publish("Orders now have a status.");
    approveChange(db, approved.seq);
    const waiting = publish(SECRET_SUMMARY);
    const agent = { env: { CLAUDECODE: "1" }, terminalInput: true };
    expect((await run(repo, ["show", approved.id], agent)).out).toContain("Orders now have a status.");
    expect((await run(repo, ["log"], agent)).out).toContain("Orders now have a status.");
    const person = { terminalInput: true };
    expect((await run(repo, ["pending"], person)).out).toContain(SECRET_SUMMARY);
    expect((await run(repo, ["show", waiting.id], person)).out).toContain(SECRET_SUMMARY);
    expect((await run(repo, ["log"], person)).out).toContain(SECRET_SUMMARY);
  });

  it("leaves pending changes out of `changehop skills agents` in an agent's shell", async () => {
    const { repo, db } = setup();
    const c = publishChange(
      { db, agentId: "claude-code", worktree: repo, root: repo },
      { summary: SECRET_SUMMARY, reason: "Profile.", files: ["README.md"], skills_used: ["secret-skill"], endpoints: [{ method: "GET", path: "/api/users", request_shape: "none", response_shape: "{ a: string }", breaking: false }] },
    ).change;
    const agent = await run(repo, ["skills", "agents"], { env: { CLAUDECODE: "1" }, terminalInput: true });
    expect(agent.out).not.toContain("secret-skill");
    const person = await run(repo, ["skills", "agents"], { terminalInput: true });
    expect(person.out).toContain(`secret-skill (${c.id})`);
  });
});
