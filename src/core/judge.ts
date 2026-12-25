/**
 * After each try of a step: is it right, does the agent get it back, or does
 * it end here (Phase 23)? One judge for `changehop next` and for jobs. It
 * looks at the person's commands, the contract check, the tests that were
 * there and what a caller adds; never at the agent's own word.
 */
import { runCheck, type Finding as ContractFinding } from "./contract/check.js";
import type { Db } from "./db.js";
import { changedBetween } from "./git.js";
import type { LanesConfig } from "./lanes.js";
import { weakenedTests } from "./oldtests.js";
import { commandLabel, listCommands, type CommandResult } from "./projectcmds.js";
import type { TryResult, Verdict } from "./runs.js";
import { contractKey, failures, failureKey, fixMessage, STUCK } from "./tries.js";

export interface JudgeOptions {
  db: Db;
  name: string;
  worktree: string;
  /** The folder whose installed packages the commands may use. */
  packages: string;
  lanes: LanesConfig | null;
  tries: number;
  env: Readonly<Record<string, string | undefined>>;
  say?: ((line: string) => void) | undefined;
  /** Contradictions that were there before, by contractKey. */
  contractBefore: Set<string>;
  /** The code this work stands on. Defaults to the start of the run. */
  base?: () => string;
  /** More that has to be right, a sentence each: for the agent, and for the person when it stays. */
  more?: (files: string[], base: string) => string[];
  /** A failed command that does not count yet. */
  excused?: (c: CommandResult) => boolean;
  /** Calls that do not fit do not count yet. */
  contractLater?: () => boolean;
  /** A reason not to start the agent again, whatever is left to repair. */
  limit?: () => string | null;
}

export interface Judge {
  judge: (t: TryResult) => Verdict;
  /** The files this work changed itself. */
  files: string[];
  contract: ContractFinding[];
  /** Did calls that do not fit count? */
  contractCounts: boolean;
  /** There were calls changehop could not read. */
  notAllChecked: boolean;
  weakened: string[];
  more: string[];
  failed: CommandResult[];
  /** Commands that failed and do not count yet. */
  excused: CommandResult[];
  /** Why it ended with something left to repair. */
  ended: string | null;
}

export function createJudge(o: JudgeOptions): Judge {
  let last: string | null = null;
  let stuck = 0;
  const j: Judge = { judge: look, files: [], contract: [], contractCounts: true, notAllChecked: false, weakened: [], more: [], failed: [], excused: [], ended: null };

  function look(t: TryResult): Verdict {
    const base = o.base?.() ?? t.start;
    j.files = t.commit ? (changedBetween(o.worktree, base, t.commit) ?? t.files) : t.files;
    const check = t.files.length ? runCheck(o.db, o.worktree, { lanes: o.lanes }) : null;
    j.contract = check?.problems.filter((p) => !o.contractBefore.has(contractKey(p))) ?? [];
    j.contractCounts = !o.contractLater?.();
    // Without a call and without an unread file there was nothing to miss.
    j.notAllChecked = Boolean(check?.notChecked.length && (check.calls > 0 || check.notChecked.some((x) => x.file)));
    const timeouts = new Map(listCommands(o.db).map((c) => [commandLabel(c), c.timeoutSec]));
    j.weakened = j.files.length && t.commit ? weakenedTests({ cwd: o.worktree, packages: o.packages, from: base, to: t.commit, results: t.verify.commands, timeouts: (r) => timeouts.get(commandLabel(r)) ?? 600, env: o.env }) : [];
    const all = failures(t.verify.commands);
    j.excused = all.filter((c) => o.excused?.(c));
    j.failed = all.filter((c) => !j.excused.includes(c));
    if (j.weakened.length) return { failed: j.weakened.join(" "), problem: "it weakened the tests that were there" };
    j.more = o.more?.(j.files, base) ?? [];
    const contract = j.contractCounts ? j.contract : [];
    if (!j.failed.length && !contract.length && !j.more.length) return {};

    const what = [...j.failed.map((c) => `${commandLabel(c)} failed`), ...(contract.length ? ["frontend and backend do not fit together"] : []), ...j.more.map((m) => m.replace(/\.$/, ""))].join(", ");
    if (!t.agentOk) return { failed: what };
    const tries = t.n === 1 ? "1 try" : `${t.n} tries`;
    const still = `${j.failed.length ? "your commands still fail" : contract.length ? "frontend and backend still do not fit together" : what} after ${tries}`;
    const key = [failureKey(j.failed, contract), ...j.more].join("\n");
    stuck = !t.changed || key === last ? stuck + 1 : 0;
    last = key;
    if (stuck >= STUCK) {
      j.ended = `It made no progress twice in a row, so changehop stopped after ${tries}.`;
      return { failed: what, problem: `it made no progress twice in a row (${what})` };
    }
    if (t.n >= o.tries) {
      if (t.n > 1) j.ended = `That was after ${tries}, the most you allowed.`;
      return { failed: what, problem: still };
    }
    const limit = o.limit?.();
    if (limit) {
      j.ended = limit;
      return { failed: what, problem: `${still}; ${limit}` };
    }
    o.say?.(`Try ${t.n}: ${what}. ${o.name} gets the error and tries again (at most ${o.tries} tries).`);
    return { failed: what, again: fixMessage(j.failed, contract, j.more) };
  }
  return j;
}
