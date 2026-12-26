/** Everything changehop does, in six groups. Each has a small workflow with Hop, and its features beside it. */
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  AppWindowMac, BellRing, BookOpenText, Braces, Check, CirclePause, CodeXml, Database, Eye, FilePen, FileSearch, FileText, FlaskConical, FolderTree, GitBranch, GitMerge, GitPullRequest, Hand, History, type LucideIcon,
  Laptop, ListPlus, MessagesSquare, Monitor, Play, Puzzle, Radar, ReceiptText, RefreshCw, Scale, ScanFace, Send, ShieldCheck, ShieldQuestion, SlidersHorizontal, Smartphone, Split, Stethoscope, Terminal, Timer, ToggleRight,
  TriangleAlert, Undo2, Users, Zap,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Code } from "./Code";
import { Command } from "./Copy";
import { Hop } from "./Hop";
import { AgentMark, FileMark, Logo } from "./marks";
import { arc, at, type Place, useBeats } from "./play";
import { clamp, passing, useScroll } from "./scroll";
import { Land } from "./Sky";

const spot = (x: number, y: number): Place => ({ wide: [x, y] });
const on = (yes: boolean) => (yes ? "" : undefined);

function Scene({ box, stage, ways = [], children }: { box: ReturnType<typeof useBeats>["box"]; stage: ReturnType<typeof useBeats>["stage"]; ways?: string[]; children: ReactNode }) {
  return (
    <VStack className="scene" ref={box} {...stage} aria-hidden="true">
      <VStack className="stage">
        <svg aria-hidden="true" className="ways" viewBox="0 0 340 250">
          {ways.map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
        {children}
      </VStack>
    </VStack>
  );
}

/** The sentence under a drawing: it changes in its place. */
const Caption = ({ children }: { children: string }) => (
  <span className="caption">
    <span key={children}>{children}</span>
  </span>
);

const Zzz = () => (
  <span className="zzz">
    <i>z</i>
    <i>z</i>
    <i>z</i>
  </span>
);

/* 1. A job in the night: three agents at the same time, and one that has to wait for its limit. */
const NIGHT = [1.1, 1.5, 1.7, 1.5, 2.8, 0.4] as const;
const CLOCK = ["22:10", "22:40", "23:15", "23:50", "00:20", "00:20"];
const SHIFT = [
  { id: "codex", part: "Orders page", far: [0, 0.4, 0.75, 1, 1, 1] },
  { id: "claude-code", part: "Orders API", far: [0, 0.45, 0.45, 0.75, 1, 1] },
  { id: "cursor", part: "Order emails", far: [0, 0.25, 0.6, 0.85, 1, 1] },
];

function Night() {
  const { beat, box, stage } = useBeats(NIGHT, 4);
  return (
    <Scene box={box} stage={stage}>
      <span className="panel" style={{ ...at(spot(170, 76)), "--w": 270 } as CSSProperties}>
        <span className="panel-top">
          <b>Customers see their orders</b>
          <span className="clock">
            <span key={CLOCK[beat]}>{CLOCK[beat]}</span>
          </span>
        </span>
        {SHIFT.map(({ id, part, far }) => {
          const waits = id === "claude-code" && beat === 2;
          const done = far[beat] === 1;
          return (
            <span key={id} className="panel-row">
              <AgentMark id={id} />
              <span className="shift">
                {part}
                <span className="bar" data-waits={on(waits)} data-full={on(done)}>
                  <i style={{ transform: `scaleX(${far[beat]})` }} />
                </span>
              </span>
              <b key={String([waits, done])} className="panel-says" data-tone={done ? "good" : undefined}>
                {waits ? "Pauses" : done ? "Done" : beat ? "Works" : "Ready"}
              </b>
            </span>
          );
        })}
      </span>
      <Hop place={spot(170, 76)} jump={beat === 4 ? 1 : 0} height={beat === 4 ? 26 : 0} seconds={0.5} mood={beat === 0 || beat >= 4 ? "happy" : "asleep"} carries={beat >= 4 ? "approved" : "nothing"} isHidden={beat === 5} />
    </Scene>
  );
}

/* 2. What was there before becomes one story. */
const LEARN = [0.9, 1.1, 0.75, 1.1, 0.75, 2.9, 0.4] as const;
const SOURCES = [
  { name: "Git history", Icon: GitBranch, line: "Built", text: "Orders and search" },
  { name: "Documents", Icon: FileText, line: "Decided", text: "Prices are in cents" },
  { name: "Old chats", Icon: MessagesSquare, line: "Still open", text: "Refund emails" },
];
const from = (n: number) => spot(62, 58 + 74 * n);
/** Hop stands beside a source, so that its name can be read. */
const beside = (n: number) => spot(134, 90 + 74 * n);
const STORY = spot(242, 82);

function Story() {
  const { beat, box, stage } = useBeats(LEARN, 5);
  const n = Math.min(Math.floor(beat / 2), 2);
  const isThere = beat % 2 === 1;
  return (
    <Scene box={box} stage={stage}>
      {SOURCES.map(({ name, Icon }, i) => (
        <span key={name} className="source" style={at(from(i))} data-read={on(beat > i * 2 && beat < 6)}>
          <Icon size={14} strokeWidth={2} />
          {name}
        </span>
      ))}
      <span className="panel" style={{ ...at(STORY), "--w": 164 } as CSSProperties}>
        <span className="panel-top">
          <b>Project story</b>
        </span>
        {SOURCES.map(({ line, text }, i) => (
          <span key={line} className="panel-row story-line" data-on={on(beat > i * 2 && beat < 6)}>
            <span>{line}</span>
            <span className="story-now">
              <span>Not known yet</span>
              <b>{text}</b>
            </span>
          </span>
        ))}
      </span>
      <Hop place={isThere ? STORY : beside(n)} jump={beat} height={beat && beat < 6 ? 44 : 0} seconds={0.5} mood={beat === 5 ? "happy" : "calm"} carries={isThere ? "approved" : "change"} isHidden={beat === 6} />
    </Scene>
  );
}

/* 3. Two agents want the same file. */
const SAME = [2, 2.2, 1.5, 2.6, 0.4] as const;
const [ONE, FILE, TWO] = [spot(48, 104), spot(170, 84), spot(292, 104)];
/** Codex writes the last of these lines, and Antigravity one more after it. */
const ORDER = ["type Order = {", "  id: string;", "  items: Item[];", "  total: number;"];
const SAME_SAYS = ["Codex works on a file", "Antigravity is told, and waits", "Codex is finished", "Now it is Antigravity’s turn", " "];

function Same() {
  const { beat, box, stage } = useBeats(SAME, 3);
  return (
    <Scene box={box} stage={stage} ways={[arc(FILE.wide, TWO.wide, 44)]}>
      <span className="tile is-small" style={at(ONE)} data-busy={on(beat === 0 || beat === 1)}>
        <AgentMark id="codex" />
      </span>
      <span className="paper" style={at(FILE)} data-is={beat === 2 || beat === 3 ? "fine" : undefined} data-by={beat < 2 ? "one" : beat === 3 ? "two" : undefined}>
        <span className="paper-name">
          <FileMark name="types.ts" />
          types.ts
        </span>
        <span className="paper-lines">
          {[...ORDER, ...(beat === 3 ? ["  paid: boolean;"] : []), "};"].map((line) => (
            <span key={line} className={line.includes(beat === 3 ? "paid" : "total") ? "is-typed" : undefined}>
              <Code>{line}</Code>
            </span>
          ))}
        </span>
        <span className="tick">
          <Check size={13} strokeWidth={3} />
        </span>
      </span>
      <span className="tile is-small" style={at(TWO)} data-asleep={on(beat === 1 || beat === 2)} data-busy={on(beat === 3)}>
        <AgentMark id="antigravity" />
        <Zzz />
      </span>
      <Hop place={beat === 1 || beat === 3 ? TWO : FILE} jump={beat} height={beat && beat < 4 ? 44 : 0} seconds={0.6} mood={beat === 3 ? "happy" : "calm"} carries={beat === 0 ? "nothing" : beat === 3 ? "approved" : "change"} isHidden={beat === 4} />
      <Caption>{SAME_SAYS[beat]!}</Caption>
    </Scene>
  );
}

/* 4. The receipt prints itself. */
const PRINT = [0.9, 0.8, 0.8, 0.8, 0.9, 3, 0.4] as const;
const LINES = [
  { Icon: MessagesSquare, name: "Add an orders page", says: "You asked", tone: undefined },
  { Icon: FlaskConical, name: "npm test", says: "Passed", tone: "good" },
  { Icon: Braces, name: "npm run typecheck", says: "Passed", tone: "good" },
  { Icon: ShieldQuestion, name: "mail.ts changed", says: "Not asked", tone: "bad" },
  { Icon: Eye, name: "How it looks", says: "Not proven", tone: undefined },
];

function Receipt() {
  const { beat, box, stage } = useBeats(PRINT, 5);
  const shown = beat === 6 ? 0 : beat;
  return (
    <Scene box={box} stage={stage}>
      <span className="panel is-receipt" style={{ ...at(spot(170, 62)), "--w": 268 } as CSSProperties}>
        <span className="panel-top">
          <b>Receipt for Cursor</b>
          <AgentMark id="cursor" />
        </span>
        {LINES.map(({ Icon, name, says, tone }, i) => (
          <span key={name} className="panel-row prints" data-on={on(shown > i)}>
            <Icon strokeWidth={1.75} />
            <span>{name}</span>
            <b className="panel-says" data-tone={tone}>
              {says}
            </b>
          </span>
        ))}
      </span>
      <Hop place={spot(170, 62)} jump={beat} height={beat && beat < 6 ? 16 : 0} seconds={0.34} mood={beat === 4 ? "calm" : "happy"} carries={beat === 5 ? "approved" : "change"} isHidden={beat === 6} />
    </Scene>
  );
}

/* 5. Two branches: git has no complaint, changehop does. */
const MERGE = [1.2, 1.5, 1.9, 3, 0.4] as const;
const NODE = spot(196, 108);
const MERGE_SAYS = ["Two branches, two agents", "git merges them", "Hop looks closer", "Found before you merge", " "];

function Merge() {
  const { beat, box, stage } = useBeats(MERGE, 3);
  const isFound = beat === 2 || beat === 3;
  return (
    <Scene box={box} stage={stage}>
      <svg aria-hidden="true" className="branches" viewBox="0 0 340 250" data-on={on(beat > 0 && beat < 4)}>
        <path pathLength="1" d="M76 58C130 58 140 112 196 112" />
        <path pathLength="1" d="M76 166C130 166 140 112 196 112" />
        <path pathLength="1" className="is-after" d="M196 112H322" />
      </svg>
      <span className="tile is-small" style={at(spot(44, 26))} data-busy={on(beat === 0)}>
        <AgentMark id="claude-code" />
        <span className="branch-name">prices</span>
      </span>
      <span className="tile is-small" style={at(spot(44, 134))} data-busy={on(beat === 0)}>
        <AgentMark id="cursor" />
        <span className="branch-name">cart</span>
      </span>
      <span className="node" style={at(NODE)} data-is={isFound ? "broken" : beat === 1 ? "fine" : undefined} />
      <span className="verdict" style={at(spot(262, 128))} data-on={on(beat > 0 && beat < 4)}>
        <Check size={13} strokeWidth={3} /> git: no conflict
      </span>
      <span className="verdict is-bad" style={at(spot(262, 162))} data-on={on(isFound)}>
        <TriangleAlert size={13} strokeWidth={2.5} /> cart.ts:4 breaks
      </span>
      <Hop place={isFound ? spot(196, 102) : spot(44, 26)} jump={isFound ? 1 : 0} height={isFound ? 40 : 0} seconds={0.6} carries={isFound ? "change" : "nothing"} mood={beat === 3 ? "happy" : "calm"} isHidden={beat === 4} />
      <Caption>{MERGE_SAYS[beat]!}</Caption>
    </Scene>
  );
}

/* 6. Your yes comes from the phone. */
const AWAY = [1.3, 1.1, 1.7, 3, 0.4] as const;
const [PHONE, MAC] = [spot(76, 58), spot(244, 100)];

function Away() {
  const { beat, box, stage } = useBeats(AWAY, 3);
  const isYes = beat === 3;
  const isOnPhone = beat === 1 || beat === 2;
  return (
    <Scene box={box} stage={stage} ways={[arc(PHONE.wide, MAC.wide, 46)]}>
      <span className="phone" style={at(PHONE)} data-lit={on(beat > 0 && beat < 4)}>
        <span className="phone-in">
          <Logo />
          <b>Send it?</b>
          <span className="phone-what">name → fullName</span>
          <span className="face" data-on={on(beat === 2 || beat === 3)}>
            <ScanFace strokeWidth={1.4} />
            <ScanFace className="face-ink" strokeWidth={1.4} />
          </span>
          <span className="phone-yes" data-on={on(isYes)}>
            {isYes ? "Approved" : "Yes"}
          </span>
        </span>
      </span>
      <span className="panel" style={{ ...at(MAC), "--w": 172 } as CSSProperties}>
        <span className="panel-top">
          <b>Your computer</b>
          <b key={String(isYes)} className="panel-says" data-tone={isYes ? "good" : undefined}>
            {isYes ? "Goes on" : "Waits"}
          </b>
        </span>
        <span className="crew" data-on={on(isYes)}>
          {["claude-code", "codex", "cursor", "antigravity"].map((id) => (
            <AgentMark key={id} id={id} />
          ))}
        </span>
      </span>
      <Hop place={isOnPhone ? PHONE : MAC} jump={isYes ? 2 : isOnPhone ? 1 : 0} height={beat && beat < 4 ? 46 : 0} seconds={0.65} mood={isYes ? "happy" : "calm"} carries={isYes ? "approved" : "change"} isHidden={beat === 4} />
    </Scene>
  );
}

type Feature = readonly [Icon: LucideIcon, title: string, text: string];
interface Group {
  title: string;
  text: string;
  Drawing: () => ReactNode;
  /** Where to begin: a command that works as it stands here. */
  command: string;
  all: readonly Feature[];
}

const GROUPS: readonly Group[] = [
  {
    title: "Whole jobs, without you",
    text: "One yes at the start, one page to read at the end.",
    Drawing: Night,
    command: 'changehop job "Your task"',
    all: [
      [Split, "At the same time", "Steps that don’t need each other run side by side."],
      [RefreshCw, "Check and fix", "A failed test goes back to the agent with the real error."],
      [Timer, "Your limits", "Hours, tries, starts, and what nobody may touch."],
      [CirclePause, "Long jobs", "After sleep, a restart or a used-up plan, it goes on where it was."],
      [Laptop, "On another computer", "Send the job to one that is always on, over your own SSH."],
      [GitBranch, "A branch of its own", "Nothing is merged or pushed for you."],
    ],
  },
  {
    title: "No agent starts from zero",
    text: "What one agent knows, the next one knows too.",
    Drawing: Story,
    command: "changehop story",
    all: [
      [Play, "Just type “continue”", "The next agent has the goal, what is done and what is left."],
      [History, "Learns the past", "From git, your documents and, if you allow it, old Claude Code chats."],
      [BookOpenText, "One project story", "What was built, what was decided and why, what failed."],
      [Eye, "Marks what is old", "A note is flagged when the code behind it has changed."],
      [Zap, "Short on purpose", "A session starts with under 1,000 tokens, and can ask for more."],
      [FilePen, "Yours to edit", "Search, correct, pin, delete, or take it to another computer."],
    ],
  },
  {
    title: "No surprise in the code",
    text: "When one agent changes something, the others hear about it in time.",
    Drawing: Same,
    command: "changehop pending",
    all: [
      [Radar, "What would break", "APIs, tables, types, packages and variables, before and after."],
      [FileSearch, "File and line", "Frontend calls that no longer match the backend."],
      [BellRing, "Changes nobody reported", "changehop finds what an agent forgot to say."],
      [Users, "One file, two agents", "The second one is stopped once and told why."],
      [Scale, "Contradictions", "Two versions of the same API? You choose one."],
      [Send, "Only who needs it", "Each change goes to the agents whose work it touches."],
      [FolderTree, "A folder for each", "You get a warning when an agent leaves its own."],
      [ListPlus, "Handed over by itself", "At the agent’s next prompt or step, through its own hooks."],
    ],
  },
  {
    title: "Proof, not promises",
    text: "“Done” counts when your own checks say so.",
    Drawing: Receipt,
    command: "changehop receipt",
    all: [
      [ReceiptText, "A receipt", "What you asked, what the agent says, and what is proven."],
      [FlaskConical, "Your own commands", "Tests, build and types, in any language, once you confirm them."],
      [ShieldQuestion, "Work nobody asked for", "Extra files come back to you as a question."],
      [ShieldCheck, "Tests stay tests", "A step ends when an agent removes or weakens one."],
      [Eye, "Says what it can’t see", "Where no check reaches, you read “not proven”."],
      [History, "A timeline to search", "Every change, decision and hand-over, session by session."],
    ],
  },
  {
    title: "Branches that fit",
    text: "Finds what breaks although git sees no conflict.",
    Drawing: Merge,
    command: "npx changehop fit",
    all: [
      [Terminal, "One command", "npx changehop fit. Any git project, nothing to set up."],
      [GitPullRequest, "Pull requests", "One comment on GitHub that names both, and stays up to date."],
      [Braces, "TypeScript and JavaScript", "Routes, fields, imports and shared types."],
      [CodeXml, "Python", "FastAPI routes, classes and imports."],
      [Database, "Database migrations", "SQL, Prisma, Django, Rails and five more."],
      [GitMerge, "OpenAPI files", "Calls that no longer fit what the file promises."],
    ],
  },
  {
    title: "You stay in charge",
    text: "Decide every step, or only the ones that matter.",
    Drawing: Away,
    command: "changehop phone on",
    all: [
      [ToggleRight, "Manual or automatic", "Approve each change, or let the ordinary ones pass."],
      [Hand, "Risky work asks first", "Database, deleting, login, payments, secrets, new packages."],
      [Smartphone, "On your phone", "An alert, then your yes by face, fingerprint or passcode."],
      [AppWindowMac, "A Mac app", "Start a whole job, follow it, approve by fingerprint."],
      [Monitor, "In your browser", "The same review on your own computer, also on Linux."],
      [Undo2, "Stop and undo", "End every run at once, take an automatic yes back."],
      [Puzzle, "Skills", "Suggested from sources you trust, added after your yes."],
      [Stethoscope, "A doctor", "Checks your setup and says how to fix it."],
    ],
  },
];

/** The groups' short names, in the bar above them. */
const NAMES = ["Jobs", "Memory", "Changes", "Proof", "Branches", "Control"];

/**
 * On a wide screen the groups lie on each other like cards: each comes up over the one before. The bar above them
 * says which it is, and Hop stands on its name. On a phone they simply follow each other.
 */
export function Features() {
  const box = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const [now, setNow] = useState(0);
  const [places, setPlaces] = useState<Place[]>(() => NAMES.map((_, i) => spot(60 + 110 * i, 0)));

  useEffect(() => {
    const measure = () => setPlaces([...bar.current!.querySelectorAll<HTMLElement>("button")].map((b) => spot(b.offsetLeft + b.offsetWidth / 2, b.offsetTop)));
    const sized = new ResizeObserver(measure);
    sized.observe(bar.current!);
    return () => sized.disconnect();
  }, []);

  useScroll(box, passing, () => {
    const cards = [...box.current!.querySelectorAll<HTMLElement>(".group")];
    const tops = cards.map((c) => c.getBoundingClientRect().top);
    let current = 0;
    cards.forEach((c, i) => {
      const next = tops[i + 1];
      // How much of this card the next one hides: it goes back as far.
      const hidden = next === undefined ? 0 : clamp(1 - (next - tops[i]!) / c.offsetHeight);
      c.style.setProperty("--hidden", hidden.toFixed(3));
      if (hidden > 0.55) current = i + 1;
    });
    setNow(current);
  });

  const show = (i: number) => {
    const card = box.current!.querySelector<HTMLElement>(".group")!;
    const own = getComputedStyle(box.current!);
    const gap = Number.parseFloat(own.rowGap) || 0;
    const top = box.current!.getBoundingClientRect().top + scrollY + Number.parseFloat(own.paddingTop) + i * (card.offsetHeight + gap);
    scrollTo({ top: top - Number.parseFloat(getComputedStyle(card).top) - i * 5.6 + 1 });
  };

  return (
    <VStack className="stack">
      <nav className="stack-bar needs-js" aria-label="Features" >
        <span className="stack-names" ref={bar}>
          {NAMES.map((name, i) => (
            <button key={name} type="button" aria-current={i === now ? "true" : undefined} onClick={() => show(i)}>
              {name}
            </button>
          ))}
          <VStack className="stage" aria-hidden="true" data-live="">
            <Hop place={places[now]!} jump={now} height={26} seconds={0.45} mood="happy" />
          </VStack>
        </span>
      </nav>
      <VStack className="groups" ref={box}>
        {GROUPS.map(({ title, text, Drawing, command, all }, n) => (
          <VStack key={title} className="group" data-reveal="" style={{ "--n": n } as CSSProperties}>
            <VStack className="thing-world">
              <Land id={`group-${n}`} />
              <Drawing />
            </VStack>
            <VStack className="group-words">
              <Heading level={3}>{title}</Heading>
              <Text as="p" color="secondary">
                {text}
              </Text>
              <ul>
                {all.map(([Icon, name, what], i) => (
                  <li key={name} style={{ "--i": i } as CSSProperties}>
                    <span className="feature-icon">
                      <Icon aria-hidden size={18} strokeWidth={1.75} />
                    </span>
                    <span>
                      <b>{name}</b>
                      <span>{what}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <Command before="Try it" text={command} />
            </VStack>
          </VStack>
        ))}
      </VStack>
    </VStack>
  );
}
