/** Your agents around one sentence, near and far. They come closer as you do. */
import { Heading } from "@astryxdesign/core/Heading";
import { VStack } from "@astryxdesign/core/VStack";
import { type CSSProperties, useRef } from "react";
import { AGENTS } from "./facts";
import { AgentMark } from "./marks";
import { passing, useScroll } from "./scroll";

/** From the middle of the part, in hundredths of its width and height, and how near it is: 1 is the nearest. */
const SPOTS: Record<string, readonly [x: number, y: number, near: number]> = {
  "claude-code": [-37, -30, 1],
  antigravity: [36, -33, 0.86],
  cursor: [-41, 27, 0.8],
  codex: [39, 24, 1],
  other: [-2, 40, 0.72],
};
const place = ([x, y, near]: readonly [number, number, number], i: number) => ({ "--fx": x, "--fy": y, "--near": near, "--i": i }) as CSSProperties;

export function Agents() {
  const box = useRef<HTMLElement>(null);
  useScroll(box, passing, (p) => box.current!.style.setProperty("--p", (p * 2 - 1).toFixed(4)));
  return (
    <section id="agents" className="wide agents" ref={box}>
      <VStack className="agents-words">
        <Heading level={2}>
          Bring your own agents. <span className="more">changehop is a command line tool and a Mac app that connects them in one project.</span>
        </Heading>
      </VStack>
      <ul aria-label="Agents">
        {AGENTS.map((a, i) => (
          <li key={a.id} style={place(SPOTS[a.id]!, i)}>
            <span className="floats">
              <AgentMark id={a.id} />
              <b>{a.name}</b>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
