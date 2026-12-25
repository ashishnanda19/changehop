// Phase 19: switching agents without a word. What the next agent knows when
// the one before saved no notes, was cut off, or is one the person comes back
// to; and what the setup says before agents share anything.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.js";
import { getContext } from "../src/core/context.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { BRIEF_MAX, saveProgress, setSolo, soloEnabled } from "../src/core/memory.js";
import { deleteFromStory, editStory, keepInStory, pinStory, projectStory } from "../src/core/projectstory.js";
import { captureEnabled, reportWork, setCapture } from "../src/core/work.js";
import { makeRepo, tempDir, writeFile } from "./helpers.js";

interface Project {
  repo: string;
  with<T>(fn: (db: Db) => T): T;
}

function project(solo = true): Project {
  const repo = makeRepo();
  const { dbPath } = init({ cwd: repo, env: {} });
  const p: Project = {
    repo,
    with(fn) {
      const db = openDatabase(dbPath);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    },
  };
  p.with((db) => (setSolo(db, solo), setCapture(db, true)));
  return p;
}

async function hook(repo: string, event: string, agent: string, input: object): Promise<string> {
  let out = "";
  let err = "";
  const code = await main(["hook", event, "--agent", agent, "--worktree", repo], { cwd: repo, env: {}, out: (t) => (out += t), err: (t) => (err += t), readInput: async () => JSON.stringify(input) } as Io);
  if (code !== 0) throw new Error(err);
  return out;
}

/** The two agents, each with its own events and formats, doing the same things. */
const claude = {
  id: "claude-code",
  name: "Claude Code",
  open: async (p: Project, session: string) => given(await hook(p.repo, "deliver", "claude-code", { session_id: session, hook_event_name: "SessionStart", source: "startup" })),
  ask: async (p: Project, session: string, prompt: string) => {
    await hook(p.repo, "prompt", "claude-code", { session_id: session, hook_event_name: "UserPromptSubmit", prompt });
    return given(await hook(p.repo, "deliver", "claude-code", { session_id: session, hook_event_name: "UserPromptSubmit", prompt }));
  },
  edit: async (p: Project, session: string, file: string, text: string) => {
    const input = { session_id: session, tool_name: "Write", tool_input: { file_path: join(p.repo, file) } };
    await hook(p.repo, "guard", "claude-code", { ...input, hook_event_name: "PreToolUse" });
    writeFile(join(p.repo, file), text);
    await hook(p.repo, "edit", "claude-code", { ...input, hook_event_name: "PostToolUse" });
  },
  end: (p: Project, session: string) => hook(p.repo, "stop", "claude-code", { session_id: session, hook_event_name: "Stop", stop_hook_active: true }),
  limit: (p: Project, session: string) => hook(p.repo, "checkpoint", "claude-code", { session_id: session, hook_event_name: "StopFailure", error: "rate_limit" }),
};
const antigravity: typeof claude = {
  id: "antigravity",
  name: "Antigravity",
  open: async (p, session) => given(await hook(p.repo, "deliver", "antigravity", { conversationId: session, hookEventName: "SessionStart" })),
  ask: async (p, session, prompt) => {
    const input = { conversationId: session, hookEventName: "PreInvocation", lastUserInput: prompt };
    await hook(p.repo, "prompt", "antigravity", input);
    return given(await hook(p.repo, "deliver", "antigravity", input));
  },
  edit: async (p, session, file, text) => {
    const input = { conversationId: session, toolCall: { name: "write_file", args: { Path: join(p.repo, file) } } };
    await hook(p.repo, "guard", "antigravity", { ...input, hookEventName: "PreToolUse" });
    writeFile(join(p.repo, file), text);
    await hook(p.repo, "edit", "antigravity", { ...input, hookEventName: "PostToolUse" });
  },
  end: (p, session) => hook(p.repo, "stop", "antigravity", { conversationId: session, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", continuationActive: true }),
  limit: (p, session) => hook(p.repo, "stop", "antigravity", { conversationId: session, hookEventName: "Stop", terminationReason: "MAX_INVOCATIONS", continuationActive: true }),
};

/** What a hook added to the agent's context, in either format. */
function given(out: string): string {
  if (!out) return "";
  const v = JSON.parse(out) as { hookSpecificOutput?: { additionalContext?: string }; injectSteps?: Array<{ systemMessage: { systemMessage: string } }> };
  return v.hookSpecificOutput?.additionalContext ?? v.injectSteps?.map((s) => s.systemMessage.systemMessage).join("\n") ?? "";
}

const story = (p: Project, agents?: string[]) => p.with((db) => projectStory({ db, worktree: p.repo, agents }));

for (const [from, to] of [[claude, antigravity], [antigravity, claude]] as const) {
  describe(`from ${from.name} to ${to.name}`, () => {
    it("tells what was asked and changed when no notes were saved, and that these are not the agent's words", async () => {
      const p = project();
      await from.open(p, "one");
      await from.ask(p, "one", "Build a habit tracker page for my running club");
      await from.edit(p, "one", "src/tracker.js", "track();\n");
      await from.end(p, "one");
      await from.ask(p, "one", "Use SQLite because we have no server. Can you also add a weekly chart?");
      await from.edit(p, "one", "src/chart.js", "chart();\n");
      await from.end(p, "one");

      const text = await to.open(p, "two");
      expect(text).toContain(`Last session: ${from.name}`);
      expect(text).toContain(`${from.name} saved no notes`);
      expect(text).toContain(`not ${from.name}'s own words`);
      expect(text).toContain("Build a habit tracker page for my running club");
      expect(text).toContain("Use SQLite because we have no server.");
      expect(text).toContain("src/tracker.js");
      expect(text).toContain("src/chart.js");
      expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    });

    it("tells the last turn's edits when the window was closed in the middle of it", async () => {
      const p = project();
      await from.open(p, "one");
      await from.ask(p, "one", "Add a login page");
      await from.edit(p, "one", "src/login.js", "login();\n");
      await from.end(p, "one");
      await from.ask(p, "one", "Now let people reset their password");
      await from.edit(p, "one", "src/reset.js", "half(\n");
      // No hook runs any more: the app was closed.
      const text = await to.open(p, "two");
      expect(text).not.toContain("its last turn finished");
      expect(text).toContain("no recorded end");
      expect(text).toContain("src/reset.js");
      expect(text).toMatch(/last turn did not finish[^\n]*src\/reset\.js/);
      expect(text).toContain("Now let people reset their password");
    });

    it("tells that a limit cut it off", async () => {
      const p = project();
      await from.open(p, "one");
      await from.ask(p, "one", "Add a login page");
      await from.edit(p, "one", "src/login.js", "login();\n");
      await from.limit(p, "one");
      const text = await to.open(p, "two");
      expect(text).toMatch(/cut off before it finished \((rate_limit|max_invocations)\)/);
      expect(text).toMatch(/last turn did not finish[^\n]*src\/login\.js/);
    });

    it("tells an old conversation what is new since it was last used, once", async () => {
      const p = project();
      await from.open(p, "one");
      await from.ask(p, "one", "Add a login page");
      await from.edit(p, "one", "src/login.js", "login();\n");
      await from.end(p, "one");
      await to.open(p, "two");
      await to.ask(p, "two", "Add a page for forgotten passwords");
      await to.edit(p, "two", "src/forgot.js", "forgot();\n");
      p.with((db) => saveProgress({ db, agentId: to.id, worktree: p.repo }, { decisions: [{ decision: "Reset links live for one hour", why: "less risk" }] }));
      await to.end(p, "two");

      const back = await from.ask(p, "one", "Continue");
      expect(back).toContain("since your last turn in this conversation");
      expect(back).toContain(to.name);
      expect(back).toContain("src/forgot.js");
      expect(back).toContain("Reset links live for one hour");
      await from.end(p, "one");
      expect(await from.ask(p, "one", "And the footer")).not.toContain("since your last turn");
    });
  });
}

describe("which session counts as the last one", () => {
  it("is the one that did the work, not one that only asked something or was only opened", async () => {
    const p = project();
    await claude.open(p, "work");
    await claude.ask(p, "work", "Add a login page");
    await claude.edit(p, "work", "src/login.js", "login();\n");
    await claude.end(p, "work");
    await antigravity.open(p, "look");
    await antigravity.ask(p, "look", "Which pages does this project have?");
    await antigravity.end(p, "look");
    await antigravity.open(p, "nothing");
    // The person's own edit, after all sessions.
    writeFile(join(p.repo, "notes.txt"), "mine\n");

    const text = await claude.open(p, "next");
    expect(text).toMatch(/Last session: you \(Claude Code\)/);
    expect(text).toContain("src/login.js");
    expect(text).toMatch(/After that, Antigravity was asked “Which pages does this project have\?” and changed no files/);
  });

  it("measures a turn that never ended up to the next session, not up to now", async () => {
    const p = project();
    await claude.open(p, "one");
    await claude.ask(p, "one", "Add a login page");
    await claude.edit(p, "one", "src/login.js", "login();\n");
    await antigravity.open(p, "two");
    writeFile(join(p.repo, "later.js"), "later();\n");
    const text = p.with((db) => getContext({ db, root: p.repo, worktree: p.repo, agentId: "antigravity" }, {}));
    expect(text).toContain("src/login.js");
    expect(text.split("Not known")[0]!.match(/Files changed in that session[^\n]*/)![0]).not.toContain("later.js");
  });

  it("without sharing, an agent hears nothing about the other's requests, files or decisions", async () => {
    const p = project(false);
    await claude.open(p, "one");
    await claude.ask(p, "one", "Use SQLite because we have no server.");
    await claude.edit(p, "one", "src/secretplan.js", "plan();\n");
    await claude.end(p, "one");
    await antigravity.open(p, "old");
    await antigravity.ask(p, "old", "Say hello to the club");
    await antigravity.end(p, "old");
    await claude.ask(p, "one", "And a chart");
    await claude.edit(p, "one", "src/chart.js", "chart();\n");
    await claude.end(p, "one");
    for (const text of [await antigravity.open(p, "two"), await antigravity.ask(p, "old", "Continue"), p.with((db) => getContext({ db, root: p.repo, worktree: p.repo, agentId: "antigravity" }, { section: "story" }))]) {
      expect(text).not.toMatch(/SQLite|secretplan|chart/);
    }
  });
});

describe("notes and what was seen", () => {
  it("with notes, only what was asked after the last note is added", async () => {
    const p = project();
    await claude.open(p, "one");
    await claude.ask(p, "one", "Add a login page");
    await claude.edit(p, "one", "src/login.js", "login();\n");
    p.with((db) => saveProgress({ db, agentId: "claude-code", worktree: p.repo }, { goal: "A login page", done: ["Built the login page"] }));
    await claude.end(p, "one");
    await claude.ask(p, "one", "Make the button green");
    await claude.end(p, "one");
    const text = await antigravity.open(p, "two");
    expect(text).not.toContain("saved no notes");
    expect(text).toContain("Make the button green");
    expect(text).not.toContain("“Add a login page”");
    // A session with notes has its own words: no line of what was seen.
    expect(story(p).filter((l) => l.from === "seen")).toEqual([]);
  });

  it("uses what the agent reported, as its own words", async () => {
    const p = project();
    await claude.open(p, "one");
    await claude.ask(p, "one", "Add a login page");
    await claude.edit(p, "one", "src/login.js", "login();\n");
    p.with((db) => reportWork({ db, agentId: "claude-code", worktree: p.repo }, { items: [{ did: "People can sign in with their email", files: ["src/login.js"], request: "q1" }] }));
    await claude.end(p, "one");
    const text = await antigravity.open(p, "two");
    expect(text).toContain("People can sign in with their email");
    expect(text).not.toContain("own words");
    const line = story(p).find((l) => l.from === "seen")!;
    expect(line).toMatchObject({ part: "built", text: "People can sign in with their email", unsure: null });
    expect(line.source).toContain("Claude Code's report");
  });

  it("keeps an early session without notes in the story, and the person can keep, pin and delete its lines", async () => {
    const p = project();
    await claude.open(p, "one");
    await claude.ask(p, "one", "Build a habit tracker.\nNever store email addresses.\nUse SQLite because we have no server.");
    await claude.edit(p, "one", "src/tracker.js", "track();\n");
    await claude.end(p, "one");
    for (let i = 0; i < 5; i++) {
      await claude.open(p, `s${i}`);
      await claude.ask(p, `s${i}`, `Improve page number ${i} of the site`);
      await claude.edit(p, `s${i}`, `src/page${i}.js`, "page();\n");
      await claude.end(p, `s${i}`);
    }
    const text = await antigravity.open(p, "two");
    expect(text).toContain("Use SQLite because we have no server.");
    expect(text).toContain("Never store email addresses.");
    expect(text).toMatch(/Build a habit tracker/);

    const lines = story(p);
    const said = lines.find((l) => l.text.includes("SQLite") && l.part === "decision")!;
    const seen = lines.find((l) => l.text.includes("habit tracker") && l.part === "built")!;
    expect([said.id, seen.id]).toEqual([expect.stringMatching(/^q\d+$/), expect.stringMatching(/^s\d+$/)]);
    expect(said.unsure).toBeTruthy();
    expect(seen).toMatchObject({ files: ["src/tracker.js"], unsure: expect.stringContaining("no notes") });
    expect(story(p, ["antigravity"]).filter((l) => l.from === "seen")).toEqual([]);

    p.with((db) => {
      expect(keepInStory(db, said.id, p.repo)).toMatchObject({ unsure: null });
      expect(pinStory(db, said.id, p.repo).pinned).toBe(true);
      expect(() => editStory(db, seen.id, "Other words", undefined, p.repo)).toThrow(/what changehop saw/);
      deleteFromStory(db, seen.id, p.repo);
    });
    const after = story(p);
    expect(after.some((l) => l.id === seen.id)).toBe(false);
    expect(after.find((l) => l.id === said.id)).toMatchObject({ pinned: true, unsure: null });
    p.with((db) => keepInStory(db, seen.id, p.repo));
    expect(story(p).some((l) => l.id === seen.id)).toBe(true);
  });

  it("tells the later requests of a session without notes too, not only the first", async () => {
    const p = project();
    await claude.open(p, "one");
    await claude.ask(p, "one", "Add a weekly chart of kilometres per member");
    await claude.edit(p, "one", "src/chart.js", "chart();\n");
    await claude.end(p, "one");
    await claude.ask(p, "one", "Chart.js is too heavy for old phones, draw it as plain SVG");
    await claude.end(p, "one");
    await claude.open(p, "two");
    await claude.ask(p, "two", "Add a footer");
    await claude.edit(p, "two", "src/footer.js", "footer();\n");
    await claude.end(p, "two");
    const text = await antigravity.open(p, "x");
    expect(text).toContain("weekly chart of kilometres");
    expect(text).toContain("Chart.js is too heavy for old phones, draw it as plain SVG");
  });

  it("never records more than a time when capture is off", async () => {
    const p = project();
    p.with((db) => setCapture(db, false));
    await claude.open(p, "one");
    await claude.ask(p, "one", "The word is made-up-word-4821");
    await claude.edit(p, "one", "src/a.js", "a();\n");
    const rows = p.with((db) => JSON.stringify([db.prepare("SELECT * FROM sessions").all(), db.prepare("SELECT * FROM requests").all()]));
    expect(rows).not.toContain("made-up-word");
    expect(await antigravity.open(p, "two")).toMatch(/no recorded end|none of its turns has a recorded end/);
  });
});

describe("the question about sharing", () => {
  async function cli(repo: string, args: string[], answers: string[] = []) {
    let out = "";
    const asked: string[] = [];
    const code = await main(args, { cwd: repo, env: { PATH: "/usr/bin:/bin", HOME: tempDir() }, interactive: true, out: (t) => (out += t), err: (t) => (out += t), ask: async (q) => (asked.push(q), answers.shift() ?? "") } as Io);
    return { code, out, asked };
  }
  const settings = (repo: string) => {
    const db = openDatabase(join(repo, ".changehop", "changehop.db"));
    try {
      return [soloEnabled(db), captureEnabled(db)];
    } finally {
      db.close();
    }
  };

  it("suggests it, says what is shared and with whom, and takes Enter as no", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init"], ["claude-code antigravity", "1", ""]);
    expect(r.out).toMatch(/share/i);
    expect(r.out).toMatch(/suggest/i);
    expect(r.out).toMatch(/what you type/);
    expect(r.out).toMatch(/files each session changed/);
    expect(r.out).toMatch(/companies behind them/);
    expect(r.out).toMatch(/still waits? for your yes/);
    expect(settings(repo)).toEqual([false, false]);
    expect(r.out.split("Done.")[1]).toMatch(/do not share[\s\S]*changehop solo on/);
  });

  it("turns it on with a yes, and then does not say that it is off", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init"], ["claude-code antigravity", "1", "y"]);
    expect(settings(repo)).toEqual([true, true]);
    expect(r.out).not.toMatch(/do not share/);
  });

  it("is mentioned, and nothing is turned on, by an init without questions; not for one agent", async () => {
    const repo = makeRepo();
    const r = await cli(repo, ["init", "--agents", "claude-code,antigravity"]);
    expect(r.asked).toEqual([]);
    expect(settings(repo)).toEqual([false, false]);
    expect(r.out).toMatch(/do not share[\s\S]*changehop solo on/);
    expect((await cli(makeRepo(), ["init", "--agents", "claude-code"])).out).not.toMatch(/do not share/);
  });
});
