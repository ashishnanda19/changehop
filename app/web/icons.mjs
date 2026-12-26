// Draws the phone's icons from src/icon.svg. Usage: node icons.mjs. Phones round the corners themselves.
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const svg = readFileSync(new URL("src/icon.svg", import.meta.url), "utf8").replace('rx="22" fill="#2f46d8"', 'fill="#2f46d8"');
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
for (const size of [180, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  // Room around the drawing: Android cuts icons to its own shape.
  await page.setContent(`<style>body{margin:0;background:#2f46d8}svg{display:block;width:100vw;height:100vh;transform:scale(.84)}</style>${svg}`);
  await page.screenshot({ path: new URL(`public/phone-icon-${size}.png`, import.meta.url).pathname });
}
await browser.close();
