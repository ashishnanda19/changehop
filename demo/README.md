# changehop demo app

A small app for trying changehop with two agents:

- **Claude Code** owns `backend/` (an Express 5 API with in-memory users and orders).
- **Grok Build** (formerly Cursor) owns `frontend/` (a plain HTML and JavaScript page that calls the API).

```sh
npm install
npm start        # http://localhost:3000
```

Data lives in memory and resets when the server restarts.

## API

| Method | Path                    | Body                       | Response                                         |
| ------ | ----------------------- | -------------------------- | ------------------------------------------------ |
| GET    | `/api/users`            |                            | `User[]`, where `User = { id, name, email }`      |
| GET    | `/api/users/:id`        |                            | `User` or 404                                    |
| POST   | `/api/users`            | `{ name, email }`          | 201 `User` or 400                                |
| GET    | `/api/orders?userId=`   |                            | `Order[]` (`userId` is optional)                 |
| GET    | `/api/orders/:id`       |                            | `Order` or 404                                   |
| POST   | `/api/orders`           | `{ userId, items }`        | 201 `Order` or 400                               |

`Order = { id, userId, items: { product, quantity, unitPrice }[], total, status }`. Errors are `{ error: string }`.

## The scenario changehop is built for

Ask Claude Code to rename `name` to `fullName` on users, or `unitPrice` to `price` on order items. Grok Build's frontend breaks unless someone tells it. With changehop, Claude Code publishes the change, you review it with `changehop pending` and approve it with `changehop approve`, and Grok Build picks it up on its next task. If you reject it instead, Grok Build never sees it.
