/** The world Hop lives in: the sky (light.ts), hills in front of it, and fireflies. All drawn here, nothing to load. */
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { startSky } from "./light";

const HILLS = [
  "M0 150C120 96 250 84 390 128S640 196 800 138 1080 52 1230 92 1390 134 1440 118V420H0Z",
  "M0 214C150 246 260 168 430 164S720 262 890 238 1150 142 1290 160 1410 196 1440 200V420H0Z",
  "M0 262C130 214 300 236 470 268S790 316 960 276 1240 226 1440 272V420H0Z",
  "M0 330C200 286 380 300 600 326S1020 356 1200 326 1380 306 1440 310V420H0Z",
];
/** Where a firefly is, in hundredths of the hills' box, and how long one round takes. */
const FIREFLIES = [[6, 62, 9], [15, 30, 12], [27, 74, 8], [38, 44, 11], [58, 70, 10], [67, 36, 13], [72, 94, 9], [88, 90, 12], [94, 66, 10]] as const;

/** `id` keeps the colours of two pictures on one page apart. */
export const Hills = ({ id, from = 0, to = HILLS.length }: { id: string; from?: number; to?: number }) => (
  <>
    {HILLS.slice(from, to).map((d, i) => (
      <svg key={d} aria-hidden="true" className="hill" style={{ "--far": HILLS.length - from - i } as CSSProperties} data-n={from + i} viewBox="0 0 1440 420" preserveAspectRatio="none">
        <defs>
          <linearGradient id={`${id}-${from + i}`} x1="0" y1="0" x2="0" y2="1">
            <stop className="hill-top" />
            <stop className="hill-foot" offset="0.75" />
          </linearGradient>
        </defs>
        <path d={d} fill={`url(#${id}-${from + i})`} />
      </svg>
    ))}
  </>
);

/** One sky for the whole page. It stands still while the page moves over it. */
export function Sky() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => startSky(canvas.current!), []);
  return (
    <span className="sky" aria-hidden="true">
      <canvas ref={canvas} className="field" />
    </span>
  );
}

/** The night that lies under the opening. It is seen only around the pointer (moves.ts). */
const HUSH = Array.from({ length: 150 }, (_, i) => [(i * 61.8034 + 3) % 100, (i * 37.45 + (i % 5) * 11) % 70, 0.7 + ((i * 13) % 9) / 7] as const);
export const Hush = () => (
  <span className="hush needs-js" aria-hidden="true">
    <svg className="hush-stars" viewBox="0 0 100 100" preserveAspectRatio="none">
      {HUSH.map(([x, y, r]) => (
        <path key={x} d={`M${x.toFixed(2)} ${y.toFixed(2)}h0`} style={{ strokeWidth: r * 2 }} />
      ))}
    </svg>
    <span className="hush-moon" />
    <span className="land">
      <Hills id="hush" />
    </span>
  </span>
);

/** Hills at the foot of a part. What `children` holds stands between the last two. */
export const Land = ({ id, children }: { id: string; children?: ReactNode }) => (
  <span className="land" aria-hidden="true">
    <Hills id={id} to={3} />
    {children}
    <Hills id={id} from={3} />
    {FIREFLIES.map(([x, y, s]) => (
      <span key={x} className="firefly" style={{ left: `${x}%`, top: `${y}%`, "--s": `${s}s` } as CSSProperties} />
    ))}
  </span>
);
