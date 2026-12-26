/**
 * What moves with the page instead of by itself. `run` gets how far its box has come, from 0 to 1, and is asked
 * only while the box is on the screen. A mouse wheel moves the page in steps, so the last bit glides.
 * Nobody who asked for less movement gets any of it: they see the finished drawing (page.css).
 */
import { type RefObject, useEffect } from "react";

export const clamp = (v: number, from = 0, to = 1) => Math.min(to, Math.max(from, v));
/** How far `v` is between two points, from 0 to 1. */
export const part = (v: number, from: number, to: number) => clamp((v - from) / (to - from));
export const smooth = (v: number) => v * v * (3 - 2 * v);

export type Far = (box: DOMRect, height: number) => number;
/** From when the box reaches the top of the screen until its foot reaches the foot of the screen. */
export const pinned: Far = (box, height) => clamp(-box.top / Math.max(1, box.height - height));
/** From when the box comes in at the foot of the screen until it has left at the top. */
export const passing: Far = (box, height) => clamp((height - box.top) / (height + box.height));

export function useScroll(box: RefObject<HTMLElement | null>, far: Far, run: (p: number) => void, deps: readonly unknown[] = []) {
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const it = box.current!;
    let [frame, now, isSeen] = [0, -1, false];
    const step = () => {
      frame = 0;
      const goal = far(it.getBoundingClientRect(), innerHeight);
      now = now < 0 || Math.abs(goal - now) < 0.0004 ? goal : now + (goal - now) * 0.2;
      run(now);
      if (now !== goal) ask();
    };
    const ask = () => {
      if (isSeen && !frame) frame = requestAnimationFrame(step);
    };
    const seen = new IntersectionObserver(
      ([e]) => {
        isSeen = e!.isIntersecting;
        if (!isSeen) now = -1;
        ask();
      },
      { rootMargin: "20% 0px" },
    );
    seen.observe(it);
    addEventListener("scroll", ask, { passive: true });
    addEventListener("resize", ask);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      removeEventListener("scroll", ask);
      removeEventListener("resize", ask);
    };
    // `run` and `far` only read refs, so the first ones stay right.
  }, deps);
}
