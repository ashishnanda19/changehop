/** The drawings: the logo, a change (a circle waits, a square was sent), and the agents. */
import type { Agent, Card } from "./types";
import { statusLine } from "./words";

export function Logo({ isLarge = false }: { isLarge?: boolean }) {
  return (
    <svg className={isLarge ? "logo logo-large" : "logo"} viewBox="0 0 100 100" aria-hidden="true">
      <rect className="logo-tile" width="100" height="100" rx="22" />
      <path className="logo-arc" d="M26 51C28 18 70 10 73 36" />
      <path className="logo-ink" d="M74.6 50L62 37.3L84 34.7Z" />
      <circle className="logo-ink" cx="26" cy="73" r="10" />
      <rect className="logo-ink" x="62" y="62" width="23" height="23" rx="5" />
    </svg>
  );
}

type Marked = Pick<Card, "id" | "breaking" | "status"> & { approvalProblem?: string | null };

/** A change's own mark, inside another drawing or on its own. */
export function ChangeShape({ change, sent = false, x = 20, y = 20 }: { change: Marked; sent?: boolean; x?: number; y?: number }) {
  const state = sent ? "sent" : statusLine(change);
  const tone = state === "waiting" ? (change.breaking ? "mark-breaking" : "mark-waiting") : state === "sent" ? "mark-sent" : "mark-closed";
  return (
    <g className={`mark ${tone}`} transform={`translate(${x} ${y})`}>
      {state === "waiting" ? <circle r="18" /> : <rect className="mark-back" x="-16" y="-16" width="32" height="32" rx="7" />}
      {state !== "waiting" && <rect className="mark-face" x="-16" y="-16" width="32" height="32" rx="7" />}
      <text className={change.id.length > 3 ? "mark-small" : undefined} textAnchor="middle" dominantBaseline="central">
        {change.id}
      </text>
    </g>
  );
}

export const ChangeMark = ({ change }: { change: Marked }) => (
  <svg className="change-mark" viewBox="0 0 40 40" aria-hidden="true">
    <ChangeShape change={change} />
  </svg>
);

const DRAWN: Record<string, string> = {
  "claude-code": "M5.5 7.5L10 12L5.5 16.5M13 16.5H18.5",
  cursor: "M8.5 4.5C10.5 4.5 12 5.5 12 7.3C12 5.5 13.5 4.5 15.5 4.5M12 7.3V16.7M8.5 19.5C10.5 19.5 12 18.5 12 16.7C12 18.5 13.5 19.5 15.5 19.5",
  antigravity: "M15.7 8.2A3.7 3.7 0 1 1 8.3 8.2A3.7 3.7 0 1 1 15.7 8.2M6.5 18.5H17.5M9.5 15.2H14.5",
  codex: "M9 6.5L4 12L9 17.5M15 6.5L20 12L15 17.5",
};

/** Drawn for changehop, as in the Mac app: not the makers' logos. */
export function AgentMark({ agent, isLarge = false }: { agent: Agent; isLarge?: boolean }) {
  const path = DRAWN[agent.id];
  return (
    <svg className={`agent-mark agent-${path ? agent.id : "other"}${isLarge ? " is-large" : ""}`} viewBox="0 0 40 40" aria-hidden="true">
      <rect className="agent-back" width="40" height="40" rx="11" />
      {path ? (
        <path className="agent-line" transform="translate(8 8)" d={path} />
      ) : (
        <text className="agent-letter" x="20" y="20" textAnchor="middle" dominantBaseline="central">
          {agent.name.charAt(0).toUpperCase()}
        </text>
      )}
    </svg>
  );
}
