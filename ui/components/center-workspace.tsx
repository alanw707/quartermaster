import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { centerWidth } from "./panes.tsx";
import { BrowserPanel, Prototype } from "./browser.tsx";
import { ChangedFileView } from "./changes.tsx";
import { CombinedCall } from "./combined.tsx";
import { changesOf } from "../state/session-list.ts";
import type { ChangesView } from "../state/changes.ts";
import type { CenterEntry } from "../state/command-center.ts";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";

export type Workspace = { owner: string; source?: string; tab: "preview" | "changes" | "prototype"; html?: string; revision?: number };

function Changes({ id }: { id: string }) {
  const [view, setView] = useState<ChangesView>();
  const [error, fail] = useState("");
  const [retry, refresh] = useState(0);
  const version = changesOf.value.get(id);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    api<ChangesView>("/api/sessions/" + encodeURIComponent(id) + "/changes", {signal: controller.signal})
      .then(data => { if (!controller.signal.aborted) setView(data); },
        e => { if (!controller.signal.aborted) fail(messageOf(e)); });
    return () => controller.abort();
  }, [id, version, retry]);
  const turns = [...(view?.reviews ?? []), ...(view?.turns ?? [])].sort((a,b) => b.turn - a.turn);
  return <div class="drawer-panel cc-changes">
    <div class="cc-change-heading"><strong>Conversation changes</strong>
      <button onClick={() => refresh(retry + 1)}>Refresh</button></div>
    {error && <p role="alert">{error}</p>}
    {!view && !error && <p role="status">Loading changes…</p>}
    {view && !view.git && <p>Shell changes are only tracked in Git projects.</p>}
    {view && !turns.length && <p>No file changes recorded for this conversation yet.</p>}
    {turns.map((turn, index) => <Turn key={turn.turn + ("note" in turn ? "-review" : "")}
      turn={turn} initial={index === 0}/>)}
  </div>;
}

function Turn({turn, initial}: {turn: ChangesView["turns"][number] | NonNullable<ChangesView["reviews"]>[number]; initial: boolean}) {
  const [open, setOpen] = useState(initial);
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Turn {turn.turn} · {turn.files.length} {turn.files.length === 1 ? "file" : "files"}</summary>
    {"note" in turn && <p>{turn.note}</p>}
    {open && turn.files.map(file => <ChangedFileView key={file.path} file={file}/>)}
  </details>;
}

export function CenterWorkspace({panel, change, close, expanded, toggle, jobs}: {
  jobs: {entry: CenterEntry; title:string; project?:string}[];
  panel: Workspace; change: (panel: Workspace) => void; close: () => void; expanded: boolean; toggle: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const selected = jobs.find(job => job.entry.id === panel.source)?.entry;
  const id = selected?.id ?? panel.owner;
  const choices = jobs.filter(job => job.entry.id !== panel.owner);
  useLayoutEffect(() => { ref.current?.focus({preventScroll:true}); }, [panel.revision]);
  return <section id="workspace" style={{"--cc-panel-width":centerWidth()+"px"}} aria-label="Workspace" onKeyDown={e => {
    if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && !document.querySelector("dialog[open]")) {
      e.stopPropagation(); close();
    }
  }}>
    <div class="cc-work-tools">
      <div class="cc-switch" role="group" aria-label="Workspace view">
        <button aria-pressed={panel.tab === "preview"} onClick={() => change({...panel, tab:"preview"})}>Preview</button>
        {panel.html && <button aria-pressed={panel.tab === "prototype"} onClick={() => change({...panel, tab:"prototype"})}>Prototype</button>}
        <button aria-pressed={panel.tab === "changes"} onClick={() => change({...panel, tab:"changes"})}>Changes</button>
      </div>
      <button class="cc-expand" title={expanded ? "Restore split view" : "Expand workspace"} aria-label={expanded ? "Restore split view" : "Expand workspace"} onClick={toggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d={expanded ? "M1 6h5V1m9 9h-5v5" : "M7 2H2v5m7 7h5V9"}/>
        </svg>
      </button>
      <button ref={ref} title="Close workspace (Esc)" aria-label="Close workspace" onClick={close}>×</button>
    </div>
    {choices.length > 0 && panel.tab !== "prototype" && <select class="cc-source" aria-label="Workspace project or job" value={id}
      onChange={e => change({...panel, source: e.currentTarget.value})}>
      <option value={panel.owner}>Current conversation</option>
      {choices.map(({entry,title,project}) => <option value={entry.id} key={entry.id}>
        {project ? project.split(/[\\/]/).pop() + " · " : ""}{title}
      </option>)}
    </select>}
    {panel.tab === "preview" ? <div class="drawer-panel tools"><BrowserPanel key={id+":"+panel.revision} id={id}/></div>
      : panel.tab === "prototype" ? <Prototype html={panel.html ?? ""}/> :
        selected?.brief && selected.status !== "running" ?
          <div class="drawer-panel"><CombinedCall key={id} id={selected.brief.chief} callId={selected.brief.toolCallId} only={id}/></div> :
          <Changes key={id} id={id}/>}
  </section>;
}
