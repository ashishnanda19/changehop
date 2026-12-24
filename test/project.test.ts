// Phase 16: what people see who come to the project, and the tests GitHub runs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const pkg = JSON.parse(read("package.json")) as { version: string; engines: { node: string }; scripts: Record<string, string> };

describe("the tests on GitHub", () => {
  const files = readdirSync(join(root, ".github/workflows"));

  it("can only read the repository, and use GitHub's own actions at an exact commit", () => {
    expect(files).toEqual(["tests.yml"]);
    const text = read(".github/workflows/tests.yml");
    expect(text).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(text.match(/permissions:/g)).toHaveLength(1);
    expect(text).not.toMatch(/secrets\.|pull_request_target|npm publish|continue-on-error|--retry/);
    const uses = [...text.matchAll(/uses: (.*)/g)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it("run the type check and every test on Linux and macOS, with the oldest Node changehop supports", () => {
    const text = read(".github/workflows/tests.yml");
    const oldest = pkg.engines.node.replace(">=", "");
    for (const os of ["ubuntu-latest", "macos-latest"]) expect(text).toContain(`{ os: ${os}, node: ${oldest} }`);
    for (const command of ["npm run typecheck", "npm test", "app/macos/test.sh", "npm --prefix site run build"]) expect(text).toContain(`- run: ${command}\n`);
  });
});

describe("the pages for people who come to the project", () => {
  it("the list of changes has this version, newest first, each with its date", () => {
    const heads = [...read("CHANGELOG.md").matchAll(/^## (.*)$/gm)].map((m) => m[1]!);
    const versions = heads.filter((h) => h !== "Not released yet");
    for (const v of versions) expect(v).toMatch(/^\d+\.\d+\.\d+ \(\d{4}-\d\d-\d\d\)$/);
    const numbers = versions.map((v) => v.split(" ")[0]!);
    expect(numbers[0]).toBe(pkg.version);
    expect(numbers).toEqual([...numbers].sort((a, b) => b.localeCompare(a, "en", { numeric: true })));
  });

  it("links only to pages that are there, and names only commands that exist", () => {
    for (const file of ["CHANGELOG.md", "CONTRIBUTING.md"]) {
      for (const [, link] of read(file).matchAll(/\]\((?!https?:)([^)#]+)/g)) expect(existsSync(join(root, dirname(file), link!)), `${file}: ${link}`).toBe(true);
    }
    for (const [, script] of read("CONTRIBUTING.md").matchAll(/npm run ([\w:]+)/g)) expect(pkg.scripts).toHaveProperty(script!);
    expect(read("README.md")).toContain("(CONTRIBUTING.md)");
    expect(read("README.md")).toContain("(CHANGELOG.md)");
  });

  it("the forms send security problems to the private page and warn that issues are public", () => {
    expect(read(".github/ISSUE_TEMPLATE/config.yml")).toContain("/security/advisories/new");
    for (const form of ["problem.yml", "idea.yml"]) expect(read(`.github/ISSUE_TEMPLATE/${form}`)).toContain("is public");
  });
});
