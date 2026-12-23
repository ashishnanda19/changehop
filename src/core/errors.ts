/**
 * Every error changehop shows to a person or an agent says what went wrong
 * and what to do next. Throw BridgeError for anything expected.
 */
export class BridgeError extends Error {
  readonly problem: string;
  readonly next: string;

  constructor(problem: string, next: string) {
    super(`${problem}\nWhat to do next: ${next}`);
    this.name = "BridgeError";
    this.problem = problem;
    this.next = next;
  }
}

/** Turn any thrown value into a message that ends with a next step. */
export function describeError(err: unknown): string {
  if (err instanceof BridgeError) return err.message;
  const detail = err instanceof Error ? err.message : String(err);
  return (
    `Unexpected error: ${detail}\n` +
    "What to do next: run the command again; if it keeps failing, run it with CHANGEHOP_DEBUG=1 and report the output."
  );
}
