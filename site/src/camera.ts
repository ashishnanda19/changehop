/**
 * The page's own scrolling as a camera: into the first of a few things that stand side by side, on to the next ones,
 * and back to all of them. The part they are in is a long track (`track-long`), and what is seen of it stays on the
 * screen (`pin`, motion.css). Where there is no room for it, nothing moves.
 */
import { useEffect, useRef, useState } from "react";
import { part, pinned, smooth, useScroll } from "./scroll";

/** The same words are in motion.css. */
const ROOM = "(min-width: 72rem) and (min-height: 44rem) and (prefers-reduced-motion: no-preference)";
/** When the camera sets out, and when it begins to go back, in parts of the whole way. */
const [IN, OUT] = [0.06, 0.86] as const;

/** `stops`: when the camera has come to each thing. `look`: which one it looks at, or that it is away from all. */
export function useCamera(stops: readonly number[], look: (n: number, isAway: boolean) => void) {
  const [hasRoom, setRoom] = useState(false);
  const isWide = useRef(false);
  const view = useRef<HTMLElement | null>(null);
  const track = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const room = matchMedia(ROOM);
    const tell = () => {
      const wasWide = isWide.current;
      isWide.current = room.matches;
      setRoom(room.matches);
      // Only a window that became smaller has something to put back.
      if (room.matches || !wasWide) return;
      view.current!.style.transform = "";
      look(0, true);
    };
    tell();
    room.addEventListener("change", tell);
    return () => room.removeEventListener("change", tell);
    // `look` only sets states, so the first one stays right.
  }, []);

  useScroll(track, pinned, (p) => {
    if (!isWide.current) return;
    const it = view.current!;
    const pin = it.closest<HTMLElement>(".pin")!;
    // Where the drawing would be without a camera.
    let [left, top] = [0, 0];
    for (let e: HTMLElement | null = it; e && e !== pin; e = e.offsetParent as HTMLElement | null) [left, top] = [left + e.offsetLeft, top + e.offsetTop];
    const [w, h, bar] = [pin.clientWidth, pin.clientHeight, 64];
    const near = smooth(part(p, IN, stops[0]!)) * (1 - smooth(part(p, OUT, 0.98)));
    const at = stops.slice(1).reduce((sum, stop) => sum + smooth(part(p, stop - 0.09, stop)), 0);
    // The middle of each thing, as a part of the drawing's width: the same however large it is now.
    const all = it.getBoundingClientRect();
    const middles = [...it.querySelectorAll("li")].map((e) => {
      const r = e.getBoundingClientRect();
      return (r.left + r.width / 2 - all.left) / all.width;
    });
    const n = Math.min(Math.floor(at), middles.length - 1);
    const middle = middles[n]! + ((middles[n + 1] ?? middles[n]!) - middles[n]!) * (at - n);
    const scale = 1 + (Math.min(1.75, (h - bar - 48) / it.offsetHeight) - 1) * near;
    const [x, y] = [middle * it.offsetWidth, it.offsetHeight / 2];
    const to = (from: number, middle: number) => from + (middle - from) * near;
    it.style.transform = near ? `translate(${(to(left + x, w / 2) - left - x * scale).toFixed(1)}px, ${(to(top + y, bar + (h - bar) / 2) - top - y * scale).toFixed(1)}px) scale(${scale.toFixed(4)})` : "";
    pin.style.setProperty("--near", near.toFixed(3));
    look(Math.round(at), near < 0.4);
  });

  /** Goes to a thing by moving the page. False where there is no camera. */
  const go = (n: number) => {
    if (!isWide.current) return false;
    const it = track.current!;
    scrollTo({ top: it.getBoundingClientRect().top + scrollY + (stops[n]! + 0.03) * (it.offsetHeight - innerHeight) });
    return true;
  };
  /** For what the camera moves. */
  const see = (e: HTMLElement | null) => {
    view.current = e;
    track.current = e?.closest("section") ?? null;
  };
  return { hasRoom, go, see };
}
