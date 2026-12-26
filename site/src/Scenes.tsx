/**
 * The three things changehop does, one large card at a time. The gallery goes on when a card's workflow has ended;
 * it is a plain list that scrolls sideways, so a finger, a trackpad and the keyboard move it too.
 */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Check, Pause, Play } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Code } from "./Code";
import { Hop } from "./Hop";
import { AgentMark, FileMark, MemoryMark } from "./marks";
import { arc, at, type Clock, type Place, useBeats } from "./play";
import { Land } from "./Sky";

const spot = (x: number, y: number): Place => ({ wide: [x, y] });
const Ways = ({ all }: { all: string[] }) => (
  <svg aria-hidden="true" className="ways" viewBox="0 0 340 250">
    {all.map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);

const FILES = [
  { name: "Page.tsx", place: spot(59, 84), breaks: true, code: ["const user =", "  getUser(id);", "user.name", "user.email", "user.photo"] },
  { name: "Form.tsx", place: spot(168, 84), breaks: false, code: ["const form =", "  useForm();", "form.email", "form.phone", "form.save()"] },
  { name: "List.tsx", place: spot(277, 84), breaks: true, code: ["users.map(", "  (user) => [", "user.name", "user.photo", "]);"] },
];
const FIND = [0.9, 1.15, 1.15, 2.8, 0.4] as const;

function Find(clock: Clock) {
  const { beat, box, stage } = useBeats(FIND, 3, clock);
  const i = Math.min(Math.max(beat - 1, 0), 2);
  return (
    <VStack className="scene" ref={box} {...stage} aria-hidden="true">
      <VStack className="stage">
        <Ways all={[arc([59, 84], [168, 84], 34), arc([168, 84], [277, 84], 34)]} />
        {FILES.map(({ name, place, breaks, code }, n) => (
          <span key={name} className="paper" style={at(place)} data-is={beat > n && beat < 4 ? (breaks ? "broken" : "fine") : undefined}>
            <span className="paper-name">
              <FileMark name={name} />
              {name}
            </span>
            <span className="paper-lines">
              {code.map((line, l) => (
                <span key={line} className={l === 2 ? "paper-hit" : undefined}>
                  <Code>{line}</Code>
                </span>
              ))}
            </span>
            <span className="tick">{breaks ? "!" : <Check size={13} strokeWidth={3} />}</span>
          </span>
        ))}
        <Hop place={FILES[i]!.place} jump={i} height={beat > 1 ? 34 : 0} seconds={0.5} carries="change" isHidden={beat === 4} />
      </VStack>
    </VStack>
  );
}

const HAND = [2, 1.5, 1, 2.6, 0.4] as const;
const [LEFT, RIGHT] = [spot(66, 104), spot(274, 104)];

function Hand(clock: Clock) {
  const { beat, box, stage } = useBeats(HAND, 3, clock);
  const isOver = beat >= 2;
  return (
    <VStack className="scene" ref={box} {...stage} aria-hidden="true">
      <VStack className="stage">
        <Ways all={[arc(LEFT.wide, RIGHT.wide, 48)]} />
        <span className="tile" style={at(LEFT)} data-busy={beat === 0 ? "" : undefined} data-asleep={beat > 0 && beat < 4 ? "" : undefined}>
          <AgentMark id="claude-code" />
          <span className="zzz">
            <i>z</i>
            <i>z</i>
            <i>z</i>
          </span>
        </span>
        <span className="tile" style={at(RIGHT)} data-busy={beat === 3 ? "" : undefined}>
          <AgentMark id="cursor" />
        </span>
        <span className="job" data-done={beat >= 3 && beat < 4 ? "" : undefined} data-half={beat < 4 ? "" : undefined}>
          <span>
            Your task
            <span className="job-who">{beat < 1 || beat === 4 ? "Claude Code works" : beat < 3 ? "Limit reached" : "Cursor goes on"}</span>
          </span>
          <span className="job-bar">
            <i className="is-one" />
            <i className="is-two" />
          </span>
        </span>
        <Hop place={isOver ? RIGHT : LEFT} jump={isOver ? 1 : 0} height={isOver ? 48 : 0} seconds={0.75} carries={beat === 0 || beat === 3 ? "nothing" : "change"} mood={beat === 3 ? "happy" : "calm"} isHidden={beat === 4} />
      </VStack>
    </VStack>
  );
}

const KNOW = [1.7, 1, 3.4, 0.4] as const;
const KNOWN = ["What was built", "What was decided", "What is still open"];
const [WALL, NEW] = [spot(66, 134), spot(274, 134)];

function Know(clock: Clock) {
  const { beat, box, stage } = useBeats(KNOW, 2, clock);
  const isOver = beat >= 1;
  return (
    <VStack className="scene" ref={box} {...stage} aria-hidden="true">
      <VStack className="stage">
        <Ways all={[arc(WALL.wide, NEW.wide, 48)]} />
        <span className="tile" style={at(WALL)}>
          <MemoryMark />
          <span className="tile-name">Memory</span>
        </span>
        <span className="tile" style={at(NEW)} data-busy={beat === 2 ? "" : undefined}>
          <AgentMark id="codex" />
          <span className="tile-name">New here</span>
          <span className="asks" data-gone={beat > 0 ? "" : undefined}>
            ?
          </span>
        </span>
        <span className="known" data-on={beat === 2 ? "" : undefined}>
          {KNOWN.map((k) => (
            <span key={k}>
              <Check size={13} strokeWidth={2.75} /> {k}
            </span>
          ))}
        </span>
        <Hop place={isOver ? NEW : WALL} jump={isOver ? 1 : 0} height={isOver ? 48 : 0} seconds={0.75} carries={beat < 2 ? "change" : "nothing"} mood={beat === 2 ? "happy" : "calm"} isHidden={beat === 3} />
      </VStack>
    </VStack>
  );
}

const THINGS = [
  { title: "It hands work over", text: "One agent hits its limit. The next goes on from there.", Scene: Hand, beats: HAND },
  { title: "It finds what breaks", text: "You see which files still expect the old API, before it goes wrong.", Scene: Find, beats: FIND },
  { title: "It remembers", text: "A new agent starts with what the others already know.", Scene: Know, beats: KNOW },
] as const;

export function Scenes() {
  const row = useRef<HTMLUListElement>(null);
  const [now, setNow] = useState(0);
  const [isHeld, setHeld] = useState(false);

  const show = (i: number) => {
    const [cards, all] = [row.current!.children, row.current!];
    setNow(i);
    all.scrollTo({ left: (cards[i] as HTMLElement).offsetLeft - (cards[0] as HTMLElement).offsetLeft });
  };

  // Moved by hand: the card that comes to rest is the one that plays.
  useEffect(() => {
    const all = row.current!;
    let rest = 0;
    const moved = () => {
      clearTimeout(rest);
      rest = window.setTimeout(() => {
        const cards = [...all.children] as HTMLElement[];
        const far = cards.map((c) => Math.abs(c.offsetLeft - cards[0]!.offsetLeft - all.scrollLeft));
        const isEnd = all.scrollLeft + all.clientWidth >= all.scrollWidth - 4;
        setNow(isEnd ? cards.length - 1 : far.indexOf(Math.min(...far)));
      }, 120);
    };
    all.addEventListener("scroll", moved, { passive: true });
    return () => {
      clearTimeout(rest);
      all.removeEventListener("scroll", moved);
    };
  }, []);

  return (
    <VStack className="gallery" data-words="" data-held={isHeld ? "" : undefined}>
      <ul className="things" ref={row} aria-label="What Hop does">
        {THINGS.map(({ title, text, Scene }, i) => (
          <li key={title} className="thing" data-now={i === now ? "" : undefined}>
            <Land id={title.split(" ")[1]!} />
            <VStack className="thing-words">
              <Heading level={3}>{title}</Heading>
              <Text as="p" color="secondary">
                {text}
              </Text>
            </VStack>
            <Scene isOn={i === now} isHeld={isHeld} onRound={() => show((i + 1) % THINGS.length)} />
          </li>
        ))}
      </ul>
      <VStack className="dots needs-js">
        <span className="dots-in">
          {THINGS.map(({ title, beats }, i) => (
            <button key={title} type="button" aria-label={title} aria-current={i === now ? "true" : undefined} onClick={() => show(i)}>
              <span className="dot">{i === now && <i style={{ "--s": `${beats.reduce<number>((a, b) => a + b, 0)}s` } as CSSProperties} />}</span>
            </button>
          ))}
        </span>
        <button type="button" className="dots-hold" aria-label={isHeld ? "Play" : "Pause"} onClick={() => setHeld(!isHeld)}>
          {isHeld ? <Play aria-hidden size={16} strokeWidth={2.25} /> : <Pause aria-hidden size={16} strokeWidth={2.25} />}
        </button>
      </VStack>
    </VStack>
  );
}
