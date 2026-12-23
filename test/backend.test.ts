import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readBackend, type BackendApi } from "../src/core/backend.js";

const demo = (f: string) => ({ file: `backend/${f}`, text: readFileSync(new URL(`../demo/backend/${f}`, import.meta.url), "utf8") });

function routes(api: BackendApi): string[] {
  return api.endpoints.map((e) => `${e.method} ${e.path}`).sort();
}

function endpoint(api: BackendApi, key: string) {
  const e = api.endpoints.find((x) => `${x.method} ${x.path}` === key);
  if (!e) throw new Error(`no ${key} in ${routes(api).join(", ")}`);
  return e;
}

describe("reading routes from backend code", () => {
  it("reads a route written across several lines, and route() chains", () => {
    const api = readBackend([
      {
        file: "server.js",
        text: `import express from "express";
const app = express();
app.get(
  "/api/users",
  (req, res) => res.json([]),
);
app.route("/api/items").get((req, res) => res.json([])).post((req, res) => res.status(201).json({ id: 1 }));
app.listen(3000);`,
      },
    ]);
    expect(routes(api)).toEqual(["GET /api/items", "GET /api/users", "POST /api/items"]);
    expect(endpoint(api, "GET /api/users").line).toBe(3);
    expect(api.unread).toEqual([]);
  });

  it("puts the prefix of a mounted router in front of its routes, across files", () => {
    const api = readBackend([
      { file: "src/app.ts", text: `import express from "express";\nimport users from "./routes/users.js";\nimport { orders } from "./routes/orders";\nconst app = express();\napp.use("/api/users", users);\nconst api = express.Router();\napi.use("/orders", orders);\napp.use("/api", api);\nexport default app;` },
      { file: "src/routes/users.ts", text: `import { Router } from "express";\nconst router = Router();\nrouter.get("/", (req, res) => res.json([]));\nrouter.get("/:id", (req, res) => res.json({ id: 1 }));\nexport default router;` },
      { file: "src/routes/orders.ts", text: `import express from "express";\nexport const orders = express.Router();\norders.post("/", (req, res) => res.json({ ok: true }));` },
    ]);
    expect(routes(api)).toEqual(["GET /api/users", "GET /api/users/:id", "POST /api/orders"]);
    expect(endpoint(api, "GET /api/users/:id").file).toBe("src/routes/users.ts");
  });

  it("reads Fastify plugins registered with a prefix, Fastify route objects and Hono sub-apps", () => {
    const fastify = readBackend([
      { file: "server.js", text: `import Fastify from "fastify";\nimport users from "./users.js";\nconst app = Fastify();\napp.register(users, { prefix: "/api/users" });\napp.route({ method: ["GET", "HEAD"], url: "/health", handler: async () => ({ ok: true }) });` },
      { file: "users.js", text: `export default async function users(fastify) {\n  fastify.get("/:id", async (request, reply) => ({ id: 1, name: "a" }));\n}` },
    ]);
    expect(routes(fastify)).toEqual(["GET /api/users/:id", "GET /health", "HEAD /health"]);
    expect(endpoint(fastify, "GET /api/users/:id").response).toBe("{ id: number; name: string }");

    const hono = readBackend([
      { file: "index.ts", text: `import { Hono } from "hono";\nimport books from "./books";\nconst app = new Hono();\napp.route("/api/books", books);\nexport default app;` },
      { file: "books.ts", text: `import { Hono } from "hono";\nconst books = new Hono();\nbooks.get("/", (c) => c.json([{ title: "x" }]));\nexport default books;` },
    ]);
    expect(routes(hono)).toEqual(["GET /api/books"]);
    expect(endpoint(hono, "GET /api/books").response).toBe("Array<{ title: string }>");
  });

  it("reads Next.js file routes", () => {
    const api = readBackend([
      { file: "app/api/users/[id]/route.ts", text: `import { NextResponse } from "next/server";\nexport async function GET(req: Request) {\n  return NextResponse.json({ id: 1, fullName: "Ada" });\n}\nexport const DELETE = async () => new Response(null, { status: 204 });` },
      { file: "src/app/(shop)/api/cart/route.js", text: `export function POST() { return Response.json({ items: [] }, { status: 201 }); }` },
      { file: "pages/api/hello.ts", text: `export default function handler(req, res) {\n  if (req.method === "POST") return res.status(201).json({ created: true });\n  res.status(200).json({ name: "x" });\n}` },
      { file: "pages/api/any.js", text: `export default function handler(req, res) { res.json({ ok: true }); }` },
    ]);
    expect(routes(api)).toEqual(["ANY /api/any", "DELETE /api/users/:id", "GET /api/users/:id", "POST /api/cart", "POST /api/hello"]);
    expect(endpoint(api, "GET /api/users/:id").response).toBe("{ id: number; fullName: string }");
    expect(endpoint(api, "POST /api/cart").response).toBe("{ items: Array<unknown> }");
    expect(api.unread.map((u) => u.reason)).toEqual([expect.stringMatching(/pages\/api\/any\.js handles every method in one function/), expect.stringMatching(/pages\/api\/hello\.ts.*handles more than the methods changehop could read/)]);
  });

  it("lists what it cannot read", () => {
    const api = readBackend([
      { file: "server.js", text: `import express from "express";\nconst app = express();\nconst base = "/api";\napp.get(base + "/users", (req, res) => res.json([]));\nconst lost = express.Router();\nlost.get("/x", (req, res) => res.json({}));\napp.use(prefixFor("admin"), express.Router());` },
      { file: "helpers.js", text: `import express from "express";\nexport function noRoutes() { return express.json(); }` },
    ]);
    const reasons = api.unread.map((u) => `${u.file}:${u.line ?? ""} ${u.reason}`);
    expect(reasons).toEqual([
      expect.stringMatching(/^server\.js:4 .*path is computed/),
      expect.stringMatching(/^server\.js:5 .*router "lost" .* never mounted/),
      expect.stringMatching(/^server\.js:7 .*mounted under a computed prefix/),
    ]);
    expect(routes(api)).toEqual(["GET /x"]);
  });
});

describe("reading response and request shapes from backend code", () => {
  const api = readBackend([demo("app.js"), demo("store.js"), demo("server.js")]);

  it("follows the demo's handlers into store.js", () => {
    expect(routes(api)).toEqual(["GET /api/orders", "GET /api/orders/:id", "GET /api/users", "GET /api/users/:id", "POST /api/orders", "POST /api/users"]);
    expect(endpoint(api, "GET /api/users").response).toBe("Array<{ id: number; name: string; email: string }>");
    expect(endpoint(api, "GET /api/users/:id").response).toBe("{ id: number; name: string; email: string }");
    expect(endpoint(api, "GET /api/orders").response).toBe(
      "Array<{ id: number; userId: number; items: Array<{ product: string; quantity: number; unitPrice: number }>; total: number; status: string }>",
    );
    expect(endpoint(api, "POST /api/users").request).toBe("{ name: unknown; email: unknown }");
    expect(endpoint(api, "POST /api/users").deps).toEqual(["backend/app.js", "backend/store.js"]);
    expect(api.unread).toEqual([]);
  });

  it("sees a renamed field in the store, a file with no routes in it", () => {
    const renamed = { file: "backend/store.js", text: demo("store.js").text.replace(/\bname: "/g, 'fullName: "').replace("{ id: nextUserId++, name, email }", "{ id: nextUserId++, fullName: name, email }") };
    const after = readBackend([demo("app.js"), renamed, demo("server.js")]);
    expect(endpoint(after, "GET /api/users").response).toBe("Array<{ id: number; fullName: string; email: string }>");
  });

  it("says why a shape could not be read, instead of guessing", () => {
    const opaque = readBackend([
      { file: "server.js", text: `import express from "express";\nimport { db } from "./db.js";\nconst app = express();\napp.get("/api/users", async (req, res) => res.json(await db.query("select * from users")));\napp.get("/api/me", (req, res) => res.json({ ...req.user, admin: false }));\napp.get("/api/ok", (req, res) => res.sendStatus(204));` },
      { file: "db.js", text: `import pg from "pg";\nexport const db = new pg.Pool();` },
    ]);
    const users = endpoint(opaque, "GET /api/users");
    expect(users.response).toBeNull();
    expect(users.why).toMatch(/db\.query\(\)/);
    expect(endpoint(opaque, "GET /api/me").response).toBeNull();
    expect(endpoint(opaque, "GET /api/me").why).toMatch(/spread/);
    expect(endpoint(opaque, "GET /api/ok").response).toBe("none");
  });

  it("a field read from `req.body ?? {}` is request input, not undefined (Phase 3 check on the demo)", () => {
    const api = readBackend([demo("app.js"), demo("store.js")]);
    const shape = endpoint(api, "POST /api/orders").response!;
    expect(shape).not.toContain("undefined");
    expect(shape).toMatch(/^\{ id: number; userId: unknown; items: unknown; total: number; status: string \}$/);
    expect(endpoint(api, "POST /api/users").response).toBe("{ id: number; name: unknown; email: unknown }");
  });
});
