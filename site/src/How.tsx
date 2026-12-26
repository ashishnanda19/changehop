/**
 * How it works, in one frame: four stations side by side. Hop jumps from one to the next, and a station plays when
 * Hop lands on it. On a narrow screen the frame shows one station at a time. There are two such frames: a whole job
 * after one yes, and one change that waits for your yes.
 */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { ArrowRight, Braces, Check, Clock, Database, Eye, Fingerprint, FlaskConical, LayoutPanelTop, LoaderCircle, Mail, Package, RotateCcw, TriangleAlert, Webhook } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Code } from "./Code";
import { Hop } from "./Hop";
import { AgentMark, FileMark, Logo } from "./marks";
import { after, arc, type Place, useBeats } from "./play";
import { Land } from "./Sky";


/** A few lines of code: some go and some come. */
const Lines = ({ d, all }: { d: number; all: readonly (readonly [kind: "same" | "cut" | "add", indent: number, text: string])[] }) => (
  <VStack className="window-code">
    {all.map(([kind, indent, text], n) => (
      <span key={n} className={`line is-${kind}`} style={{ ...after(d + (kind === "add" ? 0.4 : 0) + n * 0.08), "--in": indent } as CSSProperties}>
        <span>{kind === "cut" ? "−" : kind === "add" ? "+" : ""}</span>
        <Code>{text}</Code>
      </span>
    ))}
  </VStack>
);

const Station = ({ top, side, children }: { top: ReactNode; side?: ReactNode; children: ReactNode }) => (
  <VStack className="window">
    <span className="window-top">
      <span className="window-tab">{top}</span>
      {side}
    </span>
    {children}
    <span className="waits">
      <Clock size={16} strokeWidth={2} />
      Waits for its turn
    </span>
  </VStack>
);

/** An agent tells changehop something: it turns, and then it is done. */
const Call = ({ said, d }: { said: ReactNode; d: number }) => (
  <span className="call arrives" style={after(d)}>
    <span className="call-mark">
      <LoaderCircle className="leaves" style={after(d + 0.8)} size={18} strokeWidth={2.25} />
      <span className="call-done pops" style={after(d + 0.8)}>
        <Check size={13} strokeWidth={3} />
      </span>
    </span>
    <span>{said}</span>
  </span>
);

const Reports = () => (
  <Station
    top={
      <>
        <FileMark name="users.ts" />
        api/users.ts
      </>
    }
    side={<AgentMark id="cursor" />}
  >
    <Lines d={0.6} all={[["same", 0, 'app.get("/users/:id",'], ["same", 1, "(req, res) => res.json({"], ["cut", 2, "name: user.name,"], ["add", 2, "fullName: user.fullName,"], ["add", 2, "email: user.email,"], ["same", 0, "}));"]]} />
    <Call said="Change reported" d={1.9} />
  </Station>
);

const KINDS = [
  { Icon: Webhook, name: "API", isNew: true },
  { Icon: Database, name: "Database", isNew: false },
  { Icon: Package, name: "Packages", isNew: false },
  { Icon: Braces, name: "Shared types", isNew: false },
];

const Compares = () => (
  <Station
    top={
      <>
        <Logo />
        What changed?
      </>
    }
  >
    <VStack className="readers">
      <span className="scan" />
      {KINDS.map(({ Icon, name, isNew }, i) => (
        <span key={name} className={isNew ? "reader is-new" : "reader"} style={after(1.1 + i * 0.32)}>
          <Icon size={16} strokeWidth={1.75} />
          {name}
          <span className="reader-end arrives" style={after(1.2 + i * 0.32)}>
            {isNew ? "Changed" : "Same"}
          </span>
        </span>
      ))}
    </VStack>
    <span className="found arrives" style={after(2.5)}>
      <TriangleAlert size={16} strokeWidth={2} />
      Would break 2 files
    </span>
  </Station>
);

const Approves = () => (
  <Station
    top={
      <>
        <Logo />
        Send to 3 agents?
      </>
    }
  >
    <span className="asked">
      <b>GET /users/:id</b>
      <span>
        name <ArrowRight size={13} strokeWidth={2} /> fullName
      </span>
    </span>
    <VStack className="touch">
      <span className="touch-print">
        <Fingerprint size={68} strokeWidth={1.25} />
        <Fingerprint className="touch-ink" size={68} strokeWidth={1.25} />
        <span className="touch-done pops" style={after(2.2)}>
          <Check size={20} strokeWidth={3} />
        </span>
      </span>
    </VStack>
    <span className="waiting">
      {["claude-code", "antigravity", "codex"].map((id, i) => (
        <span key={id} className="wakes" style={after(2.4 + i * 0.12)}>
          <AgentMark id={id} />
        </span>
      ))}
    </span>
  </Station>
);

const Fixes = () => (
  <Station
    top={
      <>
        <FileMark name="Profile.tsx" />
        web/Profile.tsx
      </>
    }
    side={<AgentMark id="antigravity" />}
  >
    <Lines d={1} all={[["same", 0, "function Profile({ user }) {"], ["same", 1, "return ("], ["cut", 2, "<h1>{user.name}</h1>"], ["add", 2, "<h1>{user.fullName}</h1>"], ["same", 1, ");"], ["same", 0, "}"]]} />
    <Call said="Up to date" d={2.3} />
  </Station>
);

/** One line of a window: what it is, and beside it who does it or how it went. */
const Line = ({ Icon, name, d, tone, children }: { Icon: typeof Webhook; name: ReactNode; d: number; tone?: "good" | "bad"; children: ReactNode }) => (
  <span className="reader" style={after(d)}>
    <Icon size={16} strokeWidth={1.75} />
    {name}
    <span className="reader-end arrives" data-tone={tone} style={after(d + 0.1)}>
      {children}
    </span>
  </span>
);

const Gives = () => (
  <Station
    top={
      <>
        <Logo />
        Customers see their orders
      </>
    }
  >
    <VStack className="readers">
      <Line Icon={Webhook} name="Orders API" d={0.5}>
        <AgentMark id="claude-code" />
      </Line>
      <Line Icon={LayoutPanelTop} name="Orders page" d={0.9}>
        <AgentMark id="codex" />
      </Line>
      <Line Icon={Mail} name="Order emails" d={1.3}>
        <AgentMark id="cursor" />
      </Line>
      <Line Icon={Clock} name="Time limit" d={1.5}>
        2 hours
      </Line>
    </VStack>
    <Call said="You said yes" d={1.7} />
  </Station>
);

const Builds = () => (
  <Station
    top={
      <>
        <FileMark name="orders.ts" />
        api/orders.ts
      </>
    }
    side={<AgentMark id="claude-code" />}
  >
    <Lines d={0.6} all={[["same", 0, "const api = Router();"], ["same", 0, "api.use(signedIn);"], ["add", 0, 'api.get("/orders",'], ["add", 1, "(req, res) => res.json("], ["add", 2, "ordersOf(req.user)));"], ["same", 0, "export default api;"]]} />
    <Call said="Handed to Codex" d={1.9} />
  </Station>
);

const Tests = () => (
  <Station
    top={
      <>
        <Logo />
        Your tests
      </>
    }
  >
    <VStack className="readers">
      <span className="scan" />
      <Line Icon={Package} name={<code>npm run build</code>} d={1.1} tone="good">
        Passed
      </Line>
      <Line Icon={Braces} name={<code>npm run typecheck</code>} d={1.4} tone="good">
        Passed
      </Line>
      <Line Icon={FlaskConical} name={<code>npm test</code>} d={1.7} tone="bad">
        1 failed
      </Line>
      <span className="reader is-error arrives" style={after(2)}>
        <code>orders page: expected 3, got 0</code>
      </span>
    </VStack>
    <span className="found arrives" style={after(2.5)}>
      <RotateCcw size={16} strokeWidth={2} />
      Back to Codex
    </span>
  </Station>
);

const Reads = () => (
  <Station
    top={
      <>
        <Logo />
        What was done
      </>
    }
  >
    <VStack className="readers">
      <Line Icon={Webhook} name="Orders API" d={0.6} tone="good">
        Checked
      </Line>
      <Line Icon={LayoutPanelTop} name="Orders page" d={1} tone="good">
        Fixed once
      </Line>
      <Line Icon={Mail} name="Order emails" d={1.2} tone="good">
        Checked
      </Line>
      <Line Icon={Eye} name="How it looks" d={1.4}>
        For you
      </Line>
    </VStack>
    <Call said={<>Branch <code>changehop/job1</code></>} d={1.9} />
  </Station>
);

type Step = { title: string; text: string; Scene: () => ReactNode };

const JOB: readonly Step[] = [
  { title: "You give a task", text: "Who does what, and how long it may take. Then you say yes once.", Scene: Gives },
  { title: "The agents take turns", text: "Each one gets what the others built and decided, on one branch.", Scene: Builds },
  { title: "Your tests check it", text: "changehop runs your own commands. What fails goes back with the real error.", Scene: Tests },
  { title: "You read one page", text: "What was done, what was checked, and what is left for you.", Scene: Reads },
];

const CHANGE: readonly Step[] = [
  { title: "The agent reports", text: "It changes something and says so in a few lines.", Scene: Reports },
  { title: "changehop compares", text: "Before and after. You see what would break.", Scene: Compares },
  { title: "You approve", text: "By fingerprint or password. Automatic mode is optional.", Scene: Approves },
  { title: "The next agent goes on", text: "It gets the short version and adapts its own work.", Scene: Fixes },
];

const JOB_BEATS = [3.1, 3, 3.6, 4.8, 0.45] as const;
const CHANGE_BEATS = [2.9, 3.3, 3, 4.8, 0.45] as const;
const END = 3;
/** The middle of each station's upper edge, in the frame's own unit (page.css). */
const PLACES: Place[] = [0, 1, 2, 3].map((i) => ({ wide: [128.5 + 281 * i, 104], tall: [270, 84] }));

function Stations({ steps, beats }: { steps: readonly Step[]; beats: readonly number[] }) {
  const { beat, setBeat, box, stage } = useBeats(beats, END);
  // In the last beat the frame is empty for a moment, and it begins again.
  const step = beat > END ? -1 : beat;
  const i = Math.max(step, 0);
  return (
    <VStack className="how" ref={box} {...stage}>
      <Land id={steps === JOB ? "noon" : "evening"} />
      <VStack className="how-in">
        <VStack className="stage" aria-hidden="true">
          <svg aria-hidden="true" className="ways" viewBox="0 0 1100 104">
            {PLACES.slice(1).map((to, n) => (
              <path key={to.wide[0]} data-on={step > n ? "" : undefined} d={arc(PLACES[n]!.wide, to.wide, 44)} />
            ))}
          </svg>
          <Hop place={PLACES[i]!} jump={i} height={i ? 44 : 0} tallHeight={26} seconds={0.6} carries={step >= END ? "approved" : "change"} mood={step >= END ? "happy" : "calm"} isHidden={step < 0} />
        </VStack>
        <ol>
          {steps.map(({ title, text, Scene }, n) => (
            <li key={title} data-now={step === n ? "" : undefined} data-past={step > n ? "" : undefined} data-shown={i === n ? "" : undefined} style={{ "--n": n } as CSSProperties}>
              <VStack className="how-scene" aria-hidden="true">
                <Scene />
              </VStack>
              <VStack className="how-words">
                <Heading level={3} color="inherit">
                  <button type="button" onClick={() => setBeat(n)} aria-current={i === n ? "step" : undefined}>
                    <span className="how-n">{n + 1}</span>
                    <span className="how-title">{title}</span>
                  </button>
                </Heading>
                <Text as="p" color="inherit">
                  {text}
                </Text>
              </VStack>
            </li>
          ))}
        </ol>
      </VStack>
    </VStack>
  );
}

export const Job = () => <Stations steps={JOB} beats={JOB_BEATS} />;
export const Decide = () => <Stations steps={CHANGE} beats={CHANGE_BEATS} />;
