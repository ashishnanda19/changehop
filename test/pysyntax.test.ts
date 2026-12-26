import { describe, expect, it } from "vitest";
import { parsePython, pathOf, statements, within, type Expr, type Stmt } from "../src/core/pysyntax.js";

/** An expression in short words. */
const say = (e: Expr | null): string => {
  if (!e) return "-";
  switch (e.k) {
    case "name": return e.id;
    case "attr": return `${say(e.of)}.${e.name}`;
    case "call": return `${say(e.fn)}(${[...e.args.map(say), ...[...e.kw].map(([k, v]) => `${k}=${say(v)}`), ...(e.more ? ["…"] : [])].join(", ")})`;
    case "str": return JSON.stringify(e.value.replace(/\0/g, "§"));
    case "num": return e.value;
    case "list": return `[${e.items.map(say).join(", ")}]`;
    case "tuple": return `(${e.items.map(say).join(", ")})`;
    case "set": return `{${e.items.map(say).join(", ")}}`;
    case "dict": return `{${e.entries.map((x) => `${x.key ? say(x.key) : "**"}: ${say(x.value)}`).join(", ")}}`;
    case "sub": return `${say(e.of)}[${say(e.index)}]`;
    case "bin": return `(${say(e.left)} ${e.op} ${say(e.right)})`;
    case "if": return `(${say(e.yes)} or ${say(e.no)})`;
    case "comp": return `each(${say(e.of)} of ${e.each.map((x) => `${say(x.target)}:${say(x.from)}`).join()})`;
    case "await": return `await ${say(e.of)}`;
    case "other": return "?";
  }
};
const value = (source: string) => say((parsePython(`x = ${source}`)[0] as Stmt & { k: "assign" }).value);

describe("reading Python", () => {
  it.each([
    ["a.b(1, 'x', key=[1, 2,], **more)", 'a.b(1, "x", key=[1, 2], …)'],
    ["{'a': 1, **b, 'c': {'d': e}}", '{"a": 1, **: b, "c": {"d": e}}'],
    ["f'/items/{item[\"id\"]}/x' 'y'", '"/items/§/xy"'],
    ["Optional[list[dict[str, int]]] | None", "(Optional[list[dict[(str, int)]]] | None)"],
    ["[a.b for a, c in d.items() if a and c]", "each(a.b of (a, c):d.items())"],
    ["{k: v for k, v in x}", "each(v of (k, v):x)"],
    ["(await go(1)) if a else not b", "(await go(1) or ?)"],
    ["lambda a, b=1: a + b", "?"],
    ["a[1:2] + -3", "(a[(1, ?)] + 3)"],
    ["(1,)", "(1)"],
    ["r'\\d' + '''a\nb'''", '("\\\\d" + "a\\nb")'],
    ["a not in b", "(a not b)"],
  ])("%s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("blocks, decorators, parameters and lines", () => {
    const source = `"""Doc: with a colon
and a line"""
import os.path as p
from .models import (
    Item,  # one
    User as U,
)


@router.get(
    "/items",
    response_model=list[Item],
)
async def items(
    db: Session = Depends(get_db), *, limit: int = 10, q: str | None = None, **rest
) -> list[Item]:
    if limit: return []
    for a, b in enumerate(db):
        with open(p) as f:
            pass
    return [Item(id=1)]


class Item(Base, frozen=True):
    id: int
    name: Optional[str] = Field(None, alias="n")

    @property
    def x(self): return self.id

a = b = 1; c = 2
match = 3
`;
    const all = parsePython(source);
    expect(all.map((s) => `${s.k}:${s.line}-${s.endLine}`)).toEqual(["expr:1-2", "import:3-3", "import:4-7", "def:14-21", "class:24-29", "assign:31-31", "assign:31-31", "assign:32-32"]);
    expect(all[2]).toMatchObject({ module: ".models", names: [{ name: "Item", as: "Item", line: 5 }, { name: "User", as: "U", line: 6 }] });
    const def = all[3] as Stmt & { k: "def" };
    expect(def.decorators.map(say)).toEqual(['router.get("/items", response_model=list[Item])']);
    expect(def.params.map((x) => `${x.star}${x.name}: ${say(x.type)} = ${say(x.value)}`)).toEqual(["db: Session = Depends(get_db)", "limit: int = 10", "q: (str | None) = None", "**rest: - = -"]);
    expect(say(def.returns)).toBe("list[Item]");
    expect([...statements(def.body)].map((s) => (s.k === "block" ? s.word : s.k))).toEqual(["if", "return", "for", "with", "other", "return"]);
    const cls = all[4] as Stmt & { k: "class" };
    expect([cls.bases.map(say), [...cls.kw.keys()], cls.body.map((s) => s.k)]).toEqual([["Base"], ["frozen"], ["assign", "assign", "def"]]);
  });

  it("goes on after what it does not know", () => {
    const all = parsePython('def f(a:\n  x\n$$ ??\nprint "old"\nif True:\n\tb = 1\nc = d("e")\n');
    expect([...statements(all)].some((s) => s.k === "assign" && pathOf(s.targets[0]) === "c")).toBe(false); // the bracket never closes
    const after = parsePython('x = 1 +\nprint "old"\nc = d("e")\n').at(-1)!;
    expect(after.k === "assign" && [...within(after.value)].length).toBe(3);
  });
});
