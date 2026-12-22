import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { DRAWER_TABS, drawerTab, type DrawerTab } from "../state/drawer.ts";
import { expanded } from "./panes.tsx";

const descriptions: Record<DrawerTab,string> = {
  browser: "Open project files, Markdown, media or a website",
  terminal: "Run commands in the project folder",
  usage: "See token costs and remaining context",
  changes: "Review edits, restore files or open a pull request",
  checks: "See test results and verification failures",
  inspector: "Inspect model requests and responses",
  handoff: "Continue work with a fresh context",
  workers: "Review delegated work and accept changes",
  proposals: "Review suggested improvements across sessions",
};

const groups: Record<DrawerTab,string> = {
  browser:"Workspace", terminal:"Workspace",
  usage:"Review this session", changes:"Review this session", checks:"Review this session",
  inspector:"Requests and context", handoff:"Requests and context",
  workers:"Team and feedback", proposals:"Team and feedback",
};

const aliases: Record<DrawerTab,string> = {
  browser: "folder directory browse path address url localhost preview md image photo audio video",
  terminal: "shell powershell console command line prompt",
  usage: "price budget spend tokens",
  changes: "undo revert diff history pr github commit push ci",
  checks: "verify tests failed",
  inspector: "payload logs debug prompt",
  handoff: "hand off transfer",
  workers: "team agents subagents delegate",
  proposals: "suggestions feedback",
};

export function ToolGuide({session}: {session:boolean}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query,setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const shortcuts = !!query.trim() && terms.every(word =>
    "keyboard shortcuts help keys resize divider arrow reset enter shift escape maximize restore panel ctrl+l ctrl+k f1".includes(word));
  const matches = DRAWER_TABS.filter(([key,name]) =>
    (session || key==="browser" || key==="proposals") &&
    terms.every(word => (name+" "+descriptions[key]+" "+aliases[key]).toLowerCase().includes(word)));
  const open = () => {
    setQuery("");
    dialog.current!.showModal();
    dialog.current!.scrollTop = 0;
    input.current!.focus();
  };
  const choose = (key:DrawerTab) => {
    dialog.current!.close();
    drawerTab.value = key;
    if (key!=="browser" && key!=="terminal") expanded.value = false;
    requestAnimationFrame(()=>document.querySelector<HTMLElement>("#drawer .drawer-tabs .current")?.focus());
  };
  useLayoutEffect(()=>{
    function help(e:KeyboardEvent) {
      if (e.key !== "F1" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      open();
    }
    document.addEventListener("keydown",help,true);
    return ()=>document.removeEventListener("keydown",help,true);
  },[]);
  return <>
    <button type="button" class="tool-help" title="Find a tool or shortcut (F1)" aria-label="Find a tool or shortcut" aria-haspopup="dialog" aria-keyshortcuts="F1" onClick={open}>
      <svg width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="M7.6 7.5a2.4 2.4 0 1 1 4 1.8Q10 10.3 10 12M10 13.5V15"/></svg>
    </button>
    <dialog ref={dialog} class="tool-guide" aria-labelledby="tools-title" onKeyDown={e=>e.stopPropagation()}>
      <div class="guide-heading"><h2 id="tools-title">Find a tool</h2>
        <button type="button" onClick={()=>dialog.current!.close()}>Close</button></div>
      <input type="search" ref={input} value={query} placeholder="Try “restore” or “cost”" aria-label="Search tools by task"
        onInput={e=>setQuery(e.currentTarget.value)} onKeyDown={e=>{
          if (e.key==="Escape") {e.preventDefault();dialog.current!.close();return;}
          if (e.key==="ArrowDown" && matches.length) {
            e.preventDefault();
            dialog.current?.querySelector<HTMLButtonElement>(".guide-list button")?.focus();
          }
          if (e.key==="Enter" && matches.length && !e.isComposing) {e.preventDefault();choose(matches[0]![0]);}
        }}/>
      {(!query.trim() || shortcuts) && <div class="guide-tips">
        <p>Focus a divider and press <kbd>←</kbd> <kbd>→</kbd> to resize, <kbd>Shift</kbd> for larger steps or <kbd>Enter</kbd> to reset.</p>
        <p><kbd>Esc</kbd> restores a maximized panel or closes Tools. In Browser, <kbd>Ctrl+L</kbd> selects the address.</p>
        {shortcuts && <p><kbd>F1</kbd> finds tools. <kbd>Ctrl+K</kbd> finds sessions outside the shell.</p>}
      </div>}
      {!session && <p>Open a session for the terminal and session reports.</p>}
      <div class="guide-list" onKeyDown={e=>{
        if (!["ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        const next = buttons.indexOf(e.target as HTMLButtonElement) + (e.key==="ArrowUp"?-1:1);
        if (next<0) input.current?.focus();
        else buttons[next]?.focus();
      }}>
        {matches.map(([key,name],i)=><div class="guide-item" key={key}>
          {!query.trim() && (!i || groups[key] !== groups[matches[i-1]![0]]) && <h3>{groups[key]}</h3>}
          <button type="button" onClick={()=>choose(key)}>
            <strong>{name}</strong><span>{descriptions[key]}</span>
            {!i && <kbd aria-hidden="true">Enter</kbd>}
          </button>
        </div>)}
        {!matches.length && !shortcuts && <p role="status">No matching tools. Try a shorter word or clear the search.</p>}
      </div>
    </dialog>
  </>;
}
