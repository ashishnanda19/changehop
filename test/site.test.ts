/** Phase 15: what the website says about the download has to be true. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS, RELEASE, megabytes } from "../site/src/facts.js";

const site = join(import.meta.dirname, "..", "site");
const root = JSON.parse(readFileSync(join(site, "..", "package.json"), "utf8")) as { version: string; engines: { node: string } };

describe("the website", () => {
  it("offers a disk image of a released version, from this project's own release page", () => {
    expect(RELEASE.dmg).toBe(`https://github.com/ashishnanda19/changehop/releases/download/v${RELEASE.version}/changehop-${RELEASE.version}.dmg`);
    expect(RELEASE.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(RELEASE.bytes).toBeGreaterThan(1_000_000);
    // The site may lag behind a version that is being prepared, and is never ahead of it.
    expect(RELEASE.version.localeCompare(root.version, "en", { numeric: true })).toBeLessThanOrEqual(0);
  });

  it("asks for the Node version that changehop asks for", () => {
    expect(root.engines.node).toContain(RELEASE.node);
  });

  it("says how large the download is in plain numbers", () => {
    expect(megabytes(3_026_829)).toBe("3 MB");
    expect(megabytes(12_400_000)).toBe("12 MB");
  });

  it("calls an agent tested only if the README does not call it untested", () => {
    expect(AGENTS.filter((a) => a.tested).map((a) => a.name)).toEqual(["Claude Code", "Antigravity"]);
    expect(AGENTS.find((a) => a.name === "Codex")?.tested).toBe(false);
  });

  it("is what Vercel builds, not the program", () => {
    const vercel = JSON.parse(readFileSync(join(site, "..", "vercel.json"), "utf8")) as Record<string, string>;
    // Without a name, Vercel finds Express among the test packages and answers every wrong address with the front page.
    expect(vercel.framework).toBe("vite");
    expect(vercel.outputDirectory).toBe("site/dist");
    expect(vercel.buildCommand).toBe("npm --prefix site run build");
    expect(vercel.installCommand).toContain("npm --prefix site ci");
  });

  it("has a picture for shared links, of the size it says, and a page for wrong addresses", () => {
    const html = readFileSync(join(site, "index.html"), "utf8");
    const address = /rel="canonical" href="([^"]+)"/.exec(html)![1]!;
    expect(html).toContain(`property="og:url" content="${address}"`);
    expect(html).toContain(`property="og:image" content="${address}share.png"`);
    const png = readFileSync(join(site, "public", "share.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(png.length).toBeLessThan(600_000);
    expect(readFileSync(join(site, "public", "404.html"), "utf8")).toContain("Page not found");
  });

  it("loads nothing from other servers", () => {
    const html = readFileSync(join(site, "index.html"), "utf8");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("default-src 'none'");
    // The canonical address is only said, not loaded.
    expect(html.replace(/<link rel="canonical"[^>]+>/, "")).not.toMatch(/<(script|link|img)[^>]+(src|href)="https?:/);
    const files = readdirSync(join(site, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|css)$/.test(f) && !f.startsWith("theme"));
    for (const file of files) expect(readFileSync(join(site, "src", file), "utf8"), file).not.toMatch(/url\(["']?https?:|@import|fetch\(|localStorage|document\.cookie/);
  });

  it("keeps the badges of the sites that list it in the page itself, as plain pictures", () => {
    const page = readFileSync(join(site, "src", "Page.tsx"), "utf8");
    expect(page).not.toMatch(/src[=:] ?"https?:/);
    for (const name of ["macbase", "macapp-directory", "builtbyindies"]) {
      expect(page).toContain(`./badges/${name}.svg`);
      expect(readFileSync(join(site, "src", "badges", `${name}.svg`), "utf8")).not.toMatch(/<script|<foreignObject|\son\w+=|(href|src)="https?:|url\(["']?https?:/i);
    }
  });

  it("shows no photograph and no screen of the app: everything is drawn in the page", () => {
    expect(existsSync(join(site, "src", "pictures"))).toBe(false);
    expect(readdirSync(join(site, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.(png|jpe?g|webp|avif|gif|mp4)$/.test(f))).toEqual([]);
  });

  it("calls no agent tested on the page that is not", () => {
    const page = readFileSync(join(site, "src", "Page.tsx"), "utf8");
    expect(page).toContain("Codex and other MCP agents have not been tried with a real project yet");
    expect(page).not.toMatch(/\bTested\b/);
    expect(page).not.toContain("belong to their makers");
  });

  it("draws the app's first window with the steps that the app really has", () => {
    const app = readFileSync(join(site, "..", "app", "macos", "Sources", "Changehop", "FirstRunScreen.swift"), "utf8");
    const titles = [...app.matchAll(/case \.\w+: "([^"]+)"/g)].map((m) => m[1]);
    const steps = readFileSync(join(site, "src", "Steps.tsx"), "utf8");
    expect(titles).toHaveLength(5);
    expect(steps).toContain(`const ROWS = ${JSON.stringify(titles).replaceAll(",", ", ")}`);
    expect(app).toContain('"Set up changehop"');
    expect(steps).toContain("Set up changehop");
  });

  it("says the same first sentence as the README: what breaks, not memory", () => {
    const first = "Stop your AI agents from breaking each other’s code";
    expect(readFileSync(join(site, "src", "Page.tsx"), "utf8")).toContain(`const TITLE = "${first}"`);
    expect(readFileSync(join(site, "..", "README.md"), "utf8")).toContain(`**${first.replace("’", "'")}.**`);
    expect(readFileSync(join(site, "index.html"), "utf8")).toContain(`content="${first}"`);
  });

  it("gives the install command that the README gives, and does not offer it for Windows", () => {
    const page = readFileSync(join(site, "src", "Page.tsx"), "utf8");
    expect(readFileSync(join(site, "..", "README.md"), "utf8")).toContain("npm install -g changehop");
    expect(page).toContain('"npm install -g changehop"');
    expect(page).toContain("Linux or Mac");
    expect(page).toContain("Windows is not supported");
  });

  it("shows every agent with its maker's own logo, and says where each is from", () => {
    const list = readFileSync(join(site, "art", "PICTURES.md"), "utf8");
    for (const { id, name } of AGENTS) {
      const file = join(site, "src", "logos", `${id}.svg`);
      expect(existsSync(file), name).toBe(true);
      expect(readFileSync(file, "utf8"), name).not.toMatch(/<script|on\w+=|https?:\/\/(?!www\.w3\.org)/);
      expect(list, name).toContain(`| ${id} |`);
    }
    expect(list).toMatch(/not connected/);
  });
});
