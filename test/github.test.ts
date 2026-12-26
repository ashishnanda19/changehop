import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { main } from "../src/cli/main.js";
import { Around } from "../src/core/fit/fit.js";
import { code, text, warning } from "../src/core/github/comment.js";
import { fetchPulls } from "../src/core/github/fetch.js";
import { addWorkflow, WORKFLOW, workflowFile } from "../src/core/github/workflow.js";
import { FakeGitHub } from "./github-helpers.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";

let gh: FakeGitHub;
const github = async (base: Record<string, string>) => (gh = await new FakeGitHub(base).start());
afterEach(() => gh?.stop());

const MONEY = "export function format(n: number) {\n  return n;\n}\n";
const MONEY2 = "export function formatMoney(n: number) {\n  return n;\n}\n";
const BASE = { "src/money.ts": MONEY, "src/app.ts": "export {};\n", "notes.md": "one\n" };
const CART = 'import { format } from "./money";\nexport const x = format(1);\n';

describe("the check on GitHub", () => {
  it("writes one comment on a pull request that breaks another open one, and it names both", async () => {
    await github(BASE);
    const twelve = gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const { summary, log } = await gh.run(14);
    expect(gh.writes).toEqual(["POST /repos/shop/bakery/issues/14/comments"]);
    const body = gh.on(14)[0]!.body;
    expect(body).toContain("### Together with #12 this breaks");
    expect(body).toContain(`[\`src/cart.ts\`, line 1](file://`);
    expect(body).toContain(`/shop/bakery/blob/${twelve}/src/cart.ts#L1)**, written in #12`);
    expect(body).toContain('```\nimport { format } from "./money";\n```');
    expect(body).toMatch(/`format`.*This pull request .*formatMoney/);
    expect(body).toContain("Not checked");
    expect(body).toContain("/actions/runs/77)");
    expect(summary).toContain("Together with #12 this breaks");
    expect(log).toContain("#14: 1 break together with #12.");
    expect([...gh.tokens]).toEqual(["Bearer ghs_test-token"]);
  });

  it("the command itself, started as the workflow starts it", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const r = await gh.runCommand(14);
    expect(r).toMatchObject({ status: 0, log: "#14: 1 break together with #12.\n#14: wrote a comment.\n" });
    expect(gh.on(14)[0]!.body).toContain("### Together with #12 this breaks");
    gh.refuse = 401;
    gh.push(12, { "src/cart.ts": "export {};\n" });
    const failed = await gh.runCommand(14);
    expect(failed.status).toBe(1);
    expect(failed.log).toContain("What to do next");
    expect(failed.log).not.toContain("ghs_test-token");
  });

  it("writes nothing when nothing breaks, and the run says what was compared", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "notes.md": "two\n" });
    const { summary } = await gh.run(14);
    expect(gh.writes).toEqual([]);
    expect(summary).toContain("Nothing breaks");
    expect(summary).toContain("`main` and 1 other open pull request (12)");
    expect(summary).toContain("not a proof");
  });

  it("brings the same comment up to date, and says when nothing breaks any more", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    await gh.run(14);
    expect(gh.writes).toHaveLength(1); // the same text is not written again
    gh.push(14, { "src/money.ts": MONEY2 + MONEY });
    await gh.run(14);
    expect(gh.writes.at(-1)).toBe("PATCH /repos/shop/bakery/issues/comments/5000000000");
    expect(gh.on(14)).toHaveLength(1);
    expect(gh.on(14)[0]!.body).toContain("### Nothing breaks");
    expect(gh.on(14)[0]!.body).not.toMatch(/#12/); // GitHub would put a note into it
  });

  it("the other one's comment is brought up to date when this one changes, closes or merges", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    // 12 repairs it: the comment on 14 is not true any more.
    gh.push(12, { "src/cart.ts": 'import * as money from "./money";\nexport const x = money;\n' });
    await gh.run(12);
    expect(gh.on(12)).toEqual([]);
    expect(gh.on(14)[0]!.body).toContain("### Nothing breaks");
    gh.push(12, { "src/cart.ts": CART });
    await gh.run(12);
    expect(gh.on(14)[0]!.body).toContain("### Together with #12 this breaks");
    // Closed without merging.
    gh.find(12).state = "CLOSED";
    const { log } = await gh.run(12);
    expect(log).toContain("#14");
    expect(gh.on(14)[0]!.body).toContain("### Nothing breaks");
  });

  it("after a merge, the pull request it broke with hears that it now breaks with main", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    expect(gh.on(12)).toEqual([]);
    gh.merge(14);
    await gh.run(14);
    expect(gh.on(12)).toHaveLength(1);
    expect(gh.on(12)[0]!.body).toContain("### Together with `main` this breaks");
    expect(gh.on(14)[0]!.body).toContain("#12"); // what was said on the merged one stays
  });

  it("does not blame a pull request for what another one breaks with main", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(13, { "src/money.ts": MONEY2 });
    gh.merge(13);
    gh.pull(14, { "notes.md": "two\n" }); // has 13 already, and did nothing to 12
    await gh.run(14);
    expect(gh.writes).toEqual([]);
    await gh.run(12);
    expect(gh.on(12)[0]!.body).toContain("### Together with `main` this breaks");
    expect(gh.on(12)[0]!.body).toContain("in 1 place");
  });

  it("changes nobody else's comment, also when it carries the mark", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    gh.comments.push({ id: 1, on: 14, by: "ann", body: "<!-- changehop fit with=12 -->\nmine" }, { id: 2, on: 14, by: "github-actions", body: "Tests passed" });
    await gh.run(14);
    expect(gh.writes).toEqual(["POST /repos/shop/bakery/issues/14/comments"]);
    expect(gh.on(14).map((c) => c.body).slice(0, 2)).toEqual(["<!-- changehop fit with=12 -->\nmine", "Tests passed"]);
  });

  it("only compares with open ones into the same branch", async () => {
    await github(BASE);
    git(gh.repo, "branch", "next", "main");
    gh.pull(11, { "src/cart.ts": CART }, { state: "CLOSED" });
    gh.pull(12, { "src/cart.ts": CART }, { into: "next" });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const { summary } = await gh.run(14);
    expect(gh.writes).toEqual([]);
    expect(summary).toContain("Compared with `main`, at");
  });

  it("a conflict git stops at, or something only to look at, makes no comment", async () => {
    await github(BASE);
    gh.pull(12, { "notes.md": "twelve\n" });
    gh.pull(14, { "notes.md": "fourteen\n" });
    const { summary } = await gh.run(14);
    expect(gh.writes).toEqual([]);
    expect(summary).toContain("1 conflict that git stops at by itself");
    expect(summary).toContain("- `notes.md`, with 12: both changed the same lines");
  });

  it("without the right to write (a fork), the result is in the run, and the check does not fail", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 }, { fork: true });
    gh.refuse = 403;
    const { summary, log } = await gh.run(14);
    expect(gh.comments).toEqual([]);
    expect(log).toContain("::warning file=src/cart.ts,line=1::Breaks together with #12: ");
    expect(summary).toContain("Together with #12 this breaks");
    expect(summary).toContain("every pull request from a fork");
  });

  it("asks GitHub again when it is down for a moment, and a wrong token is an error that does not show it", async () => {
    await github(BASE);
    gh.pull(14, { "src/money.ts": MONEY2 });
    gh.failReads = 1;
    await gh.run(14);
    gh.refuse = 401;
    gh.pull(15, { "src/cart.ts": CART });
    const failed = gh.run(15);
    await expect(failed).rejects.toThrow(/401/);
    await expect(failed).rejects.not.toThrow(/ghs_test/);
    await expect(gh.run(15, { GITHUB_TOKEN: "" })).rejects.toThrow(/GITHUB_TOKEN is not set/);
  });

  it("each request has a connection of its own: a server closes one that waited while the branches were compared", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    await gh.run(14);
    expect(gh.on(14)).toHaveLength(1);
    expect(gh.reused).toBe(0);
  });

  it("branches that parted at two commits are merged as git does it, with every file there", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const [a, b] = [git(gh.repo, "rev-parse", "work-12"), git(gh.repo, "rev-parse", "work-14")];
    for (const [n, other] of [[12, b], [14, a]] as const) {
      git(gh.repo, "checkout", "-q", `work-${n}`);
      git(gh.repo, "merge", "-q", "-m", "cross", other);
      git(gh.repo, "update-ref", `refs/pull/${n}/head`, "HEAD");
    }
    gh.push(14, { "src/new.ts": 'import { helper } from "./helper";\nexport const y = helper;\n', "src/helper.ts": "export const helper = 1;\n" });
    const { summary } = await gh.run(14);
    expect(summary).not.toContain("share no history");
    expect(summary).toContain("1 other open pull request (12)");
  });

  it("when time runs out, those the comment names already come first, and it says which were not compared", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    gh.pull(15, { "notes.md": "x\n" });
    gh.pull(16, { "src/app.ts": "export const a = 1;\n" });
    const { summary } = await gh.run(14, {}, 0);
    const body = gh.on(14)[0]!.body;
    expect(body).toContain("### Together with #12 this breaks");
    expect(body).toContain("`main` and 1 other open pull request (12)");
    expect(body).toContain("- 2 more open pull requests (15, 16): there was no time left to compare them.");
    expect(summary).toContain("no time left");
  });

  it("keeps only two commits in memory, however many are compared", async () => {
    await github(BASE);
    for (let n = 1; n <= 6; n++) gh.pull(n, { [`src/new${n}.ts`]: CART });
    gh.pull(9, { "src/money.ts": MONEY2 });
    const pulls = [1, 2, 3, 4, 5, 6, 9];
    const got = fetchPulls(`file://${gh.repo}`, "", "main", pulls, [9]);
    const around = new Around(got.folder, { name: "main", commit: got.into });
    const named = pulls.map((n) => ({ name: `#${n}`, commit: got.pulls.get(n)! }));
    expect(around.of(named.at(-1)!, named.slice(0, -1)).findings[0]!.pairs).toHaveLength(1);
    expect((around as unknown as { repo: { trees: Map<string, unknown> } }).repo.trees.size).toBeLessThanOrEqual(2);
    around.close();
    got.close();
  });

  it("leaves nothing behind", async () => {
    await github(BASE);
    gh.pull(12, { "src/cart.ts": CART });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const got = fetchPulls(`file://${gh.repo}`, "x", "main", [12, 14], [14]);
    expect(existsSync(got.folder)).toBe(true);
    got.close();
    expect(existsSync(got.folder)).toBe(false);
    expect(() => fetchPulls(`file://${gh.repo}`, "x", "main", [99], [99])).toThrow(/could not get the pull requests/);
  });

  it("the token goes to GitHub in a header, not on git's command line", async () => {
    const dir = tempDir();
    const seen = join(dir, "seen");
    const server = spawn(process.execPath, ["-e", `const fs=require("fs");require("http").createServer((q,a)=>{fs.appendFileSync(${JSON.stringify(seen)},(q.headers.authorization||"none")+"\\n");a.writeHead(404).end()}).listen(0,"127.0.0.1",function(){console.log(this.address().port)})`], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      const port = await new Promise<string>((done) => server.stdout.once("data", (d) => done(String(d).trim())));
      let said = "";
      try {
        fetchPulls(`http://127.0.0.1:${port}/shop/bakery`, "ghs_secret", "main", [1], [1]);
      } catch (e) {
        said = String(e);
      }
      expect(said).toContain("could not get the pull requests");
      expect(said).not.toContain("ghs_secret");
      expect(readFileSync(seen, "utf8")).toContain(`basic ${Buffer.from("x-access-token:ghs_secret").toString("base64")}`);
    } finally {
      server.kill();
    }
  });
});

describe("text from the code does nothing in a comment", () => {
  it("no mention, link, picture, HTML or number of another pull request", () => {
    expect(text('imports "@acme/ui" from @bob, see #3')).toBe("imports `@acme/ui` from @<!-- -->bob, see #<!-- -->3");
    expect(text("a <img src=x> ![x](http://e.vil) www.e.vil *b* `c`")).toBe("a &lt;img src=x&gt; \\!\\[x\\](http:<!-- -->//e.vil) www<!-- -->.e.vil \\*b\\* \\`c\\`");
    expect(code("a`b``c\nd")).toBe("```a`b``c d```");
    expect(code("`x`")).toBe("`` `x` ``");
  });

  it("a line with backticks stays inside its frame, and a file name cannot begin a command of GitHub's", async () => {
    await github(BASE);
    gh.pull(12, { "src/a,b:c.ts": 'import { format } from "./money"; // ``` @everyone <b>\n' });
    gh.pull(14, { "src/money.ts": MONEY2 });
    await gh.run(14);
    expect(gh.on(14)[0]!.body).toContain('````\nimport { format } from "./money"; // ``` @everyone <b>\n````');
    expect(warning({ file: "a,b:c.ts", line: 3 } as never, "50%\n::error::x")).toBe("::warning file=a%2Cb%3Ac.ts,line=3::50%25%0A::error::x");
  });

  it("a line that looks like it holds a secret is left out", async () => {
    await github(BASE);
    const key = `sk-ant-api03-${"a1B2".repeat(24)}`;
    gh.pull(12, { "src/cart.ts": `import { format } from "./money"; export const k = "${key}";\n` });
    gh.pull(14, { "src/money.ts": MONEY2 });
    const { summary, log } = await gh.run(14);
    expect(gh.on(14)[0]!.body).toContain("`src/cart.ts`, line 1");
    expect(gh.on(14)[0]!.body + summary + log).not.toContain(key);
  });
});

describe("changehop github add", () => {
  const cli = async (cwd: string, ...args: string[]) => {
    const said = { out: "", err: "" };
    const status = await main(args, { out: (t: string) => (said.out += t), err: (t: string) => (said.err += t), cwd, env: {} } as never);
    return { status, ...said };
  };

  it("writes one file with the least rights and the exact version, and commits nothing", async () => {
    const repo = makeRepo();
    const r = await cli(repo, "github", "add");
    expect(r.status).toBe(0);
    expect(r.out).toContain("Nothing was committed or pushed");
    expect(git(repo, "status", "--porcelain", "-uall")).toBe(`?? ${WORKFLOW}`);
    const file = parse(readFileSync(join(repo, WORKFLOW), "utf8"));
    expect(Object.keys(file.on)).toEqual(["pull_request"]);
    expect(file.on.pull_request.types).toEqual(["opened", "reopened", "synchronize", "closed"]);
    expect(file.permissions).toEqual({ contents: "read", "pull-requests": "write" });
    expect(file.jobs.fit.steps).toHaveLength(1);
    expect(file.jobs.fit.steps[0].run).toMatch(/^npx --yes changehop@\d+\.\d+\.\d+\S* github$/);
    expect((await cli(repo, "github", "add")).out).toContain("Nothing was changed");
  });

  it("changes only the version later, and leaves a file alone that somebody edited", () => {
    const repo = makeRepo();
    writeFile(join(repo, WORKFLOW), workflowFile("0.6.0"));
    expect(addWorkflow(repo, "0.7.0").result).toBe("updated");
    expect(readFileSync(join(repo, WORKFLOW), "utf8")).toBe(workflowFile("0.7.0"));
    writeFileSync(join(repo, WORKFLOW), workflowFile("0.6.0").replace("ubuntu-latest", "my-runner"));
    expect(() => addWorkflow(repo, "0.7.0")).toThrow(/somebody changed it/);
    expect(() => addWorkflow(tempDir(), "0.7.0")).toThrow(/not in a git project/);
  });

  it("outside GitHub Actions it only says how to add it", async () => {
    const r = await cli(tempDir(), "github");
    expect(r).toMatchObject({ status: 0, out: expect.stringContaining("changehop github add") });
    expect((await cli(tempDir(), "github", "remove")).status).not.toBe(0);
  });
});
