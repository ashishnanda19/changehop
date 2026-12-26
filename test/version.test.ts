import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHANGEHOP_VERSION } from "../src/core/version.js";

describe("version", () => {
  it("the version ping reports is the one in package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(CHANGEHOP_VERSION).toBe(pkg.version);
  });

  // The Mac app's update button offers a version only with this (app/macos/build.sh package writes it).
  it("package.json names the Mac app's disk image of the same version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string; macApp?: { version: string; sha256: string; bytes: number } };
    expect(pkg.macApp?.version).toBe(pkg.version);
    expect(pkg.macApp?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pkg.macApp?.bytes).toBeGreaterThan(100_000);
  });
});
