/**
 * A QR code for the terminal (Phase 26), so that nobody types a long link on
 * a phone. Only what a link needs: bytes, the lowest error correction,
 * versions 1 to 9 (230 characters). ISO/IEC 18004.
 */
import { BridgeError } from "../core/errors.js";

/** For each version: data codewords per block, blocks, error correction codewords per block, where the small squares are. */
const VERSIONS: Array<[data: number, blocks: number, ec: number, align: number[]]> = [
  [19, 1, 7, []], [34, 1, 10, [6, 18]], [55, 1, 15, [6, 22]], [80, 1, 20, [6, 26]], [108, 1, 26, [6, 30]],
  [68, 2, 18, [6, 34]], [78, 2, 20, [6, 22, 38]], [97, 2, 24, [6, 24, 42]], [116, 2, 30, [6, 26, 46]],
];

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

/** Reed-Solomon: what is left of the data divided by the generator. */
function correction(data: number[], n: number): number[] {
  let generator = [1];
  for (let i = 0; i < n; i++) generator = [...generator, 0].map((c, k) => c ^ times(generator[k - 1] ?? 0, EXP[i]!));
  const rest = [...data, ...Array<number>(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rest[i]!;
    if (f) generator.forEach((g, k) => (rest[i + k]! ^= times(g, f)));
  }
  return rest.slice(data.length);
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function codewords(text: Buffer, [data, blocks, ec]: (typeof VERSIONS)[number]): number[] {
  const bits = [0, 1, 0, 0, ...[...Buffer.from([text.length]), ...text].flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1)), 0, 0, 0, 0];
  const all = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((n, b) => n * 2 + b, 0)).slice(0, data * blocks);
  for (let pad = 0xec; all.length < data * blocks; pad ^= 0xec ^ 0x11) all.push(pad);
  const parts = Array.from({ length: blocks }, (_, i) => all.slice(i * data, (i + 1) * data));
  const mixed = (rows: number[][]) => rows[0]!.flatMap((_, i) => rows.map((r) => r[i]!));
  return [...mixed(parts), ...mixed(parts.map((p) => correction(p, ec)))];
}

/** What a reader has trouble with: long runs, blocks of one colour, shapes like the big squares, too much of one colour. */
function trouble(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  let dark = 0;
  for (const line of [...m, ...m.map((_, c) => m.map((row) => row[c]!))]) {
    const s = line.map(Number).join("");
    for (const run of s.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
    for (let i = 0; i + 11 <= n; i++) if (["10111010000", "00001011101"].includes(s.slice(i, i + 11))) score += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (m[r]![c]) dark++;
    if (r + 1 < n && c + 1 < n && m[r]![c] === m[r]![c + 1] && m[r]![c] === m[r + 1]![c] && m[r]![c] === m[r + 1]![c + 1]) score += 3;
  }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** true is dark. */
export function qr(text: string): boolean[][] {
  const data = Buffer.from(text, "utf8");
  const v = VERSIONS.findIndex(([d, blocks]) => data.length <= d * blocks - 2);
  if (v < 0) throw new BridgeError("The address of the page is too long for a QR code.", "Use a shorter one with `changehop phone on --address`.");
  const n = 21 + v * 4;
  const align = VERSIONS[v]![3];
  const m = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const put = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    m[r]![c] = dark;
    fixed[r]![c] = true;
  };
  for (const [r0, c0] of [[3, 3], [3, n - 4], [n - 4, 3]] as const) for (let r = -4; r <= 4; r++) for (let c = -4; c <= 4; c++) put(r0 + r, c0 + c, ![2, 4].includes(Math.max(Math.abs(r), Math.abs(c))));
  for (let i = 8; i < n - 8; i++) (put(6, i, i % 2 === 0), put(i, 6, i % 2 === 0));
  for (const r0 of align) for (const c0 of align) {
    if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === n - 7) || (r0 === n - 7 && c0 === 6)) continue;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) put(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }
  const format = (mask: number) => {
    // 01: the lowest error correction.
    const five = (1 << 3) | mask;
    let rest = five << 10;
    for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0x537 << (i - 10);
    const bits = ((five << 10) | rest) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = ((bits >> i) & 1) === 1;
      put(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, dark);
      put(8, i < 8 ? n - 1 - i : i === 8 ? 7 : 14 - i, dark);
    }
    put(n - 8, 8, true);
  };
  format(0);
  if (v >= 6) {
    let rest = (v + 1) << 12;
    for (let i = 17; i >= 12; i--) if ((rest >> i) & 1) rest ^= 0x1f25 << (i - 12);
    const bits = ((v + 1) << 12) | rest;
    for (let i = 0; i < 18; i++) for (const [r, c] of [[Math.floor(i / 3), n - 11 + (i % 3)], [n - 11 + (i % 3), Math.floor(i / 3)]] as const) put(r, c, ((bits >> i) & 1) === 1);
  }
  const stream = codewords(data, VERSIONS[v]!).flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => ((b >> i) & 1) === 1));
  let at = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let k = 0; k < n; k++) for (const c of [right, right - 1]) {
      const r = up ? n - 1 - k : k;
      if (!fixed[r]![c]) m[r]![c] = stream[at++] ?? false;
    }
  }
  const flip = (mask: number) => m.forEach((row, r) => row.forEach((dark, c) => fixed[r]![c] || (row[c] = dark !== MASKS[mask]!(r, c))));
  let best = { mask: 0, score: Infinity };
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const score = trouble(m);
    if (score < best.score) best = { mask, score };
    flip(mask);
  }
  flip(best.mask);
  format(best.mask);
  return m;
}

/** Two rows in one line of text, black on white whatever the terminal's colours are, with the white edge a reader needs. */
export function qrText(text: string): string {
  const m = qr(text);
  const at = (r: number, c: number) => m[r]?.[c] ?? false;
  const lines: string[] = [];
  for (let r = -4; r < m.length + 4; r += 2) {
    let line = "";
    for (let c = -4; c < m.length + 4; c++) line += at(r, c) ? (at(r + 1, c) ? "█" : "▀") : at(r + 1, c) ? "▄" : " ";
    lines.push(`\x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return lines.join("\n");
}
