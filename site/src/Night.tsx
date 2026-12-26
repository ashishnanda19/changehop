/**
 * How it works, as one night. The page's biggest word is a window onto it: its full stop opens until the evening
 * is the whole screen. Then the page's own scrolling is the clock, from the yes at 22:10 to the page at 07:00.
 * On a wide screen the camera then goes back, and the whole night was on the display of a Mac.
 * Without JavaScript, or with less movement, it is a still night with its six moments in a list.
 */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Check, FlaskConical, type LucideIcon, Play, ReceiptText, X } from "lucide-react";
import { useRef, useState } from "react";
import { Hop } from "./Hop";
import { AgentMark } from "./marks";
import { arc, at, type Place } from "./play";
import { BOX, STOP, word } from "./rest";
import { clamp, part, pinned, smooth, useScroll } from "./scroll";
import { Hills } from "./Sky";

const MOMENTS = [
  { time: "22:10", where: 0, title: "You give a task.", text: "Say who does what, and how long it may take. Then you say yes once." },
  { time: "22:14", where: 1, title: "Claude Code builds the orders API.", text: "On a branch of its own. Your main branch stays as it is." },
  { time: "22:52", where: 2, title: "Codex builds the page on top of it.", text: "It knows what was built and decided, so nobody explains it twice." },
  { time: "23:20", where: 3, title: "Your tests run, and one fails.", text: "The real error goes back to Codex. You are asleep." },
  { time: "23:31", where: 2, title: "Codex fixes it, and everything passes.", text: "If it can’t, it stops after four tries and says so." },
  { time: "07:00", where: 4, title: "You read one page.", text: "What was done, what was checked, and what is left for you." },
] as const;
const LAST = MOMENTS.length - 1;

/** Where the word has opened, and where the night begins and ends, in parts of the whole way. */
const OPEN = 0.24;
const FROM = 0.27;
const TO = 0.95;
/** How long that way is, in screens. What the part has beyond it (page.css) is for the laptop. */
const WAY = 4.4;

const STATIONS: readonly { name: string; id?: string; Icon?: LucideIcon; from: number; done: number }[] = [
  { name: "Your task", Icon: Play, from: 0, done: 1 },
  { name: "Claude Code", id: "claude-code", from: 1, done: 2 },
  { name: "Codex", id: "codex", from: 2, done: 3 },
  { name: "Your tests", Icon: FlaskConical, from: 3, done: 4 },
  { name: "The result", Icon: ReceiptText, from: 5, done: 5 },
];
/** The middle of each tile's upper edge: on wide screens on the ridge, on a phone in one low curve. */
const RIDGE = [[90, 96], [340, 62], [590, 84], [840, 50], [1090, 78]] as const;
const LOW = [[34, 66], [102, 44], [170, 58], [238, 38], [306, 54]] as const;
const PLACES: Place[] = RIDGE.map((wide, i) => ({ wide, tall: LOW[i]! }));

/** Stars, but not behind the words: x and y in hundredths, and how large. */
const STARS = Array.from({ length: 110 }, (_, i) => [(i * 61.8034 + 7) % 100, ((i * 37.45 + (i % 7) * 9) % 58) + 1, 0.6 + ((i * 13) % 9) / 9] as const).filter(([x, y]) => (x > 50 || y < 7) && y > 0);

export function Night() {
  const box = useRef<HTMLElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const [moment, setMoment] = useState(0);

  useScroll(box, pinned, (all) => {
    const it = scene.current!;
    const [w, h] = [it.clientWidth, it.clientHeight];
    const share = clamp((WAY * h) / Math.max(1, box.current!.offsetHeight - h));
    const p = Math.min(1, all / share);
    const back = share > 0.99 ? 0 : part(all, share, share + (1 - share) * 0.72);
    it.style.setProperty("--back", smooth(back).toFixed(4));
    it.style.setProperty("--told", smooth(part(back, 0.5, 1)).toFixed(3));
    const open = part(p, 0.03, OPEN);
    if (open >= 1) it.style.clipPath = "none";
    else {
      // As wide as the page's own column, then the full stop grows and comes to the middle.
      const small = Math.min(w * 0.86, 1180) / (BOX.right - BOX.left);
      const large = 1.08 * Math.max(w / STOP.width, h / STOP.height);
      const scale = small * (large / small) ** smooth(open);
      const grown = (scale - small) / (large - small);
      const [x, y] = [w / 2 + ((STOP.x - (BOX.left + BOX.right) / 2) * small) * (1 - grown), h / 2 + ((STOP.y - (BOX.top + BOX.foot) / 2) * small) * (1 - grown)];
      it.style.clipPath = word(scale, STOP.x, STOP.y, x, y);
    }
    const night = part(p, FROM, TO);
    it.style.setProperty("--in", part(p, OPEN - 0.03, OPEN + 0.02).toFixed(3));
    it.style.setProperty("--night", night.toFixed(4));
    it.style.setProperty("--dark", (smooth(part(night, 0.04, 0.3)) * (1 - smooth(part(night, 0.76, 0.93)))).toFixed(3));
    it.style.setProperty("--dawn", smooth(part(night, 0.74, 0.95)).toFixed(3));
    setMoment(Math.min(LAST, Math.floor(night * MOMENTS.length)));
  });

  const now = MOMENTS[moment]!;
  return (
    <section className="night" ref={box}>
      <span className="night-mark" id="how" />
      <VStack className="night-scene" ref={scene} data-live="" data-moment={moment}>
        <VStack className="night-mac">
        <span className="mac-lid" aria-hidden="true" />
        <VStack className="night-view">
        <span className="night-sky" aria-hidden="true">
          <i className="is-dusk" />
          <i className="is-dark" />
          <i className="is-dawn" />
          <i className="is-low" />
          <svg className="stars" viewBox="0 0 100 100" preserveAspectRatio="none">
            {STARS.map(([x, y, r]) => (
              <path key={x} data-middle={y > 28 ? "" : undefined} d={`M${x.toFixed(2)} ${y.toFixed(2)}h0`} style={{ strokeWidth: r * 2 }} />
            ))}
          </svg>
          <span className="moon" />
          <span className="sun" />
          <span className="land">
            <Hills id="night" />
          </span>
        </span>
        <VStack className="wide night-in">
          <Heading level={2}>
            How it works. <span className="more">You start a job and read the result. The agents do the middle.</span>
          </Heading>
          <VStack className="night-now">
            <span className="night-clock" aria-hidden="true">
              {[...now.time].map((c, i) => (
                <span key={`${i}${c}`}>{c}</span>
              ))}
            </span>
            <ol>
              {MOMENTS.map(({ time, title, text }, i) => (
                <li key={time} data-now={i === moment ? "" : undefined}>
                  <time>{time}</time>
                  <Heading level={3}>{title}</Heading>
                  <Text as="p" color="inherit">
                    {text}
                  </Text>
                </li>
              ))}
            </ol>
          </VStack>
          <VStack className="night-way" aria-hidden="true">
            <VStack className="stage">
              <svg className="ways is-wide" viewBox="0 0 1180 210">
                {RIDGE.slice(1).map((to, i) => (
                  <path key={to[0]} data-on={moment === LAST || i < Math.max(now.where, moment > 2 ? 3 : 0) ? "" : undefined} d={arc(RIDGE[i]!, to, 46)} />
                ))}
              </svg>
              <svg className="ways is-tall" viewBox="0 0 340 130">
                {LOW.slice(1).map((to, i) => (
                  <path key={to[0]} data-on={moment === LAST || i < Math.max(now.where, moment > 2 ? 3 : 0) ? "" : undefined} d={arc(LOW[i]!, to, 18)} />
                ))}
              </svg>
              {STATIONS.map(({ name, id, Icon, from, done }, i) => {
                const fails = i === 3 && moment === 3;
                const isDone = moment >= done && !(i === 2 && moment === 4);
                return (
                  <span key={name} className="stop" style={at(PLACES[i]!)} data-on={moment >= from ? "" : undefined} data-now={now.where === i ? "" : undefined}>
                    {id && <AgentMark id={id} />}
                    {Icon && (
                      <span className="stop-tile">
                        <Icon aria-hidden strokeWidth={1.75} />
                      </span>
                    )}
                    {(fails || isDone) && (
                      <span className="stop-says" data-tone={fails ? "bad" : "good"} key={String(fails)}>
                        {fails ? <X size={13} strokeWidth={3} /> : <Check size={13} strokeWidth={3} />}
                      </span>
                    )}
                    <b>{name}</b>
                  </span>
                );
              })}
              <span className="night-you" style={at(PLACES[moment === LAST ? 4 : 0]!)} data-asleep={moment > 0 && moment < LAST ? "" : undefined}>
                You
                <span className="zzz">
                  <i>z</i>
                  <i>z</i>
                  <i>z</i>
                </span>
              </span>
              <Hop place={PLACES[now.where]!} jump={moment} height={moment === LAST ? 96 : 52} tallHeight={26} seconds={0.6} mood={moment === LAST || moment === 0 ? "happy" : "calm"} carries={moment === LAST ? "approved" : "change"} />
            </VStack>
          </VStack>
        </VStack>
        </VStack>
        <span className="mac-base" aria-hidden="true" />
        </VStack>
        <VStack className="wide night-told">
          <Heading level={3}>
            All of it ran on your Mac. <span className="more">Its lid was open, and you were asleep.</span>
          </Heading>
        </VStack>
      </VStack>
    </section>
  );
}
