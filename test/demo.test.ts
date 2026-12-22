import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { git, tempDir } from "./helpers.js";

const SCRIPT = fileURLToPath(new URL("../scripts/create-demo.js", import.meta.url));
const DEMO_SERVER = fileURLToPath(new URL("../demo/backend/server.js", import.meta.url));

describe("demo app", () => {
  it("serves the API the frontend depends on", async () => {
    const { handleApi } = await import(DEMO_SERVER);
    expect(handleApi("GET", "/api/users")[1][0]).toEqual({ id: 1, name: "Ada Lovelace" });
    expect(handleApi("GET", "/api/users/2")).toEqual([
      200,
      { id: 2, name: "Grace Hopper", email: "grace@example.com", role: "member" },
    ]);
    expect(handleApi("GET", "/api/users/99")[0]).toBe(404);
    expect(handleApi("GET", "/nope")).toBeNull();
  });

  it("create-demo makes a git repo with bridge set up and a clean .gitignore", () => {
    const dir = join(tempDir(), "demo");
    const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(dir, "backend", "server.js"))).toBe(true);
    expect(existsSync(join(dir, ".bridge", "bridge.db"))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, ".cursor", "mcp.json"), "utf8")).mcpServers.bridge.env.BRIDGE_AGENT).toBe("cursor");
    expect(git(dir, "log", "--oneline")).toContain("Demo app");
    // .bridge/ is already ignored by the committed .gitignore, so init leaves it alone.
    expect(git(dir, "status", "--porcelain")).not.toContain(".gitignore");
  });

  it("create-demo refuses a non-empty folder", () => {
    const dir = tempDir();
    spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    const again = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("What to do next:");
  });
});
