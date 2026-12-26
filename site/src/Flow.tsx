/**
 * The opening: a whole job after one yes. You start it and rest. Hop carries the work from changehop to each agent
 * and back, your tests check it, one agent has to fix something, and then it is done. A drawing, not a screen of the app.
 */
import { VStack } from "@astryxdesign/core/VStack";
import { Check, LayoutPanelTop, LoaderCircle, Webhook } from "lucide-react";
import { Hop } from "./Hop";
import { AgentMark, Logo } from "./marks";
import { arc, at, type Place, useBeats } from "./play";

/** 0 you come · 1 you start it · 2 3 to Claude Code, which builds · 4 5 back, the tests pass · 6 7 to Antigravity · 8 9 back, a test fails · 10 11 it fixes that · 12 13 back, all pass · 14 done · 15 again */
const BEATS = [1.7, 0.75, 0.6, 1.3, 0.6, 1.1, 0.6, 1.3, 0.6, 1.5, 0.6, 1.2, 0.6, 1, 3.4, 0.4] as const;
const END = 14;
const STEPS = [
  { title: "You give a task", from: 0, to: 1 },
  { title: "The agents take turns", from: 2, to: 7 },
  { title: "Your tests check, they fix", from: 8, to: 12 },
  { title: "It is done", from: 13, to: 15 },
];

/** Every round is another task. */
const TASKS = [
  { task: "Customers see their orders", first: "Orders API", second: "Orders page" },
  { task: "Search the shop", first: "Search API", second: "Search box" },
  { task: "Export a report", first: "Export API", second: "Export button" },
] as const;

const GATE: Place = { wide: [590, 112], tall: [175, 286] };
const CLAUDE: Place = { wide: [140, 150], tall: [82, 70] };
const ANTIGRAVITY: Place = { wide: [1040, 150], tall: [268, 70] };
/** Where Hop is in each beat, and what it carries there. */
const TRIP = [GATE, GATE, CLAUDE, CLAUDE, GATE, GATE, ANTIGRAVITY, ANTIGRAVITY, GATE, GATE, ANTIGRAVITY, ANTIGRAVITY, GATE, GATE, GATE, GATE];
const FLIES = [2, 4, 6, 8, 10, 12];
const [HEIGHT, TALL] = [74, 46];

const Ways = ({ kind, box, beat }: { kind: "wide" | "tall"; box: string; beat: number }) => (
  <svg aria-hidden="true" className={`ways is-${kind}`} viewBox={box}>
    {[
      { to: CLAUDE, from: 2 },
      { to: ANTIGRAVITY, from: 6 },
    ].map((w) => (
      <path key={w.from} data-on={beat >= w.from ? "" : undefined} d={arc(GATE[kind]!, w.to[kind]!, kind === "wide" ? HEIGHT : TALL)} />
    ))}
  </svg>
);

export function Flow() {
  const { beat, setBeat, round, box, stage } = useBeats(BEATS, END);
  const { task, first, second } = TASKS[round % TASKS.length]!;
  const step = STEPS.findIndex((s) => beat <= s.to);
  const isStarted = beat >= 1 && beat <= END;
  const isDone = beat >= 13 && beat <= END;
  const isBad = beat === 9 || beat === 10;
  const flies = FLIES.includes(beat);
  const isGlad = beat === 1 || beat === 5 || beat >= 13;
  const works = beat === 3 || beat === 7 || beat === 11;
  const parts = [
    { name: first, says: beat < 3 ? "Claude Code" : beat < 5 ? "Building" : "Tests pass", is: beat >= 5 ? "good" : undefined },
    { name: second, says: beat < 7 ? "Antigravity" : beat < 9 ? "Building" : isBad ? "1 test fails" : beat < 13 ? "Fixing" : "Tests pass", is: isBad ? "bad" : beat >= 13 ? "good" : undefined },
  ];
  const workers = [
    { id: "claude-code", name: "Claude Code", place: CLAUDE, Icon: Webhook, part: first, isBusy: beat === 3, isDone: beat >= 5 && beat <= END },
    { id: "antigravity", name: "Antigravity", place: ANTIGRAVITY, Icon: LayoutPanelTop, part: second, isBusy: beat === 7 || beat === 11, isDone },
  ];

  return (
    <VStack className="flow" ref={box} {...stage}>
      <VStack className="flow-box" aria-hidden="true">
        <VStack className="stage">
          <Ways kind="wide" box="0 0 1180 466" beat={beat} />
          <Ways kind="tall" box="0 0 350 610" beat={beat} />

          {workers.map(({ id, name, place, Icon, part, isBusy, isDone }) => (
            <span key={id} className="worker" data-knows={isDone ? "" : undefined}>
              <span className="tile" style={at(place)} data-busy={isBusy ? "" : undefined}>
                <AgentMark id={id} />
                <span className="tick">
                  <Check size={14} strokeWidth={3} />
                </span>
              </span>
              <span className="who" style={at(place)}>
                <b>{name}</b>
                <span className="chip">
                  <Icon size={14} strokeWidth={2} /> {part}
                </span>
              </span>
            </span>
          ))}

          <VStack className="gate" style={at(GATE)} data-yes={isStarted ? "" : undefined} data-done={isDone ? "" : undefined} data-hit={beat === 5 || beat === 9 ? "" : undefined}>
            <span className="gate-top">
              <Logo />
              <b>changehop</b>
              <span>on your computer</span>
            </span>
            <span className="gate-line">
              <b>{task}</b>
            </span>
            {parts.map(({ name, says, is }) => (
              <span key={name} className="gate-line is-fact" data-part={is}>
                {name}{" "}
                <b key={says} className="gate-says">
                  {says}
                </b>
              </span>
            ))}
            <span className="gate-buttons">
              <span className="fake-button">{isDone ? "Look" : isStarted ? "Stop" : "No"}</span>
              <span className="fake-button is-main">
                <span className="before">Start</span>
                <span className="during">
                  <LoaderCircle size={16} strokeWidth={2.25} /> At work
                </span>
                <span className="after">
                  <Check size={16} strokeWidth={2.25} /> Done
                </span>
                <span className="you" data-here={beat <= 1 || beat === END ? "" : undefined}>
                  <svg aria-hidden="true" viewBox="0 0 24 24">
                    <path d="M4 3L20 10.5L13 13L10 20Z" />
                  </svg>
                  You
                </span>
              </span>
            </span>
            <span className="rests" data-asleep={beat >= 2 && beat < END ? "" : undefined}>
              You
              <span className="zzz">
                <i>z</i>
                <i>z</i>
                <i>z</i>
              </span>
            </span>
          </VStack>

          <Hop
            place={TRIP[beat]!}
            jump={beat === 1 || beat === 13 ? beat : FLIES.filter((b) => b <= beat).length * 2 + 20}
            height={flies || works || beat === 5 || beat === 9 ? HEIGHT : beat === 1 || beat === 13 ? 30 : 0}
            tallHeight={flies || works || beat === 5 || beat === 9 ? TALL : beat === 1 || beat === 13 ? 24 : 0}
            seconds={0.58}
            mood={isGlad ? "happy" : "calm"}
            carries={works ? "nothing" : beat === 5 || beat >= 13 ? "approved" : "change"}
            isHidden={beat === 15}
          />
        </VStack>
      </VStack>

      <ol className="flow-steps">
        {STEPS.map(({ title, from, to }, i) => (
          <li key={title}>
            <button type="button" aria-current={step === i ? "step" : undefined} data-done={step > i ? "" : undefined} onClick={() => setBeat(from === 13 ? END : from)}>
              <span className="flow-time">
                <span style={{ animationDuration: `${BEATS.slice(from, to + 1).reduce((a, b) => a + b, 0)}s` }} />
              </span>
              <span className="flow-title">{title}</span>
            </button>
          </li>
        ))}
      </ol>
    </VStack>
  );
}
