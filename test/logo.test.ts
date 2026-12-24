// The logo has one source, brand/make.mjs: every copy of it is what that file writes.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { files } from "../brand/make.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const written = files() as Record<string, string>;

describe("the logo", () => {
  it.each(Object.keys(written))("%s is as brand/make.mjs writes it", (name) => {
    expect(existsSync(join(root, name)), name).toBe(true);
    expect(readFileSync(join(root, name), "utf8") === written[name], `${name}: run node brand/make.mjs`).toBe(true);
  });

  it("needs nothing from outside: no font, no picture, no script", () => {
    for (const [name, text] of Object.entries(written)) if (name.endsWith(".svg")) expect(text, name).not.toMatch(/<text|<image|<script|href=|url\(/);
  });
});
