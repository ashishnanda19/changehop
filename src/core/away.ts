/**
 * Another computer of the person's (Phase 25), reached with their own `ssh`
 * and nothing else: no server, no cloud. changehop looks at what is there,
 * sends the code with git, and runs its own commands there. It installs
 * nothing, signs in nowhere, and works only in a folder it made itself.
 */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import type { Db } from "./db.js";
import { BridgeError } from "./errors.js";
import { freeName } from "./runs.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface Away {
  /** As the person's ssh knows it: a name from ~/.ssh/config, or user@address. */
  host: string;
  /** From the home folder there, or absolute. */
  folder: string;
}

/** The branch the code arrives on, and the one it is worked from. Both belong to changehop there. */
const SENT = "changehop/sent";
const START = "changehop/start";
/** Marks the folder as made by changehop. */
const OURS = "changehop.away";
const key = (host: string) => `job_folder_${host}`;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
export const words = (args: string[]): string => args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : quote(a))).join(" ");

export function parseAway(db: Db, root: string, text: string): Away {
  const [, host = "", , folder] = text.match(/^([^:]*)(:(.*))?$/s) ?? [];
  // ssh would take a name that begins with "-" for an option.
  if (!/^[A-Za-z0-9_][\w.@-]*$/.test(host)) throw new BridgeError(`"${text}" is not a computer changehop can reach.`, "Give the name you use with ssh, such as --on mini or --on me@192.168.1.20, and :folder after it for another folder than the usual one.");
  const stored = (db.prepare("SELECT value FROM settings WHERE key = ?").get(key(host)) as { value: string } | undefined)?.value;
  const wanted = (folder || stored || `changehop-jobs/${basename(root)}`).replace(/^~\//, "").replace(/\/+$/, "");
  // eslint-disable-next-line no-control-regex
  if (!wanted || wanted.startsWith("-") || /[\x00-\x1f:]/.test(wanted) || wanted.split("/").includes("..")) throw new BridgeError(`"${folder}" is not a folder changehop can use there.`, "Give it from your home folder on that computer, such as jobs/shop.");
  return { host, folder: wanted };
}

export const rememberAway = (db: Db, a: Away): void => void db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key(a.host), a.folder);

/** In the person's own shell there, so that it finds the programs they find. */
const there = (script: string) => `exec "\${SHELL:-sh}" -lic ${quote(script)}`;
const cd = (a: Away) => `cd ${quote(a.folder)}`;

/** Runs without a terminal there; ssh can still ask for a password. */
function ask(a: Away, env: Env, script: string): { ok: boolean; out: string; err: string } {
  const r = spawnSync("ssh", ["-o", "ConnectTimeout=10", a.host, there(script)], { env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["inherit", "pipe", "pipe"], timeout: 120_000 });
  return { ok: r.status === 0, out: r.stdout ?? "", err: `${r.error?.message ?? ""}${r.stderr ?? ""}`.trim() };
}

/** changehop itself in the folder there, in this terminal: what it asks, it asks the person. */
export function changehopThere(a: Away, env: Env, commands: string[][]): number {
  const r = spawnSync("ssh", ["-t", "-o", "ConnectTimeout=10", a.host, there([cd(a), ...commands.map((c) => words(["changehop", ...c]))].join(" && "))], { env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  return r.status ?? 1;
}

export interface Seen {
  node: string;
  git: string;
  changehop: string;
  tmux: string;
  /** "none", "ours" (changehop made it) or "other". */
  place: "none" | "ours" | "other";
  programs: Record<string, boolean>;
}

/** What is on that computer. Throws when it cannot be reached. */
export function lookAt(a: Away, env: Env, programs: string[]): Seen {
  const say = (name: string, command: string) => `echo "changehop:${name}=$(${command} 2>/dev/null)"`;
  const d = quote(a.folder);
  const r = ask(a, env, [
    say("node", "node -v"), say("git", "git --version"), say("changehop", "changehop --version"), say("tmux", "command -v tmux"),
    ...programs.map((p) => say(`has-${p}`, `command -v ${quote(p)}`)),
    `if [ ! -e ${d} ]; then echo changehop:place=none; elif [ "$(git -C ${d} config --local --get ${OURS} 2>/dev/null)" = true ]; then echo changehop:place=ours; else echo changehop:place=other; fi`,
  ].join("; "));
  const found = new Map([...r.out.matchAll(/changehop:([\w-]+)=(.*)/g)].map((m) => [m[1]!, m[2]!.trim()]));
  if (!found.has("place")) throw new BridgeError(`changehop could not look at ${a.host}: ${r.err.split("\n").filter(Boolean).at(-1) ?? "ssh gave no answer"}`, `Check that \`ssh ${a.host}\` works in this terminal, then run this again.`);
  return { node: found.get("node") ?? "", git: found.get("git") ?? "", changehop: found.get("changehop") ?? "", tmux: found.get("tmux") ?? "", place: found.get("place") as Seen["place"], programs: Object.fromEntries(programs.map((p) => [p, Boolean(found.get(`has-${p}`))])) };
}

/** Send a commit and what it stands on, and bring the folder there to it. What was changed there by hand is replaced: the folder is changehop's own. */
export function sendCode(a: Away, env: Env, root: string, commit: string, place: Seen["place"]): void {
  if (place === "none") {
    const made = ask(a, env, `mkdir -p ${quote(a.folder)} && ${cd(a)} && git init -q && git config --local ${OURS} true`);
    if (!made.ok) throw new BridgeError(`changehop could not make the folder ${a.folder} on ${a.host}: ${made.err}`, "Check that you may write there.");
  }
  const sent = spawnSync("git", ["push", "--quiet", "--no-verify", `${a.host}:${a.folder}`, `+${commit}:refs/heads/${SENT}`], { cwd: root, env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["inherit", "ignore", "pipe"] });
  if (sent.status !== 0) throw new BridgeError(`git could not send the code to ${a.host}: ${sent.stderr.trim()}`, `Check that \`ssh ${a.host} git --version\` works.`);
  const out = ask(a, env, `${cd(a)} && git -c core.hooksPath=/dev/null checkout -q -f -B ${START} ${SENT}`);
  if (!out.ok) throw new BridgeError(`git could not open the code on ${a.host}: ${out.err}`, `Look at the folder ${a.folder} there.`);
}

/** Does the code there still need its packages? */
export const lacksPackages = (a: Away, env: Env): boolean => ask(a, env, `${cd(a)} && [ ! -e node_modules ] && echo changehop:lacks`).out.includes("changehop:lacks");

/** Bring a job's branch here, as a branch of its own. Nothing is merged. */
export function fetchJob(a: Away, env: Env, root: string, n: number | null): { branch: string; from: string } {
  const url = `${a.host}:${a.folder}`;
  const heads = spawnSync("git", ["ls-remote", "--heads", url, "refs/heads/changehop/job*"], { cwd: root, env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] });
  if (heads.status !== 0) throw new BridgeError(`git could not read the folder on ${a.host}: ${heads.stderr.trim()}`, `Start a job there first: changehop job --on ${a.host} "..."`);
  const jobs = [...heads.stdout.matchAll(/refs\/heads\/(changehop\/job(\d+)(?:-\d+)?)$/gm)].map((m) => ({ name: m[1]!, n: Number(m[2]) })).sort((x, y) => x.n - y.n);
  const job = n === null ? jobs.at(-1) : jobs.findLast((x) => x.n === n);
  if (!job) throw new BridgeError(n === null ? `There is no job's branch on ${a.host} yet.` : `There is no branch of a job ${n} on ${a.host}.`, `See \`changehop job --on ${a.host}\`.`);
  const branch = freeName(root, `changehop/${a.host.replace(/[^\w.-]/g, "-")}-job${job.n}`);
  const got = spawnSync("git", ["fetch", "--quiet", "--no-tags", url, `refs/heads/${job.name}:refs/heads/${branch}`], { cwd: root, env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["inherit", "ignore", "pipe"] });
  if (got.status !== 0) throw new BridgeError(`git could not bring the branch here: ${got.stderr.trim()}`, `Check that \`ssh ${a.host}\` works.`);
  return { branch, from: job.name };
}
