/** Looks at the built page in a real Chrome: `npm run build && npm run check`. Needs Google Chrome. */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({ preview: { port: 0 }, logLevel: "silent" });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: "chrome" });
let failed = 0;
const ok = (what, yes, more = "") => {
  if (!yes) failed++;
  console.log(`${yes ? "ok  " : "FAIL"} ${what}${yes || !more ? "" : `: ${more}`}`);
};

// Five pages at a time: with all of them at once the computer is so busy that moments are missed.
const gate = (free) => {
  const waiting = [];
  return { enter: () => (free > 0 ? void free-- : new Promise((go) => waiting.push(go))), leave: () => (waiting.length ? waiting.shift()() : free++) };
};
const moving = gate(5);
// Pages where nothing moves cannot miss a moment, so they need not wait for the others.
const resting = gate(2);

async function open(options, name, { enter, leave } = moving) {
  await enter();
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const said = [];
  const outside = [];
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && said.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => said.push(e.message.slice(0, 300)));
  page.on("request", (r) => !r.url().startsWith(url) && outside.push(r.url()));
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(600);
  return { context, page, done: async () => { ok(`${name}: no errors`, said.length === 0, said.join(" | ")); ok(`${name}: nothing from other servers`, outside.length === 0, outside.join(" ")); await context.close(); leave(); } };
}

const beat = async (page) => Number(await page.locator(".flow").getAttribute("data-beat"));
const until = (page, n) => page.waitForFunction((n) => document.querySelector(".flow").dataset.beat === String(n), n, { timeout: 12000 });
/** Where Hop's feet are, and the top of what Hop should stand on. */
const stands = (page, on) => page.evaluate((on) => {
  const box = (e) => e.getBoundingClientRect();
  const hop = box([...document.querySelectorAll(".flow .hop:not([data-hidden]) .hop-air")].at(-1));
  const under = box(document.querySelector(on));
  return Math.abs(hop.bottom - under.top) < 8 && hop.left > under.left - 30 && hop.right < under.right + 30;
}, on);
/** Is all of this true at one moment of beat `n`? Asked inside the page, because a beat can be shorter than a few questions. */
const during = (page, n, want) => page.waitForFunction(([n, want]) => {
  const flow = document.querySelector(".flow");
  if (flow.dataset.beat !== String(n)) return false;
  const box = (e) => e.getBoundingClientRect();
  const [hop, under] = [box([...flow.querySelectorAll(".hop:not([data-hidden]) .hop-air")].at(-1)), box(flow.querySelector(want.on))];
  const stands = Math.abs(hop.bottom - under.top) < 8 && hop.left > under.left - 30 && hop.right < under.right + 30;
  const says = [...flow.querySelectorAll(".gate-says")].map((e) => e.innerText).join(" | ");
  return stands && says === want.says && flow.querySelectorAll(".worker[data-knows]").length === want.done && !!flow.querySelector(".gate[data-yes]") && !!flow.querySelector(".rests[data-asleep]");
}, [n, want], { timeout: 12000 }).then(() => true, () => false);
const workflow = (width, height) => (async () => {
  const name = `the workflow at ${width}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  if (width < 1000) await page.locator(".flow").evaluate((e) => scrollTo({ top: e.getBoundingClientRect().top - 80, behavior: "instant" }));
  await page.locator(".flow-steps button").first().evaluate((e) => e.click());
  await page.waitForTimeout(700);
  const done_ = () => page.locator(".worker[data-knows]").count();
  const says = () => page.locator(".gate-says").allInnerTexts().then((all) => all.join(" | "));
  const start = [await beat(page), await page.locator(".gate[data-yes]").count(), await stands(page, ".gate"), await says()];
  ok(`${name}: begins with the plan, nobody has said yes`, start.join(" ") === "0 0 true Claude Code | Codex | Cursor | Antigravity", start.join(" "));
  ok(`${name}: after your yes the first agent builds, and you sleep`, await during(page, 3, { on: ".worker .tile", says: "Building | Codex | Cursor | Antigravity", done: 0 }));
  ok(`${name}: Hop is back on changehop's card, and one part is checked`, await during(page, 5, { on: ".gate", says: "Tests pass | Codex | Cursor | Antigravity", done: 1 }));
  // The card gives in when Hop lands on it. It must not come in anew afterwards.
  await until(page, 6);
  await page.waitForTimeout(150);
  ok(`${name}: the card stays where it is`, await page.locator(".gate").evaluate((e) => getComputedStyle(e).opacity === "1" && getComputedStyle(e).scale === "none"));
  await until(page, 13);
  ok(`${name}: a test fails, so it is not done`, (await says()) === "Tests pass | Tests pass | 1 test fails | Antigravity" && (await done_()) === 2 && (await page.locator(".gate[data-done]").count()) === 0);
  await until(page, 22);
  await page.waitForTimeout(700);
  ok(`${name}: it is done, and you are back`, (await says()) === "Tests pass | Tests pass | Tests pass | Tests pass" && (await done_()) === 4 && (await stands(page, ".gate")) && (await page.locator(".you[data-here]").count()) === 1);
  await page.getByRole("button", { name: "Pause animations" }).evaluate((e) => e.click());
  await page.waitForTimeout(300);
  const at = await beat(page);
  await page.waitForTimeout(4500);
  ok(`${name}: pause stops it`, (await beat(page)) === at && (await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a instanceof CSSAnimation).length)) === 0);
  const third = page.locator(".flow-steps button").nth(2);
  await third.focus();
  await page.keyboard.press("Enter");
  ok(`${name}: a step opens by keyboard, also when paused`, (await beat(page)) === 12 && (await third.getAttribute("aria-current")) === "step");
  await done();
})();

// These two look at moments, so they run before the others make the computer busy.
await Promise.all([workflow(1440, 900), workflow(390, 1000)]);

const sizes = [[320, 640], [390, 844], [768, 1024], [1280, 800], [1920, 1080]].map(async ([width, height]) => {
  const { page, done } = await open({ viewport: { width, height }, reducedMotion: "reduce" }, `${width}`, resting);
  const seen = await page.evaluate(() => {
    const edge = document.documentElement.clientWidth;
    const shown = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).position !== "absolute";
    const over = [...document.querySelectorAll("main *, footer *, header *")].filter((e) => shown(e) && !e.closest("svg, .thing:not(:first-child)") && (e.getBoundingClientRect().right > edge + 1 || e.getBoundingClientRect().left < -1)).map((e) => e.className || e.tagName);
    // Words that are cut off, or lines of code that do not fit into their box.
    const cut = [...document.querySelectorAll("header *, main *")].filter((e) => shown(e) && ["ellipsis", "clip"].includes(getComputedStyle(e).textOverflow) && getComputedStyle(e).overflowX !== "visible" && e.children.length === 0 && e.textContent && !e.closest("pre")).filter((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width > e.getBoundingClientRect().width + 0.05 && e.getBoundingClientRect().width > 2; }).map((e) => e.textContent.slice(0, 40));
    const hero = document.querySelector(".hero").getBoundingClientRect();
    // Nothing as wide as the page may have a ground that is not blue.
    const white = [...document.querySelectorAll("html, body, body *")].filter((e) => e.getBoundingClientRect().width >= edge * 0.9 && !e.closest("svg")).filter((e) => { const g = document.createElement("canvas").getContext("2d"); g.fillStyle = getComputedStyle(e).backgroundColor; g.fillRect(0, 0, 1, 1); const [r, , b, a] = g.getImageData(0, 0, 1, 1).data; return a > 40 && b < r * 1.6; }).map((e) => e.className || e.tagName);
    return { white, pause: document.querySelector(".pause").getBoundingClientRect().width, over, cut, blue: hero.left === 0 && hero.top === 0 && hero.right === edge && hero.bottom >= innerHeight, download: document.querySelector(".hero-words a[href$='.dmg']").getBoundingClientRect().bottom, flow: document.querySelector(".flow").getBoundingClientRect(), logos: document.querySelectorAll(".agents image").length };
  });
  ok(`${width}: nothing passes the edge`, seen.over.length === 0, seen.over.join(", "));
  ok(`${width}: no words are cut off`, seen.cut.length === 0, seen.cut.join(" | "));
  ok(`${width}: the first screen is blue from edge to edge`, seen.blue);
  ok(`${width}: every part of the page is blue`, seen.white.length === 0, seen.white.join(", "));
  ok(`${width}: no pause button is seen`, seen.pause <= 1);
  ok(`${width}: the download is on the first screen`, seen.download < height, String(seen.download));
  ok(`${width}: the workflow begins on the first screen`, seen.flow.top < height - 60, String(seen.flow.top));
  if (width >= 1280) ok(`${width}: the whole workflow is on the first screen`, seen.flow.bottom <= height, String(seen.flow.bottom));
  ok(`${width}: five agents with their logos`, seen.logos === 5);
  await done();
});

/** The largest step between two pictures, of 255. One step is only rounding: nobody can see it. */
const change = (page, a, b) => page.evaluate(async (both) => {
  const [m, n] = await Promise.all(both.map(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const g = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
    g.drawImage(image, 0, 0);
    return g.getImageData(0, 0, image.width, image.height).data;
  }));
  return m.reduce((most, v, i) => Math.max(most, Math.abs(v - n[i])), 0);
}, [a, b]);

const opening = (async () => {
  const { page, done } = await open({ viewport: { width: 1440, height: 900 } }, "the opening");
  await page.waitForTimeout(1600);
  const covered = await page.evaluate(() => [".title-word > span", ".lead", ".hero-words .cta", ".worker .tile", ".gate-top b", ".flow-title"].filter((q) => { const e = document.querySelector(q); const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !(e.contains(top) || top?.contains(e)) || top?.tagName === "CANVAS"; }));
  ok("the opening: nothing covers its words and its drawing", covered.length === 0, covered.join(", "));
  const night = () => page.locator(".hush").evaluate((e) => [getComputedStyle(e).visibility, Number(e.style.getPropertyValue("--r") || 0)]);
  const before = await night();
  await page.mouse.move(640, 200);
  await page.mouse.move(700, 240, { steps: 8 });
  await page.waitForTimeout(500);
  const around = await night();
  ok("the opening: around the pointer it is night", before[0] === "hidden" && around[0] === "visible" && around[1] > 0.4, `${before} ${around}`);
  const [moon, lead, title] = await page.evaluate(() => [".hush-moon", ".lead", ".hero h1"].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
  ok("the opening: the moon is behind no words", moon.right < lead.left && moon.left > title.left, `${moon.right} ${lead.left}`);
  await page.waitForTimeout(3200);
  ok("the opening: a pointer that rests lets the evening come back", (await night())[0] === "hidden");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy the command" }).click();
  await page.locator(".hero .command-said", { hasText: "Copied" }).waitFor({ timeout: 1800 }).catch(() => {});
  const [said, copied] = await Promise.all([page.locator(".hero .command-said").innerText(), page.evaluate(() => navigator.clipboard.readText())]);
  ok("the opening: the install command is copied", copied === "npm install -g changehop" && said === "Copied", `${copied} | ${said}`);
  const picture = async () => (await page.screenshot({ clip: { x: 0, y: 300, width: 90, height: 500 } })).toString("base64");
  const [first] = [await picture()];
  await page.waitForTimeout(900);
  ok("the opening: the blue drifts", (await picture()) !== first);
  await page.getByRole("button", { name: "Pause animations" }).evaluate((e) => e.click());
  await page.waitForTimeout(700);
  const still = await picture();
  await page.waitForTimeout(900);
  const after = await picture();
  const probe = await browser.newPage();
  const steps = await change(probe, still, after);
  await probe.close();
  ok("the opening: pause stops the blue too", steps <= 1, String(steps));
  await done();
})();

const how = Promise.all([[1280, 800], [1200, 720], [390, 844]].flatMap((size) => [["decide", "deciding yourself", 16, "changehop compares"]].map((frame) => [...size, ...frame])).map(async ([width, height, id, title, things, second_]) => {
  const name = `${title} at ${width}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  const frame = page.locator(`#${id} .how`);
  const isWide = width > 1152;
  // On a wide screen the page's scrolling is the camera: `to` goes to a part of its way.
  const to = (p) => page.locator(`#${id}`).evaluate((e, p) => scrollTo({ top: e.offsetTop + p * (e.offsetHeight - innerHeight), behavior: "instant" }), p);
  if (isWide) await to(0);
  else await frame.evaluate((e) => scrollTo({ top: e.getBoundingClientRect().top + scrollY - 72, behavior: "instant" }));
  await page.waitForTimeout(300);
  ok(`${name}: the frame fits on the screen`, await frame.evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight));
  const visible = () => frame.locator(".how-scene").evaluateAll((all) => all.filter((e) => getComputedStyle(e).visibility === "visible").length);
  ok(`${name}: ${width > 1152 ? "all four stations are" : "one station is"} in it`, (await visible()) === (width > 1152 ? 4 : 1), String(await visible()));
  ok(`${name}: a window that waits is white and says so`, await frame.locator("li").last().evaluate((e) => getComputedStyle(e.querySelector(".window")).opacity === "1" && getComputedStyle(e.querySelector(".waits")).opacity === "1"));
  ok(`${name}: what has not happened yet is not shown`, await frame.locator("li").last().locator(":is(.arrives, .is-add)").evaluateAll((all) => all.every((e) => getComputedStyle(e).opacity === "0")));
  if (isWide) {
    for (const [n, at] of [0.24, 0.44, 0.63, 0.8].entries()) {
      await to(at);
      await page.waitForTimeout(1300);
      const seen = await frame.evaluate((e) => {
        const li = e.querySelector("li[data-now]");
        const [r, w, hop] = [li.getBoundingClientRect(), li.querySelector(".window").getBoundingClientRect(), [...e.querySelectorAll(".hop:not([data-hidden]) .hop-air")].at(-1).getBoundingClientRect()];
        return { beat: e.dataset.beat, large: +(w.width / li.querySelector(".window").offsetWidth).toFixed(2), middle: Math.round(w.left + w.width / 2 - innerWidth / 2), top: hop.top >= 56, foot: r.bottom <= innerHeight };
      });
      ok(`${name}: the camera is in window ${n + 1}, all of it on the screen`, seen.beat === String(n) && seen.large > 1.1 && Math.abs(seen.middle) < 40 && seen.top && seen.foot, JSON.stringify(seen));
    }
    await to(1);
  }
  const arrived = await page.waitForFunction(([id, things]) => {
    const all = [...document.querySelectorAll(`#${id} .how :is(.arrives, .pops, .is-add, .wakes)`)];
    const isStill = all.every((e) => getComputedStyle(e).opacity === "1" && e.getAnimations().every((a) => a.playState === "finished"));
    return document.querySelector(`#${id} .how`).dataset.beat === "3" && all.length === things && isStill;
  }, [id, things], { timeout: 20000 }).then(() => true, () => false);
  ok(`${name}: at the end everything has arrived`, arrived);
  const second = frame.getByRole("button", { name: second_ });
  await second.focus();
  await page.keyboard.press("Enter");
  ok(`${name}: a station opens by keyboard`, await page.waitForFunction((id) => document.querySelector(`#${id} .how`).dataset.beat === "1", id, { timeout: 4000 }).then(() => true, () => false));
  await done();
}));

// How it works, as one night: the word opens, the clock follows the page, and every moment can be read in its own light.
const night = Promise.all([[390, 844], [1280, 720], [1440, 900], [1920, 1080]].map(async ([width, height]) => {
  const name = `the night at ${width}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  const probe = await browser.newPage();
  // `p` is a part of the night; "after" is what comes behind it: on a wide screen the night turns into a laptop.
  const go = async (p) => {
    await page.evaluate((p) => { const e = document.querySelector(".night"); const all = e.offsetHeight - innerHeight; scrollTo({ top: e.offsetTop + (p === "after" ? all : p * Math.min(all, 4.4 * innerHeight)), behavior: "instant" }); }, p);
    await page.waitForTimeout(1100);
  };
  const scene = page.locator(".night-scene");
  await go(0);
  ok(`${name}: it begins as a word, as wide as the page`, await scene.evaluate((e) => getComputedStyle(e).clipPath.startsWith("path") && getComputedStyle(e.querySelector(".night-in")).opacity === "0"));
  const times = ["22:10", "22:14", "22:52", "23:20", "23:31", "07:00"];
  for (const [i, time] of times.entries()) {
    await go(0.27 + 0.68 * ((i + 0.6) / 6));
    const said = await scene.evaluate((e) => {
      const li = [...e.querySelectorAll("li")].filter((x) => getComputedStyle(x).visibility === "visible");
      const hop = e.querySelector(".hop-air").getBoundingClientRect();
      const under = e.querySelector(".stop[data-now]").getBoundingClientRect();
      const words = li[0].getBoundingClientRect();
      const box = (q) => e.querySelector(q).getBoundingClientRect();
      return { clock: e.querySelector(".night-clock").textContent, open: getComputedStyle(e).clipPath, moments: li.length, stands: Math.abs(hop.bottom - under.top) < 8 && hop.left < under.right && hop.right > under.left, free: words.bottom <= hop.top + 1 || words.right < hop.left, below: box("h2").bottom <= box(".night-clock").top + 4, inside: [...e.querySelectorAll(".stop b, .night-you, li[data-now] *")].every((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }) };
    });
    ok(`${name}: ${time}, with Hop on the right tile and everything on the screen`, said.clock === time && said.open === "none" && said.moments === 1 && said.stands && said.free && said.below && said.inside, JSON.stringify(said));
    await page.addStyleTag({ content: ".top { visibility: hidden }" });
    for (const at of ["h2 .more", ".night li[data-now] h3", ".night li[data-now] p", ".stop[data-now] b"]) {
      if (at === "h2 .more" && width < 832) continue;
      const words = scene.locator(at.replace(".night ", ""));
      // The heading's first words lie in the same box, in white.
      if (at === "h2 .more") await scene.locator("h2").evaluate((e) => { e.style.color = "transparent"; });
      const worst = await reads(words, probe);
      await words.evaluate((e) => e.style.removeProperty("color"));
      ok(`${name}: ${time}, ${at} can be read`, worst >= 4.5, worst.toFixed(2));
    }
  }
  await go("after");
  const mac = await scene.evaluate((e) => {
    const [view, base, told, lid] = [".night-view", ".mac-base", ".night-told h3", ".mac-lid"].map((q) => e.querySelector(q).getBoundingClientRect());
    return { part: +(view.width / innerWidth).toFixed(2), foot: base.height > 0 && base.bottom <= innerHeight, free: told.top >= 64 && told.bottom < lid.top, clock: e.querySelector(".night-clock").textContent, told: getComputedStyle(e.querySelector(".night-told")).opacity };
  });
  if (width > 1024) ok(`${name}: then it was on the display of a Mac, all of it on the screen`, mac.part < 0.62 && mac.foot && mac.free && mac.clock === "07:00" && mac.told === "1", JSON.stringify(mac));
  else ok(`${name}: a phone keeps the whole screen, and the last words come after it`, mac.part === 1 && mac.told === "1", JSON.stringify(mac));
  await scene.locator(".night-told h3").evaluate((e) => { e.style.color = "transparent"; });
  const last = await reads(scene.locator(".night-told .more"), probe);
  ok(`${name}: the words over the Mac can be read`, last >= 4.5, last.toFixed(2));
  ok(`${name}: Hop goes back when the page goes back`, await (async () => { await go(0.27 + 0.68 * 0.1); return (await scene.locator(".night-clock").textContent()) === "22:10"; })());
  await probe.close();
  await done();
}));

// The sentences that light up, the agents around theirs, and the cards that lie on each other.
const scrolled = (async () => {
  const { page, done } = await open({ viewport: { width: 1440, height: 900 } }, "scrolling along");
  const to = async (q, at) => { await page.locator(q).evaluate((e, at) => scrollTo({ top: e.getBoundingClientRect().top + scrollY - innerHeight * at, behavior: "instant" }), at); await page.waitForTimeout(1100); };
  const lit = () => page.locator("[data-word]").evaluateAll((all) => all.filter((e) => e.style.getPropertyValue("--read") === "1.00").length);
  await to(".say-in", 0.7);
  const [some, all] = [await lit(), await page.locator("[data-word]").count()];
  ok("why: some words are lit, and Hop stands on one of them", some > 0 && some < all && await page.evaluate(() => { const h = document.querySelector(".say-hop > span").getBoundingClientRect(); return [...document.querySelectorAll("[data-word]")].some((w) => { const r = w.getBoundingClientRect(); return Math.abs(h.left + h.width / 2 - r.left - r.width / 2) < 3 && h.bottom > r.top && h.bottom < r.top + r.height / 2; }); }), `${some} of ${all}`);
  await to(".say-in", 0.1);
  ok("why: at the end every word is lit", (await lit()) === all, String(await lit()));
  for (const at of [0.35, 0, -0.35]) {
    await to("#agents", at);
    const over = await page.evaluate(() => { const box = (e) => e.getBoundingClientRect(); const all = [document.querySelector(".agents h2"), ...document.querySelectorAll(".agents .floats")]; return all.flatMap((a, i) => all.slice(i + 1).filter((b) => { const [p, q] = [box(a), box(b)]; return p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom; }).map((b) => `${a.textContent} / ${b.textContent}`)); });
    ok(`the agents: nothing lies on something else, at ${at}`, over.length === 0, over.join(" | "));
  }
  await page.locator(".groups").evaluate((e) => scrollTo({ top: e.getBoundingClientRect().top + scrollY - 200, behavior: "instant" }));
  await page.waitForTimeout(900);
  for (const [n, title] of [[3, "Proof, not promises"], [5, "You stay in charge"], [0, "Whole jobs, without you"]]) {
    await page.locator(".stack-names button").nth(n).click();
    const there = await page.waitForFunction((n) => document.querySelectorAll(".stack-names button")[n].getAttribute("aria-current") === "true", n, { timeout: 6000 }).then(() => true, () => false);
    await page.waitForTimeout(900);
    const [top, hop] = await page.evaluate((n) => { const r = document.querySelectorAll(".group")[n].getBoundingClientRect(); const b = document.querySelectorAll(".stack-names button")[n].getBoundingClientRect(); const h = document.querySelector(".stack-names .hop-air").getBoundingClientRect(); return [document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".group")?.querySelector("h3").textContent, Math.abs(h.left + h.width / 2 - b.left - b.width / 2) < 3 && Math.abs(h.bottom - b.top) < 5]; }, n);
    ok(`the cards: "${title}" comes up, with Hop on its name`, there && top === title && hop, `${there} ${top} ${hop}`);
  }
  await done();
})();

const narrow = Promise.all([[320, 640], [390, 844], [820, 1100]].map(async ([width, height]) => {
  const { page, done } = await open({ viewport: { width, height }, reducedMotion: "reduce" }, `the agents at ${width}`, resting);
  const over = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const rows = [...document.querySelectorAll(".agents li")].map((e) => e.getBoundingClientRect());
    return rows.some((r) => r.left < 0 || r.right > innerWidth || r.top < box(".agents h2").bottom || r.bottom > box("#agents").bottom + 1 || r.bottom > box("#does h2").top) || box("#agents h2").top < box(".say-in").bottom;
  });
  ok(`the agents at ${width}: a list below their sentence`, !over);
  await done();
}));

// Four commands in a terminal. Each one is typed, answers, and can be opened and copied.
const start = Promise.all([[1280, 900], [390, 844]].map(async ([width, height]) => {
  const name = `getting started at ${width}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  // The computer has one clipboard for all these pages, so each keeps what it copied itself.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => write(text).then(() => void (window.copied = text));
  });
  const box = page.locator(".start");
  await box.locator(".terminal").evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  const played = await page.waitForFunction(() => document.querySelector(".start").dataset.beat === "1", null, { timeout: 15000 }).then(() => true, () => false);
  ok(`${name}: it goes on by itself`, played);
  for (const [n, title, command] of [[0, "Install it", "npm install -g changehop"], [1, "Set up your project", "changehop init"], [2, "Give a task", "changehop job \"Customers can see their orders\""], [3, "Come back and look", "changehop job"]]) {
    await box.getByRole("button", { name: title }).focus();
    await page.keyboard.press("Enter");
    const seen = await page.waitForFunction((n) => {
      const all = [...document.querySelectorAll(".start .screen")].filter((e) => getComputedStyle(e).visibility === "visible");
      const lines = [...document.querySelectorAll(".start .screen")[n].children];
      const isThere = document.querySelector(".start").dataset.beat === String(n) && all.length === 1 && lines.every((e) => getComputedStyle(e).opacity === "1" && e.getAnimations().every((a) => a.playState === "finished"));
      // Copied in the same moment, because the terminal goes on to the next step by itself.
      if (isThere) document.querySelector(".start [aria-label='Copy this step’s command']").click();
      return isThere;
    }, n, { timeout: 7500 }).then(() => true, () => false);
    const over = await box.locator(".terminal").evaluate((e) => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll(".screen > span > span")].filter((x) => { const r = x.getBoundingClientRect(); return r.right > b.right - 8 || r.bottom > b.bottom; }).map((x) => x.textContent); });
    await page.waitForTimeout(150);
    const copied = await page.evaluate(() => window.copied ?? "");
    ok(`${name}: ${title}, typed to its end, inside the window, copied`, seen && over.length === 0 && copied.startsWith(command) && (n !== 3 || copied === command), `${seen} ${over.join(", ")} ${copied}`);
  }
  await done();
}));

// Each of the six drawings plays to its end, and every feature is there to read.
const ENDS = [4, 5, 3, 5, 3, 3];
const features = Promise.all([[1280, 900], [390, 844]].flatMap((size) => [0, 3].map((from) => [...size, from])).map(async ([width, height, from]) => {
  const name = `the features at ${width}, from ${from + 1}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  const groups = page.locator(".group");
  ok(`${name}: six groups, forty features`, (await groups.count()) === 6 && (await groups.locator("li").count()) === 40, `${await groups.count()} ${await groups.locator("li").count()}`);
  for (const [n, end] of [...ENDS.entries()].slice(from, from + 3)) {
    const drawing = groups.nth(n).locator(".scene");
    await drawing.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
    const ended = await page.waitForFunction(([n, end]) => document.querySelectorAll(".group .scene")[n].dataset.beat === String(end), [n, end], { timeout: 12000 }).then(() => true, () => false);
    await page.waitForTimeout(1400);
    const over = await drawing.evaluate((e) => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll(".panel, .source, .verdict, .phone, .tile, .branch-name, .paper, .caption")].filter((x) => { const r = x.getBoundingClientRect(); return r.left < b.left || r.right > b.right || r.top < b.top || r.bottom > b.bottom; }).map((x) => x.className); });
    if (n === 5) ok(`${name}: the words on the phone fit`, await drawing.evaluate((e) => { const [a, b] = [e.querySelector(".phone-what"), e.querySelector(".phone-in")].map((x) => x.getBoundingClientRect()); return a.left >= b.left + 2 && a.right <= b.right - 2; }));
    ok(`${name}: drawing ${n + 1} plays to its end, inside its frame`, ended && over.length === 0, `${ended} ${over.join(", ")}`);
  }
  const bare = await page.locator(":is(.window-code, .paper-lines) > span, .story-line").evaluateAll((all) => all.filter((e) => !e.textContent.trim()).length);
  ok(`${name}: no bars in place of words, and a light around Hop in each drawing`, bare === 0 && (await groups.locator(".glow").evaluateAll((all) => all.filter((e) => getComputedStyle(e).display === "block").length)) === 6, String(bare));
  ok(`${name}: every feature can be read`, await groups.evaluateAll((all, from) => all.slice(from, from + 3).flatMap((g) => [...g.querySelectorAll("li")]).every((e) => getComputedStyle(e).opacity === "1"), from));
  const commands = groups.locator(".command");
  ok(`${name}: every group has a command to begin with, on one line`, (await commands.count()) === 6 && (await commands.locator("code").evaluateAll((all) => all.every((e) => e.getClientRects().length === 1 || e.getBoundingClientRect().height < 30))));
  await done();
}));

const scenes = (async () => {
  const { page, done } = await open({ viewport: { width: 1280, height: 900 } }, "the small workflows");
  await page.locator(".things").evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  const now = () => page.locator(".dots-in [aria-current]").getAttribute("aria-label");
  ok("the small workflows: the first card is on, and the next one is in sight", (await now()) === "It hands work over" && await page.locator(".thing").nth(1).evaluate((e) => { const r = e.getBoundingClientRect(); return r.left < innerWidth && r.right > innerWidth; }));
  await page.locator(".dots-hold").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  const first = page.locator(".thing").first().locator(".stage").locator("xpath=ancestor-or-self::*[@data-beat][1]");
  const held = await first.getAttribute("data-beat");
  await page.waitForTimeout(3500);
  ok("the small workflows: pause holds the card, by keyboard", (await first.getAttribute("data-beat")) === held && (await page.locator(".dots-hold").getAttribute("aria-label")) === "Play");
  await page.keyboard.press("Enter");
  ok("the small workflows: the gallery goes on by itself", await page.waitForFunction(() => document.querySelector(".dots-in [aria-current]").ariaLabel === "It finds what breaks" && document.querySelector(".things").scrollLeft > 400, null, { timeout: 14000 }).then(() => true, () => false));
  await page.waitForFunction(() => document.querySelectorAll('.paper[data-is="broken"]').length === 2 && document.querySelectorAll('.paper[data-is="fine"]').length === 1, null, { timeout: 9000 });
  ok("the small workflows: two files break and one is fine", true);
  await page.locator(".things").evaluate((e) => e.scrollTo({ left: 0, behavior: "instant" }));
  await page.waitForTimeout(400);
  ok("the small workflows: a swipe chooses the card too", (await now()) === "It hands work over");
  await page.waitForFunction(() => document.querySelector(".job[data-done]") && document.querySelector("[data-asleep]"), null, { timeout: 9000 });
  ok("the small workflows: one agent sleeps, the job goes on", true);
  await page.locator(".dots-in button").last().focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".known[data-on]"), null, { timeout: 9000 });
  ok("the small workflows: the new agent knows", true);
  await page.locator(".numbers ul").evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForTimeout(2400);
  const lit = () => page.locator(".numbers li").evaluateAll((all) => all.findIndex((e) => e.hasAttribute("data-lit")));
  const light = await lit();
  ok("the numbers: all six are there, and nothing covers them", await page.locator(".number").evaluateAll((all) => all.length === 6 && all.every((e) => getComputedStyle(e.firstElementChild).opacity === "1" && getComputedStyle(e, "::after").visibility === "hidden")));
  await page.waitForTimeout(2300);
  ok("the numbers: the light goes on", (await lit()) !== light);
  ok("the opening rests when it is far away", (await page.locator(".flow").getAttribute("data-live")) === null);
  await done();
})();

const install = Promise.all([[1280, 800], [390, 844]].map(async ([width, height]) => {
  const name = `the installation at ${width}`;
  const { page, done } = await open({ viewport: { width, height } }, name);
  const steps = page.locator(".install");
  await steps.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  const beat = (n) => page.waitForFunction((n) => document.querySelector(".install").dataset.beat === n, n, { timeout: 15000 });
  const clear = (q) => page.locator(q).evaluateAll((all) => all.map((e) => Number(getComputedStyle(e).opacity)));
  await beat("0");
  ok(`${name}: macOS still says no, and nothing is ticked`, (await clear(".alert"))[0] === 1 && (await clear(".setup-n .call-done")).every((o) => o === 0));
  // Ticks grow, so what counts is their size on the screen.
  const ticked = (beat, q, n) => page.waitForFunction(([beat, q, n]) => {
    const all = [...document.querySelectorAll(q)].filter((e) => getComputedStyle(e).opacity === "1" && e.getBoundingClientRect().width > 18);
    return document.querySelector(".install").dataset.beat === beat && all.length === n && (beat !== "1" || getComputedStyle(document.querySelector(".alert")).opacity === "0");
  }, [beat, q, n], { timeout: 15000 }).then(() => true, () => false);
  ok(`${name}: Open Anyway lets it in`, await ticked("1", ".is-open .call-done", 1));
  ok(`${name}: the app ticks its five steps`, await ticked("2", ".setup-n .call-done", 5));
  await done();
}));

const rest = (async () => {
  const { page, done } = await open({ viewport: { width: 1280, height: 900 } }, "the rest");
  ok("the bar: part of the blue at the top", !(await page.evaluate(() => document.documentElement.classList.contains("is-down"))));
  await page.evaluate(() => scrollTo({ top: 260, behavior: "instant" }));
  await page.waitForTimeout(200);
  ok("the bar: has its own ground once the page has moved", await page.evaluate(() => document.documentElement.classList.contains("is-down")));
  const bar = await page.locator(".top-in > *").evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => Math.round(r.top + r.height / 2)));
  ok("the bar: everything stands on one line", new Set(bar).size === 1, bar.join(" "));
  const line = page.locator(".uses li").nth(3);
  await line.scrollIntoViewIfNeeded();
  await line.hover();
  await page.waitForTimeout(900);
  const [feet, on] = await page.evaluate(() => [document.querySelector(".uses .hop-air").getBoundingClientRect(), document.querySelectorAll(".uses li")[3].getBoundingClientRect()]);
  ok("what it is for: Hop goes to the line that is pointed at", (await line.getAttribute("data-now")) === "" && feet.bottom > on.top && feet.bottom < on.bottom);
  const first = page.locator("details").first();
  await first.locator("summary").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  ok("questions: one opens by keyboard", (await first.locator("p").innerText()).includes("four tries"));
  await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 400) { scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => setTimeout(r, 60)); } });
  await page.waitForTimeout(1500);
  const hidden = await page.evaluate(() => [...document.querySelectorAll("[data-reveal]")].filter((e) => getComputedStyle(e).opacity !== "1").length);
  ok("scrolling: everything has arrived at the end", hidden === 0, String(hidden));
  await done();
})();

const plain = (async () => {
  const { page, done } = await open({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } }, "without JavaScript", resting);
  ok("without JavaScript: the words, three workflows and the download", (await page.getByRole("heading").count()) >= 14 && (await page.locator(".thing:visible").count()) === 3 && (await page.locator("a[href$='.dmg']").count()) === 4 && (await page.locator(".how-scene:visible").count()) === 4 && (await page.locator(".night li:visible").count()) === 6 && (await page.locator(".stack-bar:visible").count()) === 0 && (await page.locator(".start .screen:visible").count()) === 1);
  ok("without JavaScript: nothing stays hidden, and the workflow shows its end", await page.evaluate(() => [...document.querySelectorAll("[data-reveal]")].every((e) => getComputedStyle(e).opacity === "1") && document.querySelectorAll(".worker[data-knows]").length === 4 && document.querySelectorAll(".gate[data-done]").length === 1));
  await done();
})();

const still = (async () => {
  const { page, done } = await open({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } }, "reduced motion", resting);
  const seen = await page.evaluate(() => [document.getAnimations().filter((a) => a instanceof CSSAnimation || a instanceof CSSTransition).length, [...document.querySelectorAll("[data-reveal]")].filter((e) => getComputedStyle(e).opacity !== "1").length]);
  ok("reduced motion: nothing moves and nothing is hidden", seen[0] === 0 && seen[1] === 0, seen.join(" "));
  await done();
})();

/** The colour of these words against what is really behind them, at its worst place. */
async function reads(words, probe) {
  const ink = await words.evaluate((e) => {
    const g = document.createElement("canvas").getContext("2d");
    g.fillStyle = getComputedStyle(e).color;
    g.fillRect(0, 0, 1, 1);
    e.style.setProperty("color", "transparent", "important");
    return [...g.getImageData(0, 0, 1, 1).data];
  });
  return probe.evaluate(async ([png, ink]) => {
    const light = (c) => c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const g = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
    g.drawImage(image, 0, 0);
    const { data } = g.getImageData(0, 0, image.width, image.height);
    const all = [];
    for (let i = 0; i < data.length; i += 16) {
      const back = [data[i], data[i + 1], data[i + 2]];
      const [a, b] = [light(back), light(back.map((v, k) => (ink[k] * ink[3] + v * (255 - ink[3])) / 255))];
      all.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
    }
    // A star behind one letter does not make a line hard to read: the worst hundredth is left out.
    return all.sort((a, b) => a - b)[Math.floor(all.length / 100)];
  }, [(await words.screenshot()).toString("base64"), ink]);
}

// Words over colour: their colour against the pixels really behind them, 4.5 to 1 or more.
const contrast = Promise.all([320, 390, 1280, 1920].map(async (width) => {
  const { page, done } = await open({ reducedMotion: "reduce", viewport: { width, height: 900 } }, `contrast ${width}`, resting);
  const probe = await browser.newPage();
  // On the narrowest phone the round corners of the names' white ground are more than a hundredth of the picture.
  for (const at of ["h1", ".lead", ".hero .cta-quiet span:not(:has(*))", ".flow-title", ...(width > 320 ? [".who b"] : []), ".gate-top span", ".gate-line[data-part] b", ".command-for", ".command code", ".uses p", ".start-steps p", ".start-steps li > code", ".terminal-top > span:nth-child(2)", ...["run", "quiet", "good", "says", "head"].map((k) => `.start .screen[data-now] [data-kind=${k}] > span`), ".group li b + span", ".caption > span", ".agents b", ".part h2 .more .title-word > span", ".privacy p", ".steps p", ".mac-top b", ".is-from > span", ".setup-row > :last-child", ".questions summary", ".thing p", ".numbers li p", ".numbers h2 .more", ".job-who", ".how-words p", ".foot nav a", ".known > span", ".tile-name", ".end h2", ".foot-version"]) {
    const words = page.locator(at).last();
    await words.scrollIntoViewIfNeeded();
    // The line that is drawn under "Go rest." lies below its letters, but in the same box.
    // White words that begin a line of quieter ones are in the same box too.
    await page.addStyleTag({ content: ".top, .drawn svg { visibility: hidden } .numbers h2:has(.more), .numbers li b { color: transparent !important }" });
    const worst = await reads(words, probe);
    ok(`contrast ${width}: ${at}`, worst >= 4.5, worst.toFixed(2));
  }
  await probe.close();
  await done();
}));

const links = (async () => {
  const html = readFileSync(new URL("dist/index.html", import.meta.url), "utf8");
  const bytes = readFileSync(new URL("src/facts.ts", import.meta.url), "utf8").match(/bytes: ([\d_]+)/)[1].replaceAll("_", "");
  const all = [...new Set([...html.matchAll(/href="(https:[^"]+)"/g)].map((m) => m[1]))];
  await Promise.all(all.map(async (link) => {
    const answer = await fetch(link, { method: "HEAD", signal: AbortSignal.timeout(20_000) }).catch((e) => ({ status: String(e), headers: new Headers() }));
    // npm's site refuses programs; a person's browser gets in.
    const refused = answer.status === 403 && link.includes("npmjs.com");
    ok(`link: ${link}${refused ? " (refuses programs, open it yourself)" : ""}`, answer.status === 200 || refused, String(answer.status));
    if (link.endsWith(".dmg")) ok("link: the disk image has the size the page says", answer.headers.get("content-length") === bytes, String(answer.headers.get("content-length")));
  }));
})();

await Promise.all([...sizes, opening, how, night, scrolled, narrow, start, features, scenes, install, rest, plain, still, contrast, links]);
await browser.close();
await server.close();
console.log(failed ? `${failed} failed` : "All good");
process.exit(failed ? 1 : 0);
