/**
 * A stand-in for the model behind a coding agent, on 127.0.0.1. It answers
 * from a script and keeps what the agent sent, so that an agent's hooks,
 * tools and command line can be tried without an account or cost.
 *
 * It speaks OpenAI's Responses API and the older chat completions, both
 * streamed. Steps, one for each request that offers tools:
 *   { say: "text" }
 *   { tool: /name/, args: {...} }          a function; args can be a function of the request
 *   { tool: /apply_patch/, input: "..." }  a tool that takes plain text
 *   { status: 429, error: {...} }          the request fails
 */
import { createServer } from "node:http";

export async function startModel(steps = []) {
  const seen = [];
  const left = [...steps];
  const server = createServer(async (q, a) => {
    const parts = [];
    for await (const p of q) parts.push(p);
    const raw = Buffer.concat(parts).toString();
    let body = null;
    try {
      body = JSON.parse(raw || "null");
    } catch {}
    if (q.method === "GET" || !body) {
      if (/\/models/.test(q.url)) return void a.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }], models: [] }));
      return void a.writeHead(404).end();
    }
    const tools = offered(body);
    // A request of its own, for the session's name.
    const main = tools.some((x) => x.name !== "session_title");
    seen.push({ url: q.url, main, tools, body, text: raw });
    const step = main ? left.shift() ?? { say: "Done." } : { say: "Title" };
    if (step.status) return void a.writeHead(step.status, { "content-type": "application/json" }).end(JSON.stringify({ error: step.error ?? { message: "no", type: "error" } }));
    a.writeHead(200, { "content-type": "text/event-stream" });
    if (/chat\/completions/.test(q.url)) chat(a, step, tools, body);
    else responses(a, step, tools, body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    seen,
    left,
    stop: () => (server.close(), server.closeAllConnections()),
  };
}

/** Every tool the agent offers, with those that stand in a group. */
function offered(body) {
  const out = [];
  const walk = (list, group) => {
    for (const t of list ?? []) {
      const name = t.name ?? t.function?.name ?? t.type;
      if (t.tools) walk(t.tools, name);
      else out.push({ name, group, type: t.type });
    }
  };
  walk(body.tools);
  // Newer ones offer tools inside the conversation.
  for (const item of Array.isArray(body.input) ? body.input : []) if (item?.tools) walk(item.tools);
  return out;
}

function pick(step, tools) {
  const t = tools.find((x) => step.tool.test(x.name) || step.tool.test(`${x.group ?? ""}${x.name}`));
  if (!t) throw new Error(`no tool like ${step.tool}; offered: ${tools.map((x) => `${x.group ?? ""}${x.name}`).join(", ")}`);
  return t;
}

let n = 0;

function responses(a, step, tools, body) {
  const id = `r${++n}`;
  const send = (type, more) => a.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
  send("response.created", { response: { id, object: "response", status: "in_progress", output: [] } });
  let item;
  if (step.tool) {
    const t = pick(step, tools);
    const call = { id: `c${n}`, call_id: `call_${n}`, name: t.name, ...(t.group && t.group !== "functions" ? { namespace: t.group } : {}), status: "completed" };
    item = t.type === "custom" ? { type: "custom_tool_call", ...call, input: step.input } : { type: "function_call", ...call, arguments: JSON.stringify(typeof step.args === "function" ? step.args(body) : step.args ?? { input: step.input }) };
  } else item = { type: "message", id: `m${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.say, annotations: [] }] };
  send("response.output_item.added", { output_index: 0, item: item.type === "message" ? { ...item, content: [] } : item });
  if (item.type === "message") send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: step.say });
  send("response.output_item.done", { output_index: 0, item });
  send("response.completed", { response: { id, object: "response", status: "completed", model: body.model, output: [item], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } });
  a.end();
}

function chat(a, step, tools, body) {
  const id = `chat${++n}`;
  const send = (delta, finish_reason = null) => a.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (step.tool) {
    const t = pick(step, tools);
    send({ role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: t.name, arguments: JSON.stringify(typeof step.args === "function" ? step.args(body) : step.args) } }] });
    send({}, "tool_calls");
  } else {
    send({ role: "assistant", content: step.say });
    send({}, "stop");
  }
  a.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\ndata: [DONE]\n\n`);
  a.end();
}
