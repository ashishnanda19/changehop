/** What moves only once it is seen. The styles do the moving (page.css); this says when. */
export function startMoves(): void {
  const page = document.documentElement;
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        (e.target as HTMLElement).dataset.in = "";
        seen.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const e of document.querySelectorAll("[data-reveal], [data-words]")) seen.observe(e);

  // The bar at the top turns white as soon as the page has moved.
  const mark = document.querySelector(".top-mark");
  if (mark) new IntersectionObserver(([e]) => page.classList.toggle("is-down", !e!.isIntersecting)).observe(mark);

  followBar();
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) openNight();

  // At the end of the page Hop blinks, and looks where the pointer is.
  const peek = document.querySelector<HTMLElement>(".peek");
  if (!peek || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let isNear = false;
  new IntersectionObserver(([e]) => {
    isNear = e!.isIntersecting;
    peek.toggleAttribute("data-live", isNear);
  }).observe(peek);
  addEventListener(
    "pointermove",
    (e) => {
      if (!isNear || page.classList.contains("is-paused")) return;
      const r = peek.getBoundingClientRect();
      const [x, y] = [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
      const far = Math.max(1, Math.hypot(x, y));
      peek.style.setProperty("--look-x", String(x / far));
      peek.style.setProperty("--look-y", String(y / far));
    },
    { passive: true },
  );
}

/** The bar's line stands under the part that is on the screen. */
function followBar(): void {
  const bar = document.querySelector<HTMLElement>(".top-links");
  if (!bar) return;
  const parts = [...bar.querySelectorAll<HTMLAnchorElement>("a")].map((a) => ({ a, part: document.querySelector(a.hash)?.closest("section") }));
  let frame = 0;
  const look = () => {
    frame = 0;
    const line = innerHeight * 0.4;
    const now = parts.find(({ part }) => {
      const r = part?.getBoundingClientRect();
      return r && r.top <= line && r.bottom > line;
    })?.a;
    for (const { a } of parts) a.toggleAttribute("data-now", a === now);
    bar.toggleAttribute("data-on", !!now);
    if (!now) return;
    bar.style.setProperty("--bx", `${now.offsetLeft}px`);
    bar.style.setProperty("--bw", String(now.offsetWidth));
  };
  const ask = () => (frame ||= requestAnimationFrame(look));
  addEventListener("scroll", ask, { passive: true });
  addEventListener("resize", ask);
  look();
}

/** Around the pointer the opening is already night. Three circles follow it, each a little later, and close again. */
function openNight(): void {
  const hero = document.querySelector<HTMLElement>(".hero");
  const night = document.querySelector<HTMLElement>(".hush");
  if (!hero || !night) return;
  const lag = [0.2, 0.11, 0.065];
  const circles = lag.map(() => ({ x: 0, y: 0, r: 0 }));
  let [x, y, frame, last, isOn] = [0, 0, 0, 0, false];
  const step = () => {
    frame = 0;
    // A pointer that rests lets the evening come back.
    const goal = isOn && performance.now() - last < 1600 ? 1 : 0;
    let moves = goal > 0;
    circles.forEach((c, i) => {
      c.x += (x - c.x) * lag[i]!;
      c.y += (y - c.y) * lag[i]!;
      c.r += (goal - c.r) * 0.07;
      if (c.r > 0.004) moves = true;
      night.style.setProperty(`--x${i}`, `${c.x.toFixed(1)}px`);
      night.style.setProperty(`--y${i}`, `${c.y.toFixed(1)}px`);
    });
    night.style.setProperty("--r", moves ? circles[0]!.r.toFixed(3) : "0");
    night.toggleAttribute("data-on", moves);
    if (moves) frame = requestAnimationFrame(step);
  };
  hero.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse" || document.documentElement.classList.contains("is-paused")) return;
      const r = hero.getBoundingClientRect();
      [x, y, last] = [e.clientX - r.left, e.clientY - r.top, performance.now()];
      if (!isOn || circles[0]!.r < 0.01) for (const c of circles) [c.x, c.y] = [x, y];
      isOn = true;
      frame ||= requestAnimationFrame(step);
    },
    { passive: true },
  );
  hero.addEventListener("pointerleave", () => (isOn = false));
}
