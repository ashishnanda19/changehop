import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitExitCode, runFit, type FitReport } from "../src/core/fit/fit.js";
import { addWorktree, git, makeRepo, tempDir, writeFile } from "./helpers.js";

type Files = Record<string, string | null>;

function put(dir: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) text === null ? rmSync(join(dir, path)) : writeFile(join(dir, path), text);
}

function commit(dir: string, files: Files, message = "work"): void {
  put(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

/** A project, and one branch for each set of files, all from the same start. */
function project(base: Files, ...branches: Files[]): string {
  const repo = makeRepo();
  commit(repo, base, "base");
  branches.forEach((files, i) => {
    git(repo, "checkout", "-q", "-b", ["ann", "bob", "cid"][i]!, "main");
    commit(repo, files);
  });
  git(repo, "checkout", "-q", "main");
  return repo;
}

const fit = (repo: string, ...names: string[]): FitReport => runFit({ cwd: repo, names });
const found = (r: FitReport) => r.findings.map((f) => `${f.level} ${f.file}:${f.line}`);

/** Everything in a folder, .git included. */
function print(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) out.push(p), walk(p);
      // git renews the date of an object it is asked to write again; what is in it never changes.
      else if (e.isFile()) out.push(`${p} ${p.includes("/.git/objects/") ? "" : statSync(p).mtimeMs} ${createHash("sha1").update(readFileSync(p)).digest("hex")}`);
    }
  };
  walk(dir);
  return out;
}

const SERVER = (field: string, path = "/api/items") => `import express from "express";\nconst app = express();\napp.get("${path}", (req, res) => {\n  res.json([{ id: 1, ${field}: 5 }]);\n});\napp.listen(3000);\n`;
const PAGE = "export const title = 'shop';\n";
const CART = 'export async function total() {\n  const items = await (await fetch("/api/items")).json();\n  return items.reduce((n, i) => n, 0) + items[0].price;\n}\n';

describe("changehop fit: what breaks when branches come together", () => {
  it("an API field that one branch renamed and the other newly reads, with file, line and both branches", () => {
    const repo = project({ "server.js": SERVER("price"), "web/page.js": PAGE }, { "server.js": SERVER("amount") }, { "web/cart.js": CART });
    const r = fit(repo, "ann", "bob");
    expect(git(repo, "merge-tree", "--write-tree", "ann", "bob")).toMatch(/^[0-9a-f]{40}$/); // git has no complaint
    expect(found(r)).toEqual(["break web/cart.js:3"]);
    expect(r.findings[0]).toMatchObject({ kind: "unknown-field", by: "bob", other: "ann", code: expect.stringContaining("items[0].price") });
    expect(r.findings[0]!.message).toContain('reads "price"');
    expect(r.findings[0]!.message).toContain("server.js line 3");
    expect(fitExitCode(r)).toBe(1);
  });

  it("an API path that one branch moved and the other newly calls", () => {
    const r = fit(project({ "server.js": SERVER("price"), "web/page.js": PAGE }, { "server.js": SERVER("price", "/api/products") + 'app.get("/api/orders", (q, s) => s.json({ ok: 1 }));\n' }, { "web/cart.js": CART }), "ann", "bob");
    expect(found(r)).toEqual(["break web/cart.js:2"]);
  });

  it("an import of a file the other branch moved, and of a name it renamed", () => {
    const base = { "src/money.ts": "export function format(n: number) {\n  return n;\n}\n", "src/dates.ts": "export const today = 1;\n", "src/app.ts": "export {};\n" };
    const repo = project(base, { "src/money.ts": "export function formatMoney(n: number) {\n  return n;\n}\n", "src/dates.ts": null, "src/time/dates.ts": "export const today = 1;\n" }, { "src/cart.ts": 'import { today } from "./dates.js";\nimport { format } from "./money";\nexport const x = format(today);\n' });
    const r = fit(repo, "ann", "bob");
    expect(found(r)).toEqual(["break src/cart.ts:1", "break src/cart.ts:2"]);
    expect(r.findings[0]!.why).toBe("moved src/dates.ts to src/time/dates.ts"); // where it is now
    expect(r.findings[1]).toMatchObject({ kind: "missing-export", by: "bob", other: "ann" });
    expect(r.findings[1]!.why).toMatch(/src\/money\.ts.*line 1.*formatMoney/);
  });

  it("follows tsconfig paths, a list of re-exports, the project's own packages and require", () => {
    const base = {
      "tsconfig.json": '{\n  // paths\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], } }\n}\n',
      "src/index.ts": 'export * from "./money";\n', "src/money.ts": "export const format = 1;\n",
      "packages/kit/package.json": '{"name":"@shop/kit","main":"dist/index.js"}', "packages/kit/src/index.ts": "export const kit = 1;\nexport const more = 1;\n",
      "lib/old.cjs": "module.exports = { one: 1, two: 2 };\n",
    };
    const r = fit(
      project(base,
        { "src/money.ts": "export const formatted = 1;\n", "packages/kit/src/index.ts": "export const more = 1;\n", "lib/old.cjs": "module.exports = { one: 1 };\n" },
        { "app/a.ts": 'import { format } from "@/index";\nimport { kit, more } from "@shop/kit";\nexport default [format, kit, more];\n', "lib/b.cjs": 'const { two } = require("./old.cjs");\nconst old = require("./old.cjs");\nmodule.exports = [two, old.one];\n' }), "ann", "bob");
    expect(found(r)).toEqual(["break app/a.ts:1", "break app/a.ts:2", "break lib/b.cjs:1"]);
  });

  it("names a changed code file that holds a zero byte", () => {
    const report = fit(project({ "a.ts": "export const a = 1;\n" }, { "zero.ts": "export const z = '\0';\n" }, { "b.ts": "export const b = 1;\n" }), "ann", "bob");
    expect(JSON.stringify(report.notRead)).toContain("zero.ts");
  });

  it("a package of the project whose list of exports cannot be read to the end", () => {
    const base = {
      "packages/kit/package.json": '{"name":"kit","main":"build/main/index.js"}', "packages/kit/tsconfig.json": '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
      "packages/kit/src/index.ts": 'export * from "~/lib";\ndeclare global {\n  interface Window { a: 1 }\n}\n', "packages/kit/src/lib/index.ts": 'export * from "outside";\nexport * from "./empty";\nexport * from "./money";\n',
      "packages/kit/src/lib/empty.ts": "// nothing yet\n", "packages/kit/src/lib/money.ts": "export enum Kind { a }\nexport const other = 1;\n",
    };
    const use = { "app/a.ts": 'import { Kind } from "kit";\nexport default Kind.a;\n' };
    expect(found(fit(project(base, { "packages/kit/src/lib/money.ts": "export enum Sort { a }\nexport const other = 1;\n" }, use), "ann", "bob"))).toEqual(["break app/a.ts:1"]);
    // Moved to a place that cannot be read: it may well be there.
    const moved = { "packages/kit/src/lib/money.ts": "export const other = 1;\n", "packages/kit/src/lib/index.ts": 'export * from "outside";\nexport * from "outside-too";\nexport * from "./empty";\nexport * from "./money";\n' };
    expect(found(fit(project(base, moved, use), "ann", "bob"))).toEqual([]);
  });

  it("a property of a whole module: import * and require", () => {
    const base = { "k.ts": "export const one = 1;\nexport const two = 2;\n", "o.cjs": "exports.one = 1;\nexports.two = 2;\n" };
    const r = fit(project(base, { "k.ts": "export const one = 1;\n", "o.cjs": "exports.one = 1;\n" }, { "a.ts": 'import * as k from "./k";\nexport default [k.one,\n  k.two];\n', "b.cjs": 'const o = require("./o.cjs");\nmodule.exports = [o.one,\n  o.two];\n' }), "ann", "bob");
    expect(found(r)).toEqual(["break a.ts:3", "break b.cjs:3"]);
  });

  it("a name used in a file where the other branch removed its import", () => {
    const lines = (top: string, end: string) => `${top}\n\n\n\nexport function one() {\n  return 1;\n}\n\n\n\n${end}\n`;
    const old = lines('import { log } from "./log";\nimport { other } from "./log";', "export const two = other;");
    const r = fit(project({ "log.ts": "export const log = (x: number) => x;\nexport const other = 1;\n", "a.ts": old }, { "a.ts": old.replace('import { log } from "./log";\n', "") }, { "a.ts": old.replace("two = other", "two = log(other)") }), "ann", "bob");
    expect(found(r)).toEqual(["break a.ts:11"]);
    expect(r.findings[0]).toMatchObject({ kind: "undefined-name", by: "bob", other: "ann" });
  });

  it("the same function added by both, in two places git does not see together", () => {
    const base = "export const a = 1;\n\n\n\n\nexport const b = 2;\n\n\n\n\nexport const c = 3;\n";
    const add = "export function slug(s: string) {\n  return s;\n}\n";
    const r = fit(project({ "u.ts": base }, { "u.ts": add + base }, { "u.ts": base + add }), "ann", "bob");
    expect(found(r)).toEqual(["break u.ts:15"]);
    expect(r.findings[0]!.kind).toBe("declared-twice");
  });

  it("a function that takes another argument now: sure in TypeScript, probable in JavaScript", () => {
    const base = { "src/tax.ts": "export function tax(n: number) {\n  return n;\n}\n" };
    const now = { "src/tax.ts": "export function tax(n: number, country: string, round = true) {\n  return country && round ? n : 0;\n}\n" };
    const use = 'import { tax } from "./tax";\nexport const t = tax(5);\n';
    const r = fit(project(base, now, { "src/a.ts": use, "src/b.js": use }), "ann", "bob");
    expect(found(r)).toEqual(["break src/a.ts:2", "look src/b.js:2"]);
    expect(r.findings[0]!.message).toMatch(/1 argument.*2/);
  });

  it("Python: a module that moved, a name that is gone, and one whose import was removed", () => {
    const base = { "shop/__init__.py": "", "shop/money.py": "def fmt(n):\n    return n\n", "shop/dates.py": "today = 1\n", "shop/app.py": "from .money import fmt\nimport json\n\n\n\n\ndef run():\n    return 1\n" };
    const r = fit(
      project(base,
        { "shop/money.py": "def format_money(n):\n    return n\n", "shop/dates.py": null, "shop/app.py": "from .money import format_money\n\n\n\n\ndef run():\n    return 1\n" },
        { "shop/cart.py": "from shop.money import fmt\nfrom shop import dates\nimport os\n\nx = fmt(dates.today)\n", "shop/app.py": "from .money import fmt\nimport json\n\n\n\n\ndef run():\n    return json.dumps({})\n" }), "ann", "bob");
    expect(found(r)).toEqual(["break shop/app.py:7", "break shop/cart.py:1", "break shop/cart.py:2"]);
  });

  it("in a language it cannot read: a name the other branch removed everywhere", () => {
    const base = { "price.go": "package shop\n\nfunc NetPrice(n int) int {\n\treturn n\n}\n", "main.go": "package shop\n\nvar a = NetPrice(1)\n" };
    const r = fit(project(base, { "price.go": "package shop\n\nfunc PriceWithoutTax(n int) int {\n\treturn n\n}\n", "main.go": "package shop\n\nvar a = PriceWithoutTax(1)\n" }, { "cart.go": "package shop\n\n// NetPrice is nice\nvar b = NetPrice(2)\n" }), "ann", "bob");
    expect(found(r)).toEqual(["look cart.go:4"]);
    expect(r.findings[0]!.why).toContain("price.go:3");
    expect(r.notRead.join("\n")).toContain("Go");
    expect(fitExitCode(r)).toBe(2);
  });

  it("two new migrations with the same number, the same route twice, and a package that was taken out", () => {
    const base = { "db/migrations/0001_start.sql": "a\n", "server.js": SERVER("price"), "routes.js": 'import { Router } from "express";\nexport const r = Router();\n', "package.json": '{\n  "dependencies": {\n    "express": "5",\n    "left-pad": "1"\n  }\n}\n' };
    const r = fit(
      project(base,
        { "db/migrations/0002_a.sql": "a\n", "package.json": '{\n  "dependencies": {\n    "express": "5"\n  }\n}\n', "server.js": SERVER("price").replace("app.listen", 'app.get("/api/me", (q, s) => s.json({ id: 1 }));\napp.listen') },
        { "db/migrations/0002_b.sql": "b\n", "pad.js": 'import pad from "left-pad";\nexport default pad;\n', "other.js": 'import express from "express";\nconst app = express();\napp.get("/api/me", (q, s) => s.json({ id: 2 }));\n' }), "ann", "bob");
    expect(r.findings.map((f) => `${f.level} ${f.kind}`).sort()).toEqual(["look package-removed", "look same-number", "look same-route"]);
  });

  it("stays quiet when the branches fit, and does not report what was wrong before", () => {
    const base = { "a.ts": 'import { gone } from "./nowhere";\nexport const x = gone;\n', "b.ts": "export const keep = 1;\n", "server.js": SERVER("price"), "web/old.js": 'export const w = async () => (await (await fetch("/api/nope")).json()).x;\n' };
    const r = fit(project(base, { "b.ts": "export const keep = 1;\nexport const more = 2;\n", "server.js": SERVER("price") + "// note\n" }, { "c.ts": 'import { keep } from "./b";\nimport { gone } from "./nowhere";\nexport default [keep, gone, URL];\n', "web/cart.js": CART }), "ann", "bob");
    expect(found(r)).toEqual([]);
    expect(fitExitCode(r)).toBe(0);
  });

  it("a local name in the other branch is not a use of what is gone", () => {
    const base = { "u.ts": "export const userList = 1;\nexport const z = 1;\n" };
    const r = fit(project(base, { "u.ts": "export const z = 1;\n" }, { "v.ts": "export function f(userList: number[]) {\n  return userList.length;\n}\n", "w.ts": "const userList = [1];\nexport default userList;\n" }), "ann", "bob");
    expect(found(r)).toEqual([]);
  });

  it("names a conflict apart, and says that it did not read that file", () => {
    const r = fit(project({ "a.ts": "export const x = 1;\n" }, { "a.ts": "export const x = 2;\n" }, { "a.ts": "export const x = 3;\n" }), "ann", "bob");
    expect(r.findings).toEqual([]);
    expect(r.conflicts).toEqual([{ file: "a.ts", what: "both changed the same lines", pairs: [["ann", "bob"]] }]);
    expect(r.notRead.join("\n")).toContain("a.ts");
    expect(fitExitCode(r)).toBe(1);
  });

  it("a file with a conflict in it is not known: nothing is claimed about what it gives, lists or defines", () => {
    const base = { "m.ts": "export const format = 1;\n", "m.py": "def make_price():\n    pass\n", "package.json": '{"dependencies":{"left-pad":"1"}}\n', "price.go": "func NetPrice() int {\n" };
    const ann = { "m.ts": "export const other = 1;\n", "m.py": "def other():\n    pass\n", "package.json": '{"dependencies":{"a":"1"}}\n', "price.go": "func Other() int {\n" };
    const bob = { "m.ts": "export const format = 2;\n", "m.py": "def make_price(x):\n    pass\n", "package.json": '{"dependencies":{"left-pad":"2"}}\n', "price.go": "func NetPrice() string {\n", "a.ts": 'import { format } from "./m";\nimport pad from "left-pad";\nexport default [format, pad];\n', "a.py": "from m import make_price\n", "a.go": "var x = NetPrice()\n" };
    const r = fit(project(base, ann, bob), "ann", "bob");
    expect(r.conflicts).toHaveLength(4);
    expect(found(r)).toEqual([]);
  });

  it("one cause that breaks many files is said once", () => {
    const use = 'import { format } from "../m";\nexport default format;\n';
    const r = fit(project({ "m.ts": "export const format = 1;\n" }, { "m.ts": "export const other = 1;\n" }, { "x/a.ts": use, "x/b.ts": use, "y/c.ts": use }), "ann", "bob");
    expect(found(r)).toEqual(["break x/a.ts:1"]);
    expect(r.findings[0]!.also).toEqual(["x/b.ts:1", "y/c.ts:1"]);
  });

  it("never says that the branches fit", () => {
    const r = fit(project({ "a.ts": "export const x = 1;\n" }, { "b.ts": "export const y = 1;\n" }, { "c.ts": "export const z = 1;\n" }), "ann", "bob");
    expect(r.notRead.join("\n")).toMatch(/how the code behaves/i);
  });
});

describe("changehop fit: which branches", () => {
  const base = { "money.ts": "export const format = 1;\n", "a.ts": "export {};\n" };

  it("without names: the worktrees with their uncommitted work, and the branches not merged yet", () => {
    const repo = project(base, { "x.txt": "1\n" });
    const wt = addWorktree(repo, "agent-two");
    put(wt, { "b.ts": 'import { format } from "./money";\nexport default format;\n' });
    commit(repo, { "money.ts": "export const formatMoney = 1;\n" }, "main moved on");
    const r = fit(repo);
    expect(r.sides.map((s) => s.name)).toEqual(["main", "agent-two", "ann"]);
    expect(r.sides[1]).toMatchObject({ uncommitted: 1, folder: wt });
    expect(r.findings).toEqual([expect.objectContaining({ kind: "missing-export", file: "b.ts", by: "agent-two", other: "main" })]);
  });

  it("the person's own checkout takes part with what is not committed yet", () => {
    const repo = project(base, { "b.ts": 'import { format } from "./money";\nexport default format;\n' });
    put(repo, { "money.ts": "export const formatMoney = 1;\n" });
    const r = fit(repo);
    expect(r.sides.map((s) => s.name)).toEqual(["main", "ann"]);
    expect(r.sides[0]).toMatchObject({ uncommitted: 1 });
    expect(r.findings).toHaveLength(1);
  });

  it("a fresh clone, where only main is local: the remote branches", () => {
    const repo = project(base, { "money.ts": "export const formatMoney = 1;\n" }, { "b.ts": 'import { format } from "./money";\nexport default format;\n' });
    const clone = join(tempDir(), "clone");
    git(repo, "clone", "-q", repo, clone);
    const r = fit(clone);
    expect(r.sides.map((s) => s.name).sort()).toEqual(["main", "origin/ann", "origin/bob"]);
    expect(r.findings).toHaveLength(1);
  });

  it("a bare clone with worktrees beside it", () => {
    const repo = project(base, { "money.ts": "export const formatMoney = 1;\n" }, { "b.ts": 'import { format } from "./money";\nexport default format;\n' });
    const dir = tempDir();
    git(repo, "clone", "-q", "--bare", repo, join(dir, "shop.git"));
    git(join(dir, "shop.git"), "worktree", "add", "-q", join(dir, "ann"), "ann");
    for (const cwd of [join(dir, "shop.git"), join(dir, "ann")]) {
      const r = fit(cwd);
      expect(r.sides.map((s) => s.name).sort()).toEqual(["ann", "bob", "main"]);
      expect(r.findings).toHaveLength(1);
    }
  });

  it("leaves out a branch that was squashed into main, and says so when nothing is left", () => {
    const repo = project(base, { "b.ts": "export const b = 1;\n" });
    git(repo, "merge", "-q", "--squash", "ann");
    git(repo, "commit", "-q", "-m", "squashed");
    expect(() => fit(repo)).toThrow(/nothing to compare/i);
  });

  it("one finding for several pairs is said once, with every branch it concerns", () => {
    const repo = project(base, { "money.ts": "export const formatMoney = 1;\n" }, { "b.ts": 'import { format } from "./money";\nexport default format;\n' }, { "c.txt": "1\n" });
    git(repo, "checkout", "-q", "cid");
    git(repo, "merge", "-q", "--no-edit", "bob");
    git(repo, "checkout", "-q", "main");
    const r = fit(repo);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.pairs).toHaveLength(2);
  });

  it("changes nothing in the project, uncommitted work included, and needs no init", () => {
    const repo = project({ ...base, "server.js": SERVER("price") }, { "money.ts": "export const formatMoney = 1;\n" }, { "b.ts": 'import { format } from "./money";\nexport default format;\n' });
    put(repo, { "new.ts": "export const n = 1;\n" });
    git(repo, "status"); // refreshes the index once, before the picture
    const before = print(repo);
    expect(fit(repo).findings).toHaveLength(1);
    expect(print(repo)).toEqual(before);
    expect(existsSync(join(repo, ".changehop"))).toBe(false);
  });

  it("an unknown name, a folder without git and unrelated histories get a plain answer", () => {
    const repo = project(base, { "x.txt": "1\n" });
    expect(() => fit(repo, "nobody")).toThrow(/no branch, commit or worktree called "nobody"/);
    expect(() => fit(tempDir())).toThrow(/git/);
    git(repo, "checkout", "-q", "--orphan", "alone");
    git(repo, "commit", "-q", "-m", "alone");
    expect(fit(repo, "ann", "alone").notRead.join("\n")).toMatch(/share no history/);
  });

  it("does not show a secret that stands on a reported line", () => {
    const key = `sk_live_${"a1B2".repeat(8)}`;
    const r = fit(project(base, { "money.ts": "export const formatMoney = 1;\n" }, { "b.ts": `import { format } from "./money"; const apiKey = "${key}";\nexport default [format, apiKey];\n` }), "ann", "bob");
    expect(r.findings).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain(key);
  });
});

describe("changehop fit, the command", () => {
  it("shows it in plain words, with the exit code, in a project it has never seen", () => {
    const repo = project({ "server.js": SERVER("price"), "web/page.js": PAGE }, { "server.js": SERVER("amount") }, { "web/cart.js": CART });
    let out = "";
    let code = 0;
    try {
      out = execFileSync("node", [join(import.meta.dirname, "../bin/changehop.js"), "fit"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      out = (e as { stdout: string }).stdout;
      code = (e as { status: number }).status;
    }
    expect(code).toBe(1);
    expect(out).toContain("1 break that git does not see");
    expect(out).toContain("web/cart.js:3");
    expect(out).toContain("ann");
    expect(out).toContain("Nothing in your project was changed");
    expect(out).not.toMatch(/branches fit(?! together)/);
    expect(existsSync(join(repo, ".changehop"))).toBe(false);
  });
});
