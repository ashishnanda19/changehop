/** Hop, changehop's own hopper: it carries what one agent knows to the next one. Drawn here, nothing to load. */
import type { CSSProperties } from "react";
import { at, type Place } from "./play";

export type Mood = "calm" | "happy" | "asleep";

export function HopBody({ mood = "calm", carries = "nothing" }: { mood?: Mood; carries?: "nothing" | "change" | "approved" }) {
  return (
    <svg className="hop-body" data-mood={mood} viewBox="0 0 64 74" aria-hidden="true">
      <circle className="hop-tail" cx="53" cy="60" r="6" />
      <g className="hop-ear is-left">
        <rect className="hop-skin" x="17" y="1" width="12" height="34" rx="6" />
        <rect className="hop-pink" x="20.5" y="6" width="5" height="20" rx="2.5" />
      </g>
      <g className="hop-ear is-right">
        <rect className="hop-skin" x="35" y="1" width="12" height="34" rx="6" />
        <rect className="hop-pink" x="38.5" y="6" width="5" height="20" rx="2.5" />
      </g>
      <ellipse className="hop-foot" cx="22" cy="70" rx="8" ry="4" />
      <ellipse className="hop-foot" cx="42" cy="70" rx="8" ry="4" />
      <path className="hop-skin" d="M9 50C9 34 18 25 32 25S55 34 55 50 46 71 32 71 9 66 9 50Z" />
      <circle className="hop-pink" cx="17.5" cy="51" r="3.4" />
      <circle className="hop-pink" cx="46.5" cy="51" r="3.4" />
      {mood === "calm" ? (
        <g className="hop-eyes">
          <ellipse className="hop-ink" cx="24" cy="44" rx="3.4" ry="4" />
          <ellipse className="hop-ink" cx="40" cy="44" rx="3.4" ry="4" />
          <circle className="hop-shine" cx="25.3" cy="42.4" r="1.2" />
          <circle className="hop-shine" cx="41.3" cy="42.4" r="1.2" />
        </g>
      ) : (
        <path className="hop-line" d={mood === "happy" ? "M20.5 45Q24 40 27.5 45M36.5 45Q40 40 43.5 45" : "M20.5 43Q24 47 27.5 43M36.5 43Q40 47 43.5 43"} />
      )}
      <path className="hop-line is-mouth" d={mood === "happy" ? "M28.5 49Q32 54 35.5 49" : "M30 49.5Q32 51.5 34 49.5"} />
      {carries !== "nothing" && (
        <g>
          <rect className="hop-slip" x="19" y="54" width="26" height="17" rx="3" />
          {carries === "change" ? <path className="hop-slip-lines" d="M24 60H36M24 65H40" /> : <path className="hop-slip-tick" d="M26.5 62.5L30.5 66.5L38 58.5" />}
          <circle className="hop-foot" cx="19.5" cy="62" r="3.4" />
          <circle className="hop-foot" cx="44.5" cy="62" r="3.4" />
        </g>
      )}
    </svg>
  );
}

interface Props {
  place: Place;
  /** Changes with every jump: a new number is a new jump. */
  jump: number;
  height?: number;
  tallHeight?: number;
  seconds?: number;
  mood?: Mood;
  carries?: "nothing" | "change" | "approved";
  isHidden?: boolean;
}

/** Flies to `place` in a curve, stretches on the way and gives in on landing. A light behind everything goes along. */
export function Hop({ place, jump, height = 0, tallHeight = height, seconds = 0.5, mood, carries, isHidden = false }: Props) {
  return (
    <>
      <span className="glow" data-hidden={isHidden ? "" : undefined} data-flies={height ? "" : undefined} style={{ ...at(place), "--t": `${seconds}s` } as CSSProperties}>
        <i />
      </span>
      <span className="hop" data-hidden={isHidden ? "" : undefined} data-flies={height ? "" : undefined} style={{ ...at(place), "--wh": height, "--th": tallHeight, "--t": `${seconds}s` } as CSSProperties}>
      <span className="hop-air" key={jump}>
        <HopBody mood={mood} carries={carries} />
      </span>
    </span>
    </>
  );
}
