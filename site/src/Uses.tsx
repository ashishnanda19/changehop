/** What one can use changehop for: Hop goes down the list, and the line it stands at lights up. */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { ArrowLeftRight, GitPullRequest, Layers, ListChecks, MessagesSquare, Scale } from "lucide-react";
import { Hop } from "./Hop";
import { type Place, useBeats } from "./play";

const USES = [
  { Icon: Layers, title: "Leave a whole feature to them", text: "One agent builds the API, the next the pages.", command: "changehop job" },
  { Icon: ArrowLeftRight, title: "Switch agents halfway", text: "One runs out of credit, the next takes over.", command: "changehop solo on" },
  { Icon: MessagesSquare, title: "Explain things once", text: "Your decisions, and why, stay with the project.", command: "changehop story" },
  { Icon: Scale, title: "Settle disagreements", text: "Two agents contradict each other? You choose.", command: "changehop approve c2" },
  { Icon: ListChecks, title: "See what got done", text: "What you asked for, beside what the agent did.", command: "changehop receipt" },
  { Icon: GitPullRequest, title: "Check pull requests", text: "On GitHub, before one breaks another.", command: "npx changehop github add" },
] as const;
const BEATS = USES.map(() => 2.1);
/** Hop's feet on each line: the lines are 88 high, and 112 on a phone (page.css). */
const PLACES: Place[] = USES.map((_, i) => ({ wide: [40, 88 * i + 70], tall: [30, 112 * i + 74] }));

export function Uses() {
  const { beat, setBeat, box, stage } = useBeats(BEATS, 0);
  return (
    <VStack className="uses" ref={box} {...stage} data-reveal="">
      <ul>
        {USES.map(({ Icon, title, text, command }, i) => (
          <li key={title} data-now={beat === i ? "" : undefined} onPointerEnter={(e) => e.pointerType === "mouse" && setBeat(i)}>
            <span className="use-icon">
              <Icon aria-hidden size={20} strokeWidth={1.75} />
            </span>
            <Heading level={3}>{title}</Heading>
            <Text as="p" color="secondary">
              {text}
            </Text>
            <code>{command}</code>
          </li>
        ))}
      </ul>
      <VStack className="stage" aria-hidden="true">
        <Hop place={PLACES[beat]!} jump={beat} height={34} seconds={0.5} mood="happy" carries="approved" />
      </VStack>
    </VStack>
  );
}
