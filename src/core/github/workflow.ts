import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BridgeError } from "../errors.js";
import { tryGit } from "../git.js";

export const WORKFLOW = ".github/workflows/changehop.yml";

/** `what`: what npx starts; the exact version, so that a new one comes only when somebody changes this file. */
export const workflowFile = (version: string, what = `changehop@${version}`): string => `# Do the open pull requests fit together? When one breaks another although git sees
# no conflict, changehop writes one comment on it and keeps that up to date.
# It runs here, in this repository's own GitHub Actions. To turn it off, delete this file.
name: changehop

on:
  pull_request:
    types: [opened, reopened, synchronize, closed]

# Read the code, write the comment, nothing else.
permissions:
  contents: read
  pull-requests: write

concurrency:
  group: changehop-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  fit:
    name: Fits the other pull requests
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      # No checkout: no file of a pull request can change what runs here.
      - run: npx --yes ${what} github
        env:
          GITHUB_TOKEN: \${{ github.token }}
`;

export type Added = "added" | "updated" | "same";

export function addWorkflow(cwd: string, version: string): { path: string; result: Added } {
  const top = tryGit(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (!top) throw new BridgeError(`${cwd} is not in a git project.`, "Run `changehop github add` in the folder of the project whose pull requests you want checked.");
  const path = join(top, WORKFLOW);
  const file = workflowFile(version);
  if (existsSync(path)) {
    const now = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    if (now === file) return { path, result: "same" };
    if (now.replace(/changehop@[\w.-]+ github/, `changehop@${version} github`) !== file) throw new BridgeError(`${WORKFLOW} is already there, and somebody changed it, so changehop leaves it alone.`, `Change the version in it by hand to changehop@${version}, or delete the file and run this again.`);
    writeFileSync(path, file);
    return { path, result: "updated" };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, file);
  return { path, result: "added" };
}
