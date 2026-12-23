import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, tempDir } from "./helpers.js";

const SCRIPT = fileURLToPath(new URL("../scripts/create-demo.js", import.meta.url));
const APP = fileURLToPath(new URL("../demo/backend/app.js", import.meta.url));

describe("demo Express API", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const { createApp } = await import(APP);
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise((r) => server.close(r)));

  const get = async (path: string) => {
    const res = await fetch(base + path);
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  it("lists and fetches users", async () => {
    const list = await get("/api/users");
    expect(list.status).toBe(200);
    expect(list.body[0]).toEqual({ id: 1, name: "Ada Lovelace", email: "ada@example.com" });
    expect((await get("/api/users/2")).body.name).toBe("Grace Hopper");
    expect(await get("/api/users/99")).toEqual({ status: 404, body: { error: "user not found" } });
  });

  it("creates a user and validates input", async () => {
    const made = await post("/api/users", { name: "Katherine Johnson", email: "kj@example.com" });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ id: 4, name: "Katherine Johnson", email: "kj@example.com" });
    expect((await post("/api/users", { name: "" })).status).toBe(400);
  });

  it("lists orders, filters by user and fetches one", async () => {
    expect((await get("/api/orders")).body).toHaveLength(3);
    const ada = await get("/api/orders?userId=1");
    expect(ada.body.map((o: { id: number }) => o.id)).toEqual([1, 3]);
    expect((await get("/api/orders/2")).body).toMatchObject({ userId: 2, total: 120, status: "shipped" });
    expect((await get("/api/orders/99")).status).toBe(404);
    expect((await get("/api/orders?userId=abc")).status).toBe(400);
  });

  it("creates an order with a computed total and validates input", async () => {
    const made = await post("/api/orders", {
      userId: 3,
      items: [
        { product: "Tape", quantity: 3, unitPrice: 1.1 },
        { product: "Card", quantity: 1, unitPrice: 0.5 },
      ],
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ id: 4, userId: 3, total: 3.8, status: "pending" });
    expect((await post("/api/orders", { userId: 99, items: [] })).status).toBe(400);
    expect((await post("/api/orders", { userId: 1, items: [{ product: "x", quantity: 0, unitPrice: 1 }] })).status).toBe(400);
  });

  it("answers unknown API paths with JSON and serves the frontend", async () => {
    expect(await get("/api/nope")).toEqual({ status: 404, body: { error: "no such endpoint" } });
    const page = await fetch(base + "/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Users and orders");
    expect((await fetch(base + "/app.js")).status).toBe(200);
  });

  it("starts from fresh data for each app", async () => {
    await post("/api/users", { name: "Temp", email: "t@example.com" });
    const { createApp } = await import(APP);
    const other: Server = createApp().listen(0);
    await new Promise((r) => other.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(other.address() as AddressInfo).port}/api/users`);
    expect(await res.json()).toHaveLength(3);
    await new Promise((r) => other.close(r));
  });
});

describe("npm run demo", () => {
  it("makes a git repo with changehop set up and a clean working tree", () => {
    const dir = join(tempDir(), "demo");
    const r = spawnSync(process.execPath, [SCRIPT, dir, "--skip-install"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(dir, "backend", "app.js"))).toBe(true);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(existsSync(join(dir, ".changehop", "changehop.db"))).toBe(true);
    const cursor = JSON.parse(readFileSync(join(dir, ".cursor", "mcp.json"), "utf8")).mcpServers.changehop;
    expect(cursor.env.CHANGEHOP_AGENT).toBe("cursor");
    expect(git(dir, "log", "--oneline")).toContain("Demo app");
    // The committed .gitignore already covers .changehop/, so init leaves it alone.
    expect(git(dir, "status", "--porcelain")).not.toContain(".gitignore");
  });

  it("refuses a non-empty folder", () => {
    const dir = tempDir();
    spawnSync(process.execPath, [SCRIPT, dir, "--skip-install"], { encoding: "utf8" });
    const again = spawnSync(process.execPath, [SCRIPT, dir, "--skip-install"], { encoding: "utf8" });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("What to do next:");
  });
});
