/** The end: the sun comes up as the page ends, Hop looks over the hill, and a line is drawn under the last words. */
import { Heading } from "@astryxdesign/core/Heading";
import { VStack } from "@astryxdesign/core/VStack";
import { type ReactNode, useRef } from "react";
import { HopBody } from "./Hop";
import { clamp, type Far, smooth, useScroll } from "./scroll";
import { Land } from "./Sky";

/** From when its head comes in until most of it is there. */
const rising: Far = (box, height) => clamp((height - box.top) / (box.height * 0.92));

export function End({ children }: { children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useScroll(box, rising, (p) => box.current!.style.setProperty("--rise", smooth(p).toFixed(4)));
  return (
    <section className="end" ref={box}>
      <span className="end-sun" aria-hidden="true" />
      <Land id="dawn">
        <span className="peek">
          <HopBody />
        </span>
      </Land>
      <VStack className="wide">
        <Heading level={2} color="inherit">
          Let your agents work.{" "}
          <span className="drawn">
            Go rest.
            <svg aria-hidden="true" viewBox="0 0 200 22" preserveAspectRatio="none">
              <path pathLength={1} d="M4 13C38 6 88 4 132 7C160 9 184 8 196 5C168 9 120 11 74 17" />
            </svg>
          </span>
        </Heading>
        {children}
      </VStack>
    </section>
  );
}
