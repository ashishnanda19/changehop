/**
 * The opening: how news travels. Hop brings it from Claude Code to changehop, changehop checks it,
 * you say yes, and three Hops bring it to the other agents. A drawing, not a screen of the app.
 */
import { VStack } from "@astryxdesign/core/VStack";
import { Check, Database, Fingerprint, Landmark, Package, Webhook } from "lucide-react";
import { Hop } from "./Hop";
import { AgentMark, Logo } from "./marks";
import { arc, at, type Place, useBeats } from "./play";

/** 0 Claude Code writes · 1 2 3 Hop jumps to changehop · 4 it checks · 5 you come · 6 you say yes · 7 three jumps · 8 all know · 9 again */
const BEATS = [1.9, 0.57, 0.57, 0.85, 2.3, 0.95, 1.05, 1.2, 3.5, 0.4] as const;
const END = 8;
const STEPS = [
  { title: "An agent makes a change", from: 0, to: 3 },
  { title: "changehop checks it", from: 4, to: 4 },
  { title: "You say yes", from: 5, to: 6 },
  { title: "The other agents know", from: 7, to: 9 },
];

/** What an agent can tell the others through changehop. Every round carries the next one. */
const NEWS = [
  { Icon: Webhook, name: "API change", check: "Would break", found: "2 files", isBad: true },
  { Icon: Database, name: "Database change", check: "Secrets inside", found: "None found", isBad: false },
  { Icon: Landmark, name: "New decision", check: "Secrets inside", found: "None found", isBad: false },
  { Icon: Package, name: "New package", check: "Secrets inside", found: "None found", isBad: false },
] as const;

const AGENT: Place = { wide: [110, 176], tall: [175, 62] };
const ONE: Place = { wide: [262, 262], tall: [316, 186] };
const TWO: Place = { wide: [372, 262], tall: [262, 246] };
const GATE: Place = { wide: [610, 112], tall: [112, 306] };
const OTHERS: { id: string; name: string; top: Place; height: number; seconds: number }[] = [
  { id: "antigravity", name: "Antigravity", top: { wide: [930, 66], tall: [58, 630] }, height: 34, seconds: 0.8 },
  { id: "cursor", name: "Cursor", top: { wide: [930, 224], tall: [175, 630] }, height: 92, seconds: 0.95 },
  { id: "codex", name: "Codex", top: { wide: [930, 382], tall: [292, 630] }, height: 156, seconds: 1.1 },
];
const WAYS = [
  { from: AGENT, to: ONE, height: 74, tall: 50, beat: 1 },
  { from: ONE, to: TWO, height: 56, tall: 44, beat: 2 },
  { from: TWO, to: GATE, height: 120, tall: 44, beat: 3 },
  ...OTHERS.map(({ top, height }) => ({ from: GATE, to: top, height, tall: 60, beat: 7 })),
];
const SPOTS = [AGENT, ONE, TWO, GATE];

const Ways = ({ kind, box, beat }: { kind: "wide" | "tall"; box: string; beat: number }) => (
  <svg aria-hidden="true" className={`ways is-${kind}`} viewBox={box}>
    {WAYS.map((w) => (
      <path key={`${w.beat} ${w.to.wide}`} data-on={beat >= w.beat ? "" : undefined} d={arc(w.from[kind]!, w.to[kind]!, kind === "wide" ? w.height : w.tall)} />
    ))}
  </svg>
);

export function Flow() {
  const { beat, setBeat, round, box, stage } = useBeats(BEATS, END);
  const { Icon, name: news, check, found, isBad } = NEWS[round % NEWS.length]!;
  const step = STEPS.findIndex((s) => beat <= s.to);
  const way = WAYS[Math.min(beat, 3) - 1];
  const isSent = beat >= 7;
  const mood = beat === 6 || beat >= 8 ? "happy" : "calm";
  const carries = beat >= 8 ? "nothing" : beat >= 6 ? "approved" : "change";

  return (
    <VStack className="flow" ref={box} {...stage}>
      <VStack className="flow-box" aria-hidden="true">
        <VStack className="stage">
          <Ways kind="wide" box="0 0 1180 466" beat={beat} />
          <Ways kind="tall" box="0 0 350 774" beat={beat} />

          <span className="tile is-first" style={at(AGENT)} data-busy={beat === 0 ? "" : undefined}>
            <AgentMark id="claude-code" />
          </span>
          <span className="who is-first" style={at(AGENT)}>
            <b>Claude Code</b>
            <span className="chip">
              <Icon size={14} strokeWidth={2} /> <span className="typed">{news}</span>
            </span>
          </span>
          <span className="pad" style={at(ONE)} data-hit={beat === 1 ? "" : undefined} />
          <span className="pad" style={at(TWO)} data-hit={beat === 2 ? "" : undefined} />

          <VStack className="gate" style={at(GATE)} data-open={beat >= 4 ? "" : undefined} data-yes={beat >= 6 ? "" : undefined} data-hit={beat === 3 ? "" : undefined}>
            <span className="gate-top">
              <Logo />
              <b>changehop</b>
              <span>on your computer</span>
            </span>
            <span className="gate-line">
              <b>{news}</b>
            </span>
            <span className={isBad ? "gate-line is-fact is-bad" : "gate-line is-fact"}>
              {check} <b>{found}</b>
            </span>
            <span className="gate-line is-fact">
              Goes to <b>3 agents</b>
            </span>
            <span className="gate-buttons">
              <span className="fake-button">No</span>
              <span className="fake-button is-main">
                <span className="before">
                  <Fingerprint size={16} strokeWidth={1.75} /> Approve
                </span>
                <span className="after">
                  <Check size={16} strokeWidth={2.25} /> Approved
                </span>
                <span className="you" data-here={beat === 5 || beat === 6 ? "" : undefined}>
                  <svg aria-hidden="true" viewBox="0 0 24 24">
                    <path d="M4 3L20 10.5L13 13L10 20Z" />
                  </svg>
                  You
                </span>
              </span>
            </span>
          </VStack>

          {OTHERS.map(({ id, name, top }) => (
            <span key={id} className="other" data-knows={beat >= END ? "" : undefined}>
              <span className="tile" style={at(top)}>
                <AgentMark id={id} />
                <span className="tick">
                  <Check size={14} strokeWidth={3} />
                </span>
              </span>
              <span className="who" style={at(top)}>
                <b>{name}</b>
                <span className="chip">
                  <span className="before">Out of date</span>
                  <span className="after">Up to date</span>
                </span>
              </span>
            </span>
          ))}

          {OTHERS.slice(1).map(({ id, top, height, seconds }) => (
            <Hop key={id} place={isSent ? top : GATE} jump={isSent ? 1 : 0} height={isSent ? height : 0} tallHeight={60} seconds={seconds} mood={mood} carries={carries} isHidden={!isSent || beat === 9} />
          ))}
          <Hop
            place={isSent ? OTHERS[0]!.top : SPOTS[Math.min(beat, 3)]!}
            jump={isSent ? 7 : beat === 6 ? 6 : Math.min(beat, 3)}
            height={isSent ? OTHERS[0]!.height : beat === 6 ? 34 : way?.height}
            tallHeight={isSent ? 60 : beat === 6 ? 26 : way?.tall}
            seconds={isSent ? OTHERS[0]!.seconds : 0.55}
            mood={mood}
            carries={carries}
            isHidden={beat === 9}
          />
        </VStack>
      </VStack>

      <ol className="flow-steps">
        {STEPS.map(({ title, from, to }, i) => (
          <li key={title}>
            <button type="button" aria-current={step === i ? "step" : undefined} data-done={step > i ? "" : undefined} onClick={() => setBeat(from === 7 ? END : from)}>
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
