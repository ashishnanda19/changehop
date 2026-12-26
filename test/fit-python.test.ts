import { describe, expect, it } from "vitest";
import { fit, project, seen, type Files } from "./fit-helpers.js";

const MODELS = "from pydantic import BaseModel\n\n\nclass Order(BaseModel):\n    number: int\n    name: str\n    note: str = \"\"\n\n\nclass Shop:\n    def __init__(self):\n        self.owner = \"Ada\"\n\n    def open(self): ...\n";
const base: Files = { "app/__init__.py": "", "app/models.py": MODELS, "app/a.py": "x = 1\n" };
const meet = (change: (t: string) => string, use: string, more: Files = {}) => fit(project(base, { "app/models.py": change(MODELS), ...more }, { "app/use.py": use }), "ann", "bob");
const rename = (t: string) => t.replace("name: str", "buyer: str").replace("self.owner", "self.boss").replace("def open", "def start");

describe("changehop fit: fields of Python classes", () => {
  it("a field that one renamed and the other newly reads", () => {
    const r = meet(rename, "from .models import Order, Shop\nfrom app import models\n\n\ndef find() -> Order | None: ...\n\n\ndef say(order: Order, rows: list[models.Order]):\n    print(order.name)\n    for row in rows:\n        print(row.name)\n    one = find()\n    shop = Shop()\n    shop.open()\n    return one.number, shop.owner, Order.name\n");
    expect(seen(r)).toEqual(["break py-field app/use.py:14", "break py-field app/use.py:15", "break py-field app/use.py:9"]);
    expect(r.findings.find((f) => f.line === 9)).toMatchObject({ by: "bob", other: "ann", message: 'reads "name" from Order, which has no such field (app/models.py:4).', why: 'took "name" out of Order (it was at line 6)' });
  });

  it("a class that is made without what it now needs, or with what it no longer has", () => {
    const r = meet((t) => t.replace('note: str = ""', "size: int"), 'from app.models import Order\n\n\ndef make(n):\n    return Order(number=n, name="Ada", note="x")\n');
    expect(seen(r)).toEqual(["break py-field app/use.py:5", "break py-missing app/use.py:5"]);
    expect(r.findings.find((f) => f.kind === "py-missing")!.message).toBe('makes Order without "size", which it needs (app/models.py:4).');
  });

  it("says nothing where it is not sure", () => {
    expect(seen(meet(rename, "from .models import Order\n\n\ndef say(order, other: Order):\n    other = load()\n    print(order.name, other.name)\n    return Order(**order)\n"))).toEqual([]);
    // Moved to a parent; and names that come from elsewhere.
    expect(seen(meet((t) => t.replace("class Order(BaseModel):\n    number: int\n    name: str\n", "class Base(BaseModel):\n    name: str\n\n\nclass Order(Base):\n    number: int\n"), "from .models import Order\n\n\ndef say(order: Order):\n    return order.name, order.made_by_magic\n"))).toEqual([]);
  });
});
