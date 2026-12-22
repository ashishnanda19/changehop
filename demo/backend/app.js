// Demo backend (Claude Code owns this folder). Express 5, in-memory data.
//
// API (the frontend depends on these shapes):
//   GET  /api/users                 -> User[]          User  = { id, name, email }
//   GET  /api/users/:id             -> User | 404
//   POST /api/users   {name,email}  -> 201 User | 400
//   GET  /api/orders[?userId=]      -> Order[]         Order = { id, userId, items, total, status }
//   GET  /api/orders/:id            -> Order | 404     Item  = { product, quantity, unitPrice }
//   POST /api/orders  {userId,items}-> 201 Order | 400
//   Errors are { error: string }.
import express from "express";
import { fileURLToPath } from "node:url";
import { createStore } from "./store.js";

const FRONTEND = fileURLToPath(new URL("../frontend/", import.meta.url));

function toId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

function validItems(items) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every(
      (i) =>
        typeof i?.product === "string" &&
        i.product.trim() !== "" &&
        Number.isInteger(i.quantity) &&
        i.quantity > 0 &&
        typeof i.unitPrice === "number" &&
        i.unitPrice >= 0,
    )
  );
}

export function createApp(store = createStore()) {
  const app = express();
  app.use(express.json());

  app.get("/api/users", (_req, res) => res.json(store.listUsers()));

  app.get("/api/users/:id", (req, res) => {
    const user = store.getUser(toId(req.params.id));
    return user ? res.json(user) : res.status(404).json({ error: "user not found" });
  });

  app.post("/api/users", (req, res) => {
    const { name, email } = req.body ?? {};
    if (typeof name !== "string" || name.trim() === "" || typeof email !== "string" || !email.includes("@")) {
      return res.status(400).json({ error: "name and a valid email are required" });
    }
    return res.status(201).json(store.addUser({ name: name.trim(), email }));
  });

  app.get("/api/orders", (req, res) => {
    if (req.query.userId === undefined) return res.json(store.listOrders());
    const userId = toId(req.query.userId);
    if (!userId) return res.status(400).json({ error: "userId must be a positive integer" });
    return res.json(store.listOrders(userId));
  });

  app.get("/api/orders/:id", (req, res) => {
    const order = store.getOrder(toId(req.params.id));
    return order ? res.json(order) : res.status(404).json({ error: "order not found" });
  });

  app.post("/api/orders", (req, res) => {
    const { userId, items } = req.body ?? {};
    if (!store.getUser(userId)) return res.status(400).json({ error: "userId must be an existing user" });
    if (!validItems(items)) {
      return res.status(400).json({ error: "items must be a non-empty list of { product, quantity, unitPrice }" });
    }
    return res.status(201).json(store.addOrder({ userId, items }));
  });

  app.use("/api", (_req, res) => res.status(404).json({ error: "no such endpoint" }));
  app.use(express.static(FRONTEND));
  return app;
}
