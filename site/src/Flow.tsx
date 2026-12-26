/**
 * The opening: a whole job after one yes. You start it and rest. Hop carries the work from changehop to each of four
 * agents and back, your tests check it, one agent has to fix something, and then it is done. In every round the agents
 * change parts. A drawing, not a screen of the app.
 */
import { VStack } from "@astryxdesign/core/VStack";
import { BookOpen, Check, FileDown, LayoutPanelTop, LoaderCircle, Mail, MousePointerClick, Search, SlidersHorizontal, Webhook, X } from "lucide-react";
import { Hop } from "./Hop";
import { AgentMark, Logo } from "./marks";
import { arc, at, type Place, useBeats } from "./play";

/** One way out and back takes four beats: there, work, back, what the tests say. The third part needs a second one. */
const RUNS = [{ part: 0 }, { part: 1 }, { part: 2, isBad: true }, { part: 2, isFix: true }, { part: 3 }] as const;
const FIRST = 2;
/** 0 you come · 1 you start it · 2 to 21 the five runs · 22 done · 23 again */
const BEATS = [1.5, 0.7, ...RUNS.flatMap((r) => [0.55, 0.8, 0.55, "isBad" in r ? 1.2 : 0.75]), 3.4, 0.4];
const END = 22;
const STEPS = [
  { title: "You give a task", from: 0, to: 1 },
  { title: "The agents take turns", from: 2, to: 11 },
  { title: "Your tests check, they fix", from: 12, to: 20 },
  { title: "It is done", from: 21, to: 23 },
];

const WORKERS = [
  { id: "claude-code", name: "Claude Code", place: { wide: [90, 196], tall: [46, 52] } },
  { id: "codex", name: "Codex", place: { wide: [306, 136], tall: [132, 80] } },
  { id: "cursor", name: "Cursor", place: { wide: [874, 136], tall: [218, 52] } },
  { id: "antigravity", name: "Antigravity", place: { wide: [1090, 196], tall: [304, 80] } },
] as const satisfies readonly { id: string; name: string; place: Place }[];

/** Every round is another task, and `who` does its parts changes too: numbers of WORKERS. */
const TASKS = [
  { task: "Customers see their orders", who: [0, 1, 2, 3], parts: [["Orders API", Webhook], ["Orders page", LayoutPanelTop], ["Order emails", Mail], ["Help page", BookOpen]] },
  { task: "Search the shop", who: [3, 2, 0, 1], parts: [["Search API", Webhook], ["Search box", Search], ["Filters", SlidersHorizontal], ["Help page", BookOpen]] },
  { task: "Export a report", who: [1, 0, 3, 2], parts: [["Export API", Webhook], ["Export button", MousePointerClick], ["PDF file", FileDown], ["Report email", Mail]] },
] as const;

const GATE: Place = { wide: [590, 112], tall: [175, 262] };
const far = (n: number) => (n === 0 || n === 3 ? 112 : 74);
const TALL = 46;

const Ways = ({ kind, box, isOn }: { kind: "wide" | "tall"; box: string; isOn: (worker: number) => boolean }) => (
  <svg aria-hidden="true" className={`ways is-${kind}`} viewBox={box}>
    {WORKERS.map((w, n) => (
      <path key={w.id} data-on={isOn(n) ? "" : undefined} d={arc(GATE[kind]!, w.place[kind], kind === "wide" ? far(n) : TALL)} />
    ))}
  </svg>
);

export function Flow() {
  const { beat, setBeat, round, box, stage } = useBeats(BEATS, END);
  const { task, who, parts } = TASKS[round % TASKS.length]!;
  const step = STEPS.findIndex((s) => beat <= s.to);
  const isStarted = beat >= 1 && beat <= END;
  const isDone = beat >= END - 1 && beat <= END;
  /** Which run it is, and where in it: 0 on the way, 1 at work, 2 on the way back, 3 checked. */
  const isRunning = beat >= FIRST && beat < END;
  const [run, phase] = isRunning ? [Math.floor((beat - FIRST) / 4), (beat - FIRST) % 4] : [beat < FIRST ? -1 : RUNS.length, 3];
  const now = isRunning ? who[RUNS[run]!.part]! : 0;
  const isAway = isRunning && phase < 2;
  const flies = isRunning && phase % 2 === 0;

  const states = parts.map(([name], part) => {
    const mine = RUNS.flatMap((r, i) => (r.part === part ? [i] : []));
    const last = mine.filter((i) => i <= run).at(-1);
    if (last === undefined) return { name, says: WORKERS[who[part]!]!.name, is: undefined };
    const checked = last < run || phase === 3;
    const r = RUNS[last]!;
    if (!checked) return { name, says: "isFix" in r ? "Fixing" : "Building", is: undefined };
    return "isBad" in r ? { name, says: "1 test fails", is: "bad" } : { name, says: "Tests pass", is: "good" };
  });

  return (
    <VStack className="flow" ref={box} {...stage}>
      <VStack className="flow-box" aria-hidden="true">
        <VStack className="stage">
          {(["wide", "tall"] as const).map((kind) => (
            <Ways key={kind} kind={kind} box={kind === "wide" ? "0 0 1180 466" : "0 0 350 640"} isOn={(n) => run >= RUNS.findIndex((r) => who[r.part] === n)} />
          ))}

          {WORKERS.map(({ id, name, place }, n) => {
            const part = (who as readonly number[]).indexOf(n);
            const [title, Icon] = parts[part]!;
            return (
              <span key={id} className="worker" data-knows={states[part]!.is === "good" && beat <= END ? "" : undefined}>
                <span className="tile" style={at(place)} data-busy={isAway && phase === 1 && now === n ? "" : undefined}>
                  <AgentMark id={id} />
                  <span className="tick">
                    <Check size={14} strokeWidth={3} />
                  </span>
                </span>
                <span className="who" style={at(place)}>
                  <b>{name}</b>
                  <span key={title} className="chip">
                    <Icon size={14} strokeWidth={2} /> {title}
                  </span>
                </span>
              </span>
            );
          })}

          <VStack className="gate" style={at(GATE)} data-yes={isStarted ? "" : undefined} data-done={isDone ? "" : undefined} data-hit={isRunning && phase === 3 ? "" : undefined}>
            <span className="gate-top">
              <Logo />
              <b>changehop</b>
              <span>on your computer</span>
            </span>
            <span className="gate-line">
              <b>{task}</b>
              <span className="gate-count">{states.filter((s) => s.is === "good").length} of 4</span>
            </span>
            {states.map(({ name, says, is }, part) => (
              <span key={name} className="gate-line is-fact" data-part={is}>
                <AgentMark id={WORKERS[who[part]!]!.id} />
                {name}{" "}
                <b key={says} className="gate-says">
                  {is === "good" ? <Check size={14} strokeWidth={2.75} /> : is === "bad" ? <X size={14} strokeWidth={2.75} /> : says.endsWith("ing") ? <LoaderCircle size={14} strokeWidth={2.5} /> : null}
                  {says}
                </b>
              </span>
            ))}
            <span className="gate-buttons">
              <span className="fake-button">{isDone ? "Review" : isStarted ? "Stop" : "Cancel"}</span>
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
            place={isAway ? WORKERS[now]!.place : GATE}
            jump={isRunning ? 100 + run * 2 + (phase < 2 ? 0 : 1) : beat}
            height={isRunning ? far(now) : beat === 1 || beat === END ? 30 : 0}
            tallHeight={isRunning ? TALL : beat === 1 || beat === END ? 24 : 0}
            seconds={0.53}
            mood={beat === 1 || beat >= END - 1 || (isRunning && phase === 3 && !("isBad" in RUNS[run]!)) ? "happy" : "calm"}
            carries={isAway && !flies ? "nothing" : beat >= END - 1 || (isRunning && phase === 3 && !("isBad" in RUNS[run]!)) ? "approved" : "change"}
            isHidden={beat > END}
          />
        </VStack>
      </VStack>

      <ol className="flow-steps">
        {STEPS.map(({ title, from, to }, i) => (
          <li key={title}>
            <button type="button" aria-current={step === i ? "step" : undefined} data-done={step > i ? "" : undefined} onClick={() => setBeat(i === 3 ? END : from)}>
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
