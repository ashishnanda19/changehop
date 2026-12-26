/**
 * The commits to compare, in a folder of their own: the whole history, but
 * the files only of the commits that are compared. Nothing is checked out.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeError } from "../errors.js";

export interface Fetched {
  folder: string;
  into: string;
  /** The last commit of each pull request. */
  pulls: Map<number, string>;
  close(): void;
}

/** `around`: the pull requests that are compared with all the others. */
export function fetchPulls(url: string, token: string, into: string, pulls: number[], around: number[]): Fetched {
  const temp = mkdtempSync(join(tmpdir(), "changehop-github-"));
  const close = () => rmSync(temp, { recursive: true, force: true });
  try {
    const folder = join(temp, "project.git");
    const env = { ...process.env, ...signedIn(url, token), GIT_TERMINAL_PROMPT: "0" };
    const git = (args: string[], input?: string) => {
      const file = join(temp, "input");
      writeFileSync(file, input ?? "");
      const fd = openSync(file, "r");
      try {
        const r = spawnSync("git", args, { cwd: temp, env, stdio: [fd, "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 });
        if (r.error) throw r.error;
        return { ok: r.status === 0, out: r.stdout.toString("utf8").trim(), problem: r.stderr.toString("utf8").trim().split("\n")[0] ?? "" };
      } finally {
        closeSync(fd);
      }
    };
    const must = (args: string[], input?: string): string => {
      const r = git(args, input);
      if (!r.ok) throw new BridgeError(`git could not get the pull requests from GitHub${r.problem ? `: ${r.problem}` : "."}`, "Check that the workflow file has `contents: read` under `permissions`, then run the check again.");
      return r.out;
    };
    // Without a template: no hooks.
    must(["init", "--quiet", "--bare", "--template=", folder]);
    const here = ["-C", folder];
    must([...here, "remote", "add", "origin", url]);
    const quiet = ["--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none"];
    must([...here, "fetch", ...quiet, "origin", `+refs/heads/${into}:refs/changehop/into`, ...pulls.map((n) => `+refs/pull/${n}/head:refs/changehop/${n}`)]);

    const commit = (ref: string) => must([...here, "rev-parse", "--verify", `refs/changehop/${ref}^{commit}`]);
    const main = commit("into");
    const heads = new Map(pulls.map((n) => [n, commit(String(n))]));

    // Merging needs the files of both, and of where they parted; when that is several commits, git merges those first.
    const needed = new Set([main, ...heads.values()]);
    const parted = (a: string, b: string, depth = 0) => {
      const bases = git([...here, "merge-base", "--all", a, b]).out.split("\n").filter(Boolean);
      for (const x of bases) needed.add(x);
      if (depth < 5) for (let i = 1; i < bases.length; i++) for (let j = 0; j < i; j++) parted(bases[i]!, bases[j]!, depth + 1);
    };
    for (const [n, head] of heads) {
      parted(main, head);
      for (const a of around) if (a !== n && heads.has(a)) parted(heads.get(a)!, head);
    }
    const missing = () => must([...here, "rev-list", "--objects", "--missing=print", "--no-walk", "--stdin"], `${[...needed].map((c) => `${c}^{tree}`).join("\n")}\n`).split("\n").filter((l) => l.startsWith("?")).map((l) => l.slice(1));
    const files = missing();
    if (files.length) must([...here, "-c", "fetch.negotiationAlgorithm=noop", "fetch", ...quiet, "origin", "--stdin"], `${files.join("\n")}\n`);
    const still = files.length ? missing().length : 0;
    if (still) throw new BridgeError(`GitHub did not send ${still} of the files to compare.`, "Run the check again from the pull request's Checks page.");
    return { folder, into: main, pulls: heads, close };
  } catch (e) {
    close();
    throw e;
  }
}

/** Through the environment: on a command line every program on the machine could read it. */
function signedIn(url: string, token: string): Record<string, string> {
  if (!token || !/^https?:/.test(url)) return {};
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: `http.${new URL(url).origin}/.extraheader`,
    [`GIT_CONFIG_VALUE_${n}`]: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}
