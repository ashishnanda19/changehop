import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHANGEHOP_VERSION } from "../src/core/version.js";

describe("version", () => {
  it("the version ping reports is the one in package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(CHANGEHOP_VERSION).toBe(pkg.version);
  });
});
