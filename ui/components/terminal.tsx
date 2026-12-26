import { signal } from "@preact/signals";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { desktopTool } from "../api.ts";
import { canPickFolder } from "../state/folder-picker.ts";
import { entryOf } from "../state/session-list.ts";
import { messageOf } from "../format.ts";
import { Beacon } from "./team.tsx";

type Shell = {
  host: HTMLDivElement; term: Terminal; fit: FitAddon; serial: Promise<void>;
  ready: boolean; done: boolean; stopping: boolean; stopError?: string;
};
const shells = new Map<string, Shell>();
function command(id: string, action: string, args = {}) {
  return desktopTool<void>("terminal", { id, action, ...args });
}
export const activeShells = signal(new Set<string>());
function updateActive() {
  activeShells.value = new Set([...shells].filter(([,s])=>s.ready && !s.done).map(([id])=>id));
}
function dispose(id: string, shell: Shell) {
  shells.delete(id);
  shell.term.dispose();
  updateActive();
}
// Retain the session's shell across panel switches and IPC failures.
async function stop(id: string, shell: Shell) {
  if (shells.get(id) !== shell || shell.stopping) return false;
  shell.stopping = true;
  shell.stopError = undefined;
  shell.term.options.disableStdin = true;
  updateActive();
  try {
    await shell.serial;
    await command(id, "stop");
  } catch (e) {
    if (shells.get(id) !== shell) return false;
    shell.stopping = false;
    shell.stopError = messageOf(e) || "Stop rejected.";
    shell.term.options.disableStdin = shell.done;
    updateActive();
    return false;
  }
  if (shells.get(id) !== shell) return false;
  dispose(id, shell);
  return true;
}
async function release(id: string) {
  const shell = shells.get(id);
  if (!shell) return;
  dispose(id, shell);
  if (!shell.stopping) await shell.serial.then(() => command(id, "stop")).catch(() => {});
}
window.addEventListener("qm-session-deleted", event => release((event as CustomEvent<string>).detail));

export function TerminalPanel({id}: {id: string}) {
  const area = useRef<HTMLDivElement>(null);
  const current = shells.get(id);
  const shell = current?.ready ? current : undefined;
  const [loading, setLoading] = useState(false);
  const starting = loading || (!!current && !current.ready);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const cwd = entryOf(id)?.cwd;
  const active = activeShells.value.has(id);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !shell) return;
    el.appendChild(shell.host);
    if (!shell.term.element) shell.term.open(shell.host);
    const size = () => {
      if (!el.clientWidth || !el.clientHeight) return;
      shell.fit.fit();
    };
    const observer = new ResizeObserver(size);
    observer.observe(el);
    size();
    shell.term.focus();
    return () => { observer.disconnect(); shell.host.remove(); };
  }, [shell]);
  async function start() {
    if (!cwd || loading || shells.has(id)) return;
    setLoading(true); setError("");
    try {
      const [{Terminal}, {FitAddon}, {Channel}] = await Promise.all([
        import("@xterm/xterm"), import("@xterm/addon-fit"), import("@tauri-apps/api/core"),
      ]);
      const term = new Terminal({ cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
        fontFamily: "Cascadia Mono, Consolas, monospace", fontSize: 14, lineHeight: 1.15, scrollback: 5000,
        screenReaderMode: true, theme:{background:"#101316",foreground:"#e4e9ee",cursor:"#96b8ff"} });
      const fit = new FitAddon();
      term.loadAddon(fit);
      const host = document.createElement("div");
      const next: Shell = {host,term,fit,ready:false,stopping:false,done:false,serial:Promise.resolve()};
      const output = new Channel<number[]>();
      const send = (action: string, args: object) => {
        if (next.stopping) return;
        next.serial = next.serial.then(async () => {
          if (!next.done && shells.get(id) === next) await command(id, action, args);
        }).catch(e => term.writeln("\r\n" + messageOf(e)));
      };
      output.onmessage = data => {
        if (shells.get(id) !== next) return;
        if (!data.length) {
          next.done = true;
          updateActive();
          term.writeln("\r\nShell exited.");
          term.options.disableStdin = true;
        } else term.write(new Uint8Array(data));
      };
      term.onData(data => send("write", {data}));
      term.onResize(({cols,rows}) => send("resize", {cols,rows}));
      shells.set(id,next);
      next.serial = command(id,"start",{data:cwd,output,cols:term.cols,rows:term.rows});
      await next.serial;
      if (shells.get(id) === next) { next.ready = true; updateActive(); }
    } catch (e) { release(id); setError(messageOf(e)); }
    finally { setLoading(false); }
  }
  return <section class="terminal-panel" aria-label="Project terminal" onKeyDown={e => { if (shell && (e.target as Element).closest(".terminal-surface") && e.key !== "F1") e.stopPropagation(); }}>
    <div class="tool-row">
      <strong title={cwd}>{cwd?.split(/[\\/]/).pop() || "Terminal"}</strong>
      {shell && <span role="status" class={active?"shell-status active":"shell-status"}>{shell.done ? "Exited" : shell.stopping ? "Stopping…" : "Running"}</span>}
      {shell?.done ? <button type="button" disabled={shell.stopping} onClick={async () => { setConfirm(false); if (await stop(id, shell)) await start(); }}>Restart terminal</button> : shell && <>
        <button type="button" onClick={() => { shell.term.clear(); shell.term.focus(); }}>Clear</button>
        {!shell.stopError && <button type="button" disabled={shell.stopping} onClick={() => setConfirm(true)}>End terminal</button>}
      </>}
    </div>
    {shell?.stopError && <div class="tool-row" role="alert">
      {shell.done ? "Could not release the exited shell. Try Restart terminal again." : "Could not end terminal."} {shell.stopError}
      {!shell.done && <button onClick={() => void stop(id, shell)}>Retry ending terminal</button>}
    </div>}
    {confirm && active && shell && <div class="tool-row" role="alert">End this shell and its running work?
      <button onClick={() => setConfirm(false)}>Cancel</button>
      <button onClick={() => { setConfirm(false); void stop(id, shell); }}>End</button>
    </div>}
    {shell ? <div ref={area} class="terminal-surface" /> :
      <div class="tool-empty">
        <svg width="38" height="38" viewBox="0 0 32 32" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><rect x="2" y="4" width="28" height="24" rx="4"/><path d="m8 11 5 5-5 5m8 0h8"/></svg>
        <h2>Project terminal</h2>
        <p>{cwd || "Open a session to choose a project."}</p>
        {canPickFolder() ? <>
          <p>Commands run directly on your computer. The shell stays open when you switch panels.</p>
          <button class="primary" disabled={!cwd || starting} onClick={() => void start()}>{starting && <Beacon active/>}Start terminal</button>
        </> : <p>Open the desktop app to run a shell.</p>}
        {error && <p role="alert" class="error">{error}</p>}
      </div>}
  </section>;
}
