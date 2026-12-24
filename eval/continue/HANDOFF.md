# Handoff

**Task:** let people cancel an order from the orders page. Shipped orders cannot be cancelled.

**Done (backend, not committed yet):**
- `store.cancelOrder(id)` in `backend/store.js`.
- `POST /api/orders/:id/cancel` in `backend/app.js`: 404 for an unknown order, 409 for a shipped or cancelled one.

**Left to do:**
1. A Cancel button on each order row in `frontend/app.js`. It POSTs `/api/orders/:id/cancel`, then reloads the orders.
2. Document `POST /api/orders/:id/cancel` in the API comment at the top of `backend/app.js`.

**Decisions:**
- A cancelled order keeps its total: refunds are handled separately.
- Show the Cancel button only for orders that are not shipped or cancelled: the backend refuses those with 409.

**Don't:** use `DELETE /api/orders/:id` to cancel. We tried it: deleting the order lost its history.
