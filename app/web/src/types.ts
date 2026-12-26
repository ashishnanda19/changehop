/** What the core answers (src/app/serve.ts). Only types, so the tests can use them without a browser. */
export interface Trouble {
  problem: string;
  next: string;
}

export interface Agent {
  id: string;
  name: string;
}

export interface Project {
  path: string;
  name: string;
  found: boolean;
  problem: Trouble | null;
  mode?: "manual" | "automatic";
  waiting?: number;
  branch?: string | null;
  agents?: Agent[];
  passphrase?: boolean;
}

export type Status = "pending" | "approved" | "rejected" | "superseded";

export interface Card {
  id: string;
  from: Agent;
  summary: string;
  breaking: boolean;
  status: string;
  statusText: string;
  /** The change that this one became part of, or that came in its place. */
  link?: string | null;
  createdAt: string;
  about?: string | null;
  contradicts?: string[];
}

export interface AgentStatus {
  agentId: string;
  name: string;
  now: string;
  unfinished: string[];
  blocked: string[];
  gets: string;
}

export interface Need {
  kind: string;
  text: string;
  more: string | null;
  ids: string[];
}

export interface Summary {
  mode: "manual" | "automatic";
  waiting: number;
  running: number;
  failed: number;
  needs: Need[];
  changes: Card[];
  agents: AgentStatus[];
  runs: { id: string; agent: Agent; status: string }[];
  latest: { at: string; text: string }[];
}

export interface Changes {
  waiting: Card[];
  history: Card[];
  notApplied: (Agent & { changes: { id: string }[] })[];
}

export interface Field {
  name: string;
  type: string;
  state: "same" | "added" | "removed" | "changed";
  was?: string | null;
}

export interface Shape {
  text: string;
  fields: Field[] | null;
}

export interface Endpoint {
  method: string;
  path: string;
  breaking: boolean;
  request: Shape;
  response: Shape;
  note: string | null;
  comparedWith: string | null;
}

export interface Target extends Agent {
  sent: boolean;
  why: string;
  how: string | null;
}

export interface Change extends Card {
  /** The hash of what is on screen. A decision is about exactly this. */
  seen: string;
  waits: boolean;
  reason: string | null;
  branch: string | null;
  commit: string | null;
  uncommitted: boolean | null;
  endpoints: Endpoint[];
  items: { text: string; breaking: boolean }[];
  decisions: { decision: string; why?: string | null }[];
  files: string[];
  drafts: { id: string; summary: string }[];
  replaces: { id: string; summary: string }[];
  contradictions: { id: string; from: Agent; status: string; what: string; plain: string }[];
  targets: Target[];
  applied: (Agent & { at: string })[];
  breaks: { file: string; line: number; message: string }[] | null;
  breaksNote: string | null;
  gitNotes: { kind: string; text: string }[];
  tests: { ok: boolean; at: string; commands: { command: string; ok: boolean }[] } | null;
  testsNote: string | null;
  unreadFolders: string[];
  rejectReason: string | null;
  approvalProblem: string | null;
  canUndo: boolean;
}

export interface Code {
  from: string | null;
  note: string | null;
  files: { path: string; diff: string | null; note: string | null }[];
}

/** The core's question before something is done. What the phone signs is only there on the phone. */
export interface Begun {
  nonce: string;
  say: string;
  passphrase: boolean;
  challenge?: string;
  credential?: string | null;
  rpId?: string;
}

/** What the core did. Which parts are there depends on the action. */
export interface Done {
  text: string;
  sent?: (Agent & { how: string })[];
  notSent?: (Agent & { why: string })[];
  refused?: string[];
  replaced?: string[];
  backTo?: Agent;
  to?: Agent;
  how?: string;
}
