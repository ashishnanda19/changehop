// changehop's logo: Hop's face, one ear already on its way. Every version of it is written by this file:
// the SVG and PNG files beside it, the website's, the dashboard's, and the Mac app's LogoShapes.swift.
//   node brand/make.mjs            write them all (the PNG files need rsvg-convert)
//   app/macos/Tools/icon.sh        then draw the Mac app's icon again
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const COLOURS = { blue: "#2F46D8", skin: "#FFCF4D", pink: "#FF9E8A", ink: "#11131E", white: "#FFFFFF" };

// ---- Shapes, on a field of 100 by 100: a list of [letter, ...points] with M, L, C and Z only.

const K = 0.5523;
const r2 = (n) => Math.round(n * 100) / 100;

const ellipse = (x, y, a, b) => [
  ["M", x - a, y],
  ["C", x - a, y - b * K, x - a * K, y - b, x, y - b],
  ["C", x + a * K, y - b, x + a, y - b * K, x + a, y],
  ["C", x + a, y + b * K, x + a * K, y + b, x, y + b],
  ["C", x - a * K, y + b, x - a, y + b * K, x - a, y],
  ["Z"],
];

/** Every point of a path through `move`. */
const map = (path, move) => path.map(([letter, ...n]) => [letter, ...n.flatMap((_, i) => (i % 2 ? [] : move(n[i], n[i + 1])))]);

/** Round at the top, `height` tall above the point it turns around, and `below` under it. */
function ear({ x, y, width, height, below, angle }) {
  const r = width / 2;
  const top = y - height + r;
  const path = [["M", x - r, y + below], ["L", x - r, top], ["C", x - r, top - r * K, x - r * K, top - r, x, top - r], ["C", x + r * K, top - r, x + r, top - r * K, x + r, top], ["L", x + r, y + below], ["Z"]];
  const [s, c] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
  return map(path, (px, py) => [x + (px - x) * c - (py - y) * s, y + (px - x) * s + (py - y) * c]);
}

const head = (l, r, top, mid, bottom) => {
  const w = r - l;
  return [["M", l, mid], ["C", l, mid - (mid - top) * 0.7, l + w * 0.19, top, 50, top], ["C", r - w * 0.19, top, r, mid - (mid - top) * 0.7, r, mid], ["C", r, bottom - 8, r - w * 0.19, bottom, 50, bottom], ["C", l + w * 0.19, bottom, l, bottom - 8, l, mid], ["Z"]];
};

const LEFT = -4;
const RIGHT = 15;

/** The whole face, from 24 pixels up. */
export const FACE = [
  ["skin", ear({ x: 37.5, y: 48, width: 17, height: 38, below: 4, angle: LEFT })],
  ["skin", ear({ x: 63.5, y: 48, width: 17, height: 38, below: 4, angle: RIGHT })],
  ["pink", ear({ x: 37.5, y: 48, width: 7.2, height: 31, below: 0, angle: LEFT })],
  ["pink", ear({ x: 63.5, y: 48, width: 7.2, height: 31, below: 0, angle: RIGHT })],
  ["skin", head(16, 84, 37.5, 62.5, 88)],
  ["pink", ellipse(23.5, 69, 4.8, 4.8)],
  ["pink", ellipse(76.5, 69, 4.8, 4.8)],
  ["ink", ellipse(37.5, 60.5, 5.2, 6.4)],
  ["ink", ellipse(62.5, 60.5, 5.2, 6.4)],
  ["white", ellipse(39.4, 58.1, 1.9, 1.9)],
  ["white", ellipse(64.4, 58.1, 1.9, 1.9)],
  ["ink", [["M", 42.4, 69], ["C", 44.9, 72.3, 47.5, 72.3, 50, 69], ["C", 52.5, 72.3, 55.1, 72.3, 57.6, 69]], 2.9],
];

const SMALL_EARS = [ear({ x: 36.5, y: 50, width: 20, height: 42, below: 0, angle: LEFT }), ear({ x: 64.5, y: 50, width: 20, height: 42, below: 0, angle: RIGHT })];
const SMALL_HEAD = head(12, 88, 37, 63, 91);
const SMALL_EYES = [ellipse(35, 63, 7, 8.5), ellipse(65, 63, 7, 8.5)];

/** For a browser's tab and other tiny places: ears, head and eyes. */
export const SMALL = [...SMALL_EARS.map((e) => ["skin", e]), ["skin", SMALL_HEAD], ...SMALL_EYES.map((e) => ["ink", e])];

/** One colour, for the menu bar and for print: the eyes are holes. */
export const ONE = { ears: SMALL_EARS, face: [...SMALL_HEAD, ...SMALL_EYES.flat()] };

// ---- SVG

const d = (path) => path.map(([letter, ...n]) => letter + n.map(r2).join(" ")).join("");
const draw = (shapes) => shapes.map(([c, path, line]) => (line ? `<path d="${d(path)}" fill="none" stroke="${COLOURS[c]}" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round"/>` : `<path d="${d(path)}" fill="${COLOURS[c]}"/>`)).join("");
const svg = (box, inside) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${inside}</svg>\n`;
/** On the tile the face stands a little smaller, with even room above and below. */
export const ON_TILE = { scale: 0.88, x: 5.6, y: 7 };
const placed = (shapes) => `<g transform="translate(${ON_TILE.x} ${ON_TILE.y}) scale(${ON_TILE.scale})">${draw(shapes)}</g>`;
const tile = (shapes, corner = 22) => svg("0 0 100 100", `<rect width="100" height="100"${corner ? ` rx="${corner}"` : ""} fill="${COLOURS.blue}"/>${placed(shapes)}`);
const one = (colour) => svg("4 2 92 92", `<g fill="${colour}">${ONE.ears.map((e) => `<path d="${d(e)}"/>`).join("")}<path fill-rule="evenodd" d="${d(ONE.face)}"/></g>`);

/** "changehop" in Geist (SIL Open Font License), weight 650, as outlines, so that no font is needed. */
const WORD = "M30.55 1.2Q22.45 1.2 16.45 -2.25Q10.45 -5.7 7.13 -12Q3.8 -18.3 3.8 -26.75Q3.8 -35.2 7.13 -41.45Q10.45 -47.7 16.45 -51.2Q22.45 -54.7 30.55 -54.7Q37.5 -54.7 42.98 -52.25Q48.45 -49.8 51.88 -45.23Q55.3 -40.65 56.1 -34.15L41.75 -33.45Q41 -38.5 38 -41.1Q35 -43.7 30.55 -43.7Q24.65 -43.7 21.4 -39.23Q18.15 -34.75 18.15 -26.75Q18.15 -18.7 21.4 -14.23Q24.65 -9.75 30.55 -9.75Q35.05 -9.75 38.08 -12.43Q41.1 -15.1 41.75 -20.65L56.1 -20.05Q55.35 -13.55 51.98 -8.78Q48.6 -4 43.13 -1.4Q37.65 1.2 30.55 1.2ZM62.2 0L62.2 -71L76.1 -71L76.1 -41.15L74.3 -41.15Q75.1 -45.8 77.48 -48.78Q79.85 -51.75 83.38 -53.23Q86.9 -54.7 91.1 -54.7Q97.05 -54.7 101.08 -52.13Q105.1 -49.55 107.15 -44.95Q109.2 -40.35 109.2 -34.4L109.2 0L95.3 0L95.3 -31.05Q95.3 -37.3 93.28 -40.43Q91.25 -43.55 86.7 -43.55Q81.8 -43.55 78.95 -40.3Q76.1 -37.05 76.1 -30.7L76.1 0ZM134.75 1.2Q126.4 1.2 121.23 -2.65Q116.05 -6.5 116.05 -13.4Q116.05 -20.4 120.43 -24.28Q124.8 -28.15 133.55 -29.9L151.05 -33.35Q151.05 -38.8 148.57 -41.55Q146.1 -44.3 141.35 -44.3Q136.9 -44.3 134.38 -42.25Q131.85 -40.2 131 -36.3L116.95 -36.95Q118.5 -45.6 124.83 -50.15Q131.15 -54.7 141.35 -54.7Q153.05 -54.7 159 -48.98Q164.95 -43.25 164.95 -32.4L164.95 -13.55Q164.95 -11.35 165.7 -10.58Q166.45 -9.8 167.95 -9.8L169.55 -9.8L169.55 0Q168.9 0.2 167.45 0.35Q166 0.5 164.55 0.5Q161.3 0.5 158.63 -0.58Q155.95 -1.65 154.4 -4.3Q152.85 -6.95 152.85 -11.7L154.05 -10.8Q153.15 -7.25 150.55 -4.53Q147.95 -1.8 143.93 -0.3Q139.9 1.2 134.75 1.2ZM137.85 -8.6Q141.85 -8.6 144.8 -10.18Q147.75 -11.75 149.4 -14.65Q151.05 -17.55 151.05 -21.5L151.05 -24.3L138.05 -21.6Q134.1 -20.8 132.25 -19.1Q130.4 -17.4 130.4 -14.7Q130.4 -11.8 132.32 -10.2Q134.25 -8.6 137.85 -8.6ZM175.15 0L175.15 -53.5L187.7 -53.5L188.25 -38.15L186.55 -38.7Q187.35 -44.5 189.83 -48Q192.3 -51.5 195.95 -53.1Q199.6 -54.7 203.95 -54.7Q209.8 -54.7 213.85 -52.15Q217.9 -49.6 220.03 -45.05Q222.15 -40.5 222.15 -34.4L222.15 0L208.25 0L208.25 -29.85Q208.25 -34.25 207.45 -37.3Q206.65 -40.35 204.73 -41.95Q202.8 -43.55 199.5 -43.55Q194.6 -43.55 191.83 -40.03Q189.05 -36.5 189.05 -29.85L189.05 0ZM255.35 16.2Q248 16.2 242.93 14.3Q237.85 12.4 234.8 8.98Q231.75 5.55 230.55 1.1L244.85 0.1Q245.75 2.9 248.1 4.5Q250.45 6.1 255.35 6.1Q261 6.1 264.02 3.5Q267.05 0.9 267.05 -4.7L267.05 -10.95Q265.15 -7.15 260.95 -4.85Q256.75 -2.55 251.55 -2.55Q244.95 -2.55 239.83 -5.8Q234.7 -9.05 231.83 -14.9Q228.95 -20.75 228.95 -28.55Q228.95 -36.25 231.8 -42.13Q234.65 -48 239.72 -51.35Q244.8 -54.7 251.35 -54.7Q257.2 -54.7 261.33 -52.1Q265.45 -49.5 267.45 -45.2L267.45 -53.5L281.05 -53.5L281.05 -5Q281.05 2 277.83 6.73Q274.6 11.45 268.83 13.83Q263.05 16.2 255.35 16.2ZM255.2 -13.1Q260.65 -13.1 263.88 -17.23Q267.1 -21.35 267.15 -28.65Q267.2 -33.5 265.75 -36.98Q264.3 -40.45 261.6 -42.33Q258.9 -44.2 255.2 -44.2Q249.55 -44.2 246.43 -39.98Q243.3 -35.75 243.3 -28.65Q243.3 -21.5 246.52 -17.3Q249.75 -13.1 255.2 -13.1ZM314.75 1.2Q306.65 1.2 300.67 -2.25Q294.7 -5.7 291.42 -12Q288.15 -18.3 288.15 -26.75Q288.15 -35.2 291.42 -41.45Q294.7 -47.7 300.62 -51.2Q306.55 -54.7 314.55 -54.7Q322.35 -54.7 328.17 -51.25Q334 -47.8 337.17 -41.35Q340.35 -34.9 340.35 -25.9L340.35 -22.95L302.55 -22.95Q302.9 -16.25 306.2 -12.93Q309.5 -9.6 314.95 -9.6Q319 -9.6 321.7 -11.38Q324.4 -13.15 325.5 -16.55L339.6 -15.7Q337.45 -7.8 330.83 -3.3Q324.2 1.2 314.75 1.2ZM302.55 -31.85L326.05 -31.85Q325.7 -38.05 322.58 -41.08Q319.45 -44.1 314.55 -44.1Q309.65 -44.1 306.45 -40.93Q303.25 -37.75 302.55 -31.85ZM347.45 0L347.45 -71L361.35 -71L361.35 -41.15L359.55 -41.15Q360.35 -45.8 362.73 -48.78Q365.1 -51.75 368.63 -53.23Q372.15 -54.7 376.35 -54.7Q382.3 -54.7 386.33 -52.13Q390.35 -49.55 392.4 -44.95Q394.45 -40.35 394.45 -34.4L394.45 0L380.55 0L380.55 -31.05Q380.55 -37.3 378.53 -40.43Q376.5 -43.55 371.95 -43.55Q367.05 -43.55 364.2 -40.3Q361.35 -37.05 361.35 -30.7L361.35 0ZM428 1.2Q419.95 1.2 413.93 -2.25Q407.9 -5.7 404.58 -12Q401.25 -18.3 401.25 -26.75Q401.25 -35.25 404.58 -41.5Q407.9 -47.75 413.93 -51.23Q419.95 -54.7 428 -54.7Q436.05 -54.7 442.05 -51.23Q448.05 -47.75 451.38 -41.5Q454.7 -35.25 454.7 -26.75Q454.7 -18.3 451.38 -12Q448.05 -5.7 442.05 -2.25Q436.05 1.2 428 1.2ZM428 -9.75Q433.9 -9.75 437.13 -14.23Q440.35 -18.7 440.35 -26.75Q440.35 -34.75 437.13 -39.25Q433.9 -43.75 428 -43.75Q422.1 -43.75 418.85 -39.25Q415.6 -34.75 415.6 -26.75Q415.6 -18.7 418.85 -14.23Q422.1 -9.75 428 -9.75ZM461.8 15L461.8 -53.5L475.15 -53.5L475.45 -42.15L474.2 -42.7Q476.2 -48.55 480.73 -51.63Q485.25 -54.7 491.3 -54.7Q498.85 -54.7 503.88 -50.95Q508.9 -47.2 511.43 -40.88Q513.95 -34.55 513.95 -26.75Q513.95 -19 511.4 -12.65Q508.85 -6.3 503.8 -2.55Q498.75 1.2 491.2 1.2Q487.25 1.2 483.83 -0.23Q480.4 -1.65 477.95 -4.25Q475.5 -6.85 474.45 -10.4L475.7 -11.3L475.7 15ZM487.65 -9.75Q493.2 -9.75 496.4 -14.28Q499.6 -18.8 499.6 -26.75Q499.6 -34.7 496.4 -39.23Q493.2 -43.75 487.65 -43.75Q483.95 -43.75 481.28 -41.85Q478.6 -39.95 477.15 -36.15Q475.7 -32.35 475.7 -26.75Q475.7 -21.15 477.13 -17.35Q478.55 -13.55 481.25 -11.65Q483.95 -9.75 487.65 -9.75Z";
const lockup = (colour) => svg("14 4 446 90", `${draw(FACE)}<path transform="translate(95 76) scale(.7)" d="${WORD}" fill="${colour}"/>`);

// ---- Swift

const point = (x, y) => `CGPoint(x: ${r2(x)}, y: ${r2(y)})`;
const swiftPath = (path) =>
  `Path { p in ${path
    .map(([letter, ...n]) => (letter === "M" ? `p.move(to: ${point(n[0], n[1])})` : letter === "L" ? `p.addLine(to: ${point(n[0], n[1])})` : letter === "C" ? `p.addCurve(to: ${point(n[4], n[5])}, control1: ${point(n[0], n[1])}, control2: ${point(n[2], n[3])})` : "p.closeSubpath()"))
    .join("; ")} }`;
const swiftList = (name, shapes) => `    static let ${name}: [Piece] = [\n${shapes.map(([c, path, line]) => `        Piece(.${c}, ${line ?? 0}, ${swiftPath(path)}),`).join("\n")}\n    ]\n`;
const swift = () => `// Written by brand/make.mjs. Do not edit: change it there.
import SwiftUI

extension Logo {
    enum Ink { case skin, pink, ink, white }

    /// One shape on a field of 100 by 100: filled, or a line when it has a width.
    struct Piece {
        let ink: Ink, line: CGFloat, path: Path
        init(_ ink: Ink, _ line: CGFloat, _ path: Path) { (self.ink, self.line, self.path) = (ink, line, path) }
    }

${swiftList("face", FACE)}
${swiftList("small", SMALL)}
    /// One colour: the ears, then the head with holes for eyes (even-odd).
    static let ears: [Path] = [
${ONE.ears.map((e) => `        ${swiftPath(e)},`).join("\n")}
    ]
    static let head = ${swiftPath(ONE.face)}

    static let onTile: (scale: CGFloat, x: CGFloat, y: CGFloat) = (scale: ${ON_TILE.scale}, x: ${ON_TILE.x}, y: ${ON_TILE.y})
}
`;

/** Every written file but the PNG ones. test/logo.test.ts compares them with what is in the repository. */
export const files = () => ({
  "brand/changehop-logo.svg": tile(FACE),
  "brand/changehop-logo-small.svg": tile(SMALL),
  "brand/changehop-logo-square.svg": tile(FACE, 0),
  "brand/changehop-face.svg": svg("6 2 88 88", draw(FACE)),
  "brand/changehop-one-colour-black.svg": one("#000000"),
  "brand/changehop-one-colour-white.svg": one("#FFFFFF"),
  "brand/changehop-with-name.svg": lockup(COLOURS.ink),
  "brand/changehop-with-name-on-dark.svg": lockup(COLOURS.white),
  ...(existsSync(join(root, "site")) && {
    "site/src/icon.svg": tile(SMALL),
    "site/public/hop.svg": svg("6 2 88 88", draw(FACE)),
    "site/src/logos/changehop.svg": tile(FACE),
    "site/src/logos/changehop-face.svg": svg("6 2 88 88", draw(FACE)),
  }),
  "assets/dashboard/logo.svg": tile(FACE),
  "app/macos/Sources/Changehop/LogoShapes.swift": swift(),
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, text] of Object.entries(files())) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const png = (from, to, ...size) => execFileSync("rsvg-convert", [...size, join(root, "brand", `${from}.svg`), "-o", join(root, "brand", `${to}.png`)]);
  png("changehop-logo", "changehop-logo-1024", "-w", "1024");
  png("changehop-logo-square", "changehop-logo-square-1024", "-w", "1024");
  png("changehop-face", "changehop-face-1024", "-w", "1024");
  png("changehop-with-name", "changehop-with-name-1600", "-w", "1600");
  png("changehop-with-name-on-dark", "changehop-with-name-on-dark-1600", "-w", "1600");
  console.log(`Wrote ${Object.keys(files()).length} files and 5 pictures.`);
}
