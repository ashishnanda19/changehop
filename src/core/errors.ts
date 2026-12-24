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

/** Errors from the system and from SQLite that have a cause a person can fix. */
function known(err: unknown): { problem: string; next: string } | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: string; path?: string; errcode?: number; message?: string };
  const message = e.message ?? "";
  const file = e.path ?? "a file";
  const folder = e.path?.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) || "/" : "the project";
  const sqlite = e.code === "ERR_SQLITE_ERROR" ? (e.errcode ?? 0) & 0xff : 0;
  if (e.code === "EACCES" || e.code === "EPERM") return { problem: `changehop is not allowed to use ${file}.`, next: `check who owns it (\`ls -ld "${file}" "${folder}"\`), make it yours to write, then run the command again. Do not use sudo: the files would then belong to root.` };
  if (e.code === "EROFS" || sqlite === 8) return { problem: `${e.path ?? "changehop's database"} is on a read-only disk or is a read-only file, so changehop cannot write it.`, next: "make it writable, or work in a copy of the project on a disk you can write to." };
  if (e.code === "ENOSPC" || sqlite === 13) return { problem: "The disk is full, so changehop could not write.", next: "free some space, then run the command again." };
  if (e.code === "EMFILE" || e.code === "ENFILE") return { problem: "This computer has too many open files.", next: "close some programs (or raise the limit with `ulimit -n 4096`), then run the command again." };
  if (sqlite === 5 || sqlite === 6 || /database( table)? is locked/.test(message)) return { problem: "changehop's database stayed busy for 5 seconds.", next: "another changehop command or agent is writing. Wait a moment and run it again; if it stays busy, close your agents, then try again." };
  if (sqlite === 11 || sqlite === 26) return { problem: "changehop's database is damaged.", next: "run `changehop doctor`, which says where the file and its backup are." };
  if (sqlite === 14) return { problem: "changehop could not open its database file.", next: "check that the .changehop folder in the project exists and is yours, then run `changehop doctor`." };
  if (e.code === "ENOENT" && /spawn(Sync)? git\b/.test(message)) return { problem: "git is not installed or not on PATH.", next: "Install git, then run the command again." };
  return null;
}

/** Turn any thrown value into a message that ends with a next step. */
export function describeError(err: unknown): string {
  if (err instanceof BridgeError) return err.message;
  const cause = known(err);
  if (cause) return `${cause.problem}\nWhat to do next: ${cause.next}`;
  const detail = err instanceof Error ? err.message : String(err);
  return (
    `Unexpected error: ${detail}\n` +
    "What to do next: run the command again; if it keeps failing, run it with CHANGEHOP_DEBUG=1 and report the output."
  );
}
