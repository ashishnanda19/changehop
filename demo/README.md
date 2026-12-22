# bridge demo app

A tiny app for trying bridge with two agents:

- **Claude Code** owns `backend/` (a zero-dependency Node API).
- **Cursor** owns `frontend/` (a static page that calls the API).

Run it with `npm start` and open http://localhost:3000.

## API

| Method | Path             | Response                                   |
| ------ | ---------------- | ------------------------------------------ |
| GET    | `/api/users`     | `[{ id: number, name: string }]`           |
| GET    | `/api/users/:id` | `{ id, name, email, role }` or 404         |

## The scenario bridge is built for

Ask Claude Code to rename `name` to `fullName` in the API. Cursor's frontend
breaks unless someone tells it. With bridge, Claude Code publishes the change,
you approve it, and Cursor picks it up on its next task. (Publishing arrives
in step 2; in step 1 both agents can only call `ping`.)
