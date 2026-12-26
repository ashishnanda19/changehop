import { describe, expect, it } from "vitest";
import { fit, project, seen } from "./fit-helpers.js";

const TYPES = `export interface Order {
  id: number;
  price: number;
  note?: string;
  status: Status;
}
export type Status = "open" | "closed";
export enum Size { Small = "s", Large = "l" }
export interface Store { load(id: number): Promise<Order>; list(): Order[] }
`;
const renamed = TYPES.replace("price: number", "amount: number");
const USER = (code: string) => ({ "src/user.ts": `import { Size, type Order, type Status, type Store } from "./types.js";\n${code}\n` });
/** ann changes the types, bob writes the code. */
const meet = (types: string, code: string, more = {}) => fit(project({ "src/types.ts": TYPES, ...more }, { "src/types.ts": types }, USER(code)), "ann", "bob");

describe("changehop fit: shared TypeScript types", () => {
  it.each([
    ["a parameter", "export const f = (o: Order) => o.price;"],
    ["a pattern", "export function f({ price }: Order) { return price; }"],
    ["a variable", "export function f(all: Order[]) { const o = all[0]; return o!.price; }"],
    ["a loop", "export function f(all: Order[]) { for (const o of all) console.log(o.price); }"],
    ["a list's callback", "export const f = (all: readonly Order[]) => all.filter((o) => o.id).map((o) => o.price);"],
    ["await", "export async function f(s: Store) { const o = await s.load(1); return o.price; }"],
    ["then", "export const f = (s: Store) => s.load(1).then((o) => o.price);"],
    ["optional", "export const f = (o?: Order | null) => o?.price ?? 0;"],
    ["Partial and Pick", 'export const f = (o: Partial<Pick<Order, "id">> & Order) => o.price;'],
    ["a cast", "export const f = (o: unknown) => (o as Order).price;"],
    ["state of React", "declare function useState<T>(x: T): [T, (x: T) => void];\nexport function f() { const [o] = useState<Order>(null!); return o.price; }"],
  ])("a field one branch renamed, and the other newly reads: %s", (_, code) => {
    const r = meet(renamed, code);
    expect(r.findings.map((f) => f.kind)).toEqual(["type-field"]);
    expect(r.findings[0]).toMatchObject({ level: "break", file: "src/user.ts", by: "bob", other: "ann" });
    expect(r.findings[0]!.message).toBe('reads "price" from Order, which has no such field (src/types.ts:1).');
    expect(r.findings[0]!.why).toBe('took "price" out of Order (it was at src/types.ts:3), which now has "amount"');
  });

  it("an object without a field that is now required, and one with a field that is gone", () => {
    const more = TYPES.replace("note?: string;", "currency: string;");
    const r = meet(more, 'export const a: Order = { id: 1, price: 2, status: "open", note: "x" };\nexport function b(): Order {\n  return { id: 1, price: 2, status: "open" };\n}');
    expect(seen(r)).toEqual(["break type-missing src/user.ts:2", "break type-extra src/user.ts:2"].sort());
    expect(r.findings.find((f) => f.kind === "type-missing")).toMatchObject({ message: 'makes an Order without "currency", which it needs (src/types.ts:4).', why: 'added "currency" to Order, and it is required' });
  });

  it("the argument of a function of the project, and what is pushed on a list", () => {
    const more = TYPES.replace("note?: string;", "note: string;");
    const r = meet(more, 'import { save } from "./save.js";\nsave({ id: 1, price: 2, status: "open" });', { "src/save.ts": 'import type { Order } from "./types.js";\nexport function save(o: Order) { return o; }\n' });
    expect(seen(r)).toEqual(["break type-missing src/user.ts:3"]);
    expect(r.findings[0]!.why).toBe('made "note" of Order required');
  });

  it("a word of a union and a member of an enum that are gone", () => {
    const now = TYPES.replace('"open" | "closed"', '"active" | "closed"').replace('Small = "s"', 'Tiny = "s"');
    const r = meet(now, 'export const f = (o: Order) => o.status === "open";\nexport const g = (s: Status) => { switch (s) { case "open": return 1; } };\nexport const h = Size.Small;');
    expect(seen(r)).toEqual(["break type-value src/user.ts:2", "break type-value src/user.ts:4"]);
    expect(r.findings[0]!.why).toBe('took "open" out of Status, which now has "active"');
  });

  it("a class that has to have a method now", () => {
    const now = TYPES.replace("list(): Order[]", "list(): Order[]; close(): void");
    const r = meet(now, "export class Memory implements Store {\n  async load(id: number): Promise<Order> { throw id; }\n  list(): Order[] { return []; }\n}");
    expect(seen(r)).toEqual(["break type-missing src/user.ts:2"]);
  });

  it("the properties of a React component", () => {
    const Card = (props: string) => ({ "src/Price.tsx": `interface Props { ${props} }\nexport function Price(p: Props) { return <b>{JSON.stringify(p)}</b>; }\n` });
    const repo = project({ ...Card("value: number;"), "src/a.ts": "export {};\n" }, Card("amount: number;"), { "src/Page.tsx": 'import { Price } from "./Price";\nexport const Page = () => <Price key="a" data-x="1" value={3} />;\n' });
    const r = fit(repo, "ann", "bob");
    expect(seen(r)).toEqual(["break type-extra src/Page.tsx:2", "break type-missing src/Page.tsx:2"]);
    expect(r.findings[0]!.message).toBe('gives "value" to <Price>, which does not take it (src/Price.tsx:1).');
  });

  it("an object of constants", () => {
    const at = (key: string) => ({ "src/links.ts": `export const links = { ${key}: "/", cart: "/cart" } as const;\n` });
    expect(seen(fit(project({ ...at("home"), "src/a.ts": "export {};\n" }, at("start"), { "src/b.ts": 'import { links } from "./links";\nexport const go = links.home;\n' }), "ann", "bob"))).toEqual(["break type-field src/b.ts:2"]);
  });

  it("follows types through re-exports, extends and two files", () => {
    const base = { "src/base.ts": "export interface Base { id: number; owner: string }\n", "src/index.ts": 'export * from "./order.js";\n', "src/order.ts": 'import type { Base } from "./base.js";\nexport interface Order extends Base { price: number }\n' };
    const r = fit(project(base, { "src/base.ts": "export interface Base { id: number; seller: string }\n" }, { "src/user.ts": 'import type { Order } from "./index.js";\nexport const f = (o: Order) => o.owner;\n' }), "ann", "bob");
    expect(seen(r)).toEqual(["break type-field src/user.ts:2"]);
  });

  it("a type it could read only in part is something to look at, and it says why", () => {
    const at = (field: string) => `import type { Row } from "a-package";\nexport interface Order extends Row { ${field}: number }\n`;
    const r = fit(project({ "src/types.ts": at("price"), "src/a.ts": "export {};\n" }, { "src/types.ts": at("amount") }, { "src/user.ts": 'import type { Order } from "./types.js";\nexport const f = (o: Order) => o.price + o.other;\n' }), "ann", "bob");
    expect(seen(r)).toEqual(["look type-field src/user.ts:2"]);
    expect(r.notRead.join("\n")).toContain("1 type only in part (Order in src/types.ts: it comes from a package).");
  });

  it.each([
    ["any", "export const f = (o: any) => o.price;"],
    ["a name of its own", "interface Mine { price: number }\nexport const f = (o: Mine) => o.price;"],
    ["a type parameter of that name", "export function f<Order extends { price: number }>(o: Order) { return o.price; }"],
    ["a variable that hides another", "export const f = (o: Order) => { { const o = { price: 1 }; return o.price; } };"],
    ["one of several types that has it", "export const f = (o: Order | { price: number }) => (\"price\" in o ? o.price : 0);"],
    ["what every object has", "export const f = (o: Order) => o.toString();"],
    ["a type in a function", "export function f() { interface Order { price: number } const o: Order = { price: 1 }; return o.price; }"],
  ])("says nothing about %s", (_, code) => {
    expect(seen(meet(renamed, code))).toEqual([]);
  });

  it("does not report what was wrong in one branch before", () => {
    const base = { "src/types.ts": TYPES, "src/user.ts": 'import type { Order } from "./types.js";\nexport const f = (o: Order) => o.nothing;\n' };
    expect(seen(fit(project(base, { "src/types.ts": renamed }, { "src/user.ts": `${base["src/user.ts"]}export const g = 1;\n` }), "ann", "bob"))).toEqual([]);
  });

  it("a part (Pick) of a type that cannot be read to the end is not known to the end either", () => {
    const base = { "src/base.ts": "export interface Base {\n  a: number;\n  b: number;\n}\n", "src/whole.ts": 'import type { Base } from "./base";\n\nexport type Whole = Base & { c: number };\nexport type Part = Pick<Whole, "a" | "c">;\n' };
    const ann = { "src/base.ts": base["src/base.ts"].replace("b: number", "b: string") };
    const bob = { "src/base.ts": base["src/base.ts"].replace("b: number", "b: boolean"), "src/use.ts": 'import type { Part } from "./whole";\n\nexport const p: Part = { a: 1, c: 2 };\n' };
    const r = fit(project(base, ann, bob), "ann", "bob");
    expect(r.conflicts.length).toBe(1);
    expect(seen(r)).toEqual([]);
  });
});
