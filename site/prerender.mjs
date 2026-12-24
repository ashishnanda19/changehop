/** Writes the finished page into dist/index.html, so that it can be read without JavaScript. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { render } = await import(join(here, ".server", "server.js"));
const file = join(here, "dist", "index.html");
const page = readFileSync(file, "utf8");
if (!page.includes("<!--page-->")) throw new Error("dist/index.html has no place for the page.");
writeFileSync(file, page.replace("<!--page-->", () => render()));
rmSync(join(here, ".server"), { recursive: true });
console.log("Wrote dist/index.html with the whole page in it.");
