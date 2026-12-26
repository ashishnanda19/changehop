/**
 * Why changehop exists, in three sentences that light up as they are read. Hop goes along on the words: it is
 * the page's own reading finger. Everything is there from the start for whoever does not scroll like that.
 */
import { VStack } from "@astryxdesign/core/VStack";
import { useRef } from "react";
import { HopBody } from "./Hop";
import { clamp, type Far, useScroll } from "./scroll";

const SENTENCES = ["Your agents can’t see each other.", "One renames a field, the next still uses the old name, and you carry the news between them.", "Hop does that for you now."];
const WORDS = SENTENCES.map((s) => s.split(" "));
/** Hop steps on every third word, and on the last of each sentence. */
const STEP = 3;

/** From when it comes in at the foot of the screen until its last line is above the lower third. */
const reading: Far = (box, height) => clamp((height * 0.82 - box.top) / (height * 0.16 + box.height));

export function Say() {
  const box = useRef<HTMLDivElement>(null);
  const hop = useRef<HTMLSpanElement>(null);
  const stone = useRef(-1);

  useScroll(box, reading, (p) => {
    const words = [...box.current!.querySelectorAll<HTMLElement>("[data-word]")];
    const read = p * (words.length + 1);
    words.forEach((w, i) => w.style.setProperty("--read", clamp(read - i).toFixed(2)));
    const last = Math.min(words.length - 1, Math.max(0, Math.ceil(read) - 1));
    let to = last - (last % STEP);
    for (let i = last; i > to; i--) if (/[.]$/.test(words[i]!.textContent!)) to = i;
    if (to === stone.current) return;
    const [it, w] = [hop.current!, words[to]!];
    const isFirst = stone.current < 0;
    stone.current = to;
    it.style.transform = `translate(${w.offsetLeft + w.offsetWidth / 2}px, ${w.offsetTop}px)`;
    it.dataset.on = "";
    const isStill = document.documentElement.classList.contains("is-paused");
    if (!isFirst && !isStill) it.firstElementChild!.animate([{ transform: "none", easing: "cubic-bezier(.33,.67,.67,1)" }, { transform: "translateY(-1.5rem)", easing: "cubic-bezier(.33,0,.67,.33)" }, { transform: "scale(1.12, .88)", offset: 0.9 }, { transform: "none" }], { duration: 340 });
  });

  return (
    <section className="wide say">
      <VStack ref={box} className="say-in">
        {WORDS.map((words, n) => (
          <p key={SENTENCES[n]}>
            {words.map((w, i) => (
              <span key={`${i}${w}`}>
                <span data-word="">{w}</span>{" "}
              </span>
            ))}
          </p>
        ))}
        <span className="say-hop needs-js" ref={hop} aria-hidden="true">
          <span>
            <HopBody carries="change" />
          </span>
        </span>
      </VStack>
    </section>
  );
}
