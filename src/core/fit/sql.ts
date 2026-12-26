/** What SQL text changes and uses: enough of it to see that a table or column it needs is gone. */

export interface Op {
  /** `new`: made. `gone`: dropped or renamed. `use`: it has to be there. */
  do: "new" | "gone" | "use";
  table: string;
  /** Null: the table itself. */
  column: string | null;
  line: number;
  /** IF [NOT] EXISTS, or inside a condition: no failure when it is there already. */
  careful?: boolean;
  /** The new name, when it was renamed. */
  to?: string;
}

const ID = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[A-Za-z_][\w$]*)`;
const NAME = String.raw`${ID}(?:\s*\.\s*${ID}){0,2}`;
const bare = (id: string) => id.replace(/^["`[]|["`\]]$/g, "");
/** Without the schema and the quotes, in small letters: SQL does not tell them apart. */
export const plainName = (name: string): string => bare(name.split(/\s*\.\s*(?=["`[\w])/).at(-1)!.trim()).toLowerCase();

/** Comments out, texts emptied; lines and lengths stay. */
export function stripSql(text: string): string {
  return text.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|(\$\w*\$)[\s\S]*?\1/g, (m) => (m[0] === "'" ? `'${blank(m.slice(1, -1))}'` : blank(m)));
}
const blank = (s: string) => s.replace(/[^\n]/g, " ");

/** The part of a file that is run to go back. */
const DOWN = /^\s*(?:--\s*(?:\+goose\s+down|migrate:down|\+migrate\s+down|!downs|down\s+migration|@down)\b|--\s*rollback\b)[\s\S]*/im;

export function sqlOps(source: string, first = 1): Op[] {
  const text = stripSql(source.replace(DOWN, ""));
  const ops: Op[] = [];
  let start = 0;
  for (const part of text.split(";")) {
    const lead = part.length - part.trimStart().length;
    const at = (offset: number) => first + text.slice(0, start + lead + offset).split("\n").length - 1;
    statement(part.slice(lead), at, ops);
    start += part.length + 1;
  }
  return ops;
}

function statement(s: string, at: (offset: number) => number, ops: Op[]): void {
  const put = (kind: Op["do"], table: string, column: string | null, offset: number, more: Partial<Op> = {}) => ops.push({ do: kind, table: plainName(table), column: column === null ? null : plainName(column), line: at(offset), ...more });
  const re = (source: string) => s.match(new RegExp(`^${source}`, "i"));
  let m: RegExpMatchArray | null;
  if ((m = re(String.raw`create\s+(?:unlogged\s+)?table\s+(if\s+not\s+exists\s+)?(${NAME})`))) return void put("new", m[2]!, null, 0, m[1] ? { careful: true } : {});
  if ((m = re(String.raw`drop\s+table\s+(if\s+exists\s+)?(${NAME}(?:\s*,\s*${NAME})*)`))) {
    for (const t of m[2]!.split(/\s*,\s*/)) put("gone", t, null, 0);
    return;
  }
  if ((m = re(String.raw`create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:${NAME}\s+)?on\s+(?:only\s+)?(${NAME})(?:\s+using\s+\w+)?\s*\(((?:[^()]|\([^()]*\))*)\)`))) {
    for (const c of topLevel(m[2]!)) if (new RegExp(`^\\s*${ID}(\\s+(asc|desc|\\w+_ops).*)?$`, "i").test(c)) put("use", m[1]!, c.trim().match(new RegExp(`^${ID}`))![0], 0);
    return;
  }
  if ((m = re(String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${NAME})\s+`))) {
    const table = m[1]!;
    let offset = m[0].length;
    for (const action of topLevel(s.slice(offset))) {
      const a = action.trimStart();
      const here = offset + (action.length - a.length);
      const is = (source: string) => a.match(new RegExp(`^${source}`, "i"));
      let x: RegExpMatchArray | null;
      if ((x = is(String.raw`rename\s+(?:to|as)\s+(${NAME})`))) put("gone", table, null, here, { to: plainName(x[1]!) }), put("new", x[1]!, null, here);
      else if (is(String.raw`rename\s+(constraint|index|key)\b`)) put("use", table, null, here);
      else if ((x = is(String.raw`rename\s+(?:column\s+)?(${ID})\s+to\s+(${ID})`))) put("gone", table, x[1]!, here, { to: plainName(x[2]!) }), put("new", table, x[2]!, here);
      else if ((x = is(String.raw`add\s+(?:constraint\s+${ID}\s+)?(?:foreign\s+key|unique|primary\s+key)\s*(?:${ID}\s*)?\(([^()]*)\)(?:\s*references\s+(${NAME}))?`))) {
        for (const c of x[1]!.split(",")) if (new RegExp(`^\\s*${ID}\\s*$`).test(c)) put("use", table, c.trim(), here);
        if (x[2]) put("use", x[2], null, here);
      } else if (is(String.raw`add\s+(constraint|check|index|key|fulltext|spatial|partition)\b`)) put("use", table, null, here);
      else if ((x = is(String.raw`add\s+(?:column\s+)?(if\s+not\s+exists\s+)?(${ID})\s`))) put("new", table, x[2]!, here, x[1] ? { careful: true } : {});
      else if (is(String.raw`drop\s+(constraint|index|foreign|primary|check|partition)\b`)) put("use", table, null, here);
      else if ((x = is(String.raw`drop\s+(?:column\s+)?(?:if\s+exists\s+)?(${ID})`))) put("gone", table, x[1]!, here);
      else if ((x = is(String.raw`change\s+(?:column\s+)?(${ID})\s+(${ID})\s`)) && plainName(x[1]!) !== plainName(x[2]!)) put("gone", table, x[1]!, here, { to: plainName(x[2]!) }), put("new", table, x[2]!, here);
      else if ((x = is(String.raw`(?:alter|modify|change)\s+(?:column\s+)?(${ID})`))) put("use", table, x[1]!, here);
      else put("use", table, null, here);
      offset += action.length + 1;
    }
    return;
  }
  ops.push(...uses(s, at));
}

function topLevel(s: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of s) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) out.push("");
    else out[out.length - 1] += c;
  }
  return out;
}

const WORDS = new Set("select from where and or not null is in on as join left right inner outer full cross natural using group by order having limit offset union all distinct insert into values update set delete returning with case when then else end exists between like ilike asc desc true false default conflict do nothing excluded count sum min max avg coalesce now lower upper cast interval date time timestamp array any lateral over partition row rows for if temp temporary table view index primary key foreign references unique constraint check cascade restrict begin commit rollback".split(" "));

/** In quotes, every word is a name. */
const reserved = (id: string) => WORDS.has(id.toLowerCase());

/** The tables and columns a query needs. A column only where it is clear whose it is. */
function uses(s: string, at: (offset: number) => number): Op[] {
  if (!/^(select|insert|update|delete|with|merge|replace)\b/i.test(s)) return [];
  const ops: Op[] = [];
  const alias = new Map<string, string>();
  const made = new Set([...s.matchAll(new RegExp(String.raw`(?:\bwith\s+(?:recursive\s+)?|,\s*)(${ID})\s*(?:\([^()]*\)\s*)?as\s*(?:not\s+)?(?:materialized\s+)?\(`, "gi"))].map((m) => plainName(m[1]!)));
  const tables: string[] = [];
  for (const m of s.matchAll(new RegExp(String.raw`\b(from|join|into|update)\s+(?:only\s+)?(${NAME})(?:\s+(?:as\s+)?(${ID}))?`, "gi"))) {
    const table = plainName(m[2]!);
    // `extract(epoch from x)`, `on conflict do update set`
    if (reserved(m[2]!) || /\b(extract|substring|trim|position|overlay)\s*\([^()]*$/i.test(s.slice(0, m.index)) || (/^update$/i.test(m[1]!) && /\b(do|for|on)\s*$/i.test(s.slice(0, m.index)))) continue;
    const name = m[3] && !reserved(m[3]) ? bare(m[3]).toLowerCase() : null;
    if (made.has(table)) continue;
    tables.push(table);
    alias.set(name ?? table, table);
    ops.push({ do: "use", table, column: null, line: at(m.index) });
  }
  for (const m of s.matchAll(new RegExp(String.raw`(?<![\w."\`])(${ID})\s*\.\s*(${ID})(?!\s*[.(])`, "g"))) {
    const table = alias.get(bare(m[1]!).toLowerCase());
    if (table) ops.push({ do: "use", table, column: plainName(m[2]!), line: at(m.index) });
  }
  // One table in the whole statement: a column without a table is its column.
  if (tables.length === 1 && !made.size && (s.match(/\bselect\b/gi)?.length ?? 0) <= 1) {
    for (const m of s.matchAll(new RegExp(String.raw`(?<![\w.:$@"\`%])(${ID})(?!\s*[.(]|[\w"\`])`, "g"))) {
      const word = bare(m[1]!).toLowerCase();
      if (reserved(m[1]!) || word === tables[0] || alias.has(word) || /\bas\s+$/i.test(s.slice(0, m.index)) || word.includes("\u0000")) continue;
      ops.push({ do: "use", table: tables[0]!, column: word, line: at(m.index) });
    }
  }
  return ops;
}

export const looksLikeSql = (text: string): boolean => /^\s*(?:--[^\n]*\n\s*)*(select\s[\s\S]*\bfrom\s|insert\s+into\s|update\s+\S+(?:\s+\S+)?\s+set\s|delete\s+from\s|with\s+[\s\S]*\bas\s*(?:\w+\s*)?\(|create\s+|alter\s+table\s|drop\s+table\s)/i.test(text);
