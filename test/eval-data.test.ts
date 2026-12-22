// The labelled skill sets in eval/bench are data other people can check and
// re-run: keep them well-formed, and keep third-party text to permissive licenses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const bench = join(import.meta.dirname, "..", "eval", "bench");
const read = (f: string) => JSON.parse(readFileSync(join(bench, f), "utf8"));

describe("eval/bench skill sets", () => {
  const held = read("skills-heldout.json");
  const reals: Array<[string, { skills: Array<Record<string, any>>; sources: Record<string, { commit: string }> }, number]> = [
    ["skills-real", read("skills-real.json"), 195],
    ["skills-real2", read("skills-real2.json"), 219],
    ["skills-real3", read("skills-real3.json"), 154],
  ];
  const projects = Object.keys(held.projects);

  it("labels every skill for every project, once", () => {
    for (const set of [held, ...reals.map(([, r]) => r)]) {
      const names = set.skills.map((s: { name: string }) => s.name);
      expect(new Set(names).size).toBe(names.length);
      for (const s of set.skills) expect(Object.keys(s.relevant).sort()).toEqual([...projects].sort());
    }
    for (const [, real] of reals) for (const s of real.skills) for (const p of projects) expect(["yes", "no", "any"]).toContain(s.relevant[p]);
  });

  it("quotes real skills only from listed sources under MIT or Apache-2.0, with where each came from", () => {
    for (const [file, real, count] of reals) {
      expect(real.skills.length).toBe(count);
      for (const s of real.skills) {
        expect(["MIT", "Apache-2.0"]).toContain(s.license);
        const repo = s.source.split("@")[0];
        expect(real.sources[repo], s.name).toBeDefined();
        expect(s.source.startsWith(`${repo}@${real.sources[repo]!.commit.slice(0, 12)}/`)).toBe(true);
        expect(["A", "B"]).toContain(s.part);
      }
      const notice = readFileSync(join(bench, `${file}-NOTICE.md`), "utf8");
      for (const repo of Object.keys(real.sources)) expect(notice).toContain(`[${repo}]`);
    }
  });

  it("keeps each held-out set new: no skill appears in two sets", () => {
    const names = [read("skills.json"), held, ...reals.map(([, r]) => r)].map((set) => new Set(set.skills.map((s: { name: string }) => s.name)));
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) expect([...names[i]!].filter((n) => names[j]!.has(n))).toEqual([]);
  });
});
