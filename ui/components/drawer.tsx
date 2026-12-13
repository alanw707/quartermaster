/**
 * The drawer: the current session's analysis views, one click from the
 * conversation. Its tabs are the existing views: Usage (per turn, the context
 * against the limit, the tokens and the cost), Changes (milestone eight: the files each
 * turn changed, and restoring them), Checks (milestone nine: each check's verdict, command, output
 * and baseline), Inspector (the requests, each taken
 * apart in place) and Handoff (the session's Handoff, to start or as
 * started), Workers (milestone ten, ticket 06: the Combined view of a delegate call's workers, to accept
 * or discard each one's changes), and Proposals (ticket 10: every ended session's Improvement
 * Proposals waiting for a decision, open or not). Each view reloads when the session changes (a turn ends, a
 * prompt is asked, it ends), from the session list's stream.
 *
 * The selected tab names the panel: no panel repeats it as a heading, so every panel starts
 * at the same height (critique handoff-proposals#2). With no session shown, only Proposals
 * has anything to show: the other tabs are disabled and the drawer shows Proposals, never an
 * empty panel (sessions#6, inspector#7).
 */
import { useSignal } from "@preact/signals";
import { useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { DRAWER_TABS, drawerOpen, drawerTab, shownTab, type DrawerTab } from "../state/drawer.ts";
import { readyHandoff } from "../state/handoff.ts";
import { currentSessionId } from "../state/route.ts";
import { changesOf } from "../state/session-list.ts";
import { openSessions } from "../state/sessions.ts";
import { InspectorScreen, RequestsSection, requestsPath, type RequestList } from "../views/inspector.tsx";
import { UsageView } from "../views/usage.tsx";
import { ChangesPanel } from "./changes.tsx";
import { ChecksPanel } from "./checks.tsx";
import { CombinedPanel } from "./combined.tsx";
import { Link, LoadFailure, useLoad } from "./common.tsx";
import { HandoffPanel, HandoffStarted } from "./handoff.tsx";
import { ProposalsPanel } from "./proposals.tsx";

export function Drawer() {
  const id = currentSessionId.value;
  const tab = shownTab(drawerTab.value, id);
  const version = id === undefined ? 0 : (changesOf.value.get(id) ?? 0);
  return (
    <aside id="drawer" aria-label="Session analysis" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.stopPropagation();
      drawerOpen.value = false;
      document.getElementById("drawer-toggle")?.focus();
    }}>
      <div class="analysis-nav">
      <div role="tablist" class="drawer-tabs" aria-label="Session analysis" onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const at = tabs.findIndex(button => button === document.activeElement);
        if (at === -1) return;
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault();
        tabs[next]!.focus();
        tabs[next]!.click();
      }}>
        {DRAWER_TABS.map(([key, label]) => {
          const off = id === undefined && key !== "proposals";
          return (
            <button
              type="button"
              role="tab"
              id={`drawer-tab-${key}`}
              aria-selected={tab === key}
              tabIndex={tab === key ? 0 : -1}
              aria-controls="drawer-panel"
              disabled={off}
              title={off ? "Open a session to see this" : undefined}
              class={tab === key ? "current" : undefined}
              onClick={() => (drawerTab.value = key)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <button type="button" class="analysis-close" aria-label="Close analysis" title="Close analysis (Esc)" onClick={() => {
        drawerOpen.value = false;
        document.getElementById("drawer-toggle")?.focus();
      }}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button>
      </div>
      <div role="tabpanel" tabIndex={0} id="drawer-panel" class="drawer-panel" aria-labelledby={`drawer-tab-${tab}`}>
        {tab === "proposals" || id === undefined ? <ProposalsPanel key={`proposals ${version}`} /> : <Panel key={`${id} ${tab} ${version}`} id={id} tab={tab} />}
      </div>
    </aside>
  );
}

/** One tab's view of session `id`. A failure to load is told here, not in the middle pane. */
function Panel({ id, tab }: { id: string; tab: DrawerTab }) {
  const problem = useSignal<string | undefined>(undefined);
  if (problem.value)
    return (
      <p class="error" role="alert">
        {problem.value}
      </p>
    );
  return (
    <LoadFailure.Provider value={(error) => (problem.value = messageOf(error))}>
      {tab === "usage" && <UsageView id={id} embedded />}
      {tab === "changes" && <ChangesPanel id={id} />}
      {tab === "checks" && <ChecksPanel id={id} />}
      {tab === "inspector" && <InspectorPanel id={id} />}
      {tab === "handoff" && <HandoffPanelOf id={id} />}
      {tab === "workers" && <CombinedPanel id={id} />}
    </LoadFailure.Provider>
  );
}

/** The session's requests; one picked is taken apart in the drawer. */
function InspectorPanel({ id }: { id: string }) {
  const [picked, setPicked] = useState<number>();
  const list = useLoad(() => api(requestsPath(id)) as Promise<RequestList>);
  if (!list) return null;
  if (picked !== undefined)
    return (
      <>
        <p>
          <Link action={() => setPicked(undefined)}>← All requests</Link>
        </p>
        <InspectorScreen id={id} n={picked} embedded />
      </>
    );
  return list.requests.length === 0 ? <p class="muted">No requests yet.</p> : <RequestsSection id={id} list={list} open={setPicked} heading={false} />;
}

/** The session's Handoff: its panel when not yet started, what it started when it has, or none yet. */
function HandoffPanelOf({ id }: { id: string }) {
  const loaded = useLoad(() =>
    api(`/api/sessions/${encodeURIComponent(id)}/handoff`).then(async ({ handoff }) =>
      !handoff ? { none: true as const } : handoff.startedSessionId ? { started: handoff } : { ready: await readyHandoff(handoff) },
    ),
  );
  if (!loaded) return null;
  if ("none" in loaded) return <NoHandoff id={id} />;
  return "started" in loaded ? <HandoffStarted handoff={loaded.started} /> : <HandoffPanel ready={loaded.ready} />;
}

/**
 * No Handoff yet, and the way to one (critique handoff-proposals#1): Hand off now for a
 * session running in this page, else where a Handoff comes from.
 */
function NoHandoff({ id }: { id: string }) {
  const live = openSessions.value.get(id);
  if (live?.running) {
    const busy = live.busy.value;
    return (
      <>
        <p class="muted">No Handoff in this session yet. A Handoff drafts what the next session needs and starts it, on this model or another.</p>
        <p>
          <button type="button" disabled={busy} title={busy ? "Available when the turn ends" : undefined} onClick={() => void live.handOff()}>
            Hand off now
          </button>
        </p>
      </>
    );
  }
  return <p class="muted">No Handoff in this session. A Handoff is drafted from a running session: continue this one, then use Hand off.</p>;
}
