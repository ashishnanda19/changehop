/**
 * Trying again (Phase 23): what an agent is told when the person's commands
 * fail, and when to stop. Code decides, from the commands and the contract
 * check: the agent's own word is never looked at.
 */
import type { Finding as ContractFinding } from "./contract/check.js";
import { commandLabel, resultText, type CommandResult } from "./projectcmds.js";

/** Tries of one step, the first one included, unless the person says otherwise. */
export const DEFAULT_TRIES = 4;
/** Times an open session gets its own failure back, for each thing the person asks. */
export const FIX_LIMIT = 3;
/** This many tries in a row without progress end it. */
export const STUCK = 2;

/** The first words of every message, so that changehop knows its own when a hook shows it one. */
export const FIX_MARK = "changehop ran the person's commands on your work";

/** Failures that say something about the code. */
export const failures = (commands: CommandResult[]): CommandResult[] => commands.filter((c) => !c.ok && !c.couldNotRun);

export const contractKey = (p: ContractFinding) => `${p.kind} ${p.file} ${p.endpoint} ${p.field ?? ""}`;

/** What is wrong, without what differs from run to run: times, line numbers, temporary folders. The same text twice means no progress. */
export function failureKey(failed: CommandResult[], contract: ContractFinding[] = []): string {
  const plain = (l: string) => l.replace(/(\/[\w.@-]+){2,}/g, (p) => p.split("/").at(-1)!).replace(/\d+(\.\d+)?/g, "#");
  return [...failed.map((c) => `${commandLabel(c)} ${(c.why?.length ? c.why : c.tail.split("\n").slice(-5)).map(plain).join("\n")}`), ...contract.map(contractKey)].sort().join("\n\n");
}

/** The failures themselves: the command, what it printed, and calls that do not fit. Secrets were removed when it was recorded. */
export function failureText(failed: CommandResult[], contract: ContractFinding[] = [], tail = 3000): string {
  const out = failed.map((c) => {
    const why = (c.why ?? []).filter((l) => !c.tail.includes(l));
    return `${resultText(c)}\n$ ${c.command}\n${[...why, ...(why.length ? ["…"] : []), c.tail.slice(-tail)].join("\n").trim()}`;
  });
  if (contract.length) out.push(["Calls that do not fit the backend:", ...contract.map((p) => `- ${p.file}:${p.line} ${p.message}`)].join("\n"));
  return out.join("\n\n");
}

/** What the agent gets back. */
export function fixMessage(failed: CommandResult[], contract: ContractFinding[] = [], more: string[] = []): string {
  return [
    `${FIX_MARK}, and it does not pass yet.`,
    "",
    [failureText(failed, contract), ...more.map((m) => `- ${m}`)].filter(Boolean).join("\n"),
    "",
    "Find the cause and repair the code. Do not change, skip or remove tests that were there before, or what the commands run: changehop checks your work with the old ones too. New tests are fine.",
    "If the failure is not from your work, or a test contradicts what the person asked, change nothing for it and say so in one sentence.",
  ].join("\n");
}
