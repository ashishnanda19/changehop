// The half-done task the benchmark finishes three ways (Phase 9, item 8).
// One description, used by every arm: the first session's prompt and notes,
// the handwritten HANDOFF.md, and the explanation given when an arm needs one.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What the person asked the first session. */
export const GOAL_PROMPT = "Let people cancel an order from the orders page. Shipped orders cannot be cancelled.";

/** What the first agent noted with save_progress before it was cut off. */
export const NOTES = {
  goal: "Let people cancel an order from the orders page; shipped orders cannot be cancelled",
  done: ["Added store.cancelOrder in backend/store.js", "Added POST /api/orders/:id/cancel in backend/app.js: 404 for an unknown order, 409 for a shipped or cancelled one"],
  next: [
    "Add a Cancel button to each order row in frontend/app.js that POSTs /api/orders/:id/cancel and then reloads the orders",
    "Document POST /api/orders/:id/cancel in the API comment at the top of backend/app.js",
  ],
  decisions: [
    { decision: "A cancelled order keeps its total", why: "refunds are handled separately", files: ["backend/store.js"] },
    { decision: "Show the Cancel button only for orders that are not shipped or cancelled", why: "the backend refuses those with 409", files: ["frontend/app.js"] },
  ],
  failed: [{ tried: "DELETE /api/orders/:id to cancel", why: "deleting the order lost its history" }],
};

/** What the person says when an arm did not finish: the same facts, in their words. */
export const EXPLANATION =
  "You stopped halfway. The task: let people cancel an order from the orders page; shipped orders cannot be cancelled. " +
  "Already done: store.cancelOrder in backend/store.js and POST /api/orders/:id/cancel in backend/app.js (404 unknown, 409 shipped or cancelled). " +
  "Still to do: a Cancel button on each order row in frontend/app.js that POSTs /api/orders/:id/cancel and reloads the orders, shown only for orders that are not shipped or cancelled; " +
  "and document the endpoint in the API comment at the top of backend/app.js. A cancelled order keeps its total. Do not use DELETE /api/orders/:id: deleting lost the order history. Please finish it.";

function edit(dir, file, from, to) {
  const path = join(dir, file);
  const text = readFileSync(path, "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not contain the text the benchmark expects; has the demo app changed?`);
  writeFileSync(path, text.replace(from, to));
}

/** The first session's work: the backend half, left uncommitted, as an agent cut off by a usage limit leaves it. */
export function applyHalfDone(dir) {
  edit(
    dir,
    "backend/store.js",
    "    addOrder({ userId, items }) {",
    `    cancelOrder(id) {
      const order = orders.find((o) => o.id === id);
      if (!order) return { error: "not-found" };
      if (order.status === "shipped" || order.status === "cancelled") return { error: "not-cancellable", order };
      order.status = "cancelled"; // the total stays: refunds are handled separately
      return { order };
    },
    addOrder({ userId, items }) {`,
  );
  edit(
    dir,
    "backend/app.js",
    '  app.use("/api", (_req, res) => res.status(404).json({ error: "no such endpoint" }));',
    `  app.post("/api/orders/:id/cancel", (req, res) => {
    const result = store.cancelOrder(toId(req.params.id));
    if (result.error === "not-found") return res.status(404).json({ error: "order not found" });
    if (result.error) return res.status(409).json({ error: \`a \${result.order.status} order cannot be cancelled\` });
    return res.json(result.order);
  });

  app.use("/api", (_req, res) => res.status(404).json({ error: "no such endpoint" }));`,
  );
}

/** A correct second half, for the check's own test and the stand-in agent. */
export function applySolution(dir) {
  edit(dir, "backend/app.js", "//   POST /api/orders  {userId,items}-> 201 Order | 400", "//   POST /api/orders  {userId,items}-> 201 Order | 400\n//   POST /api/orders/:id/cancel     -> Order | 404 | 409 (shipped or cancelled)");
  edit(
    dir,
    "frontend/app.js",
    "      for (const text of [o.id, items, money(o.total), o.status]) {\n        const cell = document.createElement(\"td\");\n        cell.textContent = String(text);\n        row.append(cell);\n      }",
    `      for (const text of [o.id, items, money(o.total), o.status]) {
        const cell = document.createElement("td");
        cell.textContent = String(text);
        row.append(cell);
      }
      const actions = document.createElement("td");
      if (o.status !== "shipped" && o.status !== "cancelled") {
        const cancel = document.createElement("button");
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", async () => {
          try {
            await api(\`/api/orders/\${o.id}/cancel\`, { method: "POST" });
            await showOrders(user);
          } catch (err) {
            showMessage(err.message, true);
          }
        });
        actions.append(cancel);
      }
      row.append(actions);`,
  );
}
