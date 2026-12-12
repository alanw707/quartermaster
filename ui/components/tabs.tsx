/**
 * The tabs over the open sessions (state/sessions.ts `openSessions`), and the
 * drawer's toggle. A tab shows its session; closing it disconnects the
 * session's stream. Each tab carries where its session stands, from the
 * session list's stream.
 */
import { endStatus } from "../state/session-words.ts";
import { drawerOpen } from "../state/drawer.ts";
import { currentSessionId, go, route } from "../state/route.ts";
import { entryOf, statusWords } from "../state/session-list.ts";
import { closeTab, openSessions, type LiveSession } from "../state/sessions.ts";

export function TabBar() {
  const sessions = [...openSessions.value.values()];
  const current = route.value.route;
  const shown = current.view === "live" ? current.id : undefined;
  return (
    <div id="tabbar">
      <div id="tabs" role="tablist" aria-label="Open sessions">
        {sessions.map((session) => (
          <Tab session={session} selected={session.id === shown} />
        ))}
      </div>
      {/*
       * A toggle, not a fifth tab (critique inspector#1): a panel icon and a raised look when
       * open, no underline. With no session shown, the drawer has only Proposals to show, and
       * the toggle says so (sessions#6).
       */}
      <button
        type="button"
        id="drawer-toggle"
        onKeyDown={event => {
          if (event.key === "Escape" && drawerOpen.value) {
            event.stopPropagation();
            drawerOpen.value = false;
          }
        }}
        aria-expanded={drawerOpen.value}
        aria-controls="drawer"
        title={`${drawerOpen.value ? "Hide" : "Show"} the drawer: ${currentSessionId.value === undefined ? "the Improvement Proposals waiting for a decision" : "this session's usage, requests and Handoff, and the proposals"}`}
        onClick={() => (drawerOpen.value = !drawerOpen.value)}
      >
        <svg class="panel-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" />
          <path d="M10 2.5v11" stroke="currentColor" />
          {drawerOpen.value && <rect x="10" y="2.5" width="4.5" height="11" fill="currentColor" opacity="0.35" />}
        </svg>
        Details
      </button>
    </div>
  );
}

function Tab({ session, selected }: { session: LiveSession; selected: boolean }) {
  const s = session.session;
  const entry = entryOf(session.id);
  const ended = session.endReason;
  const state = ended !== undefined ? endStatus(ended) : entry ? statusWords(entry) : session.busy.value ? "running" : "idle";
  // The status dot's colour, as the sidebar shows it.
  const dot = ended !== undefined ? "ended" : entry?.live?.status === "waiting" ? "waiting" : session.busy.value ? "busy" : "idle";
  return (
    <span class={`tab${selected ? " current" : ""}`} data-session={session.id} data-state={dot}>
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        aria-label={`${s.model ?? "Session"}, ${state}, ${entry?.title || session.id}`}
        title={`${session.id}\n${s.cwd ?? "?"}`}
        onClick={() => go({ view: "live", id: session.id })}
      >
        <span class="model">{s.model ?? "?"}</span> <span class="status">{state}</span>
      </button>
      <button type="button" class="close" aria-label={`Close tab ${session.id}`} title="Close this tab (the session keeps running)" onClick={() => closeTab(session.id)}>
        ×
      </button>
    </span>
  );
}
