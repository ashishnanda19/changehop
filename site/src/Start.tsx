/**
 * How to use it, in a terminal: four commands and what changehop answers. The answers are its own sentences
 * (src/cli/setup.ts, src/cli/job.ts), only fewer of them. Hop goes along the top of the window, step by step.
 */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { ReactNode } from "react";
import { CopyButton } from "./Copy";
import { RELEASE } from "./facts";
import { Hop } from "./Hop";
import { after, type Place, useBeats } from "./play";

type Line = readonly [kind: "run" | "more" | "says" | "head" | "good" | "quiet" | "ask", text: string];
interface Step {
  title: string;
  text: ReactNode;
  /** What the list shows, and what the button copies. */
  command: string;
  copies?: string;
  lines: readonly Line[];
}

const JOB = ['changehop job "Customers can see their orders" \\', '--step "claude-code: Build the orders API" \\', '--step "codex: Build the orders page"'];

const STEPS: readonly Step[] = [
  {
    title: "Install it",
    text: `For Mac and Linux, with git and Node ${RELEASE.node} or later.`,
    command: "npm install -g changehop",
    lines: [
      ["run", "npm install -g changehop"],
      ["quiet", "added 101 packages in 4s"],
      ["run", "changehop --version"],
      ["says", RELEASE.version],
    ],
  },
  {
    title: "Set up your project",
    text: "Run it in your project’s folder. It asks which agents you use and finds your tests. Then restart your agents.",
    command: "changehop init",
    lines: [
      ["run", "changehop init"],
      ["quiet", "A few short questions."],
      ["head", "Which coding agents do you use in this project?"],
      ["says", "Setting up: Claude Code and Codex."],
      ["head", "Should your agents share what they know?"],
      ["ask", "Let them share? [y/N] y"],
      ["head", "Found here, nothing has run yet:"],
      ["says", "  test: npm test"],
      ["ask", "Run it after an agent says it is done? [y/N] y"],
      ["good", "Done."],
    ],
  },
  {
    title: "Give a task",
    text: "Say who does what. You see the plan and its limits, and say yes once. Claude Code works in a window that you leave open.",
    command: 'changehop job "Your task"',
    copies: JOB.join("\n  "),
    lines: [
      ["run", JOB[0]!],
      ["more", JOB[1]!],
      ["more", JOB[2]!],
      ["head", "Steps"],
      ["says", "  1. Claude Code, starts at once"],
      ["says", "  2. Codex, after step 1"],
      ["head", "Limits"],
      ["says", "  The whole job: at most 120 minutes."],
      ["quiet", "Nothing is merged or pushed."],
      ["ask", "Start this job? [y/N] y"],
    ],
  },
  {
    title: "Come back and look",
    text: "One page: what each agent did, what was checked, and what waits for you. You decide whether to merge.",
    command: "changehop job",
    lines: [
      ["run", "changehop job"],
      ["good", "Job 1 is finished"],
      ["quiet", "after 48 minutes, branch changehop/job1"],
      ["good", "✓ 1. Claude Code: done, 19 minutes"],
      ["good", "✓ 2. Codex: done, 2 tries, 26 minutes"],
      ["head", "Checked on the finished branch"],
      ["good", "✓ test: passed in 3.2 s"],
      ["head", "Not checked"],
      ["says", "  That this is what you wanted. Only you can say."],
      ["quiet", "Nothing was merged."],
    ],
  },
];
const BEATS = [4, 6.5, 7, 8, 0.4] as const;
const END = 3;
const PLACES: Place[] = STEPS.map((_, i) => ({ wide: [92 + 126 * i, 84], tall: [92 + 126 * i, 100] }));
/** When a line comes: a command is typed first, and its answer follows. */
const when = (lines: readonly Line[], n: number) => lines.slice(0, n).reduce((s, [kind]) => s + (kind === "run" || kind === "more" ? 0.75 : 0.3), 0.35);

export function Start() {
  const { beat, setBeat, box, stage } = useBeats(BEATS, END);
  const now = beat > END ? -1 : beat;
  const shown = Math.min(beat, END);
  return (
    <VStack className="start" ref={box} {...stage} data-reveal="">
      <ol className="start-steps">
        {STEPS.map(({ title, text, command }, n) => (
          <li key={title} data-now={shown === n ? "" : undefined}>
            <Heading level={3}>
              <button type="button" onClick={() => setBeat(n)} aria-current={shown === n ? "step" : undefined}>
                <span className="step-n">{n + 1}</span>
                {title}
              </button>
            </Heading>
            <code>{command}</code>
            <Text as="p" color="secondary">
              {text}
            </Text>
          </li>
        ))}
      </ol>
      <VStack className="start-screen">
        <VStack className="stage" aria-hidden="true">
          <Hop place={PLACES[shown]!} jump={shown} height={shown ? 40 : 0} seconds={0.55} mood={now === END ? "happy" : "calm"} carries={now === END ? "approved" : "change"} isHidden={now < 0} />
        </VStack>
        <VStack className="terminal">
          <span className="terminal-top">
            <span className="mac-lights" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>~/shop</span>
            <CopyButton text={STEPS[shown]!.copies ?? STEPS[shown]!.command} label="Copy this step’s command" />
          </span>
          <span className="screens" aria-hidden="true">
            {STEPS.map(({ title, lines }, n) => (
              <span key={title} className="screen" data-now={now === n ? "" : undefined}>
                {lines.map(([kind, text], l) => (
                  <span key={text} data-kind={kind} style={after(when(lines, l))}>
                    <span>{text}</span>
                  </span>
                ))}
              </span>
            ))}
          </span>
        </VStack>
      </VStack>
    </VStack>
  );
}
