// changehop init writes the agent rules: a CLAUDE.md section and a Grok Build .mdc rule.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SECTION_END, SECTION_START } from "../src/adapters/text-files.js";
import { init } from "../src/core/init.js";
import { makeRepo, writeFile } from "./helpers.js";

const launch = { command: "/usr/local/bin/node", args: ["/opt/changehop/bin/changehop.js", "mcp"] };
const read = (p: string) => readFileSync(p, "utf8");

describe("CLAUDE.md rule", () => {
  it("creates CLAUDE.md with the publish rule", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const text = read(join(repo, "CLAUDE.md"));
    expect(text.startsWith(SECTION_START)).toBe(true);
    expect(text).toContain("After you change anything another agent uses, in the frontend as well as the backend** (an API route, request or response shape");
    expect(text).toContain("Call `publish_change`");
    expect(text).toContain("Never run `changehop approve` or `changehop reject`");
  });

  it("appends to an existing CLAUDE.md and keeps the user's text", () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "CLAUDE.md"), "# My project\n\nUse tabs.\n");
    init({ cwd: repo, env: {}, launch });
    const text = read(join(repo, "CLAUDE.md"));
    expect(text.startsWith("# My project\n\nUse tabs.\n\n" + SECTION_START)).toBe(true);
    expect(text.trimEnd().endsWith(SECTION_END)).toBe(true);
  });

  it("replaces only its own section on later runs", () => {
    const repo = makeRepo();
    const file = join(repo, "CLAUDE.md");
    writeFileSync(file, `before\n\n${SECTION_START}\nold changehop text\n${SECTION_END}\n\nafter\n`);
    init({ cwd: repo, env: {}, launch });
    const text = read(file);
    expect(text).not.toContain("old changehop text");
    expect(text.startsWith("before\n\n")).toBe(true);
    expect(text.endsWith("\n\nafter\n")).toBe(true);
    const again = init({ cwd: repo, env: {}, launch });
    expect(again.files.find((f) => f.path === file)!.action).toBe("unchanged");
    expect(text.match(/changehop:start/g)).toHaveLength(1);
  });

  it("stops with a next step if a marker is missing", () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "CLAUDE.md"), `${SECTION_START}\nhalf a section\n`);
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/only one of changehop's markers[\s\S]*changehop init/);
  });
});

describe("Grok Build rule", () => {
  it("writes an always-applied .mdc rule telling Grok Build to get, apply and ack updates", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const text = read(join(repo, ".cursor", "rules", "changehop.mdc"));
    const [, frontmatter, body] = text.split(/^---$/m);
    expect(frontmatter).toContain("alwaysApply: true");
    expect(frontmatter).toMatch(/^description: ".+"$/m);
    expect(body).toContain("always before any frontend work");
    expect(body).toMatch(/get_updates[\s\S]*get_details[\s\S]*ack_update/);
  });

  it("does not overwrite a changehop.mdc that changehop did not write", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".cursor", "rules", "changehop.mdc"), "my own rule\n");
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/not written by changehop[\s\S]*Rename or move/);
    expect(read(join(repo, ".cursor", "rules", "changehop.mdc"))).toBe("my own rule\n");
  });

  it("leaves the user's other Grok Build rules alone", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".cursor", "rules", "style.mdc"), "---\nalwaysApply: true\n---\nmine\n");
    init({ cwd: repo, env: {}, launch });
    expect(read(join(repo, ".cursor", "rules", "style.mdc"))).toBe("---\nalwaysApply: true\n---\nmine\n");
  });
});
