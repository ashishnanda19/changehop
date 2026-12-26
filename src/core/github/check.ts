/**
 * Phase 28: the check of `changehop fit` on a pull request, inside the
 * person's own GitHub Actions. It writes one comment for each pull request
 * and keeps it up to date.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { BridgeError } from "../errors.js";
import { Around, type FitFinding, type Named } from "../fit/fit.js";
import { andList } from "../words.js";
import { GitHub, NotAllowed, type Comment, type Overview } from "./api.js";
import { breaksOf, commentBody, namedIn, partners, warning, type About } from "./comment.js";
import { fetchPulls } from "./fetch.js";

/** Pull requests that one is compared with. */
export const MOST = 40;
/** Comments of others that one run brings up to date. */
const REFRESHED = 10;
/** After this no new comparison begins. The workflow file gives the whole run 15 minutes. */
const TIME = 8 * 60_000;
/** GitHub takes 65,536 characters. */
const LONGEST = 60_000;

type Env = Record<string, string | undefined>;

interface Event {
  pull_request?: { number: number; base: { ref: string } };
}

export function inActions(env: Env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export async function checkPull(env: Env, out: (line: string) => void, time = TIME): Promise<void> {
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new BridgeError(`${name} is not set.`, "Use the workflow file as `changehop github add` writes it.");
    return value;
  };
  const token = need("GITHUB_TOKEN");
  const repository = need("GITHUB_REPOSITORY");
  const server = env.GITHUB_SERVER_URL || "https://github.com";
  const api = env.GITHUB_API_URL || "https://api.github.com";
  const event = JSON.parse(readFileSync(need("GITHUB_EVENT_PATH"), "utf8")) as Event;
  const number = event.pull_request?.number;
  if (!number) throw new BridgeError("This run is not about a pull request.", "Start it with `on: pull_request`, as `changehop github add` writes it.");

  const github = new GitHub(api, env.GITHUB_GRAPHQL_URL || `${api}/graphql`, repository, token);
  const now = await github.overview(number, event.pull_request!.base.ref, MOST);
  const turns = whichOnes(number, now);
  const summary: string[] = [];
  const say = (line: string) => (out(line), void summary.push(line, ""));
  if (!turns.length) say(`#${number} is not open any more, and no other pull request has a comment that names it.`);
  else await compareAll();
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);

  async function compareAll(): Promise<void> {
    const comments = new Map<number, Comment | null>([[number!, now.comment], ...now.others.map((o) => [o.number, o.comment] as const)]);
    const open = [...(now.open ? [number!] : []), ...now.others.map((o) => o.number)];
    const got = fetchPulls(`${server}/${repository}`, token, now.into, open, turns);
    try {
      const around = new Around(got.folder, { name: now.into, commit: got.into });
      try {
        const until = Date.now() + time;
        for (const n of turns) {
          if (n !== turns[0] && Date.now() >= until) {
            say(`#${n}: no time left to bring its comment up to date.`);
            continue;
          }
          const others: Named[] = open.filter((o) => o !== n).map((o) => ({ name: `#${o}`, commit: got.pulls.get(o)! }));
          const commit = got.pulls.get(n)!;
          const report = around.of({ name: `#${n}`, commit }, others, until, namedIn(comments.get(n)?.body ?? "").map((x) => `#${x}`));
          const about: About = {
            report, number: n, into: now.into, commit, compared: others.filter((o) => !report.leftOut.includes(o.name)).map((o) => Number(o.name.slice(1))).sort((a, b) => a - b), more: now.more,
            run: env.GITHUB_RUN_ID ? `${server}/${repository}/actions/runs/${env.GITHUB_RUN_ID}` : null,
            place: (f: FitFinding) => {
              const at = f.by === now.into ? got.into : got.pulls.get(Number(f.by.slice(1)));
              const line = at && f.code ? around.line(at, f) : null;
              return line ? { line, url: `${server}/${repository}/blob/${at}/${f.file.split("/").map(encodeURIComponent).join("/")}#L${line}` } : null;
            },
          };
          const comment = comments.get(n) ?? null;
          const breaks = breaksOf(report);
          // Another one's comment that has nothing to do with this one stays as it is.
          if (n !== number && !concerns(comment, about, number!, now)) continue;
          const names = andList(partners(about));
          say(`#${n}: ${breaks.length ? `${breaks.length} ${breaks.length === 1 ? "break" : "breaks"} together with ${names}.` : `nothing that breaks with ${now.into} and ${about.compared.length} other open pull requests.`}`);
          if (n === number) summary.push(commentBody({ ...about, run: null }, 100), "");
          if (!breaks.length && !comment) continue;
          try {
            const body = fitting(about);
            if (body !== comment?.body) await github.write(n, comment, body);
            say(`#${n}: ${comment ? "the comment is up to date" : "wrote a comment"}.`);
          } catch (e) {
            if (!(e instanceof NotAllowed)) throw e;
            // From a fork the token can only read. That is GitHub's rule, and a good one.
            if (n === number) for (const f of breaks.slice(0, 10)) out(warning(f, `Breaks together with ${andList(partners(about, [f]))}: ${f.message}`));
            say(`#${n}: no comment, because GitHub gives this run no right to write one. ${now.fork ? "That is so for every pull request from a fork." : `That is so for pull requests of Dependabot. For others: ${e.next}`} The result is on this page.`);
            break;
          }
        }
      } finally {
        around.close();
      }
    } finally {
      got.close();
    }
  }
}

/** This one, and the others whose comment may not be true any more. */
function whichOnes(number: number, now: Overview): number[] {
  // Merged: what broke with this one now breaks with the target branch, and its author has to hear it.
  const after = now.merged && now.comment ? namedIn(now.comment.body) : [];
  const others = now.others.filter((o) => (now.open ? o.comment !== null : (o.comment && namedIn(o.comment.body).includes(number)) || after.includes(o.number)));
  return [...(now.open ? [number] : []), ...others.slice(0, REFRESHED).map((o) => o.number)];
}

function concerns(comment: Comment | null, about: About, number: number, now: Overview): boolean {
  if (!now.open) return true;
  return namedIn(comment?.body ?? "").includes(number) || partners(about).includes(`#${number}`);
}

function fitting(about: About): string {
  for (const shown of [10, 3, 1]) {
    const body = commentBody(about, shown);
    if (body.length <= LONGEST) return body;
  }
  return commentBody({ ...about, report: { ...about.report, notRead: ["Too much to list here."], conflicts: [] } }, 1);
}
