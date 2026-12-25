// Phase 20: which changed files nothing in the request points to.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedBetween, worktreeTree } from "../src/core/git.js";
import { outside } from "../src/core/scope.js";
import { git, makeRepo, writeFile } from "./helpers.js";

type Files = Record<string, string>;

/** What changehop would ask about, for these files before and after. */
function scope(before: Files, after: Files, ...requests: string[]) {
  const repo = makeRepo();
  for (const [f, text] of Object.entries(before)) writeFile(join(repo, f), text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "before", "--allow-empty");
  const from = worktreeTree(repo)!;
  for (const [f, text] of Object.entries(after)) writeFile(join(repo, f), text);
  const to = worktreeTree(repo)!;
  return outside({ worktree: repo, from, to, files: changedBetween(repo, from, to)!, requests });
}

const orders = "export function orders(req, res) {\n  res.json(all);\n}\n";
const ordersAfter = "export function orders(req, res) {\n  res.json(all.map((o) => ({ ...o, itemCount: o.items.length })));\n}\n";

describe("files outside the request", () => {
  it("asks about the file nothing in the request points to, and only that one", () => {
    const r = scope(
      { "backend/orders.js": orders, "backend/config.js": "export const timeout = 30;\n" },
      { "backend/orders.js": ordersAfter, "backend/config.js": "export const timeout = 5;\n" },
      "Add an itemCount to the orders endpoint",
    );
    expect(r).toEqual({ known: true, asks: ["backend/config.js"] });
  });

  it("a word of the request in the changed lines is enough, whatever the file is called", () => {
    const r = scope(
      { "web/Card.tsx": "export const Card = (o) => <b>{o.id}</b>;\n", "backend/orders.js": orders },
      { "web/Card.tsx": "export const Card = (o) => <b>{o.id} {o.itemCount}</b>;\n", "backend/orders.js": ordersAfter },
      "Show how many items an order has",
    );
    expect(r.asks).toEqual([]);
  });

  it("follows what hangs together: a new helper, its test, and the package it brings", () => {
    const r = scope(
      { "src/checkout.ts": "export const pay = 1;\n", "package.json": '{\n  "dependencies": {\n    "express": "1"\n  }\n}\n', "package-lock.json": "{}\n", "src/theme.ts": "export const dark = false;\n" },
      {
        "src/checkout.ts": 'import { roundCents } from "./money.js";\nimport Big from "big.js";\nexport const pay = roundCents(new Big(1));\n',
        "src/money.ts": "export function roundCents(x) {\n  return Math.round(x);\n}\n",
        "test/money.test.ts": 'import { roundCents } from "../src/money.js";\n',
        "package.json": '{\n  "dependencies": {\n    "big.js": "6",\n    "express": "1"\n  }\n}\n',
        "package-lock.json": '{"packages": {}}\n',
        "src/theme.ts": "export const dark = true;\n",
      },
      "Checkout must not lose a cent",
    );
    expect(r).toEqual({ known: true, asks: ["src/theme.ts"] });
  });

  it("a file the request names belongs, and its folder's name alone does not make the others belong", () => {
    const r = scope({ "src/index.js": "a\n", "src/other.js": "a\n" }, { "src/index.js": "b\n", "src/other.js": "b\n" }, "Clean up src/index.js");
    expect(r).toEqual({ known: true, asks: ["src/other.js"] });
  });

  it("a request about a whole folder covers what is in it", () => {
    const r = scope({ "backend/a.js": "a\n", "backend/b.js": "a\n", "web/c.js": "a\n" }, { "backend/a.js": "b\n", "backend/b.js": "b\n", "web/c.js": "b\n" }, "Tidy the backend");
    expect(r.asks).toEqual(["web/c.js"]);
  });

  it("words that every program is made of do not count in the changed lines", () => {
    const r = scope({ "a/billing.js": "x\n", "a/zoom.js": "x\n" }, { "a/billing.js": "export function total() { return 1; }\n", "a/zoom.js": "export function level() { return 2; }\n" }, "Write a function for billing and return its value");
    expect(r.asks).toEqual(["a/zoom.js"]);
  });

  it("says that it cannot tell when nothing fits, instead of asking about everything", () => {
    for (const text of ["make it better", "bitte alles schöner machen", ""]) {
      expect(scope({ "a.js": "1\n" }, { "a.js": "2\n", "b.js": "3\n" }, text), text).toEqual({ known: false, asks: [] });
    }
  });

  it("reads requests in other scripts", () => {
    const r = scope({ "a.js": "1\n" }, { "a.js": 'const title = "заказы";\n', "b.js": "3\n" }, "Покажи заказы на странице");
    expect(r).toEqual({ known: true, asks: ["b.js"] });
  });
});
