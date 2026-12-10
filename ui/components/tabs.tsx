/**
 * The tabs over the open sessions (state/sessions.ts `openSessions`), and the
 * drawer's toggle. A tab shows its session; closing it disconnects the
 * session's stream. Each tab carries where its session stands, from the
 * session list's stream.
 */
import { drawerOpen } from "../state/drawer.ts";
import { go, route } from "../state/route.ts";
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
      <button
        type="button"
        id="drawer-toggle"
        aria-expanded={drawerOpen.value}
        aria-controls="drawer"
        title="Cost, context, requests and Handoff"
        onClick={() => (drawerOpen.value = !drawerOpen.value)}
      >
        Details
      </button>
    </div>
  );
}

function Tab({ session, selected }: { session: LiveSession; selected: boolean }) {
  const s = session.session;
  const entry = entryOf(session.id);
  const ended = session.endReason;
  const state = ended !== undefined ? `ended (${ended})` : entry ? statusWords(entry) : session.busy.value ? "running" : "idle";
  // The status dot's colour, as the sidebar shows it.
  const dot = ended !== undefined ? "ended" : entry?.live?.status === "waiting" ? "waiting" : session.busy.value ? "busy" : "idle";
  return (
    <span class={`tab${selected ? " current" : ""}`} data-session={session.id} data-state={dot}>
      <button type="button" role="tab" aria-selected={selected} title={`${session.id}\n${s.cwd ?? "?"}`} onClick={() => go({ view: "live", id: session.id })}>
        <span class="model">{s.model ?? "?"}</span> <span class="status">{state}</span>
      </button>
      <button type="button" class="close" aria-label={`Close tab ${session.id}`} title="Close this tab (the session keeps running)" onClick={() => closeTab(session.id)}>
        ×
      </button>
    </span>
  );
}
