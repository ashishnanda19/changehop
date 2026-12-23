// The build output holds only files built from src/: a renamed or deleted
// source file must not leave its old output behind (it would also be packed).
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("the build", () => {
  it("has no output left from a source file that no longer exists", () => {
    const dist = join(ROOT, "dist");
    expect(existsSync(dist)).toBe(true);
    const orphans = files(dist)
      .map((f) => relative(dist, f))
      .filter((f) => /\.js$/.test(f) && !existsSync(join(ROOT, "src", f.replace(/\.js$/, ".ts"))));
    expect(orphans).toEqual([]);
  });
});
