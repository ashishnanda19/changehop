import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { checkPull } from "../src/core/github/check.js";
import { commit, type Files } from "./fit-helpers.js";
import { git, makeRepo, tempDir } from "./helpers.js";

interface FakePull {
  number: number;
  into: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  fork: boolean;
  updated: number;
}

interface FakeComment {
  id: number;
  on: number;
  by: "github-actions" | "ann";
  body: string;
}

/** A stand-in for GitHub: the few answers the check asks for, and a real git repository behind it. */
export class FakeGitHub {
  readonly repo: string;
  readonly pulls: FakePull[] = [];
  readonly comments: FakeComment[] = [];
  /** "POST /repos/…", in order; the questions about pull requests are not in it. */
  readonly writes: string[] = [];
  readonly tokens = new Set<string>();
  /** Requests on a connection that was used before. */
  reused = 0;
  private sockets = new Set<unknown>();
  /** Answers of the next requests that write, instead of the right one. */
  refuse: number | null = null;
  failReads = 0;
  private clock = 0;
  private server = createServer((q, a) => void this.answer(q).then(([status, body]) => a.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))));
  private served: string;

  constructor(base: Files) {
    this.served = tempDir("changehop-github-test-");
    mkdirSync(join(this.served, "shop"));
    this.repo = join(this.served, "shop", "bakery");
    git(this.served, "clone", "-q", makeRepo(), this.repo);
    commit(this.repo, base, "base");
    git(this.repo, "config", "uploadpack.allowFilter", "true");
    git(this.repo, "config", "uploadpack.allowAnySHA1InWant", "true");
  }

  async start(): Promise<this> {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    return this;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  /** A new pull request with these files, from `main` unless said otherwise. */
  pull(number: number, files: Files, more: Partial<FakePull> & { from?: string } = {}): string {
    git(this.repo, "checkout", "-q", "-b", `work-${number}`, more.from ?? more.into ?? "main");
    commit(this.repo, files, `pull request ${number}`);
    this.pulls.push({ number, into: "main", state: "OPEN", fork: false, ...more, updated: ++this.clock });
    return this.head(number);
  }

  push(number: number, files: Files): void {
    git(this.repo, "checkout", "-q", `work-${number}`);
    commit(this.repo, files, "more");
    this.find(number).updated = ++this.clock;
    this.head(number);
  }

  merge(number: number): void {
    git(this.repo, "checkout", "-q", this.find(number).into);
    git(this.repo, "merge", "-q", "--no-ff", "-m", `merge ${number}`, `work-${number}`);
    this.find(number).state = "MERGED";
  }

  find(number: number): FakePull {
    return this.pulls.find((p) => p.number === number)!;
  }

  on(number: number): FakeComment[] {
    return this.comments.filter((c) => c.on === number);
  }

  /** What happens on GitHub when something happens to a pull request. */
  async run(number: number, more: Record<string, string | undefined> = {}, time?: number): Promise<{ log: string; summary: string }> {
    const { env, summary } = this.event(number);
    const log: string[] = [];
    await checkPull({ ...env, ...more }, (l) => log.push(l), time);
    return { log: log.join("\n"), summary: readFileSync(summary, "utf8") };
  }

  /** The same, with the command as the workflow file starts it, in an empty folder. */
  async runCommand(number: number): Promise<{ status: number | null; log: string; summary: string }> {
    const { env, summary } = this.event(number);
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "bin", "changehop.js"), "github"], { cwd: tempDir(), env: { PATH: process.env.PATH, HOME: tempDir(), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => (log += String(d)));
    const status = await new Promise<number | null>((done) => child.once("close", done));
    return { status, log, summary: readFileSync(summary, "utf8") };
  }

  private event(number: number): { env: Record<string, string>; summary: string } {
    const dir = tempDir("changehop-run-");
    const event = join(dir, "event.json");
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    writeFileSync(event, JSON.stringify({ action: "synchronize", pull_request: { number, base: { ref: this.find(number)?.into ?? "main" } } }));
    const api = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return { summary, env: { GITHUB_ACTIONS: "true", GITHUB_TOKEN: "ghs_test-token", GITHUB_REPOSITORY: "shop/bakery", GITHUB_SERVER_URL: `file://${this.served}`, GITHUB_API_URL: api, GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ID: "77" } };
  }

  private head(number: number): string {
    const commit = git(this.repo, "rev-parse", `work-${number}`);
    git(this.repo, "update-ref", `refs/pull/${number}/head`, commit);
    return commit;
  }

  private async answer(q: IncomingMessage): Promise<[number, unknown]> {
    if (this.sockets.has(q.socket)) this.reused++;
    this.sockets.add(q.socket);
    const parts: Buffer[] = [];
    for await (const p of q) parts.push(p as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}") as { body: string; variables: { number: number; into: string; first: number } };
    this.tokens.add(String(q.headers.authorization));
    if (q.url === "/graphql") {
      if (this.failReads-- > 0) return [502, {}];
      const { number, into, first } = body.variables;
      const node = (p: FakePull) => ({
        number: p.number, state: p.state, merged: p.state === "MERGED", baseRefName: p.into, isCrossRepository: p.fork,
        comments: { nodes: this.on(p.number).map((c) => ({ fullDatabaseId: String(c.id), body: c.body, viewerDidAuthor: false, author: { login: c.by, __typename: c.by === "ann" ? "User" : "Bot" } })) },
      });
      const open = this.pulls.filter((p) => p.state === "OPEN" && p.into === into).sort((a, b) => b.updated - a.updated);
      const one = this.find(number);
      return [200, { data: { repository: { pullRequest: one ? node(one) : null, pullRequests: { totalCount: open.length, nodes: open.slice(0, first).map(node) } } } }];
    }
    this.writes.push(`${q.method} ${q.url}`);
    if (this.refuse) return [this.refuse, { message: "Resource not accessible by integration" }];
    const id = Number(q.url!.match(/comments\/(\d+)$/)?.[1]);
    if (q.method === "PATCH") this.comments.find((c) => c.id === id)!.body = body.body;
    else this.comments.push({ id: 5_000_000_000 + this.comments.length, on: Number(q.url!.match(/issues\/(\d+)\/comments$/)![1]), by: "github-actions", body: body.body });
    return [q.method === "PATCH" ? 200 : 201, {}];
  }
}
