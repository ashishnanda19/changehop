/** changehop's own marks, and the agents' logos. Where the logos are from: art/PICTURES.md. */
import antigravity from "./logos/antigravity.svg";
import face from "./logos/changehop-face.svg";
import logo from "./logos/changehop.svg";
import claudeCode from "./logos/claude-code.svg";
import codex from "./logos/codex.svg";
import cursor from "./logos/cursor.svg";
import ts from "./logos/file-ts.svg";
import tsx from "./logos/file-tsx.svg";
import other from "./logos/other.svg";

/** changehop's logo: Hop's face, on its blue tile, or bare where the page itself is blue. Drawn by brand/make.mjs. */
export const Logo = ({ isBare = false }: { isBare?: boolean }) => <img className="logo" src={isBare ? face : logo} width={28} height={28} alt="" />;

/** The project's memory: a wall of squares, everything that was sent, and the change that joins it now. */
export function MemoryMark() {
  return (
    <svg className="memory-mark" viewBox="0 0 100 100" aria-hidden="true">
      <rect className="logo-tile" width="100" height="100" rx="22" />
      {[70, 47, 24].flatMap((y, row) => [19, 42, 65].map((x, col) => (row === 2 && col > 0 ? null : <rect key={`${x} ${y}`} className="logo-ink" x={x} y={y - 7} width="17" height="17" rx="4" />)))}
      <path className="memory-way" d="M50.5 26C53 12 71 10 73.5 24" />
      <circle className="memory-new" cx="73.5" cy="27" r="9" />
    </svg>
  );
}

/** How large each logo stands on its white tile of 40, so that they look equally large. */
const LOGOS: Record<string, [file: string, size: number]> = {
  "claude-code": [claudeCode, 27],
  antigravity: [antigravity, 30],
  cursor: [cursor, 25],
  codex: [codex, 38],
  other: [other, 23],
};

export const AgentMark = ({ id }: { id: string }) => {
  const [file, size] = LOGOS[id] ?? LOGOS.other!;
  return (
    <svg className="agent-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect className="agent-back" x="0.5" y="0.5" width="39" height="39" rx="10.5" />
      <image href={file} x={20 - size / 2} y={20 - size / 2} width={size} height={size} />
    </svg>
  );
};

/** The logo that an editor shows beside a file's name. */
export const FileMark = ({ name }: { name: string }) => (
  <svg className="file-mark" viewBox="0 0 24 24" aria-hidden="true">
    <image href={name.endsWith(".tsx") ? tsx : ts} width="24" height="24" />
  </svg>
);
