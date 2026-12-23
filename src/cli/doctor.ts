import { doctor, type DoctorLine } from "../core/doctor.js";
import type { CommandIo } from "./commands.js";
import { makeStyle } from "./format.js";

/** `changehop doctor`: print the report; the exit code says whether all was checked and fine. */
export function runDoctor(io: CommandIo): number {
  const report = doctor({ cwd: io.cwd, env: io.env ?? process.env });
  const s = makeStyle(io.color);
  const mark = (l: DoctorLine) => (l.mark === "ok" ? s.green("✓") : l.mark === "problem" ? s.red("✗") : l.mark === "unknown" ? s.yellow("?") : s.dim("–"));
  const out: string[] = [`changehop doctor: ${report.folder}`, ""];
  for (const section of report.sections) {
    out.push(s.bold(section.title));
    for (const line of section.lines) {
      out.push(`  ${mark(line)} ${line.text}`);
      if (line.fix && line.mark !== "ok") out.push(`      Fix: ${line.fix}`);
    }
    out.push("");
  }
  const lines = report.sections.flatMap((x) => x.lines);
  const problems = lines.filter((l) => l.mark === "problem").length;
  const unknown = lines.filter((l) => l.mark === "unknown").length;
  if (!problems && !unknown) out.push("Everything changehop checked is fine.");
  else {
    const parts = [problems ? `${problems} problem${problems === 1 ? "" : "s"} (✗)` : "", unknown ? `${unknown} thing${unknown === 1 ? "" : "s"} changehop could not check yet (?)` : ""].filter(Boolean);
    out.push(`${parts.join(" and ")}. Each has its fix under it.`);
  }
  io.out(out.join("\n") + "\n");
  return report.exitCode;
}
