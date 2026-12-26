import { describe, expect, it } from "vitest";
import { TOOLS } from "../src/mcp/server.js";

describe("what changehop's tools say about themselves", () => {
  // Without the hint a tool counts as one that may destroy something, and Codex then asks the person before every call, also to read updates.
  it("each one says that it destroys nothing and stays on this computer", () => {
    for (const { tool } of TOOLS) {
      expect(tool.annotations, tool.name).toMatchObject({ openWorldHint: false });
      expect(tool.annotations!.readOnlyHint || tool.annotations!.destructiveHint === false, tool.name).toBe(true);
    }
  });
});
