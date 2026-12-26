/** The limits of a job, as six numbers on a field of dots. A light goes from one to the next, or after the pointer. */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { type CSSProperties, useEffect, useRef } from "react";

/** Each is true of changehop itself: src/core/jobs.ts, src/core/tries.ts, docs/PRIVACY.md. */
const NUMBERS = [
  ["1", "yes", "from you starts the whole job."],
  ["4", "tries", "for each part. Then it says what is missing."],
  ["2 h", "at most", "for a job, or the limit you set."],
  ["0", "merges", "without you. The result waits on its own branch."],
  ["0", "servers", "of ours. It runs where your code is."],
  ["0", "API keys", "for Claude Code, Codex and Antigravity."],
] as const;

export function Numbers() {
  const field = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const it = field.current!;
    const cells = [...it.querySelectorAll<HTMLElement>("li")];
    let [n, isSeen, isPointed] = [0, false, false];
    const light = (x: number, y: number) => {
      it.style.setProperty("--lx", `${x.toFixed(0)}px`);
      it.style.setProperty("--ly", `${y.toFixed(0)}px`);
    };
    const next = () => {
      if (!isSeen || isPointed || document.documentElement.classList.contains("is-paused")) return;
      const [a, b] = [it.getBoundingClientRect(), cells[n]!.getBoundingClientRect()];
      cells.forEach((c, i) => c.toggleAttribute("data-lit", i === n));
      light(b.left - a.left + Math.min(b.width / 2, 120), b.top - a.top + b.height / 2);
      n = (n + 1) % cells.length;
    };
    const seen = new IntersectionObserver(([e]) => {
      isSeen = e!.isIntersecting;
      next();
    }, { threshold: 0.3 });
    seen.observe(it);
    const clock = setInterval(next, 2200);
    const point = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || document.documentElement.classList.contains("is-paused")) return;
      isPointed = true;
      it.dataset.pointed = "";
      const r = it.getBoundingClientRect();
      light(e.clientX - r.left, e.clientY - r.top);
    };
    const leave = () => {
      isPointed = false;
      delete it.dataset.pointed;
    };
    it.addEventListener("pointermove", point, { passive: true });
    it.addEventListener("pointerleave", leave);
    return () => {
      clearInterval(clock);
      seen.disconnect();
      it.removeEventListener("pointermove", point);
      it.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <section className="numbers" id="numbers">
      <VStack className="numbers-field" ref={field}>
        <span className="numbers-light" aria-hidden="true" />
        <VStack className="wide">
          <Heading level={2}>
            Small numbers, on purpose. <span className="more">A job has limits, so you can sleep.</span>
          </Heading>
          <ul data-words="">
            {NUMBERS.map(([n, what, text], i) => (
              <li key={what} style={{ "--i": i } as CSSProperties}>
                <span className="number">
                  <span>{n}</span>
                </span>
                <Text as="p" color="secondary">
                  <b>{what}</b> {text}
                </Text>
              </li>
            ))}
          </ul>
        </VStack>
      </VStack>
    </section>
  );
}
