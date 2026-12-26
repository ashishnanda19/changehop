/**
 * The sky behind the whole page: night above, veils of light that drift, stars, and a sun that stands behind
 * whatever matters on the screen now, and moves with it. When you say yes, a wave of light runs out from there.
 * Everywhere but right around the sun the sky stays dark enough for white words (CAP below).
 */
const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
const FRAGMENT = `precision highp float;
uniform vec2 size;uniform vec3 hand;uniform vec4 sun;uniform float t,wave,calm,rest;
float hash(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
void main(){
  vec2 p=gl_FragCoord.xy;
  float u=p.x/size.x,v=1.-p.y/size.y,tall=size.y/size.x;
  vec3 c=mix(vec3(.055,.085,.42),vec3(.16,.27,.86),smoothstep(-.05,.8,v));
  for(int i=0;i<4;i++){
    float k=float(i);
    float y=.16+.17*k+.085*sin(u*(2.3+k*.6)+t*(.16+k*.03)+k*2.1)+.04*sin(u*(5.7+k)-t*.23+k*4.);
    float d=v-y;
    float veil=d>0.?exp(-d*30.):exp(d*(8.-k));
    float folds=.72+.28*sin(u*(26.+k*7.)+5.*sin(u*3.1+t*.13+k)+t*.4);
    vec3 tint=k<.5?vec3(.02,.34,.5):k<1.5?vec3(.16,.2,.62):k<2.5?vec3(.0,.38,.62):vec3(.2,.28,.6);
    c+=tint*veil*folds*(.42+.5*smoothstep(0.,1.,u));
  }
  vec2 h=vec2(u-hand.x,(v-hand.y)*tall);
  c+=vec3(.08,.2,.34)*hand.z*exp(-dot(h,h)/.012);
  vec2 s=vec2(u-sun.x,(v-sun.y)*tall);
  float r=length(s*vec2(1.,1.25))/sun.z;
  // It fades out below the title, so that the words stay readable.
  float free=smoothstep(calm-.02,calm+.2,v);
  float glow=exp(-r*r*1.5)*sun.w*free;
  float halo=exp(-r*r*.42)*sun.w*free;
  c+=vec3(.12,.24,.3)*halo;
  c=mix(c,mix(vec3(.7,.7,1.),vec3(1.,.8,.52),smoothstep(.1,.7,glow)),glow*.95);
  float ring=exp(-pow((length(s)-wave*.62)/(.018+.05*wave),2.))*(1.-smoothstep(.35,1.,wave))*step(.001,wave);
  c+=vec3(.3,.42,.5)*ring;
  vec2 cell=floor(p/13.),in_=fract(p/13.)-.5;
  float n=hash(cell);
  vec2 off=vec2(hash(cell+7.),hash(cell+19.))*.6-.3;
  float star=step(.93,n)*exp(-dot(in_-off,in_-off)*120.)*(.35+.65*hash(cell+3.))*(.6+.4*sin(t*(.8+n*2.)+n*90.));
  star*=mix(1.,.2,rest);
  c+=star*(1.-smoothstep(.3,.75,v))*(1.-glow)*.8;
  float light=dot(pow(clamp(c,0.,1.),vec3(2.2)),vec3(.2126,.7152,.0722));
  float cap=mix(.138,.07,rest)+.8*glow*glow*(1.6-.6*glow)+.1*ring+.45*star;
  c*=pow(min(1.,cap/max(light,.001)),.4545);
  c+=(hash(p+fract(t)*60.)-.5)/160.;
  gl_FragColor=vec4(c,1.);
}`;
/** One point of the sky is two of the page's: it is soft anyway, and four times less work. */
const POINT = 2;

/** The sun stands behind the first of these that is on the screen. `data-done` on it sends the wave. */
const MATTERS = [".gate", ".how li[data-now] .how-scene", ".install li[data-now] .mac", ".peek"];

export function startSky(canvas: HTMLCanvasElement): () => void {
  const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power", preserveDrawingBuffer: isStill });
  if (!gl) return () => {};
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return () => {};
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const [size, hand, sun, time, ripple, calm, rest] = ["size", "hand", "sun", "t", "wave", "calm", "rest"].map((n) => gl.getUniformLocation(program, n));

  const page = document.documentElement;
  const lands = document.querySelectorAll<HTMLElement>(".land");
  const title = document.querySelector("h1")!;
  const now = { x: 0.7, y: 0.3, light: 0, sun: 0, rest: 0 };
  const goal = { ...now };
  /** Where the sun is, and how far it still is from where it should be: it glides from one to the next. */
  const sunAt = { x: 0.5, y: 0.6, r: 0.2 };
  const off = { x: 0, y: 0, r: 0 };
  let stoodBehind: Element | undefined;
  let [t, last, wave, frame, titleEnds, saidYes, lean] = [8, 0, 0, 0, -1, false, 0];

  const look = () => {
    const [w, h] = [innerWidth, innerHeight];
    titleEnds = title.getBoundingClientRect().bottom / h;
    // Below the opening the sky is darker, because there is more to read.
    goal.rest = titleEnds < -0.25 ? 1 : 0;
    const it = MATTERS.flatMap((m) => [...document.querySelectorAll(m)]).find((e) => {
      const r = e?.getBoundingClientRect();
      return r && r.bottom > h * 0.12 && r.top < h * 0.92;
    });
    goal.sun = it ? 1 : 0;
    if (!it) return;
    const b = it.getBoundingClientRect();
    const to = { x: (b.left + b.width / 2) / w, y: (b.top + b.height * 0.24) / h, r: (Math.min(b.width, b.height * 1.5, 290) * 0.8) / w };
    const isNear = now.sun > 0.1 && stoodBehind?.parentElement?.parentElement === it.parentElement?.parentElement;
    for (const k of ["x", "y", "r"] as const) {
      if (it !== stoodBehind) off[k] = isNear ? sunAt[k] - to[k] : 0;
      sunAt[k] = to[k] + off[k];
    }
    if (it !== stoodBehind && !isNear) now.sun = 0;
    stoodBehind = it;
    const says = it.hasAttribute("data-done");
    if (says && !saidYes) wave = 0.001;
    saidYes = says;
  };
  const draw = () => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(size!, canvas.width, canvas.height);
    gl.uniform3f(hand!, now.x, now.y, now.light);
    gl.uniform4f(sun!, sunAt.x, sunAt.y, sunAt.r, now.sun);
    gl.uniform1f(time!, t);
    gl.uniform1f(ripple!, wave);
    gl.uniform1f(calm!, titleEnds);
    gl.uniform1f(rest!, now.rest);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const tick = (ms: number) => {
    frame = requestAnimationFrame(tick);
    if (ms - last < 32) return;
    const passed = Math.min(ms - last, 100) / 1000;
    t += passed;
    last = ms;
    if (wave) wave = wave > 1 ? 0 : wave + passed / 1.9;
    for (const k of ["x", "y", "r"] as const) off[k] *= 0.9;
    look();
    for (const k of Object.keys(now) as (keyof typeof now)[]) now[k] += (goal[k] - now[k]) * (k === "sun" ? 0.06 : 0.09);
    // The hills move a little against the sky (page.css).
    if (Math.abs(now.x - 0.5 - lean) > 0.002) {
      lean = now.x - 0.5;
      for (const land of lands) land.style.setProperty("--lean", lean.toFixed(3));
    }
    draw();
  };
  const isQuiet = () => isStill || page.classList.contains("is-paused");
  /** Nothing moves by itself, but the light still belongs to what is on the screen. */
  const drawOnce = () => {
    look();
    // The wave that a yes sends out would stand still as a spot.
    wave = 0;
    Object.assign(now, { sun: goal.sun, rest: goal.rest });
    Object.assign(sunAt, { x: sunAt.x - off.x, y: sunAt.y - off.y, r: sunAt.r - off.r });
    Object.assign(off, { x: 0, y: 0, r: 0 });
    draw();
  };
  const tell = () => {
    cancelAnimationFrame(frame);
    if (!isQuiet()) frame = requestAnimationFrame(tick);
  };
  const scrolled = () => {
    if (!isQuiet()) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(drawOnce);
  };
  const paused = new MutationObserver(tell);
  const sized = new ResizeObserver(() => {
    canvas.width = Math.max(1, Math.ceil(canvas.clientWidth / POINT));
    canvas.height = Math.max(1, Math.ceil(canvas.clientHeight / POINT));
    if (isQuiet()) drawOnce();
    else draw();
    canvas.dataset.on = "";
  });
  const move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    Object.assign(goal, { x: e.clientX / innerWidth, y: e.clientY / innerHeight, light: 1 });
  };
  sized.observe(canvas);
  paused.observe(page, { attributeFilter: ["class"] });
  addEventListener("pointermove", move, { passive: true });
  addEventListener("scroll", scrolled, { passive: true });
  tell();
  return () => {
    cancelAnimationFrame(frame);
    for (const w of [sized, paused]) w.disconnect();
    removeEventListener("pointermove", move);
    removeEventListener("scroll", scrolled);
  };
}
