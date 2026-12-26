import { type CSSProperties, useEffect, useRef, useState } from "react";

export interface Clock {
  /** One of several: only the one that is on plays, and it begins anew. The others show their end. */
  isOn?: boolean;
  isHeld?: boolean;
  /** Somebody else says which beat it is, such as the page's scrolling. */
  isByHand?: boolean;
  onRound?: () => void;
}

/**
 * The clock of every workflow on the page: it counts beats while the drawing is on the screen and nobody has
 * paused the page. Without JavaScript, and for somebody who asked for less movement, `rest` is what is shown.
 */
export function useBeats(seconds: readonly number[], rest: number, { isOn = true, isHeld = false, isByHand = false, onRound }: Clock = {}) {
  const [beat, setBeat] = useState(rest);
  const [round, setRound] = useState(0);
  const [isSeen, setSeen] = useState(false);
  const isLive = isSeen && isOn && !isHeld;
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const page = document.documentElement;
    let isHere = false;
    const tell = () => setSeen(isHere && !page.classList.contains("is-paused"));
    const watch = new MutationObserver(tell);
    watch.observe(page, { attributeFilter: ["class"] });
    const seen = new IntersectionObserver(([e]) => {
      isHere = e!.isIntersecting;
      tell();
    }, { threshold: 0.2 });
    seen.observe(box.current!);
    return () => {
      watch.disconnect();
      seen.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setBeat(isOn ? 0 : rest);
  }, [isOn, rest]);

  useEffect(() => {
    if (!isLive || isByHand) return;
    const next = setTimeout(() => {
      if (beat === seconds.length - 1) {
        setRound((r) => r + 1);
        onRound?.();
      }
      setBeat((beat + 1) % seconds.length);
    }, seconds[beat]! * 1000);
    return () => clearTimeout(next);
    // `onRound` is new with every drawing; the beat decides.
  }, [isLive, isByHand, beat, seconds]);

  return { beat, setBeat, round, box, stage: { "data-beat": beat, "data-live": isLive ? "" : undefined } };
}

/** A place in a drawing: for wide screens, and for narrow ones when it differs there. */
export type Place = { wide: readonly [x: number, y: number]; tall?: readonly [x: number, y: number] };

export const at = ({ wide, tall = wide }: Place) => ({ "--wx": wide[0], "--wy": wide[1], "--tx": tall[0], "--ty": tall[1] }) as CSSProperties;

/** The way of a jump: the same curve that the hopper flies. */
export const arc = ([ax, ay]: readonly [number, number], [bx, by]: readonly [number, number], height: number) => `M${ax} ${ay}Q${(ax + bx) / 2} ${(ay + by) / 2 - 2 * height} ${bx} ${by}`;

/** When something arrives, in seconds after its scene has begun. */
export const after = (seconds: number) => ({ "--d": `${seconds}s` }) as CSSProperties;
