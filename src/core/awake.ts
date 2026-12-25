/**
 * Time in which the computer was awake (Phase 25). A limit such as "20
 * minutes for a try" must not run out because the lid was closed. A thread of
 * its own looks at the clock every second: a gap means that the whole process
 * stood still. The main thread cannot tell, since running somebody's tests
 * blocks it, too.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { Worker } from "node:worker_threads";

const TICK_MS = 1000;
/** A busy computer can be late by some seconds; that is not sleep. */
const GAP_MS = 20_000;

const THREAD = `const { workerData: { shared, tick, gap } } = require("node:worker_threads");
const at = new Float64Array(shared);
setInterval(() => { const now = Date.now(); const open = now - at[1]; at[1] = now; if (open > gap) { at[0] += open - tick; at[2] = now; } }, tick);`;

export interface AwakeClock {
  /** Milliseconds the computer slept since this clock began. */
  slept(): number;
  /** Milliseconds since it last woke up, or Infinity. */
  sinceWake(): number;
  end(): void;
}

export function awakeClock({ tick = TICK_MS, gap = GAP_MS } = {}): AwakeClock {
  const shared = new SharedArrayBuffer(24);
  const at = new Float64Array(shared);
  at[1] = Date.now();
  let over = false;
  const thread = new Worker(THREAD, { eval: true, workerData: { shared, tick, gap }, execArgv: [] });
  thread.unref();
  thread.on("error", () => (over = true));
  thread.on("exit", () => (over = true));
  // Right after waking the thread may not have looked yet.
  const open = () => {
    const ms = Date.now() - at[1]!;
    return !over && ms > gap ? ms - tick : 0;
  };
  return {
    slept: () => at[0]! + open(),
    sinceWake: () => (open() ? 0 : at[2] ? Date.now() - at[2] : Infinity),
    end: () => void thread.terminate(),
  };
}

let one: AwakeClock | null = null;
/** The clock of this process, begun when it is first asked for. */
export const clock = (): AwakeClock => (one ??= awakeClock());

/** "work": no idle sleep. "wait": none while on mains power, so that waiting does not empty the battery. */
export type AwakeFor = "work" | "wait" | null;

/** Holds macOS's own `caffeinate` for this process. It ends with the process, however that ends. */
export function keepAwake(env: Readonly<Record<string, string | undefined>>, platform: string = process.platform): (what: AwakeFor) => void {
  let now: AwakeFor = null;
  let held: ChildProcess | null = null;
  return (what) => {
    if (what === now || platform !== "darwin") return;
    now = what;
    const before = held;
    held = null;
    if (what) {
      held = spawn("caffeinate", [what === "work" ? "-i" : "-s", "-w", String(process.pid)], { env: { ...env, PATH: `${env.PATH ?? ""}:/usr/bin` }, stdio: "ignore" });
      // Without it the job runs, too: it pauses when the computer sleeps.
      held.on("error", () => undefined);
      held.unref();
    }
    before?.kill();
  };
}
