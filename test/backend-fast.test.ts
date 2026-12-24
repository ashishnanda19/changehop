// Phase 12: changehop parses only the backend files that can matter, and the result is the same as parsing them all.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parsedFiles, readBackend, type SourceFile } from "../src/core/backend.js";

const both = (files: SourceFile[]) => {
  const all = readBackend(files, { parseAll: true });
  const fast = readBackend(files);
  expect(fast).toEqual(all);
  return fast;
};
const filler = Array.from({ length: 20 }, (_, i) => ({ file: `server/lib/f${i}.js`, text: `export const add${i} = (a, b) => a + b + ${i};\n` }));

describe("reading only what can hold a route", () => {
  it("skips files with no routes that nothing with routes needs, with the same result", () => {
    const files = [
      { file: "server/app.js", text: 'import express from "express";\nimport { user } from "./store.js";\nconst app = express();\napp.get("/api/users", (req, res) => res.json(user()));\n' },
      { file: "server/store.js", text: 'import { base } from "./base.js";\nexport const user = () => ({ id: 1, ...base() });\n' },
      { file: "server/base.js", text: 'export const base = () => ({ name: "Ada" });\n' },
      ...filler,
    ];
    expect(both(files).endpoints[0]!.response).toContain("name");
    expect(parsedFiles(files).sort()).toEqual(["server/app.js", "server/base.js", "server/store.js"]);
  });

  it("follows an app passed on through files that define no route themselves", () => {
    const api = both([
      { file: "s/index.js", text: 'import express from "express";\nimport setup from "./setup.js";\nconst app = express();\nsetup(app);\n' },
      { file: "s/setup.js", text: 'import { users } from "./barrel.js";\nexport default function setup(app) {\n  users(app);\n}\n' },
      { file: "s/barrel.js", text: 'export { users } from "./users.js";\n' },
      { file: "s/users.js", text: 'export function users(app) {\n  app.get("/users", (req, res) => res.json([{ id: 1 }]));\n}\n' },
      ...filler,
    ]);
    expect(api.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual(["GET /users"]);
  });

  it("reads mounts, Next.js files, decorators, computed access and fastify the same way", () => {
    both([
      { file: "a/main.js", text: 'import express from "express";\nimport r from "./r.js";\nconst app = express();\napp\n  ["use"]("/api", r);\n' },
      { file: "a/r.js", text: 'import { Router } from "express";\nconst r = Router();\nr\n  .\n  get("/x", (req, res) => res.json({ a: 1 }));\nexport default r;\n' },
      { file: "app/api/items/route.ts", text: "export async function GET() {\n  return Response.json([{ id: 1 }]);\n}\n" },
      { file: "pages/api/me.ts", text: "export default function handler(req, res) {\n  res.json({ me: true });\n}\n" },
      { file: "b/users.controller.ts", text: '@Controller("users")\nexport class Users {\n  @Get()\n  list() { return []; }\n}\n' },
      { file: "c/server.js", text: 'import plugin from "./plugin.js";\nconst f = require("fastify")();\nf.register(plugin, { prefix: "/v1" });\nf.route({ method: "GET", url: "/h", handler: () => ({ ok: true }) });\n' },
      { file: "c/plugin.js", text: 'export default async function plugin(f) {\n  f.get("/p", async () => ({ p: 1 }));\n}\n' },
      { file: "d/broken.js", text: 'const app = express();\napp.get("/broken", (((;\n' },
      ...filler,
    ]);
  });

  it("gives the same result for the demo app", () => {
    const dir = fileURLToPath(new URL("../demo/backend/", import.meta.url));
    both(readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => ({ file: `backend/${f}`, text: readFileSync(join(dir, f), "utf8") })));
  });
});
