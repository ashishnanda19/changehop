/**
 * The few things the check asks GitHub: which pull requests are open, the
 * comments on them, and writing one comment. Only inside GitHub Actions, only
 * with the token GitHub gives that run.
 */
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BridgeError } from "../errors.js";

/** GitHub gives this run no right to write: a pull request from a fork, or from Dependabot. */
export class NotAllowed extends BridgeError {}

export interface Comment {
  id: string;
  body: string;
}

export interface Pull {
  number: number;
  /** The comment changehop wrote on it earlier. */
  comment: Comment | null;
}

export interface Overview {
  open: boolean;
  merged: boolean;
  /** The branch it goes into. */
  into: string;
  fork: boolean;
  comment: Comment | null;
  /** Other open pull requests into the same branch, the last changed first. */
  others: Pull[];
  /** How many more there are. */
  more: number;
}

/** Every comment of changehop begins with this. */
export const MARK = "<!-- changehop fit";

interface Node {
  number: number;
  comments: { nodes: Array<{ fullDatabaseId: string; body: string; viewerDidAuthor: boolean; author: { login: string; __typename: string } | null }> };
}

interface One extends Node {
  state: string;
  merged: boolean;
  baseRefName: string;
  isCrossRepository: boolean;
}

const COMMENTS = "comments(last: 100) { nodes { fullDatabaseId body viewerDidAuthor author { login __typename } } }";
const QUERY = `query($owner: String!, $name: String!, $number: Int!, $into: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { number state merged baseRefName isCrossRepository ${COMMENTS} }
    pullRequests(states: OPEN, baseRefName: $into, first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { number ${COMMENTS} } }
  }
}`;

/** With the mark, and by this run's own account: somebody else's comment is never touched. */
function own(node: Node): Comment | null {
  const c = node.comments.nodes.find((x) => x.body.startsWith(MARK) && (x.viewerDidAuthor || (x.author?.__typename === "Bot" && x.author.login === "github-actions")));
  return c ? { id: String(c.fullDatabaseId), body: c.body } : null;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class GitHub {
  constructor(
    private api: string,
    private graphql: string,
    readonly repository: string,
    private token: string,
    private pause = 2000,
  ) {}

  async overview(number: number, into: string, most: number): Promise<Overview> {
    const [owner, name] = this.repository.split("/");
    // Its target can have changed since the run began; then the list is asked for again.
    for (let target = into, turn = 0; ; turn++) {
      const answer = (await this.ask("POST", this.graphql, { query: QUERY, variables: { owner, name, number, into: target, first: most + 1 } }, true)) as { data?: { repository?: { pullRequest: One | null; pullRequests: { totalCount: number; nodes: Node[] } } | null }; errors?: Array<{ message: string }> };
      const repository = answer.data?.repository;
      const one = repository?.pullRequest;
      if (!repository || !one) throw new BridgeError(`GitHub did not show pull request #${number}${answer.errors?.[0] ? `: ${answer.errors[0].message}` : "."}`, "Check that the workflow file has `contents: read` and `pull-requests: write` under `permissions`, as `changehop github add` writes it.");
      if (one.baseRefName !== target && turn < 2) {
        target = one.baseRefName;
        continue;
      }
      const all = repository.pullRequests;
      const others = all.nodes.filter((n) => n.number !== number).slice(0, most);
      const counted = one.state === "OPEN" ? 1 : 0;
      return {
        open: one.state === "OPEN", merged: one.merged, into: one.baseRefName, fork: one.isCrossRepository, comment: own(one),
        others: others.map((n) => ({ number: n.number, comment: own(n) })),
        more: Math.max(0, all.totalCount - counted - others.length),
      };
    }
  }

  async write(number: number, comment: Comment | null, body: string): Promise<void> {
    if (comment) await this.ask("PATCH", `${this.api}/repos/${this.repository}/issues/comments/${comment.id}`, { body }, true);
    else await this.ask("POST", `${this.api}/repos/${this.repository}/issues/${number}/comments`, { body }, false);
  }

  /** `again`: asking twice does no harm. A new comment is sent once, or there could be two. */
  private async ask(method: string, url: string, body: unknown, again: boolean): Promise<unknown> {
    for (let turn = 1; ; turn++) {
      // No answer at all is the same as a server that is down.
      const answer = await send(method, url, this.token, JSON.stringify(body)).catch(() => null);
      if (answer && answer.status >= 200 && answer.status < 300) return answer.body;
      if (again && turn < 3 && (!answer || answer.status >= 500)) {
        await wait(this.pause * turn);
        continue;
      }
      if (!answer) throw new BridgeError("GitHub did not answer.", "Run the check again from the pull request's Checks page.");
      const said = (answer.body as { message?: string } | null)?.message ?? "";
      if (answer.status === 429 || /rate limit/i.test(said)) throw new BridgeError("GitHub's limit for requests of this repository is used up for now.", "Run the check again in an hour.");
      if (answer.status === 403 || answer.status === 404) throw new NotAllowed(`GitHub did not let changehop write the comment${said ? `: ${said}` : ""}.`, "Check that the workflow file has `pull-requests: write` under `permissions`.");
      throw new BridgeError(`GitHub answered with an error (${answer.status}${said ? `: ${said}` : ""}).`, answer.status === 401 ? "Check that the workflow file passes `GITHUB_TOKEN: ${{ github.token }}`, as `changehop github add` writes it." : "Run the check again from the pull request's Checks page.");
    }
  }
}

/**
 * On a connection of its own. `fetch` keeps one open for the next request, and
 * while branches are compared nothing else runs here: the server closes it
 * meanwhile, and the comment sent on it would be lost.
 */
function send(method: string, url: string, token: string, body: string): Promise<{ status: number; body: unknown }> {
  return new Promise((done, fail) => {
    const q = (url.startsWith("https:") ? https : http)(url, {
      method,
      agent: false,
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": "changehop" },
    }, (a) => {
      const parts: Buffer[] = [];
      a.on("data", (p: Buffer) => parts.push(p));
      a.on("error", fail);
      a.on("end", () => {
        let said: unknown = null;
        try {
          said = JSON.parse(Buffer.concat(parts).toString("utf8"));
        } catch {
          // An error page, not an answer.
        }
        done({ status: a.statusCode ?? 0, body: said });
      });
    });
    q.on("error", fail);
    q.end(body);
  });
}
