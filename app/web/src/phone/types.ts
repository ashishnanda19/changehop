/** What the core answers the phone (src/app/phone.ts). */
import type { Agent } from "../types.js";

export interface JobRow {
  seq: number;
  status: "running" | "paused" | "done" | "incomplete" | "stopped";
  title: string;
  task: string;
  at: string;
  done: number;
  steps: number;
  asks: number;
}

export interface Command {
  text: string;
  /** null: it could not run. */
  ok: boolean | null;
}

export interface ReceiptView {
  seq: number;
  agent: Agent;
  at: string;
  running: boolean;
  asked: string[];
  message: string | null;
  short: string;
  look: string[];
  proven: string[];
  notProven: string[];
  commands: Command[];
}

export interface HomeView {
  next: { seq: number; to: Agent; task: string | null } | null;
  job: JobRow | null;
  runs: { id: string; agent: Agent; about: string }[];
  ended: { id: string; agent: Agent; at: string; branch: string; problem: string | null; says: string | null }[];
  receipts: ReceiptView[];
}

export interface NextView {
  seq: number;
  seen: string;
  to: Agent;
  from: Agent;
  at: string;
  asked: string[];
  says: string[];
  look: string[];
  proven: string[];
  task: string;
  how: { text: string; isWarning: boolean }[];
}

export interface StepView {
  n: number;
  agent: Agent;
  task: string;
  status: "waiting" | "running" | "done" | "question" | "failed" | "skipped" | "stopped";
  tries: number;
  says: string | null;
  files: string[];
  questions: string[];
  notes: string[];
  allow: string | null;
}

export interface JobView extends JobRow {
  why: string | null;
  branch: string;
  list: StepView[];
  checked: { commands: Command[]; contract: string[]; notAll: string[] } | null;
}
