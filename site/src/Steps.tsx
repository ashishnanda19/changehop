/**
 * The installation as it looks on a Mac: the opened download, macOS that stops the app once, and the app's own
 * first window (app/macos/Sources/Changehop/FirstRunScreen.swift). Drawn, not photographed. Hop jumps from
 * window to window, and each plays when Hop lands on it.
 */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { RELEASE } from "./facts";
import { Hop } from "./Hop";
import { Logo } from "./marks";
import { after, arc, type Place, useBeats } from "./play";

/** The middle of each window's upper edge. */
const PLACES: Place[] = [0, 1, 2].map((i) => ({ wide: [183.3 + 406.7 * i, 88] }));
const BEATS = [2.6, 3.2, 3.6, 0.4] as const;
const END = 2;

const Mac = ({ title, children }: { title: string; children: ReactNode }) => (
  <VStack className="mac" aria-hidden="true">
    <span className="mac-top">
      <span className="mac-lights">
        <i />
        <i />
        <i />
      </span>
      <b>{title}</b>
    </span>
    <span className="mac-in">{children}</span>
  </VStack>
);

const Done = ({ d }: { d: number }) => (
  <span className="call-done pops" style={after(d)}>
    <Check size={13} strokeWidth={3} />
  </span>
);

const Pointer = ({ way }: { way: string }) => (
  <svg aria-hidden="true" className={`pointer is-${way}`} viewBox="0 0 24 24">
    <path d="M5 2.5V19L9.3 15L12 21.2L14.9 20L12.2 13.9H18Z" />
  </svg>
);

const Drag = () => (
  <Mac title={`changehop ${RELEASE.version}`}>
    <span className="disk">
      <span className="disk-app">
        <Logo />
        changehop
      </span>
      <span className="disk-folder">
        <svg aria-hidden="true" viewBox="0 0 64 56">
          <path className="folder-back" d="M4 10C4 6.7 6.7 4 10 4H23L29 10H54C57.3 10 60 12.7 60 16V46H4Z" />
          <path className="folder-front" d="M4 18H60V46C60 49.3 57.3 52 54 52H10C6.7 52 4 49.3 4 46Z" />
          <path className="folder-mark" d="M32 25L24 42M32 25L40 42M22 37H42" />
        </svg>
        Applications
        <Done d={1.65} />
      </span>
      <span className="disk-moving">
        <Logo />
      </span>
      <Pointer way="drag" />
    </span>
  </Mac>
);

const Allow = () => (
  <Mac title="Privacy & Security">
    <span className="allow">
      <b>Security</b>
      <span className="allow-row is-from">
        Allow applications from <span>App Store & Known Developers</span>
      </span>
      <span className="allow-row">
        <Logo />
        <span>“changehop” was blocked to protect your Mac.</span>
        <span className="mac-button is-open">
          Open Anyway
          <Done d={2.05} />
        </span>
      </span>
      <span className="alert">
        <Logo />
        <b>“changehop” Not Opened</b>
        <span>Apple could not verify it.</span>
        <span className="mac-button is-main">Done</span>
      </span>
      <Pointer way="allow" />
    </span>
  </Mac>
);

const ROWS = ["Node", "git", "changehop", "Your first project", "Touch ID"];

const SetUp = () => (
  <Mac title="changehop">
    <span className="setup">
      <span className="setup-top">
        <Logo />
        <b>Set up changehop</b>
      </span>
      {ROWS.map((row, i) => (
        <span key={row} className="setup-row">
          <span className="setup-n">
            {i + 1}
            <Done d={0.55 + i * 0.42} />
          </span>
          <span>{row}</span>
        </span>
      ))}
    </span>
  </Mac>
);

const SCENES = [Drag, Allow, SetUp];

export function Steps({ all }: { all: readonly (readonly [title: string, text: string])[] }) {
  const { beat, box, stage } = useBeats(BEATS, END);
  const step = beat > END ? -1 : beat;
  const i = Math.max(step, 0);
  return (
    <VStack className="install" ref={box} {...stage} data-reveal="">
      <VStack className="track" aria-hidden="true">
        <VStack className="stage">
          <svg aria-hidden="true" className="ways" viewBox="0 0 1180 90">
            {PLACES.slice(1).map((to, n) => (
              <path key={to.wide[0]} data-on={step > n ? "" : undefined} d={arc(PLACES[n]!.wide, to.wide, 40)} />
            ))}
          </svg>
          <Hop place={PLACES[i]!} jump={i} height={i ? 40 : 0} seconds={0.7} mood={step === END ? "happy" : "calm"} isHidden={step < 0} />
        </VStack>
      </VStack>
      <ol className="steps">
        {all.map(([title, text], n) => {
          const Scene = SCENES[n]!;
          return (
            <li key={title} data-now={step === n ? "" : undefined} data-past={step > n ? "" : undefined}>
              <Scene />
              <Heading level={3}>
                <span className="step-n">{n + 1}</span>
                {title}
              </Heading>
              <Text as="p" color="secondary">
                {text}
              </Text>
            </li>
          );
        })}
      </ol>
    </VStack>
  );
}
