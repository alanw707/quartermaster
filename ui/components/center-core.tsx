import { useEffect, useRef } from "preact/hooks";

type Core = { state: string; count: number; sessions: number; lit: number; covered: boolean };
// Beyond one readable ring the labels keep the exact counts.
const capacity = 24;

const vertex = `
attribute vec4 a;
uniform mat3 M;
uniform vec2 C,S;
uniform float T,K,form,amp,crack,wave,P,gain;
varying float brightness;

void main() {
  vec3 p = a.xyz;
  float seed = a.w;
  float glow = 1.;
  float size = P;
  bool surface = K == 0.;
  bool track = K == 1.;
  bool ripple = K == 2.;
  bool light = K == 3.;
  if (surface) {
    float noise = (sin(p.x*4.+T*1.3)+sin(p.y*5.-T*1.7)+sin(p.z*4.5+T))/3.;
    float band = floor((p.y+1.)*4.);
    float shift = fract(sin(band*12.99+floor(T*2.))*4375.5)-.3;
    p *= (1.+noise*amp)*(1.+crack*shift);
    float latitude = acos(clamp(a.y,-1.,1.))/3.1416-wave;
    glow = .75+1.7*step(.94,fract(seed*9.+T*.11))+3.*exp(-latitude*latitude*160.);
    size *= .7+fract(seed*57.)*1.1;
  } else if (ripple) {
    float radius = length(p.xz);
    float pulse = sin(radius*9.-T*2.2);
    glow = (.35+.9*pow(.5+.5*pulse,3.))*(1.-smoothstep(.5,2.15,radius));
    p.y += .02*pulse;
  } else if (light) {
    float angle = p.x+T*p.y;
    glow = 1.-p.z;
    size = max(2.,P*glow);
    p = vec3(cos(angle),0.,sin(angle));
  }

  vec3 v = M*p;
  float assembled = smoothstep(0.,1.,form*1.7-fract(seed*13.7)*.7);
  if (assembled < 1.) v *= mix(2.8,1.,assembled);
  if (light && v.z<0. && length(v.xy)<1.) glow *= .3;
  float perspective = 1./(1.-v.z*.2);
  gl_Position = vec4(C+v.xy*S*perspective,0.,1.);
  gl_PointSize = size*perspective;
  float front = smoothstep(-1.,1.,v.z);
  float depth = surface ? .1+.95*front*front : track ? .35+.65*front : .5+.5*front;
  brightness = glow*gain*assembled*depth;
}`;
const fragment = `
precision mediump float;
uniform vec3 col;
uniform float dot_;
varying float brightness;
void main() {
  float falloff = dot_>.5 ? 1.-smoothstep(.08,.5,length(gl_PointCoord-.5)) : 1.;
  float light = brightness*falloff;
  gl_FragColor = vec4(col*light+vec3(max(light-1.,0.)*.35),min(1.,light));
}`;
const orbits = [
  [1.3, 0.5, 0.35],
  [1.42, -0.62, 0.2],
  [1.52, 0.2, -0.3],
  [1.36, -0.2, 0.75],
  [1.6, 0.36, 0.12],
  [1.48, -0.42, -0.55],
] as const;
// Column-major rotation: about y, then x, then z.
function rot(y: number, x: number, z: number, k = 1) {
  const a = Math.cos(y),
    b = Math.sin(y),
    c = Math.cos(x),
    d = Math.sin(x),
    e = Math.cos(z),
    f = Math.sin(z);
  return [
    e * a - f * d * b,
    f * a + e * d * b,
    -c * b,
    -f * c,
    e * c,
    d,
    e * b + f * d * a,
    f * b - e * d * a,
    c * a,
  ].map((v) => v * k);
}

type Point = [number, number, number];
// Bake the prototype mesh once. Only check nearby latitude bands for neighbours.
function geometry() {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const surface = (y: number, angle: number, r = Math.sqrt(1 - y * y)): Point => [
    Math.cos(angle) * r,
    y,
    Math.sin(angle) * r,
  ];
  const points = Array.from({ length: 520 }, (_, i): Point => {
    const p = surface(1 - (2 * (i + 0.5)) / 520, i * 2.39996 + (random() - 0.5) * 0.22);
    p[1] += (random() - 0.5) * 0.05;
    const length = Math.hypot(...p);
    return [p[0] / length, p[1] / length, p[2] / length];
  });
  const links: number[] = [],
    grid: number[] = [],
    ripple: number[] = [],
    ring: number[] = [],
    lights: number[] = [];
  points.forEach(([x, y, z], i) => {
    const near = [];
    for (let j = Math.max(0, i - 84); j <= Math.min(points.length - 1, i + 84); j++) {
      if (i === j) continue;
      const [a, b, c] = points[j]!;
      near.push({ j, d: (a - x) ** 2 + (b - y) ** 2 + (c - z) ** 2 });
    }
    for (const { j } of near.sort((a, b) => a.d - b.d).slice(0, 5)) {
      if (j <= i) continue;
      const s = random();
      links.push(x, y, z, s, ...points[j]!, s);
    }
  });
  const tau = 2 * Math.PI;
  function line(target: number[], steps: number, point: (t: number) => Point) {
    for (let k = 0; k < steps; k++) target.push(...point(k / steps), 0.3, ...point((k + 1) / steps), 0.3);
  }
  for (let i = 1; i < 9; i++) line(grid, 72, (t) => surface(Math.sin((i / 9 - 0.5) * Math.PI), t * tau));
  for (let i = 0; i < 14; i++) line(grid, 36, (t) => surface(Math.sin((t - 0.5) * Math.PI), (i * tau) / 14));
  line(ring, 128, (t) => surface(0, t * tau));
  const nodes = points.flatMap((p) => [...p, random()]);
  const inner = Array.from({ length: 700 }, () => {
    const p = surface(random() * 2 - 1, random() * tau),
      r = Math.cbrt(random()) * 0.93;
    return [...p.map((x) => x * r), random()];
  }).flat();
  for (let i = 0; i < 15; i++)
    for (let k = 0; k < 150; k++) {
      const t = (k / 150) * tau,
        r = (0.35 + i * 0.115) * (1 + (0.05 + i * 0.011) * Math.abs(Math.sin(t * 4)));
      ripple.push(Math.cos(t) * r, -1.2, Math.sin(t) * r, random());
    }
  for (let i = 0; i < capacity; i++)
    for (let n = 0; n < 10; n++) {
      const direction = i % 2 ? -1 : 1;
      lights.push(1 + i * 1.9 - n * 0.035 * direction, 0.55 * direction, n === 0 ? 0 : 0.8 + n * 0.02, 0.3);
    }
  return { grid, links, nodes, inner, ripple, ring, lights };
}
let mesh: ReturnType<typeof geometry> | undefined;
function drawCore(canvas: HTMLCanvasElement, read: () => Core) {
  const gl = canvas.getContext("webgl", {
    antialias: true,
    powerPreference: "low-power",
    premultipliedAlpha: true,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  const points = gl.createBuffer();
  if (!points) {
    gl.deleteProgram(program);
    return;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, points);

  const pos = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 4, gl.FLOAT, false, 0, 0);
  const location = (key: string) => gl.getUniformLocation(program, key);
  const matrix = location("M"),
    kind = location("K"),
    dots = location("dot_"),
    gain = location("gain"),
    size = location("P"),
    color = location("col"),
    time = location("T"),
    amplitude = location("amp"),
    crack = location("crack"),
    wave = location("wave");
  gl.uniform2f(location("C"), 0, 0.12);
  gl.uniform2f(location("S"), 0.44, 0.65);
  const form = location("form");
  let formed = false, previous = read().state, finished = -Infinity;
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  const data = (mesh ??= geometry());
  const vertices: number[] = [];
  const ranges = new Map<keyof typeof data, number>();
  for (const key of Object.keys(data) as (keyof typeof data)[]) {
    ranges.set(key, vertices.length / 4);
    vertices.push(...data[key]);
  }
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  let tone: number[] = [],
    session: number[] = [],
    agent: number[] = [];
  const rgb = (value: string) =>
    value
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((n) => Number(n) / 255);
  const colors = () => {
    const style = getComputedStyle(canvas);
    tone = rgb(style.color);
    session = rgb(style.borderTopColor);
    agent = rgb(style.borderBottomColor);
    schedule();
  };
  let detail = 0,
    spin = 0,
    clock = 0;
  let timer: number | undefined;
  let frame = 0,
    last = 0,
    misses = 0,
    visible = false,
    still = false;
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  function schedule() {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    misses = 0;
    if (visible && !document.hidden && !read().covered && !gl!.isContextLost())
      frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    const status = read();
    if (!visible || document.hidden || status.covered || gl!.isContextLost()) return;
    if (last && now - last < 1000 / 12 - 0.5) {
      frame = requestAnimationFrame(draw);
      return;
    }
    if (last && now - last > 110) misses++;
    else misses = 0;
    if (misses >= 6) {
      misses = 0;
      if (detail < 2) {
        detail++;
      } else still = true;
    }

    const dt = media.matches ? 0 : Math.min(0.12, (now - last) / 1000);
    last = now;
    const thinking = status.state === "thinking",
      waiting = status.state === "waiting",
      stuck = status.state === "stuck";
    clock += dt;
    spin += dt * (thinking ? 0.9 : stuck ? 0.03 : status.count ? 0.24 : 0.06);
    const t = media.matches ? 0 : clock;
    const lit = (status.count ? 1 : 0.72) + (waiting ? 0.15 * Math.sin(t * 2.8) : 0);
    const globe = rot(media.matches ? 0 : spin, 0.2, 0.12);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform1f(time, t);
    gl!.uniform1f(amplitude, thinking ? 0.05 : status.state === "listening" ? 0.035 : 0.012);
    gl!.uniform1f(crack, stuck && !media.matches ? 0.13 : 0);
    if (previous !== status.state && status.state === "done" && !media.matches) finished = clock;
    previous = status.state;
    if (media.matches || still || clock >= 1.8) formed = true;
    gl!.uniform1f(form, formed ? 1 : clock / 1.8);
    const elapsed = clock - finished;
    gl!.uniform1f(wave, status.state === "done" && !media.matches && !still && elapsed < 2.5 ? elapsed * 0.6 : 9);
    function show(
      key: keyof typeof data,
      k: number,
      m: number[],
      brightness: number,
      pixels = 0,
      tint = tone,
      index = 0,
    ) {
      gl!.uniformMatrix3fv(matrix, false, m);
      gl!.uniform1f(kind, k);
      gl!.uniform1f(dots, pixels ? 1 : 0);
      gl!.uniform1f(gain, brightness);
      gl!.uniform1f(size, pixels);
      gl!.uniform3fv(color, tint);
      gl!.drawArrays(
        pixels ? gl!.POINTS : gl!.LINES,
        ranges.get(key)! + index * 10,
        key === "lights" ? 10 : data[key].length / 4,
      );
    }
    if (detail < 2) show("ripple", 2, rot(t * 0.05, 0.2, 0), 0.85 * lit, 2);
    show("grid", 0, globe, 0.29 * lit);
    show("links", 0, globe, 0.52 * lit);
    show("nodes", 0, globe, 1.15 * lit, 3.5);
    if (detail < 1) show("inner", 0, rot(media.matches ? 0 : -spin * 0.6, 0.2, 0), 0.33 * lit, 2);
    const tracks = orbits.map(([radius, tilt, lean], i) => {
      const m = rot(0, 0.2 + lean, tilt, radius);
      show("ring", 1, m, i < status.count ? 0.54 : 0.25);
      return m;
    });
    for (let i = 0; i < Math.min(status.count, capacity); i++) {
      const m = tracks[i % tracks.length]!,
        tint = i < status.sessions ? session : agent;
      show("lights", 3, m, 0.65, i === status.lit ? 38 : 23, tint, i);
      show("lights", 3, m, 2, i === status.lit ? 12 : 8, tint, i);
    }
    if (still) canvas.dataset.still = "true";
    if (!canvas.dataset.ready) canvas.dataset.ready = "true";
    // Sleep between frames instead of waking on every display refresh.
    if (!still && !media.matches)
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(draw);
      }, 78);
  }
  const lost = () => {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    delete canvas.dataset.ready;
  };
  const observer = new IntersectionObserver((entries) => {
    visible = !!entries[0]?.isIntersecting;
    schedule();
  });
  observer.observe(canvas);
  const appearance = new MutationObserver(colors);
  appearance.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-mode", "data-design", "data-accent", "style"],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", colors);
  colors();
  document.addEventListener("visibilitychange", schedule);
  media.addEventListener("change", schedule);
  canvas.addEventListener("webglcontextlost", lost);
  return {
    schedule,
    colors,
    dispose() {
      appearance.disconnect();
      scheme.removeEventListener("change", colors);
      lost();
      observer.disconnect();
      document.removeEventListener("visibilitychange", schedule);
      media.removeEventListener("change", schedule);
      canvas.removeEventListener("webglcontextlost", lost);
      gl.deleteBuffer(points);
      gl.deleteProgram(program);
    },
  };
}

export function CenterCore(props: Core) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const renderer = useRef<ReturnType<typeof drawCore>>(undefined);
  useEffect(() => {
    renderer.current = drawCore(canvas.current!, () => latest.current);
    return () => renderer.current?.dispose();
  }, []);
  useEffect(() => renderer.current?.colors(), [props.state]);
  useEffect(() => renderer.current?.schedule(), [props.covered, props.lit, props.count, props.sessions]);
  const visible = Math.min(props.count, capacity);
  return (
    <div
      class="cc-globe"
      aria-hidden="true"
      data-active={visible > 0}
      data-covered={props.covered}
      data-lights={visible}
    >
      <canvas ref={canvas} width={420} height={284} />
      <svg class="cc-wire" viewBox="0 0 100 100" fill="none" stroke="currentColor">
        <g transform="rotate(-18 50 50)" strokeWidth="1.25">
          <circle cx="50" cy="50" r="34" />
          <ellipse cx="50" cy="50" rx="16" ry="34" />
          <ellipse cx="50" cy="50" rx="28" ry="34" />
          <path d="M16 50H84M50 16V84M21 33Q50 44 79 33M21 67Q50 56 79 67" />
        </g>
      </svg>
      {visible > 0 && (
        <div class="cc-orbit">
          <svg viewBox="0 0 100 100">
            {Array.from({ length: visible }, (_, i) => (
              <circle
                key={i}
                cx="50"
                cy="6.7"
                r={i === props.lit ? 5.7 : visible > 16 ? 2.7 : 4}
                transform={`rotate(${(i * 360) / visible} 50 50)`}
                fill={i < props.sessions ? "var(--accent)" : "var(--running)"}
              />
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}
