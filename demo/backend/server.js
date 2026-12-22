// Demo backend. Claude Code owns this folder.
// No dependencies: run with `npm start`, then open http://localhost:3000
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const users = [
  { id: 1, name: "Ada Lovelace", email: "ada@example.com", role: "admin" },
  { id: 2, name: "Grace Hopper", email: "grace@example.com", role: "member" },
  { id: 3, name: "Alan Turing", email: "alan@example.com", role: "member" },
];

const FRONTEND = fileURLToPath(new URL("../frontend/", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function handleApi(method, path) {
  if (method === "GET" && path === "/api/users") {
    return [200, users.map(({ id, name }) => ({ id, name }))];
  }
  const match = path.match(/^\/api\/users\/(\d+)$/);
  if (method === "GET" && match) {
    const user = users.find((u) => u.id === Number(match[1]));
    return user ? [200, user] : [404, { error: "user not found" }];
  }
  return null;
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const api = handleApi(req.method ?? "GET", url.pathname);
  if (api) return sendJson(res, api[0], api[1]);
  if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "no such endpoint" });

  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (file.includes("..")) return sendJson(res, 400, { error: "bad path" });
  try {
    const body = await readFile(join(FRONTEND, file));
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`demo running at http://localhost:${port}`));
}
