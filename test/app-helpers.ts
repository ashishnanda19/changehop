// Shared by the Mac app's tests (Phase 13): a session as the app has it, and a key like the Secure Enclave's.
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { join } from "node:path";
import { AppSession, PROTOCOL, type ServeOptions } from "../src/app/serve.js";
import { publishChange } from "../src/core/changes.js";
import { openDatabase, type Db } from "../src/core/db.js";
import { init } from "../src/core/init.js";
import { git, makeRepo, tempDir, writeFile } from "./helpers.js";
import { launch } from "./run-helpers.js";

export interface Key {
  privateKey: KeyObject;
  publicKey: string;
}

export function makeKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKey, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
}

export const sign = (key: Key, text: string) => createSign("sha256").update(text).sign(key.privateKey).toString("base64");

/** Fails the way the app would show it. */
export class Refused extends Error {
  constructor(
    readonly problem: string,
    readonly next: string,
  ) {
    super(problem);
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export class App {
  readonly events: any[] = [];
  /** Everything that crossed the pipe, to search for what must not. */
  readonly sent: string[] = [];
  private readonly answers = new Map<number, any>();
  private n = 0;
  readonly session: AppSession;

  constructor(
    readonly env: NodeJS.ProcessEnv,
    readonly key: Key = makeKey(),
    opts: Partial<ServeOptions> = {},
  ) {
    this.session = new AppSession({
      env,
      launch,
      ...opts,
      send: (m) => {
        this.sent.push(JSON.stringify(m));
        if ("event" in m) this.events.push(m);
        else this.answers.set(m.id as number, m);
      },
    });
  }

  async call(name: string, project?: string | null, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.n;
    await this.session.handle(JSON.stringify({ id, call: name, project, params }));
    const a = this.answers.get(id);
    if (!a.ok) throw new Refused(a.error.problem, a.error.next);
    return a.result;
  }

  hello() {
    return this.call("hello", null, { protocol: PROTOCOL });
  }

  begin(action: string, project: string | null, params: Record<string, unknown> = {}) {
    return this.call("begin", project, { action, params });
  }

  /** Begin, sign, confirm: what the app does around Touch ID. */
  async act(action: string, project: string | null, params: Record<string, unknown> = {}, secrets: Record<string, string> = {}): Promise<any> {
    const { nonce, challenge } = await this.begin(action, project, params);
    return this.call("confirm", null, { nonce, signature: sign(this.key, challenge), ...secrets });
  }

  pair(project: string, secrets: Record<string, string> = {}) {
    return this.act("pair", project, { publicKey: this.key.publicKey }, secrets);
  }
}

export interface Made {
  repo: string;
  db: Db;
  env: NodeJS.ProcessEnv;
  publish: (over?: Record<string, unknown>, agent?: string) => ReturnType<typeof publishChange>["change"];
}

/** A project with two agents, a backend and a frontend that reads `name`. Its keys and project list are its own. */
export function project(opts: { env?: NodeJS.ProcessEnv; repo?: string } = {}): Made {
  const repo = opts.repo ?? makeRepo();
  writeFile(join(repo, "backend/app.js"), 'const app = require("express")();\napp.get("/api/users/:id", (req, res) => res.json({ id: 1, name: "A" }));\n');
  writeFile(join(repo, "frontend/app.js"), 'fetch("/api/users/1").then((r) => r.json()).then((u) => show(u.name));\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  const env = opts.env ?? { PATH: process.env.PATH, HOME: process.env.HOME, CHANGEHOP_KEYS_DIR: tempDir("changehop-keys-"), CHANGEHOP_STATE_DIR: tempDir("changehop-state-"), CHANGEHOP_NOTIFY_COMMAND: "true" };
  init({ cwd: repo, env, launch });
  const db = openDatabase(join(repo, ".changehop", "changehop.db"));
  let n = 0;
  return {
    repo,
    db,
    env,
    publish: (over = {}, agent = "claude-code") =>
      publishChange(
        { db, agentId: agent, worktree: repo, root: repo },
        { summary: `Zebra summary ${++n}.`, reason: "Giraffe reason.", files: ["backend/app.js"], endpoints: [{ method: "GET", path: `/api/okapi${n}`, request_shape: "none", response_shape: "{ a: string }", breaking: false }], ...over },
      ).change,
  };
}

/** Paired and unlocked, as after the first run. */
export async function ready(made: Made, opts: Partial<ServeOptions> = {}): Promise<App> {
  const app = new App(made.env, makeKey(), opts);
  await app.hello();
  await app.pair(made.repo);
  return app;
}
