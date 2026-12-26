/**
 * The tabs over the open sessions (state/sessions.ts `openSessions`), and the
 * drawer's toggle. A tab shows its session; closing it disconnects the
 * session's stream. Each tab carries where its session stands, from the
 * session list's stream.
 */
import { useLayoutEffect, useRef } from "preact/hooks";
import { endStatus } from "../state/session-words.ts";
import { SessionMenu } from "./session-menu.tsx";
import { activeShells } from "./terminal.tsx";
import { drawerOpen } from "../state/drawer.ts";
import { currentSessionId, go, route } from "../state/route.ts";
import { sessionName, shortName, entryOf, statusWords, toldApartBy } from "../state/session-list.ts";
import { closeTab, openSessions, type LiveSession } from "../state/sessions.ts";

export function TabBar() {
  const running = !!currentSessionId.value && activeShells.value.has(currentSessionId.value);
  const sessions = [...openSessions.value.values()];
  const current = route.value.route;
  const shown = current.view === "live" ? current.id : undefined;
  const live = shown === undefined ? undefined : openSessions.value.get(shown);
  const strip = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const tabStop = sessions.some(s => s.id === shown) ? shown : sessions[0]?.id;
  useLayoutEffect(() => {
    const row = strip.current!;
    const active = row.querySelector<HTMLElement>(".current");
    if (closing.current) {
      closing.current = false;
      (row.querySelector<HTMLElement>('[aria-pressed][tabindex="0"]') ?? document.getElementById("drawer-toggle"))?.focus();
    }
    // Scroll this strip only. Opening Details or resizing must not move the reader in the exchange.
    const reveal = () => {
      // Fit whole tabs at roughly 11rem each, including after a text size change.
      const unit = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const slots = Math.max(1, Math.floor(row.clientWidth / (14 * unit)));
      row.style.setProperty("--slot", 100 / slots + "%");
      if (!active) return;
      const bounds = row.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < bounds.left) row.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) row.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(row);
    return () => resize.disconnect();
  }, [shown, sessions.length]);
  return (
    <div id="tabbar">
      <div id="tabs" ref={strip} role="group" aria-label="Open sessions" onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[aria-pressed]')];
        const index = tabs.findIndex(tab => tab === event.target);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        tabs[next]!.focus({ preventScroll: true });
        tabs[next]!.click();
      }}>
        {sessions.map((session) => (
          <Tab key={session.id} session={session} selected={session.id === shown} focusable={session.id === tabStop}
            close={() => { closing.current = true; closeTab(session.id); }} />
        ))}
      </div>
      {sessions.length > 1 && (
        <label class="tab-picker" title="Switch between open sessions">
          <span aria-hidden="true">{sessions.length} ▾</span>
          <select aria-label="Switch open session" value={shown ?? ""} onChange={event => go({ view: "live", id: event.currentTarget.value })}>
            <option value="" disabled>Open sessions</option>
            {sessions.map(session => (
              <option key={session.id} value={session.id}>
                {sessionName(session.id, session.session)}
              </option>
            ))}
          </select>
        </label>
      )}
      {/* Keyed, so another session's menu never shows this one's question or stays open over it. */}
      {live && <SessionMenu key={live.id} session={live} />}
      {/*
       * A toggle, not a fifth tab (critique inspector#1): a panel icon and a raised look when
       * open, no underline. With no session shown, the drawer has only Proposals to show, and
       * the toggle says so (sessions#6).
       */}
      <button
        type="button"
        id="drawer-toggle" aria-label="Tools panel" aria-description={running ? "Terminal running" : "Browser, terminal and session analysis"}
        onKeyDown={event => {
          if (event.key === "Escape" && drawerOpen.value) {
            event.stopPropagation();
            drawerOpen.value = false;
          }
        }}
        aria-expanded={drawerOpen.value}
        aria-controls="drawer"
        title="Browser, project files, terminal and session analysis"
        onClick={() => (drawerOpen.value = !drawerOpen.value)}
      >
        <svg class="panel-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" />
          <path d="M10 2.5v11" stroke="currentColor" />
          {drawerOpen.value && <rect x="10" y="2.5" width="4.5" height="11" fill="currentColor" opacity="0.35" />}
        </svg>
        <span class="toggle-text">Tools</span>{running && !drawerOpen.value && <span class="shell-dot" title="Terminal running"/>}
      </button>
    </div>
  );
}

function Tab({ session, selected, focusable, close }: { session: LiveSession; selected: boolean; focusable: boolean; close: () => void }) {
  const discard = useRef<HTMLDialogElement>(null);
  const s = session.session;
  const entry = entryOf(session.id);
  const ended = session.endReason;
  const name = entry ? shortName(entry) : sessionName(session.id, s);
  const latest = entry && toldApartBy(entry);
  const title = latest ? `${name} · ${latest}` : name;
  const state = ended !== undefined ? endStatus(ended) : entry ? statusWords(entry) : session.busy.value ? "running" : "idle";
  // The status dot's colour, as the sidebar shows it.
  const dot = ended !== undefined ? "ended" : entry?.live?.status === "waiting" ? "waiting" : entry?.live?.busy || entry?.live?.background || session.busy.value ? "busy" : "idle";
  return (
    <span class={`tab${selected ? " current" : ""}`} data-session={session.id} data-state={dot}>
      <button
        type="button"
        aria-pressed={selected}
        tabIndex={focusable ? 0 : -1}
        title={`${title}\n${s.model ?? "Session"} · ${state}\n${s.cwd ?? "?"}`}
        onClick={() => { if (!selected) go({ view: "live", id: session.id }); }}
      >
        <span class="tab-title">{latest ? <><span class="name">{name}</span><span class="latest">{latest}</span></> : name}</span>{" "}
        {/* Its dot says idle or running; the words show when there is more to say. */}
        <span class={`status${state === "running" || state === "idle" ? ` ${state}` : ""}`}>{state}</span>
      </button>
      <button type="button" class="close" tabIndex={focusable ? 0 : -1} aria-label={`Close tab ${title}`} title="Close this tab (the session keeps running)" onClick={() => {
        if (session.draft.peek().length || session.draftImages.peek().length) discard.current?.showModal();
        else close();
      }}>
        ×
      </button>
      <dialog class="dialog" ref={discard} aria-label="Discard unsent draft?">
        <strong>Discard unsent draft?</strong>
        <p>Closing this tab will discard your draft in {title}.</p>
        <div class="answer">
          <button type="button" onClick={() => discard.current?.close()}>Keep editing</button>
          <button type="button" class="danger" onClick={() => { discard.current?.close(); close(); }}>Discard and close</button>
        </div>
      </dialog>
    </span>
  );
}
