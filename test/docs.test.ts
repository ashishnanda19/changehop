// Phase 12: the pages for new users name only commands that exist, and their links lead somewhere.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pages = ["docs/QUICKSTART.md", "docs/TROUBLESHOOTING.md", "docs/PRIVACY.md", "docs/REFERENCE.md", "SECURITY.md", "README.md", "TRYING.md"];
const read = (p: string) => readFileSync(join(root, p), "utf8");

/** GitHub's anchor for a heading. */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
const anchors = (text: string) => [...text.replace(/```[\s\S]*?```/g, "").matchAll(/^#+ (.+)$/gm)].map((m) => anchor(m[1]!));

describe("the pages for users", () => {
  it.each(pages)("%s: every link inside the repository works", (page) => {
    for (const [, link] of read(page).matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
      const [file, hash] = link!.split("#") as [string, string | undefined];
      const target = file ? resolve(root, dirname(page), file) : join(root, page);
      expect(existsSync(target), `${page} links to ${link}`).toBe(true);
      if (hash) expect(anchors(readFileSync(target, "utf8")), `${page} links to ${link}`).toContain(hash);
    }
  });

  it("the README is short, and says which agents nobody has tried yet", () => {
    const readme = read("README.md");
    expect(readme.split("\n").length).toBeLessThan(130);
    for (const name of ["Codex", "Grok Build", "Any other MCP agent"]) expect(readme).toMatch(new RegExp(`\\| ${name}.*\\| Not yet \\|`));
  });

  it.each(pages)("%s: every changehop command exists", async (page) => {
    let help = "";
    await main(["help"], { cwd: root, env: {}, out: (t) => (help += t), err: () => {} });
    const code = [...read(page).matchAll(/```sh\n([\s\S]*?)```|`([^`\n]+)`/g)].map((m) => m[1] ?? m[2]!).join("\n");
    const used = new Set([...code.matchAll(/^(?:\s*)changehop ([a-z][a-z-]*)/gm)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(0);
    for (const c of used) expect(help, `${page} uses \`changehop ${c}\``).toMatch(new RegExp(`^  ${c}\\b`, "m"));
  });
});
