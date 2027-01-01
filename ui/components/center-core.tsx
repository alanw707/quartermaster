import { useEffect, useRef } from "preact/hooks";

type Core = { state: string; count: number; sessions: number; lit: number; covered: boolean };
// Beyond one readable ring the labels keep the exact counts.
const capacity = 24;
const modes = ["idle", "listening", "thinking", "waiting", "stuck", "working", "done"];

// One static latitude/longitude grid. Rotations and each job's orbit run on the GPU.
const vertex = `
attribute vec3 point;
uniform float t,mode,lit,total,sessions;
varying float alpha,worker;
void main(){
  float id=point.z, lat=point.x, lon=point.y;
  bool orbit=id>=0.;
  worker=id>=sessions?1.:0.;
  if(orbit){
    float angle=t*.82+id*6.2831853/max(1.,total);
    gl_Position=vec4(.866*sin(angle),.866*cos(angle),0.,1.);
    gl_PointSize=id==lit?23.:total>16.?11.:16.;
    alpha=1.;
    return;
  }
  lon+=t*(total>0.?.89:.16);
  if(mode==4.) lon+=.14*sin(8.*lat+t*2.);
  float radius=total>0.?.69+.019*sin(t*2.6):.69;
  if(mode==1.) radius+=.035*sin(5.*lat-4.*t);
  vec3 p=radius*vec3(cos(lat)*sin(lon),sin(lat),cos(lat)*cos(lon));
  gl_Position=vec4(p.x*.96-p.y*.28,p.x*.28+p.y*.96,0.,1.);
  gl_PointSize=2.;
  alpha=(.28+p.z*.25)*(total>0.?1.36+.24*sin(t*2.6):1.);
  if(mode==6.) alpha+=.44*max(0.,1.-5.*abs(p.y-1.+mod(t,3.)));
}`;
const fragment = `
precision mediump float;
uniform vec3 tone,sessionColor,agentColor;
uniform bool dots;
varying float alpha,worker;
void main(){
  float a=dots?1.-smoothstep(.27,.5,length(gl_PointCoord-vec2(.5))):.49;
  vec3 tint=dots?(worker>.5?agentColor:sessionColor):tone;
  gl_FragColor=vec4(tint,a*alpha);
}`;

function drawCore(canvas: HTMLCanvasElement, read: () => Core) {
  const gl = canvas.getContext("webgl", { antialias: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return; }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return; }
  gl.useProgram(program);
  const points = gl.createBuffer();
  if (!points) { gl.deleteProgram(program); return; }
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  const pos = gl.getAttribLocation(program, "point");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 0, 0);
  const [time, mode, lit, tone, dots, total, sessions] = ["t","mode","lit","tone","dots","total","sessions"].map(name => gl.getUniformLocation(program, name)) as WebGLUniformLocation[];
  const sessionColor = gl.getUniformLocation(program, "sessionColor");
  const agentColor = gl.getUniformLocation(program, "agentColor");
  // Match the SVG fallback without resolving styles on each animation frame.
  const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0,3).map(n => Number(n) / 255);
  const colors = () => {
    const style = getComputedStyle(canvas);
    gl.uniform3fv(tone!, rgb(style.color));
    gl.uniform3fv(sessionColor, rgb(style.borderTopColor));
    gl.uniform3fv(agentColor, rgb(style.borderBottomColor));
    schedule();
  };
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  let detail = 0, lines = 0;
  function grid() {
    const data: number[] = [];
    const n = 16 >> detail, d = Math.PI / n;
    for (let x=0; x<n; x++) for(let y=0;y<2*n;y++) {
      const a=x*d-Math.PI/2, b=y*d;
      data.push(a,b,-1,a+d,b,-1,a,b,-1,a,b+d,-1);
    }
    lines = data.length / 3;
    for(let i=0;i<capacity;i++) data.push(0,0,i);
    gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(data), gl!.STATIC_DRAW);
  }
  grid();
  let timer: number | undefined;
  let frame=0, last=0, misses=0, visible=false, still=false;
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  function schedule() {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    misses=0;
    if (visible && !document.hidden && !read().covered && !gl!.isContextLost()) frame=requestAnimationFrame(draw);
  }
  function draw(now: number) {
    const status = read();
    if (!visible || document.hidden || status.covered || gl!.isContextLost()) return;
    if (last && now-last < 1000/15 - 0.5) { frame=requestAnimationFrame(draw); return; }
    if (last && now-last>110) misses++; else misses=0;
    if (misses>=6) {
      misses=0;
      if (detail<2) { detail++; grid(); } else still=true;
    }
    last=now;
    const t=media.matches?0:now/1000;
    gl!.uniform1f(total!,Math.min(status.count,capacity));
    gl!.uniform1f(sessions!,status.sessions);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform1f(time!,t);
    gl!.uniform1f(mode!,modes.indexOf(status.state));
    gl!.uniform1f(lit!,status.lit);
    gl!.uniform1i(dots!,0);
    gl!.drawArrays(gl!.LINES,0,lines);
    gl!.uniform1i(dots!,1);
    gl!.drawArrays(gl!.POINTS,lines,Math.min(status.count,capacity));
    if (!canvas.dataset.ready) canvas.dataset.ready="true";
    // Sleep between frames instead of waking on every display refresh.
    if (!still && !media.matches) timer=window.setTimeout(() => { frame=requestAnimationFrame(draw); }, 60);
  }
  const lost = () => { window.clearTimeout(timer); cancelAnimationFrame(frame); delete canvas.dataset.ready; };
  const observer=new IntersectionObserver(entries => { visible=!!entries[0]?.isIntersecting; schedule(); });
  observer.observe(canvas);
  const appearance = new MutationObserver(colors);
  appearance.observe(document.documentElement, { attributes:true, attributeFilter:["data-mode","data-design","data-accent","style"] });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", colors);
  colors();
  document.addEventListener("visibilitychange",schedule);
  media.addEventListener("change",schedule);
  canvas.addEventListener("webglcontextlost",lost);
  return { schedule, colors, dispose() {
    appearance.disconnect();
    scheme.removeEventListener("change", colors);
    lost();
    observer.disconnect();
    document.removeEventListener("visibilitychange",schedule);
    media.removeEventListener("change",schedule);
    canvas.removeEventListener("webglcontextlost",lost);
    gl.deleteBuffer(points);
    gl.deleteProgram(program);
  } };
}

export function CenterCore(props: Core) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const latest=useRef(props);
  latest.current=props;
  const renderer=useRef<ReturnType<typeof drawCore>>(undefined);
  useEffect(() => {
    renderer.current=drawCore(canvas.current!,()=>latest.current);
    return () => renderer.current?.dispose();
  }, []);
  useEffect(()=>renderer.current?.colors(), [props.state]);
  useEffect(()=>renderer.current?.schedule(), [props.covered,props.lit,props.count,props.sessions]);
  const visible = Math.min(props.count, capacity);
  return <div class="cc-globe" aria-hidden="true" data-active={visible > 0} data-covered={props.covered} data-lights={visible}>
    <canvas ref={canvas} width={192} height={192} />
    <svg class="cc-wire" viewBox="0 0 100 100" fill="none" stroke="currentColor">
      <g transform="rotate(-18 50 50)" strokeWidth="1.25">
        <circle cx="50" cy="50" r="34" />
        <ellipse cx="50" cy="50" rx="16" ry="34" />
        <ellipse cx="50" cy="50" rx="28" ry="34" />
        <path d="M16 50H84M50 16V84M21 33Q50 44 79 33M21 67Q50 56 79 67" />
      </g>
    </svg>
    {visible > 0 && <div class="cc-orbit">
      <svg viewBox="0 0 100 100">
        {Array.from({length:visible}, (_, i) => <circle key={i} cx="50" cy="6.7"
          r={i === props.lit ? 5.7 : visible > 16 ? 2.7 : 4} transform={`rotate(${i * 360 / visible} 50 50)`}
          fill={i < props.sessions ? "var(--accent)" : "var(--running)"} />)}
      </svg>
    </div>}
  </div>;
}
