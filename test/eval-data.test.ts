// The labelled skill sets in eval/bench are data other people can check and
// re-run: keep them well-formed, and keep third-party text to permissive licenses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const bench = join(import.meta.dirname, "..", "eval", "bench");
const read = (f: string) => JSON.parse(readFileSync(join(bench, f), "utf8"));

describe("eval/bench skill sets", () => {
  const held = read("skills-heldout.json");
  const real = read("skills-real.json");
  const projects = Object.keys(held.projects);

  it("labels every skill for every project, once", () => {
    for (const set of [held, real]) {
      const names = set.skills.map((s: { name: string }) => s.name);
      expect(new Set(names).size).toBe(names.length);
      for (const s of set.skills) expect(Object.keys(s.relevant).sort()).toEqual([...projects].sort());
    }
    for (const s of real.skills) for (const p of projects) expect(["yes", "no", "any"]).toContain(s.relevant[p]);
  });

  it("quotes real skills only from listed sources under MIT or Apache-2.0, with where each came from", () => {
    expect(real.skills.length).toBe(195);
    for (const s of real.skills) {
      expect(["MIT", "Apache-2.0"]).toContain(s.license);
      const repo = s.source.split("@")[0];
      expect(real.sources[repo], s.name).toBeDefined();
      expect(s.source.startsWith(`${repo}@${real.sources[repo].commit.slice(0, 12)}/`)).toBe(true);
      expect(["A", "B"]).toContain(s.part);
    }
    const notice = readFileSync(join(bench, "skills-real-NOTICE.md"), "utf8");
    for (const repo of Object.keys(real.sources)) expect(notice).toContain(`[${repo}]`);
  });
});
