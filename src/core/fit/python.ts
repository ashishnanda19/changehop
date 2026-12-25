/** The same for a Python file, read line by line: enough for imports and for names at the top of a module. */
export interface PyFacts {
  imports: Array<{ module: string; line: number; names: Array<{ name: string; line: number }> }>;
  /** Names the module has: definitions, assignments and imports outside of functions and classes. */
  top: Map<string, number>;
  /** `from x import *`, `__getattr__`, `globals()`: it has more than can be read here. */
  open: boolean;
  /** Every name that is declared or imported anywhere. */
  declared: Map<string, number>;
  used: Map<string, number>;
}

const NAME = /[A-Za-z_]\w*/g;

/** The code without comments and the contents of strings; line numbers stay. */
function bare(source: string): string {
  return source.replace(/("""|''')[\s\S]*?\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*/g, (m) => (m[0] === "#" ? "" : `""${"\n".repeat(m.split("\n").length - 1)}`));
}

export function readPython(source: string): PyFacts {
  const f: PyFacts = { imports: [], top: new Map(), open: false, declared: new Map(), used: new Map() };
  const lines = bare(source).split("\n");
  const put = (name: string, line: number, top: boolean) => {
    if (!f.declared.has(name)) f.declared.set(name, line);
    if (top && !f.top.has(name)) f.top.set(name, line);
  };
  let inside: number | null = null; // the indent of the function or class we are in
  for (let i = 0; i < lines.length; i++) {
    const start = i + 1;
    let l = lines[i]!;
    // A bracket or a backslash carries the line on.
    const rows = [l];
    const open = (s: string) => (s.match(/[([{]/g)?.length ?? 0) - (s.match(/[)\]}]/g)?.length ?? 0);
    const isImport = /^\s*(from\s+[\w.]+\s+import|import)\b/.test(l);
    if (isImport) {
      while (i + 1 < lines.length && (open(rows.join(" ")) > 0 || rows.at(-1)!.trimEnd().endsWith("\\"))) rows.push(lines[++i]!);
      l = rows.map((r) => r.replace(/\\\s*$/, "")).join("\n");
    }
    if (!l.trim()) continue;
    const indent = l.length - l.trimStart().length;
    if (inside !== null && indent <= inside) inside = null;
    const top = inside === null;
    const from = l.match(/^\s*from\s+(\.*[\w.]*)\s+import\s+([\s\S]+)$/);
    const plain = l.match(/^\s*import\s+(.+)$/);
    if (from) {
      const names: Array<{ name: string; line: number }> = [];
      from[2]!.split("\n").forEach((row, at) => {
        for (const part of row.replace(/[()]/g, "").split(",")) {
          const m = part.trim().match(/^(\*|\w+)(?:\s+as\s+(\w+))?$/);
          if (!m) continue;
          if (m[1] === "*") {
            f.open = true;
            continue;
          }
          names.push({ name: m[1]!, line: start + at });
          put(m[2] ?? m[1]!, start + at, top);
        }
      });
      f.imports.push({ module: from[1]!, line: start, names });
      continue;
    }
    if (plain) {
      for (const part of plain[1]!.split(",")) {
        const m = part.trim().match(/^([\w.]+)(?:\s+as\s+(\w+))?$/);
        if (!m) continue;
        f.imports.push({ module: m[1]!, line: start, names: [] });
        put(m[2] ?? m[1]!.split(".")[0]!, start, top);
      }
      continue;
    }
    const def = l.match(/^\s*(?:async\s+)?(def|class)\s+(\w+)/);
    if (def) {
      put(def[2]!, start, top);
      if (def[2] === "__getattr__" && top) f.open = true;
      if (inside === null) inside = indent;
    } else {
      const assigned = l.match(/^\s*((?:\w+\s*(?::[^=]+)?=(?!=)\s*)+|\w+(?:\s*,\s*\w+)+\s*=(?!=)|\w+\s*:\s*[\w.[\], "|]+$)/)?.[1];
      if (assigned) for (const m of assigned.matchAll(/(?<![.\w])([A-Za-z_]\w*)\s*(?=[,=:])/g)) put(m[1]!, start, top);
      if (/\bglobals\(\)/.test(l)) f.open = true;
    }
    for (const m of l.matchAll(/\b(?:for|as)\s+\(?([\w\s,]+?)\)?\s*(?=\bin\b|[:,)]|$)|\b(\w+)\s*:=|\blambda\s+([^:]*):/g)) for (const n of (m[1] ?? m[2] ?? m[3] ?? "").matchAll(NAME)) put(n[0], start, top);
    if (def) for (const m of l.slice(l.indexOf("(") + 1).matchAll(/(?:^|,)\s*\*{0,2}([A-Za-z_]\w*)/g)) put(m[1]!, start, false);
    for (const m of l.matchAll(/(?<![.\w])[A-Za-z_]\w*(?!\s*=(?!=)[^=]*[,)])/g)) if (!f.used.has(m[0])) f.used.set(m[0], start);
  }
  return f;
}
