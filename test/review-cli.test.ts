// The human's side: changehop pending, show, approve, reject and log.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { approveChange, loadChange, publishChange } from "../src/core/changes.js";
import { listUpdates } from "../src/core/updates.js";
import { openDatabase } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { makeRepo } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
const launch = { command: process.execPath, args: [BIN, "mcp"] };

const rename = {
  summary: "Users now have fullName instead of name.",
  reason: "Product wants full names everywhere.",
  endpoints: [
    { method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; fullName: string; email: string }", breaking: true },
    { method: "GET", path: "/api/orders", request_shape: "{ userId?: number }", response_shape: "Order[]", breaking: false },
  ],
  files: ["backend/app.js"],
};

function setup() {
  const repo = makeRepo();
  init({ cwd: repo, env: {}, launch });
  const dbPath = join(repo, ".changehop", "changehop.db");
  const publish = (raw: unknown = rename, agentId = "claude-code") => {
    const db = openDatabase(dbPath);
    try {
      return publishChange({ db, agentId, worktree: repo, root: repo }, raw).change;
    } finally {
      db.close();
    }
  };
  const withDb = <T>(fn: (db: ReturnType<typeof openDatabase>) => T): T => {
    const db = openDatabase(dbPath);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  /** Run the CLI as a person at a terminal (or not), answering prompts with `answers`. */
  const changehop = async (args: string[], opts: { interactive?: boolean; answers?: string[]; env?: NodeJS.ProcessEnv } = {}) => {
    let out = "";
    let err = "";
    const questions: string[] = [];
    const answers = [...(opts.answers ?? [])];
    const io: Io = {
      cwd: repo,
      env: opts.env ?? {},
      interactive: opts.interactive ?? true,
      color: false,
      out: (t) => (out += t),
      err: (t) => (err += t),
      ask: async (q) => {
        questions.push(q);
        return answers.shift() ?? "";
      },
    };
    const code = await main(args, io);
    return { code, out, err, questions };
  };
  return { repo, publish, withDb, changehop };
}

describe("changehop pending", () => {
  it("says when nothing is waiting", async () => {
    const { changehop } = setup();
    expect((await changehop(["pending"])).out).toBe("Nothing is waiting for approval.\n");
  });

  it("reads like plain English: what changed, why, what could break, and no code", async () => {
    const { changehop, publish } = setup();
    publish();
    const { code, out } = await changehop(["pending"]);
    expect(code).toBe(0);
    expect(out).toContain("1 change waiting for your approval, 1 breaking.");
    expect(out).toContain("c1  from Claude Code, just now, on branch main at commit");
    expect(out).toContain("⚠ BREAKING: other agents' code will stop working until they update it.");
    expect(out).toContain("What changed: Users now have fullName instead of name.");
    expect(out).toContain("Why: Product wants full names everywhere.");
    expect(out).toContain("✗ GET /api/users/:id: code that calls this the old way will stop working until it is updated.");
    expect(out).toContain("✓ GET /api/orders: existing callers should keep working.");
    expect(out).toContain("changehop show c1");
    // No request or response shapes: those are for `changehop show`.
    expect(out).not.toMatch(/[{}]|fullName: string|Order\[\]|userId\?/);
  });

  it("does not mark a non-breaking change as breaking", async () => {
    const { changehop, publish } = setup();
    publish({ ...rename, endpoints: [rename.endpoints[1]] });
    const { out } = await changehop(["pending"]);
    expect(out).not.toContain("BREAKING");
    expect(out).toContain("1 change waiting for your approval.");
  });

  it("says when approving would replace an earlier approved version", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    withDb((db) => approveChange(db, 1));
    publish({ ...rename, summary: "Second try." });
    expect((await changehop(["pending"])).out).toContain("Approving also replaces: c1 (approved), an earlier version of the same change.");
  });

  it("shows several pending versions as one change, with the net difference from what the other agents have", async () => {
    const { changehop, publish, withDb } = setup();
    const users = (response_shape: string, breaking: boolean, summary: string) => ({
      ...rename,
      summary,
      endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape, breaking }],
    });
    publish(users("{ id: number; name: string; email: string }", false, "Users get email."));
    withDb((db) => approveChange(db, 1));
    publish(users("{ id: number; fullName: string; email: string }", true, "Renamed name to fullName."));
    publish(users("{ id: number; displayName: string; email: string }", true, "Renamed fullName to displayName."));

    const out = (await changehop(["pending"])).out;
    expect(out).toContain("1 change waiting for your approval, 1 breaking.");
    expect(out).toContain("Includes 1 earlier pending change to the same endpoints, merged into this one");
    expect(out).toContain("c2 (breaking): Renamed name to fullName.");
    expect(out).toContain("GET /api/users/:id: response removes name; adds displayName (compared with c1, the last version they got).");
    expect(out).not.toContain("string"); // still no code in pending

    const shown = (await changehop(["show", "c3"])).out;
    expect(shown).toContain("c2 (breaking): Renamed name to fullName. Why: Product wants full names everywhere.");
    expect(shown).toContain("response removed name; added displayName: string");
    expect((await changehop(["show", "c2"])).out).toContain("merged into c3, a newer pending change to the same endpoints");
    expect((await changehop(["log"])).out).toMatch(/c2 +merged/);
  });
});

describe("changehop show", () => {
  it("shows everything, including the shapes", async () => {
    const { changehop, publish } = setup();
    publish();
    const { out } = await changehop(["show", "c1"]);
    expect(out).toContain("Change c1  BREAKING");
    expect(out).toContain("Status:    pending: waiting for your approval");
    expect(out).toContain("Response: { id: number; fullName: string; email: string }");
    expect(out).toContain("Request:  { userId?: number }");
    expect(out).toContain("Files: backend/app.js");
  });

  it("explains a missing or unknown id", async () => {
    const { changehop } = setup();
    expect((await changehop(["show"])).err).toMatch(/needs a change id[\s\S]*changehop pending/);
    expect((await changehop(["show", "c7"])).err).toMatch(/There is no change c7[\s\S]*changehop log/);
    expect((await changehop(["show", "seven"])).err).toMatch(/needs a change id like "c12"[\s\S]*changehop pending/);
  });
});

describe("changehop approve", () => {
  it("asks for confirmation, then makes the change visible to the other agent", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    const r = await changehop(["approve", "c1"], { answers: ["y"] });
    expect(r.code).toBe(0);
    expect(r.questions).toEqual(["Approve c1 and send it to Grok Build and Antigravity? [y/N] "]);
    expect(r.out).toContain("What changed:");
    expect(r.out).toContain("Approved c1. Grok Build and Antigravity will get it; changehop tracks each of them separately.");
    expect(r.out).toMatch(/Antigravity: changehop cannot start it \(.*\); its hook hands c1 over the next time you use it\./);
    expect(withDb((db) => listUpdates(db, "cursor").map((c) => c.id))).toEqual(["c1"]);
  });

  it("does nothing unless the answer is yes", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    for (const answer of ["", "n", "no", "nope", "yy"]) {
      const r = await changehop(["approve", "c1"], { answers: [answer] });
      expect(r.out).toContain("Not approved. c1 is still pending.");
    }
    expect(withDb((db) => loadChange(db, 1)!.status)).toBe("pending");
  });

  it("refuses without an interactive terminal", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    const r = await changehop(["approve", "c1"], { interactive: false, answers: ["y"] });
    expect(r.code).toBe(1);
    expect(r.err).toContain("needs an interactive terminal so that a person confirms it");
    expect(r.err).toContain("What to do next: Run `changehop approve` yourself");
    expect(withDb((db) => loadChange(db, 1)!.status)).toBe("pending");
  });

  it.each([{ CLAUDECODE: "1" }, { CHANGEHOP_AGENT: "cursor" }])("refuses inside an agent's shell (%o)", async (env) => {
    const { changehop, publish, withDb } = setup();
    publish();
    const r = await changehop(["approve", "c1"], { env, answers: ["y"] });
    expect(r.code).toBe(1);
    expect(r.err).toContain("was run from a coding agent's shell. Only a person can approve changes.");
    expect(withDb((db) => loadChange(db, 1)!.status)).toBe("pending");
  });

  it("refuses when run by the real binary with piped input, as an agent's shell tool would", () => {
    const { repo, publish, withDb } = setup();
    publish();
    const r = spawnSync(process.execPath, [BIN, "approve", "c1"], { cwd: repo, input: "y\n", encoding: "utf8", env: { ...process.env, CLAUDECODE: "" } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("needs an interactive terminal");
    expect(withDb((db) => loadChange(db, 1)!.status)).toBe("pending");
  });

  it("says when a change is not pending", async () => {
    const { changehop, publish } = setup();
    publish();
    await changehop(["reject", "c1"]);
    const r = await changehop(["approve", "c1"], { answers: ["y"] });
    expect(r.err).toMatch(/c1 is already rejected[\s\S]*changehop pending/);
  });

  it("reports what the approval replaced and which drafts go out with it", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    withDb((db) => approveChange(db, 1));
    publish({ ...rename, summary: "Second try." });
    publish({ ...rename, summary: "Third try." });
    const r = await changehop(["approve", "c3"], { answers: ["yes"] });
    expect(r.out).toContain("It includes c2, which go out with it as one update.");
    expect(r.out).toContain("It replaces c1. An agent that has not applied that yet gets it merged with c3 into one update.");
  });

  it("refuses to approve a draft on its own and names the change to review", async () => {
    const { changehop, publish } = setup();
    publish();
    publish({ ...rename, summary: "Second try." });
    const r = await changehop(["approve", "c1"], { answers: ["yes"] });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/c1 was merged into the newer change c2[\s\S]*changehop show c2/);
  });
});

describe("changehop reject", () => {
  it("stores the note, hides the change from the other agent and tells the publisher", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    const r = await changehop(["reject", "c1", "Use", "camelCase", "please"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Rejected c1. Grok Build and Antigravity will never see it.");
    expect(r.out).toContain("Claude Code will see the rejection and your note the next time it calls get_updates.");
    withDb((db) => {
      expect(loadChange(db, 1)!.rejectReason).toBe("Use camelCase please");
      expect(listUpdates(db, "cursor")).toEqual([]);
      expect(listUpdates(db, "claude-code").map((c) => c.id)).toEqual(["c1"]);
    });
  });

  it("accepts --note, or no note at all", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    publish({ ...rename, endpoints: [rename.endpoints[1]] });
    await changehop(["reject", "c1", "--note", "Not now"]);
    const r = await changehop(["reject", "c2"]);
    expect(r.out).toContain('Tip: add a note next time so Claude Code knows what to fix');
    withDb((db) => {
      expect(loadChange(db, 1)!.rejectReason).toBe("Not now");
      expect(loadChange(db, 2)!.rejectReason).toBeNull();
    });
  });

  it("is refused from an agent's shell or without a terminal", async () => {
    const { changehop, publish, withDb } = setup();
    publish();
    expect((await changehop(["reject", "c1"], { env: { CLAUDECODE: "1" } })).err).toContain("Only a person can reject changes.");
    expect((await changehop(["reject", "c1"], { interactive: false })).err).toContain("needs an interactive terminal");
    expect(withDb((db) => loadChange(db, 1)!.status)).toBe("pending");
  });
});

describe("changehop log", () => {
  it("lists every change newest first and filters by status and agent", async () => {
    const { changehop, publish } = setup();
    publish();
    publish({ ...rename, endpoints: [rename.endpoints[1]], summary: "Orders can be filtered." }, "cursor");
    await changehop(["reject", "c2", "no"]);
    const all = (await changehop(["log"])).out.trim().split("\n");
    expect(all).toHaveLength(2);
    expect(all[0]).toMatch(/^c2 +rejected +\d{4}-\d\d-\d\d \d\d:\d\d +Grok Build +Orders can be filtered\.$/);
    expect(all[1]).toMatch(/^c1 {2}pending .* Claude Code {2}BREAKING {2}Users now have fullName/);
    expect((await changehop(["log", "--status", "pending"])).out).not.toMatch(/\bc2\b/);
    expect((await changehop(["log", "--agent", "cursor"])).out).not.toMatch(/\bc1\b/);
    expect((await changehop(["log", "--limit", "1"])).out.trim().split("\n")).toHaveLength(1);
  });

  it("explains bad filters", async () => {
    const { changehop } = setup();
    expect((await changehop(["log", "--status", "done"])).err).toContain("Use one of: pending, approved, rejected, superseded.");
    expect((await changehop(["log", "--agent", "Grok Build"])).err).toContain("Use one of: claude-code, grok-build, antigravity.");
    expect((await changehop(["log", "--limit", "0"])).err).toContain("--limit must be a whole number above 0");
    expect((await changehop(["log", "--colour"])).err).toMatch(/Unknown option[\s\S]*changehop help/);
  });
});

describe("done when: a rejected change never reaches Grok Build", () => {
  const clients: Client[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
  });

  async function agent(name: string, repo: string) {
    const client = new Client({ name, version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BIN, "mcp"],
        env: { ...(process.env as Record<string, string>), CHANGEHOP_AGENT: name, CHANGEHOP_WORKTREE: repo },
      }),
    );
    clients.push(client);
    return async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name: tool, arguments: args });
      return { text: (r.content as Array<{ text: string }>)[0]!.text, isError: r.isError === true };
    };
  }

  it("Claude Code publishes, the human rejects in the CLI, Grok Build never sees it; an approved one does arrive", async () => {
    const { repo, changehop } = setup();
    const claude = await agent("claude-code", repo);
    const cursor = await agent("cursor", repo);

    expect((await claude("publish_change", rename)).text).toContain("Published c1. It is waiting for human approval");
    expect((await changehop(["pending"])).out).toContain("c1  from Claude Code");
    expect((await changehop(["reject", "c1", "Keep", "name", "for", "now"])).code).toBe(0);

    expect((await cursor("get_updates")).text).toContain("No new updates");
    const details = await cursor("get_details", { id: "c1" });
    expect(details.isError).toBe(true);
    expect(details.text).not.toContain("fullName");
    expect((await claude("get_updates")).text).toContain("c1  YOUR CHANGE WAS REJECTED: Keep name for now");

    // Control: the same flow with approval does reach Grok Build.
    await claude("publish_change", { ...rename, summary: "Second try: fullName, with name kept as an alias." });
    expect((await changehop(["approve", "c2"], { answers: ["y"] })).code).toBe(0);
    const updates = (await cursor("get_updates")).text;
    expect(updates).toContain("c2  BREAKING  from claude-code");
    expect(updates).not.toMatch(/^c1 /m);
  });
});
