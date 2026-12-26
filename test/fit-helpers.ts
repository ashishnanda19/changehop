import { rmSync } from "node:fs";
import { join } from "node:path";
import { runFit, type FitReport } from "../src/core/fit/fit.js";
import { git, makeRepo, writeFile } from "./helpers.js";

export type Files = Record<string, string | null>;

export function put(dir: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) text === null ? rmSync(join(dir, path)) : writeFile(join(dir, path), text);
}

export function commit(dir: string, files: Files, message = "work"): void {
  put(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

/** A project, and one branch for each set of files (ann, bob, cid), all from the same start. */
export function project(base: Files, ...branches: Files[]): string {
  const repo = makeRepo();
  commit(repo, base, "base");
  branches.forEach((files, i) => {
    git(repo, "checkout", "-q", "-b", ["ann", "bob", "cid"][i]!, "main");
    commit(repo, files);
  });
  git(repo, "checkout", "-q", "main");
  return repo;
}

export const fit = (repo: string, ...names: string[]): FitReport => runFit({ cwd: repo, names });
/** "break type-field src/a.ts:3", sorted by place. */
export const seen = (r: FitReport): string[] => r.findings.map((f) => `${f.level} ${f.kind} ${f.file}:${f.line}`).sort();
