import { describe, expect, it } from "vitest";
import { extractRoutes, looksLikeServerCode, normalizePath, sameRoute } from "../src/core/routes.js";

const app = `import express from "express";
const app = express();
// app.get("/commented-out", ...)
app.get("/api/users", (req, res) => {
  res.json(users);
});
app.post('/api/users', (req, res) => {
  res.status(201).json(add(req.body));
});
router.delete(\`/api/orders/:id\`, handler);
`;

describe("route detection", () => {
  it("finds one-line route definitions with the lines they cover", () => {
    expect(extractRoutes(app)).toEqual([
      { method: "GET", path: "/api/users", start: 4, end: 6 },
      { method: "POST", path: "/api/users", start: 7, end: 9 },
      { method: "DELETE", path: "/api/orders/:id", start: 10, end: 11 },
    ]);
  });

  it("finds routes written across several lines, and route() chains", () => {
    const text = `import express from "express";
const app = express();
app.get(
  "/api/users",
  (req, res) => res.json([]),
);
app.route("/api/items").get(list).post(add);
`;
    expect(extractRoutes(text, "server.js")).toEqual([
      { method: "GET", path: "/api/users", start: 3, end: 6 },
      { method: "GET", path: "/api/items", start: 7, end: 7 },
      { method: "POST", path: "/api/items", start: 7, end: 8 },
    ]);
  });

  it("only treats server code as having routes", () => {
    expect(looksLikeServerCode(app)).toBe(true);
    expect(looksLikeServerCode('const r = await axios.get("/api/users");')).toBe(false);
    expect(looksLikeServerCode("const router = Router();")).toBe(true);
  });

  it("matches published paths to routes, ignoring parameter names and mount prefixes", () => {
    expect(normalizePath("/api/users/:userId/")).toBe("/api/users/:");
    expect(normalizePath("/api/users/{id}")).toBe("/api/users/:");
    expect(sameRoute({ method: "GET", path: "/api/users/:id" }, { method: "GET", path: "/api/users/:userId" })).toBe(true);
    expect(sameRoute({ method: "GET", path: "/api/users/:id" }, { method: "GET", path: "/users/:id" })).toBe(true);
    expect(sameRoute({ method: "GET", path: "/api/users/:id" }, { method: "POST", path: "/api/users/:id" })).toBe(false);
    expect(sameRoute({ method: "GET", path: "/api/users" }, { method: "GET", path: "/" })).toBe(false);
  });
});
