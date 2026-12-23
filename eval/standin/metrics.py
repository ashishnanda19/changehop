# Usage: python3 metrics.py <run.jsonl>  -> one JSON line with tokens, cost, turns and tool use
import json, sys, collections
model = None; tools = collections.Counter(); backend_reads = []; result = {}
for line in open(sys.argv[1]):
    try: d = json.loads(line)
    except Exception: continue
    if d.get("type") == "system" and d.get("subtype") == "init": model = d.get("model")
    if d.get("type") == "assistant":
        for c in d["message"]["content"]:
            if c.get("type") == "tool_use":
                name = c["name"].replace("mcp__changehop__", "changehop:")
                tools[name] += 1
                inp = json.dumps(c["input"])
                if name in ("Read", "Grep", "Glob") and "backend" in inp: backend_reads.append(name)
    if d.get("type") == "result": result = d
u = result.get("usage", {})
total_in = u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0)
print(json.dumps({
    "model": model, "ok": result.get("subtype"), "turns": result.get("num_turns"),
    "input": total_in, "output": u.get("output_tokens", 0), "total": total_in + u.get("output_tokens", 0),
    "uncached_in": u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0),
    "cost": round(result.get("total_cost_usd", 0), 3), "secs": round(result.get("duration_ms", 0) / 1000),
    "tools": dict(tools), "backend_lookups": len(backend_reads),
}))
