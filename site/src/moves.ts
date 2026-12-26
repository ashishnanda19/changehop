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
