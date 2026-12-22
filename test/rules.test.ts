// bridge init writes the agent rules: a CLAUDE.md section and a Cursor .mdc rule.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SECTION_END, SECTION_START } from "../src/adapters/text-files.js";
import { init } from "../src/core/init.js";
import { makeRepo, writeFile } from "./helpers.js";

const launch = { command: "/usr/local/bin/node", args: ["/opt/bridge/bin/bridge.js", "mcp"] };
const read = (p: string) => readFileSync(p, "utf8");

describe("CLAUDE.md rule", () => {
  it("creates CLAUDE.md with the publish rule", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const text = read(join(repo, "CLAUDE.md"));
    expect(text.startsWith(SECTION_START)).toBe(true);
    expect(text).toContain("After you change any API route, request shape or response shape");
    expect(text).toContain("Call `publish_change`");
    expect(text).toContain("Never run `bridge approve` or `bridge reject`");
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
    writeFileSync(file, `before\n\n${SECTION_START}\nold bridge text\n${SECTION_END}\n\nafter\n`);
    init({ cwd: repo, env: {}, launch });
    const text = read(file);
    expect(text).not.toContain("old bridge text");
    expect(text.startsWith("before\n\n")).toBe(true);
    expect(text.endsWith("\n\nafter\n")).toBe(true);
    const again = init({ cwd: repo, env: {}, launch });
    expect(again.files.find((f) => f.path === file)!.action).toBe("unchanged");
    expect(text.match(/bridge:start/g)).toHaveLength(1);
  });

  it("stops with a next step if a marker is missing", () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "CLAUDE.md"), `${SECTION_START}\nhalf a section\n`);
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/only one of bridge's markers[\s\S]*bridge init/);
  });
});

describe("Cursor rule", () => {
  it("writes an always-applied .mdc rule telling Cursor to get, apply and ack updates", () => {
    const repo = makeRepo();
    init({ cwd: repo, env: {}, launch });
    const text = read(join(repo, ".cursor", "rules", "bridge.mdc"));
    const [, frontmatter, body] = text.split(/^---$/m);
    expect(frontmatter).toContain("alwaysApply: true");
    expect(frontmatter).toMatch(/^description: ".+"$/m);
    expect(body).toContain("always before any frontend work");
    expect(body).toMatch(/get_updates[\s\S]*get_details[\s\S]*ack_update/);
  });

  it("does not overwrite a bridge.mdc that bridge did not write", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".cursor", "rules", "bridge.mdc"), "my own rule\n");
    expect(() => init({ cwd: repo, env: {}, launch })).toThrow(/not written by bridge[\s\S]*Rename or move/);
    expect(read(join(repo, ".cursor", "rules", "bridge.mdc"))).toBe("my own rule\n");
  });

  it("leaves the user's other Cursor rules alone", () => {
    const repo = makeRepo();
    writeFile(join(repo, ".cursor", "rules", "style.mdc"), "---\nalwaysApply: true\n---\nmine\n");
    init({ cwd: repo, env: {}, launch });
    expect(read(join(repo, ".cursor", "rules", "style.mdc"))).toBe("---\nalwaysApply: true\n---\nmine\n");
  });
});
