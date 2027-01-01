import {useLayoutEffect, useMemo, useRef, useState} from "preact/hooks";
import {desktopTool, request} from "../api.ts";
import {canPickFolder} from "../state/folder-picker.ts";
import {messageOf} from "../format.ts";
import {Markdown} from "./markdown.tsx";
import {Beacon} from "./team.tsx";

/** Render static mockups without giving project markup access to the app, network or navigation. */
export function Prototype({ html }: { html: string }) {
  const source = useMemo(() => {
    const template = document.createElement("template");
    template.innerHTML = html;
    for (const node of template.content.querySelectorAll("script,iframe,frame,base,link,meta,object,embed,svg,math,template")) node.remove();
    for (const node of template.content.querySelectorAll("*")) {
      for (const attr of [...node.attributes]) {
        if (/^(on|href$|action$|formaction$|target$|ping$|autofocus$)/i.test(attr.name)) node.removeAttribute(attr.name);
      }
    }
    return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><style>body{background:white;color:black}</style>` + template.innerHTML;
  }, [html]);
  return <div class="qm-prototype">
    <small>Static preview · For interactive apps, open the local server URL in Preview.</small>
    <iframe title="Prototype preview" sandbox="" referrerPolicy="no-referrer" srcDoc={source} />
  </div>;
}

type Entry = {name:string; kind:string};
type Preview = {entries:Entry[]} | {type:string; text?:string; media?:string};
import {positions, website, openExternal} from "../state/preview.ts";
const desktop = canPickFolder();
let currentWeb: {owner:string; url:string} | undefined;
let pending = Promise.resolve<unknown>(undefined);
function control(action:string, args = {}) {
  const result = pending.then(() => desktopTool<string>("browser", { action, ...args }));
  pending = result.catch(() => {});
  return result;
}
function box(el:HTMLElement) {
  const {left,top,width,height} = el.getBoundingClientRect();
  return [left,top,width,height].map(n => Math.round(n * devicePixelRatio));
}
export function BrowserPanel({id}: {id?:string}) {
  const owner = id ?? "";
  const [path,setPath] = useState(positions.get(owner) ?? "");
  const [address,setAddress] = useState(path);
  const [revision,refresh] = useState(0);
  const [preview,setPreview] = useState<Preview>();
  const [error,setError] = useState("");
  const [filter,setFilter] = useState("");
  const [zoom,setZoom] = useState(false);
  const editing = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const web = /^https?:\/\//i.test(path);
  const parent = path.split("/").slice(0,-1).join("/");
  const visit = (value:string) => {
    editing.current = false;
    positions.set(owner,value);
    setAddress(value); setPath(value); setFilter(""); setError(""); setZoom(false);
    refresh(v=>v+1);
  };
  const fail = (e:unknown) => setError(messageOf(e));
  useLayoutEffect(() => {
    setPreview(undefined);
    setError("");
    const abort = new AbortController();
    if (web) {
      if (!desktop) return;
      const el = surface.current!;
      let last = "";
      let hidden = false;
      const visible = () => !document.querySelector("dialog[open],.nav-shade") && !document.hidden;
      const resize = () => {
        const bounds = box(el);
        if (!bounds[2] || !bounds[3] || !visible()) {
          if (!hidden) void control("hide").catch(fail);
          hidden = true;
          return;
        }
        if (last !== bounds.join()) {
          last = bounds.join();
          void control("bounds",{bounds}).catch(fail);
        }
        if (hidden) void control("show").catch(fail);
        hidden = false;
      };
      const reuse = currentWeb?.owner === owner && currentWeb.url === path;
      if (!reuse && currentWeb?.owner !== owner && currentWeb) void control("close").catch(fail);
      const ready = reuse ? control("show") : control("open",{address:path,bounds:box(el)});
      currentWeb = {owner,url:path};
      void ready.then(() => { if (!abort.signal.aborted) resize(); }, e=>{currentWeb=undefined;fail(e);});
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      const dialogs = new MutationObserver(resize);
      dialogs.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["open"]});
      window.addEventListener("resize", resize);
      document.addEventListener("visibilitychange", resize);
      const update = setInterval(async () => {
        if (hidden || !currentWeb) return;
        try {
          const url = await control("address");
          if (!abort.signal.aborted && /^https?:/.test(url)) {
            positions.set(owner,url);
            currentWeb = {owner,url};
            if (!editing.current && document.activeElement !== field.current) setAddress(url);
          }
        } catch { /* navigation in progress */ }
      }, 700);
      return () => {
        abort.abort(); observer.disconnect(); dialogs.disconnect(); clearInterval(update);
        window.removeEventListener("resize",resize);
        document.removeEventListener("visibilitychange",resize);
        void control("hide").catch(()=>{});
      };
    }
    if (currentWeb) { currentWeb=undefined; void control("close").catch(fail); }
    if (!id) return;
    let blob:string | undefined;
    void (async () => {
      const response = await request("/api/sessions/"+encodeURIComponent(id)+"/preview?path="+encodeURIComponent(path), {signal:abort.signal});
      const type = response.headers.get("content-type")?.split(";")[0] ?? "";
      if (type === "application/json") {
        const list = await response.json() as {entries:Entry[]};
        if (!abort.signal.aborted) setPreview(list);
      } else if (type.startsWith("text/")) {
        const text = await response.text();
        if (!abort.signal.aborted) setPreview({type,text});
      } else {
        const file = await response.blob();
        if (!abort.signal.aborted) { blob = URL.createObjectURL(file); setPreview({type,media:blob}); }
      }
    })().catch(e=>{if(!abort.signal.aborted)fail(e);});
    return () => {abort.abort(); if(blob) URL.revokeObjectURL(blob);};
  },[path,id,revision]);
  useLayoutEffect(() => {
    function focusLocation(event:KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=="l" || event.altKey || event.shiftKey ||
          document.querySelector("dialog[open], .nav-shade")) return;
      event.preventDefault();
      field.current?.focus();
      field.current?.select();
    }
    document.addEventListener("keydown",focusLocation);
    return ()=>document.removeEventListener("keydown",focusLocation);
  },[]);
  const enter = () => {
    const value = address.trim();
    if (!value || value === "/") return visit("");
    try {
      if (/^https?:\/\//i.test(value) || /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(value))
        visit(website(value));
      else if (id && !/^[a-z]+:/i.test(value)) visit(value.replaceAll("\\","/"));
      else setError("Enter an https:// address or open a project session.");
    } catch { setError("Check the web address and try again."); }
  };
  const badMedia = () => setError("This media format can’t be played in the current browser.");
  const entries = preview && "entries" in preview ? preview.entries.filter(e=>e.name.toLowerCase().includes(filter.toLowerCase())) : undefined;
  return <section class="project-browser" aria-label="Browser and project files">
    <form class="location" onSubmit={e=>{e.preventDefault(); enter();}}>
      <button type="button" title="Project files" aria-label="Project files" onClick={()=>visit("")}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 5q0-2 2-2h4l2 3h8v10H2ZM2 8h16"/></svg>
        Files
      </button>
      {web && desktop ? <><button type="button" title="Back" aria-label="Back" onClick={()=>void control("back").catch(fail)}>←</button>
        <button type="button" title="Forward" aria-label="Forward" onClick={()=>void control("forward").catch(fail)}>→</button></>
        : path && !web && <button type="button" title="Parent folder" aria-label="Parent folder" onClick={()=>visit(parent)}>↑</button>}
      <input ref={field} aria-label="Web address or project path" spellcheck={false} title={address || "Enter an https:// address or project file path"} placeholder="https://… or file path" value={address}
        aria-keyshortcuts="Control+L Meta+L" onInput={e=>{editing.current=true;setAddress(e.currentTarget.value);}} onFocus={e=>e.currentTarget.select()}
        onKeyDown={e=>{if(e.key==="Escape" && editing.current){e.stopPropagation();editing.current=false;setAddress(positions.get(owner) ?? path);setError("");}}} />
      <button type="submit" aria-label="Go" title="Go">Go</button>
      {web && <button type="button" aria-label="Open in external browser" title="Open in external browser" onClick={async ()=>{
        try { await openExternal(desktop ? await control("address") : path); } catch(e){fail(e);}
      }}>↗</button>}
      <button type="button" title="Refresh preview" aria-label="Refresh preview" onClick={()=>web && desktop ? void control("refresh").catch(fail) : refresh(v=>v+1)}>↻</button>
    </form>
    {error && <p role="alert" class="error">{error} <button type="button" onClick={()=>visit("")}>Return to files</button></p>}
    {web ? desktop ? <div ref={surface} class="web-surface" /> :
      <iframe sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" title="Website preview" key={revision} src={path} /> :
      !id ? <p class="muted">Enter a website above, or open a session to browse its project files.</p> :
      !preview ? !error && <p role="status" class="team-status"><Beacon active/>Loading preview…</p> :
      entries ? <>
        <div class="tool-row"><strong title={path || "Project files"}>{path.split("/").pop() || "Project files"}</strong>
          <span class="file-count" role="status">{entries.length} {entries.length===1?"item":"items"}</span>
          <input aria-label="Filter files" type="search" placeholder="Filter files" value={filter} onInput={e=>setFilter(e.currentTarget.value)}/></div>
        <div class="file-list">
          {entries.map(e=><button key={e.name} type="button" onClick={()=>visit(path ? path+"/"+e.name : e.name)}>
            <svg width="17" height="17" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true">
              <path d={e.kind==="folder"?"M2 5q0-2 2-2h4l2 3h8v10H2ZM2 8h16":e.kind==="image"?"M2 3h16v14H2ZM2 14l5-6 5 6 3-3 3 4M13 7h2":e.kind==="video"||e.kind==="audio"?"M5 3l12 7-12 7Z":"M4 2h8l4 4v12H4ZM7 9h6M7 13h6"}/>
            </svg>
            <span class="file-name">{e.name}</span><span class={"file-kind "+e.kind}>{e.kind==="folder"?"Folder":/\.(md|mdx|markdown)$/i.test(e.name)?"Markdown":e.kind}</span>
          </button>)}
          {!entries.length && <p class="muted">{filter ? <>No matches in this folder. <button type="button" onClick={()=>setFilter("")}>Clear filter</button></> : "No previewable files. Choose Markdown, text, an image, video or audio."}</p>}
        </div></> :
        "type" in preview && <div class="file-preview" onClick={e=>{
          const a=(e.target as Element).closest("a");
          if (!a || e.defaultPrevented) return;
          e.stopPropagation();
          e.preventDefault();
          const href=a.getAttribute("href") ?? "";
          if (/^https?:\/\//i.test(href)) { try {visit(website(href));} catch(e){fail(e);} }
          else if (href && !href.startsWith("#")) {
            try {
              const dest=new URL(href,"https://project.local/"+path);
              if (dest.origin==="https://project.local") visit(decodeURIComponent(dest.pathname.slice(1)));
            } catch { setError("This file link is unavailable."); }
          }
        }}>
        {preview.type==="text/markdown" ? <Markdown text={preview.text ?? ""}/> :
          preview.type==="text/plain" && /\.html?$/i.test(path) ? <Prototype html={preview.text ?? ""}/> :
          preview.type==="text/plain" ? <pre>{preview.text}</pre> :
          preview.type.startsWith("image/") ? <button class={"image-zoom"+(zoom?" actual":"")} onClick={()=>setZoom(!zoom)} title={zoom?"Fit image":"Actual size"}><img onError={badMedia} src={preview.media} alt={path}/></button> :
          preview.type.startsWith("audio/") ? <audio controls src={preview.media} onError={badMedia}/> :
          <video controls playsInline preload="metadata" src={preview.media} onError={badMedia}/>}
        </div>}
  </section>;
}
