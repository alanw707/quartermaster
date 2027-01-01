import { useEffect, useRef } from "preact/hooks";

type Core = { state: string; count: number; lit: number; covered: boolean };
const modes = ["idle", "listening", "thinking", "waiting", "stuck", "working", "done"];

// One static latitude/longitude grid. Rotations and each job's orbit run on the GPU.
const vertex = `
attribute vec3 point;
uniform float t,mode,lit;
varying float alpha;
void main(){
  float id=point.z, lat=point.x, lon=point.y;
  bool orbit=id>=0.;
  float speed=mode==2.?1.8:mode==5.?.72:.16;
  if(orbit){
    lon=t*(.52+id*.09)+id*2.4;
    lat=.5*sin(lon+id*1.1);
  } else lon+=t*speed;
  if(mode==4.) lon+=.14*sin(8.*lat+t*2.);
  float radius=orbit?.78+id*.033:.69;
  if(mode==1.) radius+=.035*sin(5.*lat-4.*t);
  vec3 p=radius*vec3(cos(lat)*sin(lon),sin(lat),cos(lat)*cos(lon));
  gl_Position=vec4(p.x*.96-p.y*.28,p.x*.28+p.y*.96,0.,1.);
  gl_PointSize=orbit?(id==lit?14.:8.):2.;
  alpha=orbit?(id==lit?1.:.86):(.28+p.z*.25);
  if(mode==6.) alpha+=.44*max(0.,1.-5.*abs(p.y-1.+mod(t,3.)));
}`;
const fragment = `
precision mediump float;
uniform vec3 tone;
uniform bool dots;
varying float alpha;
void main(){
  float a=dots?1.-smoothstep(.27,.5,length(gl_PointCoord-vec2(.5))):.49;
  gl_FragColor=vec4(tone,a*alpha);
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
  const [time, mode, lit, tone, dots] = ["t","mode","lit","tone","dots"].map(name => gl.getUniformLocation(program, name)) as WebGLUniformLocation[];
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
    for(let i=0;i<6;i++) data.push(0,0,i);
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
    const color=status.state==="waiting"?[1,.77,.45]:status.state==="stuck"?[1,.57,.56]:status.state==="done"?[.39,.91,.75]:[.35,.89,.97];
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform1f(time!,t);
    gl!.uniform1f(mode!,modes.indexOf(status.state));
    gl!.uniform1f(lit!,status.lit);
    gl!.uniform3fv(tone!,color);
    gl!.uniform1i(dots!,0);
    gl!.drawArrays(gl!.LINES,0,lines);
    gl!.uniform1i(dots!,1);
    gl!.drawArrays(gl!.POINTS,lines,Math.min(status.count,6));
    if (!canvas.dataset.ready) canvas.dataset.ready="true";
    // Sleep between frames instead of waking on every display refresh.
    if (!still && !media.matches) timer=window.setTimeout(() => { frame=requestAnimationFrame(draw); }, 60);
  }
  const lost = () => { window.clearTimeout(timer); cancelAnimationFrame(frame); delete canvas.dataset.ready; };
  const observer=new IntersectionObserver(entries => { visible=!!entries[0]?.isIntersecting; schedule(); });
  observer.observe(canvas);
  document.addEventListener("visibilitychange",schedule);
  media.addEventListener("change",schedule);
  canvas.addEventListener("webglcontextlost",lost);
  return { schedule, dispose() {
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
  useEffect(()=>renderer.current?.schedule(), [props.covered,props.lit,props.count,props.state]);
  return <canvas ref={canvas} width={192} height={192} aria-hidden="true" />;
}
