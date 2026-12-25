/**
 * The Mac app's signed actions (SPEC.md, Phase 13, section 3). Each one is
 * prepared first: is it possible now, and is it still about what the person
 * looked at? The answer becomes a one-time challenge. Only once the app has
 * signed that with its Secure Enclave key does `run` call the same function
 * the command line and the dashboard call, after `check` has said again that
 * nothing changed meanwhile.
 */
import { existsSync } from "node:fs";
import { stopAutomatic, undoable, undoAutomatic } from "../core/auto.js";
import { turnOnAutomatic } from "../core/autoplan.js";
import { affected, chosenTargets, isSentTo, sendTo, type Target } from "../core/affects.js";
import { mayPair, pairApp, readPublicKey } from "../core/appkey.js";
import { approvalKey, MIN_PASSPHRASE, removePassphrase, setPassphrase, signChange, unlock, untrustedApprovals } from "../core/approval.js";
import { approveChange, contradicted, loadChange, parseId, rejectChange, requirePending, type Change } from "../core/changes.js";
import { contradictions } from "../core/contradictions.js";
import { deleteDecision, editDecision, findDecision, parseDecisionId } from "../core/decisions.js";
import { BridgeError } from "../core/errors.js";
import { routeTo } from "../core/handover.js";
import { deleteData, forgetProject, removeRuns, removeSetup } from "../core/install.js";
import { deleteMemory, editMemory, loadMemory, parseMemoryId } from "../core/memory.js";
import { deletePast, editPast, loadPast, parsePastId, type PastLine } from "../core/past.js";
import { DEFAULT_TIMEOUT_SEC, isKind, KINDS, normalizeFolder, setCommand } from "../core/projectcmds.js";
import { reviewHash } from "../core/review.js";
import { saveHandoff } from "../core/context.js";
import { andList } from "../core/words.js";
import * as model from "../dashboard/model.js";
import { changeId, decisionHash, memoryHash, modePlan, optionalText, pastHash, removalPlan, text, type Params, type Scope } from "./reads.js";

export interface Secrets {
  passphrase: string | null;
  newPassphrase: string | null;
}

export interface Prepared {
  /** What the signature is about, in full: nothing the action uses may be missing here. */
  params: Record<string, unknown>;
  /** The hash of what the person looked at, or null when the parameters say everything. */
  seen: string | null;
  /** For the app's own sheet: one sentence. */
  say: string;
  /** Throws when something the person looked at is different now. */
  check: () => void;
  run: (secrets: Secrets) => Record<string, unknown>;
  /** The key the signature must come from, when it is not the paired one. */
  signer?: string;
  /** The passphrase, if one is set, is needed for this action. */
  passphrase?: boolean;
}

export interface BriefShown {
  to: string;
  from: string | null;
  task: string | null;
  text: string;
}

export interface ActionScope extends Scope {
  /** Briefs shown in this session, by their hash. */
  briefs: ReadonlyMap<string, BriefShown>;
  /** Close the project's database before its folder is deleted. */
  release: () => void;
}

const CHANGED = "Look at it again, then decide. Nothing was done.";

function same(now: string, seen: string, what: string): void {
  if (now !== seen) throw new BridgeError(`${what} changed after you looked at it.`, CHANGED);
}

function seenOf(p: Params): string {
  return text(p, "seen", "what you looked at");
}

/** Load a change and make sure it is what the person saw. */
function looked(s: Scope, p: Params): { change: Change; seen: string; check: () => void } {
  const seq = changeId(p);
  const change = loadChange(s.db, seq);
  if (!change) throw new BridgeError(`There is no change c${seq}.`, "Go back to Changes and open one from the list.");
  const seen = seenOf(p);
  const check = () => same(reviewHash(s.db, s.root, seq), seen, change.id);
  return { change, seen, check };
}

function agentsParam(s: Scope, change: Change, raw: unknown): string[] | "all" | null {
  if (raw === undefined || raw === null) return null;
  if (raw === "all") return "all";
  const ids = model.agentIds(s.db);
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string" && ids.includes(x) && x !== change.fromAgent)) {
    throw new BridgeError("The app named an agent this project does not have, or the one that published the change.", "Choose who gets it again.");
  }
  return raw as string[];
}

function signerFor(s: Scope, secrets: Secrets) {
  if (!approvalKey(s.db)) return undefined;
  if (!secrets.passphrase) throw new BridgeError("An approval passphrase is set, so an approval needs it.", "Type it in the app and try again. Nothing was approved.");
  return unlock(s.db, secrets.passphrase);
}

type Prepare = (s: ActionScope, p: Params) => Prepared;

const approve: Prepare = (s, p) => {
  const { db, root } = s;
  const { change, seen, check } = looked(s, p);
  const names = model.names(db);
  const unsigned = untrustedApprovals(db).find((u) => u.seq === change.seq);
  if (unsigned) {
    // Marked approved without the passphrase: the person can confirm it now.
    return {
      params: { id: change.id, confirm: true },
      seen,
      say: `Approve ${change.id} as it is now.`,
      check,
      passphrase: true,
      run: (secrets) => {
        signChange(db, change.seq, signerFor(s, secrets)!);
        return { id: change.id, sent: [], notSent: [], refused: [], replaced: [], text: `Approved ${change.id}. Agents that have not had it get it the next time they call get_updates.` };
      },
    };
  }
  requirePending(db, change.seq, "approved");
  const rivals = contradicted(contradictions(db, change));
  const over = Array.isArray(p.over) ? p.over.map((x) => parseId(x as string, "the app")) : [];
  const undecided = rivals.filter((x) => !over.includes(x.seq));
  if (undecided.length) throw new BridgeError(`${change.id} contradicts ${andList(undecided.map((x) => x.id))}, so changehop did not approve it: it never picks a side.`, `Choose ${change.id} over ${undecided.length === 1 ? "it" : "them"}, or reject ${change.id}.`);
  const wanted = agentsParam(s, change, p.to);
  const found = affected(db, root, change);
  const targets: Target[] = wanted === null ? found : chosenTargets(found, wanted);
  const sent = targets.filter((t) => t.sent);
  const to = andList(sent.map((t) => names(t.agentId)));
  const waiting = rivals.filter((x) => x.status === "pending").map((x) => x.id);
  return {
    params: { id: change.id, over: rivals.map((x) => x.id), to: sent.map((t) => t.agentId) },
    seen,
    say: `Approve ${change.id}${to ? ` and send it to ${to}` : ". No agent gets it now"}${waiting.length ? `, and refuse ${andList(waiting)}` : ""}.`,
    check,
    passphrase: true,
    run: (secrets) => {
      const replaced = approveChange(db, change.seq, signerFor(s, secrets), { over: rivals.map((x) => x.seq), targets });
      return {
        id: change.id,
        sent: sent.map((t) => ({ id: t.agentId, name: names(t.agentId), how: routeTo(db, t.agentId, s.env, { id: change.id }).text })),
        notSent: targets.filter((t) => !t.sent).map((t) => ({ id: t.agentId, name: names(t.agentId), why: t.why })),
        refused: waiting,
        replaced,
        text: `Approved ${change.id}.${to ? ` ${to} will get it.` : " No agent is sent it."}`,
      };
    },
  };
};

const reject: Prepare = (s, p) => {
  const { change, seen, check } = looked(s, p);
  requirePending(s.db, change.seq, "rejected");
  const note = optionalText(p, "note");
  const publisher = model.names(s.db)(change.fromAgent);
  return {
    params: { id: change.id, note },
    seen,
    say: `Reject ${change.id}. ${publisher} sees the rejection${note ? " and your note" : ""}; no other agent does.`,
    check,
    run: () => {
      rejectChange(s.db, change.seq, note);
      return { id: change.id, backTo: { id: change.fromAgent, name: publisher }, text: `Rejected ${change.id}. ${publisher} sees it${note ? " and your note" : ""} the next time it calls get_updates.` };
    },
  };
};

const send: Prepare = (s, p) => {
  const { change, seen, check } = looked(s, p);
  if (change.status !== "approved") throw new BridgeError(`${change.id} is ${change.status}, and changehop sends only what you approved.`, change.supersededBy ? `Open c${change.supersededBy}, which replaced it.` : "Approve it first.");
  const to = agentsParam(s, change, [text(p, "to", "which agent gets it")]) as string[];
  const name = model.names(s.db)(to[0]!);
  if (isSentTo(s.db, change.seq, to[0]!)) throw new BridgeError(`${name} already gets ${change.id}.`, "Nothing to do.");
  return {
    params: { id: change.id, to: to[0] },
    seen,
    say: `Send ${change.id} to ${name}.`,
    check,
    run: () => {
      sendTo(s.db, change, to[0]!);
      return { id: change.id, to: { id: to[0], name }, how: routeTo(s.db, to[0]!, s.env, { id: change.id }).text, text: `Sent ${change.id} to ${name}.` };
    },
  };
};

const undo: Prepare = (s, p) => {
  const { change, seen, check } = looked(s, p);
  undoable(s.db, change.seq);
  return {
    params: { id: change.id },
    seen,
    say: `Undo ${change.id}, which changehop approved automatically. Its runs stop, and their unmerged branches are removed.`,
    check,
    run: () => {
      const r = undoAutomatic(s.db, s.root, change.seq);
      return { id: change.id, restored: r.restored, stoppedRuns: r.stoppedRuns, cleaned: r.cleaned, appliedBy: r.appliedBy, text: `Undid ${change.id}: it is rejected now.${r.appliedBy.length ? ` ${andList(r.appliedBy)} already applied it: ask ${r.appliedBy.length === 1 ? "it" : "them"} to undo the change.` : ""}` };
    },
  };
};

const handoff: Prepare = (s, p) => {
  const seen = seenOf(p);
  // The very text that was shown is saved, so nothing can change in between.
  const shown = s.briefs.get(seen);
  if (!shown) throw new BridgeError("The app has not shown this brief.", "Open Handoff again and read the brief first. Nothing was sent.");
  const name = model.names(s.db)(shown.to);
  return {
    params: { to: shown.to, from: shown.from, task: shown.task },
    seen,
    say: `Give this brief to ${name}.`,
    check: () => {
      if (!model.agentIds(s.db).includes(shown.to)) throw new BridgeError(`${name} is no longer set up in this project.`, "Choose another agent.");
    },
    run: () => {
      saveHandoff(s.db, { to: shown.to, from: shown.from, task: shown.task, brief: shown.text });
      return { to: { id: shown.to, name }, say: "Call the changehop get_context tool and continue from the handoff.", text: `Handed off. ${name} gets this brief the next time it calls get_context (once).` };
    },
  };
};

const automatic: Prepare = (s, p) => {
  const seen = seenOf(p);
  const { plan, seen: now } = modePlan(s);
  same(now, seen, "What automatic mode would do");
  const ready = andList(plan.agents.filter((a) => a.ready.ok).map((a) => a.name));
  return {
    params: { agents: plan.agents.filter((a) => a.ready.ok).map((a) => a.id), tests: plan.tests.map((t) => t.command) },
    seen,
    say: `Turn on automatic mode. changehop may approve ordinary changes and start ${ready}.`,
    check: () => same(modePlan(s).seen, seen, "What automatic mode would do"),
    run: () => {
      turnOnAutomatic(s.db, plan);
      return { mode: "automatic", text: `Automatic mode is on. changehop can start ${ready}.` };
    },
  };
};

const memoryEdit: Prepare = (s, p) => {
  const seq = parseMemoryId(text(p, "id", "which note"));
  const m = loadMemory(s.db, seq);
  if (!m) throw new BridgeError(`There is no note ${String(p.id)}.`, "Open Story again.");
  const seen = seenOf(p);
  const value = text(p, "text", "what the note should say");
  const why = "why" in p ? optionalText(p, "why") : undefined;
  return {
    params: { id: m.id, text: value, ...(why === undefined ? {} : { why }) },
    seen,
    say: `Correct the note ${m.id}.`,
    check: () => {
      const now = loadMemory(s.db, seq);
      if (!now) throw new BridgeError(`${m.id} was deleted meanwhile.`, "Open Story again.");
      same(memoryHash(now), seen, m.id);
    },
    run: () => {
      editMemory(s.db, seq, value, why);
      return { id: m.id, text: `Corrected ${m.id}.` };
    },
  };
};

const memoryDelete: Prepare = (s, p) => {
  const seq = parseMemoryId(text(p, "id", "which note"));
  const m = loadMemory(s.db, seq);
  if (!m) throw new BridgeError(`There is no note ${String(p.id)}.`, "Open Story again.");
  const seen = seenOf(p);
  return {
    params: { id: m.id },
    seen,
    say: `Delete the note ${m.id} for good.`,
    check: () => {
      const now = loadMemory(s.db, seq);
      if (now) same(memoryHash(now), seen, m.id);
    },
    run: () => {
      deleteMemory(s.db, seq);
      return { id: m.id, text: `Deleted ${m.id}.` };
    },
  };
};

const decisionEdit: Prepare = (s, p) => {
  const seq = parseDecisionId(text(p, "ref", "which decision"));
  const d = findDecision(s.db, seq);
  const seen = seenOf(p);
  const value = text(p, "text", "what the decision should say");
  const why = "why" in p ? optionalText(p, "why") : undefined;
  return {
    params: { ref: `d${seq}`, text: value, ...(why === undefined ? {} : { why }) },
    seen,
    say: d.by === "person" ? `Correct the decision d${seq}.` : `Replace the decision that came with ${d.by}. The change itself keeps what it said.`,
    check: () => same(decisionHash(findDecision(s.db, seq)), seen, "The decision"),
    run: () => {
      const now = editDecision(s.db, seq, { decision: value, why }, s.root);
      return { ref: `d${now.seq}`, text: d.by === "person" ? "Corrected the decision." : `Your version replaces it from now on. ${d.by} keeps what it said.` };
    },
  };
};

const decisionDelete: Prepare = (s, p) => {
  const seq = parseDecisionId(text(p, "ref", "which decision"));
  const d = findDecision(s.db, seq);
  const seen = seenOf(p);
  return {
    params: { ref: `d${seq}` },
    seen,
    say: d.by === "person" ? `Delete the decision d${seq} for good.` : `Take this decision out of what agents are given. ${d.by} keeps it.`,
    check: () => same(decisionHash(findDecision(s.db, seq)), seen, "The decision"),
    run: () => {
      deleteDecision(s.db, seq);
      return { ref: `d${seq}`, text: d.by === "person" ? "Deleted the decision." : `No agent is given it from now on. ${d.by} keeps it.` };
    },
  };
};

/** A line about the past that agents already get. One that waits is decided in the terminal, where all are shown. */
function pastLine(s: ActionScope, p: Params): PastLine {
  const l = loadPast(s.db, parsePastId(text(p, "id", "which line")));
  if (l.state !== "approved") throw new BridgeError(`${l.id} still waits for you, so no agent gets it.`, "Decide in a terminal: `changehop learn approve`.");
  return l;
}

const pastEdit: Prepare = (s, p) => {
  const l = pastLine(s, p);
  const seen = seenOf(p);
  const value = text(p, "text", "what the line should say");
  const why = "why" in p ? optionalText(p, "why") : l.why;
  return {
    params: { id: l.id, text: value, why },
    seen,
    say: `Correct the line ${l.id}.`,
    check: () => same(pastHash(pastLine(s, p)), seen, l.id),
    run: () => {
      editPast(s.db, l.seq, value, why ?? undefined, s.root);
      return { id: l.id, text: `Corrected ${l.id}.` };
    },
  };
};

const pastDelete: Prepare = (s, p) => {
  const l = pastLine(s, p);
  const seen = seenOf(p);
  return {
    params: { id: l.id },
    seen,
    say: `Delete the line ${l.id} for good.`,
    check: () => same(pastHash(pastLine(s, p)), seen, l.id),
    run: () => {
      deletePast(s.db, l.seq);
      return { id: l.id, text: `Deleted ${l.id}.` };
    },
  };
};

const commandSet: Prepare = (s, p) => {
  const kind = text(p, "kind", "which kind of command");
  if (!isKind(kind)) throw new BridgeError(`"${kind}" is not a kind of command.`, `Use one of: ${KINDS.join(", ")}.`);
  const folder = normalizeFolder(typeof p.folder === "string" ? p.folder : undefined);
  const command = text(p, "command", "the command to run");
  const timeoutSec = p.timeoutSec === undefined ? DEFAULT_TIMEOUT_SEC : Number(p.timeoutSec);
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 7200) throw new BridgeError("The time limit must be 1 to 7200 seconds.", "Choose another one.");
  return {
    params: { kind, folder, command, timeoutSec },
    seen: null,
    say: `Let changehop run this on your computer${folder ? `, in ${folder}/` : ""}, by itself after an agent says it is done, and when you ask: ${command}`,
    check: () => {},
    run: () => {
      setCommand(s.db, { kind, folder, command, timeoutSec, afterAgent: true });
      return { kind, folder, command, text: `changehop runs this from now on: ${command}` };
    },
  };
};

const passphraseSet: Prepare = (s) => ({
  params: { change: approvalKey(s.db) !== null },
  seen: null,
  say: approvalKey(s.db) ? "Change the approval passphrase." : "Set an approval passphrase.",
  check: () => {},
  passphrase: true,
  run: (secrets) => {
    if (!secrets.newPassphrase) throw new BridgeError("The app did not send a new passphrase.", `Type one of at least ${MIN_PASSPHRASE} characters.`);
    const r = setPassphrase(s.db, secrets.newPassphrase, secrets.passphrase);
    return { signed: r.signed, skipped: r.skipped.map((x) => x.id), text: `The approval passphrase is set.${r.signed ? ` ${r.signed} earlier approval${r.signed === 1 ? "" : "s"} still count.` : ""}${r.skipped.length ? ` ${andList(r.skipped.map((x) => x.id))} did not have a valid approval, so no agent gets ${r.skipped.length === 1 ? "it" : "them"}.` : ""}` };
  },
});

const passphraseOff: Prepare = (s) => {
  if (!approvalKey(s.db)) throw new BridgeError("No approval passphrase is set, so there is nothing to turn off.", "Nothing to do.");
  return {
    params: {},
    seen: null,
    say: "Turn the approval passphrase off. Approvals then count without it.",
    check: () => {},
    passphrase: true,
    run: (secrets) => {
      if (!secrets.passphrase) throw new BridgeError("Turning the passphrase off needs the passphrase.", "Type it in the app and try again. Nothing changed.");
      const back = removePassphrase(s.db, secrets.passphrase);
      return { pendingAgain: back, text: `The approval passphrase is off.${back.length ? ` ${andList(back)} ${back.length === 1 ? "waits" : "wait"} for you again.` : ""}` };
    },
  };
};

const projectRemove: Prepare = (s, p) => {
  const seen = seenOf(p);
  const { view, seen: now } = removalPlan(s);
  same(now, seen, "What would be removed");
  const runs = p.runs === true;
  const data = p.data === true;
  if (data && view.runs.length && !runs) throw new BridgeError("Runs of this project still have worktrees, and changehop's data is needed to remove them.", "Remove the runs too, or keep the data.");
  return {
    params: { runs, data },
    seen,
    say: `Take changehop out of ${s.root}${data ? ", and delete its data for good" : ". Its data is kept"}${runs ? ", and delete the runs' worktrees and unmerged branches" : ""}.`,
    check: () => same(removalPlan(s).seen, seen, "What would be removed"),
    run: () => {
      // Nothing may be started, or keep going, in a project changehop is leaving.
      stopAutomatic(s.db);
      s.release();
      const left: string[] = [];
      const files = s.worktrees.filter((w) => existsSync(w)).flatMap((w) => {
        const r = removeSetup(w);
        left.push(...r.left);
        return r.files.map((f) => ({ path: f.path, action: f.action }));
      });
      const removedRuns = runs ? removeRuns(s.root).map((r) => ({ id: r.run.id, branchKept: r.branchKept })) : [];
      const deleted = data ? deleteData(s.root).folders : [];
      for (const w of s.worktrees) forgetProject(s.env, w);
      return { files, left: [...new Set(left)], runs: removedRuns, deleted, text: "changehop is out of this project. Restart your agents so they stop starting it." };
    },
  };
};

const pair: Prepare = (s, p) => {
  const { text: key } = readPublicKey(p.publicKey);
  mayPair(s.db, key, s.env);
  return {
    params: { publicKey: key },
    seen: null,
    say: "Let this app approve changes in this project, with your fingerprint or Mac password each time.",
    check: () => mayPair(s.db, key, s.env),
    signer: key,
    passphrase: true,
    run: (secrets) => {
      signerFor(s, secrets);
      const r = pairApp(s.db, key, s.env);
      return { pairedAt: r.pairedAt, text: "This app can approve changes in this project now. Each time, it needs your fingerprint or Mac password." };
    },
  };
};

export const ACTIONS: Readonly<Record<string, Prepare>> = {
  pair,
  approve,
  reject,
  send,
  undo,
  handoff,
  "mode.automatic": automatic,
  "memory.edit": memoryEdit,
  "memory.delete": memoryDelete,
  "past.edit": pastEdit,
  "past.delete": pastDelete,
  "decision.edit": decisionEdit,
  "decision.delete": decisionDelete,
  "command.set": commandSet,
  "passphrase.set": passphraseSet,
  "passphrase.off": passphraseOff,
  "project.remove": projectRemove,
};
