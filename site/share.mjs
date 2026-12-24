/** Draws public/share.png, the picture that shows when somebody shares the page's address: node share.mjs */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const data = (file, type) => `data:${type};base64,${readFileSync(new URL(file, import.meta.url)).toString("base64")}`;
const font = data("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2", "font/woff2");
const mono = data("node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2", "font/woff2");
const face = data("src/logos/changehop-face.svg", "image/svg+xml");
const stars = Array.from({ length: 46 }, (_, i) => `<circle cx="${(i * 397) % 1200}" cy="${(i * 211) % 400}" r="${1 + (i % 3) * 0.6}" opacity="${0.25 + (i % 4) * 0.15}"/>`).join("");

const page = `<!doctype html><style>
@font-face { font-family: G; src: url(${font}); font-weight: 100 900 }
@font-face { font-family: M; src: url(${mono}); font-weight: 100 900 }
* { margin: 0; box-sizing: border-box }
body { position: relative; width: 1200px; height: 630px; overflow: hidden; color: #fff; font-family: G;
  background: radial-gradient(circle at 975px 385px, #ffe2a8 0, #ffd98a66 130px, #5b78ff44 270px, transparent 420px), linear-gradient(#17248f, #2f46d8 55%, #3a5bff) }
svg { position: absolute; inset: 0 }
.brand { position: absolute; left: 72px; top: 60px; font-size: 38px; font-weight: 600; letter-spacing: -.03em }
h1 { position: absolute; left: 72px; top: 168px; width: 760px; font-size: 80px; font-weight: 550; line-height: 1.04; letter-spacing: -.045em }
p { position: absolute; left: 72px; top: 505px; padding: 16px 24px; font: 500 28px M; letter-spacing: -.02em; background: #0b1560b0; border-radius: 14px }
.hop { position: absolute; left: 800px; top: 160px; width: 350px }
</style>
<svg viewBox="0 0 1200 630"><g fill="#fff">${stars}</g></svg>
<img class="hop" src="${face}">
<svg viewBox="0 0 1200 630"><path fill="#2a3fce" d="M0 520C190 440 330 560 560 520S930 455 1200 520V630H0Z"/><path fill="#1c2ca3" d="M0 575C260 520 420 610 700 580S1050 540 1200 580V630H0Z"/></svg>
<div class="brand">changehop</div>
<h1>Stop your AI agents from breaking each other’s code</h1>
<p>npm install -g changehop</p>`;

const browser = await chromium.launch({ channel: "chrome" });
const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await tab.setContent(page);
await tab.evaluate(() => document.fonts.ready);
await tab.screenshot({ path: new URL("public/share.png", import.meta.url).pathname });
await browser.close();
console.log("Wrote public/share.png");
