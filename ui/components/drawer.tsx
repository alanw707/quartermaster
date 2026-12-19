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
import { ToolGuide } from "./tool-guide.tsx";
import { previewRevision } from "../state/preview.ts";
import { BrowserPanel } from "./browser.tsx";
import { TerminalPanel, activeShells } from "./terminal.tsx";
import { expanded } from "./panes.tsx";
import { useContext, useEffect, useLayoutEffect, useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { DRAWER_TABS, drawerOpen, drawerTab, shownTab, takeFocus, type DrawerTab } from "../state/drawer.ts";
import { readyHandoff } from "../state/handoff.ts";
import { currentSessionId } from "../state/route.ts";
import { changesOf } from "../state/session-list.ts";
import { openSessions } from "../state/sessions.ts";
import { requestsPath, type RequestList } from "../state/requests.ts";
import { lazy } from "../lazy.tsx";
import { ChangesPanel } from "./changes.tsx";
import { ChecksPanel } from "./checks.tsx";
import { CombinedPanel } from "./combined.tsx";
import { Link, LoadFailure, LoadVersion, useLoad } from "./common.tsx";
import { HandoffPanel, HandoffStarted } from "./handoff.tsx";
import { ProposalsPanel } from "./proposals.tsx";

// The Inspector and Usage views are loaded as their tab is first shown (lazy.tsx).
const UsageView = lazy(() => import("../views/usage.tsx").then(m => m.UsageView));
const InspectorScreen = lazy(() => import("../views/inspector.tsx").then(m => m.InspectorScreen));
const RequestsSection = lazy(() => import("../views/inspector.tsx").then(m => m.RequestsSection));

export function Drawer() {
  const id = currentSessionId.value;
  const tab = shownTab(drawerTab.value, id);
  const tools = tab === "browser" || tab === "terminal";
  const full = expanded.value && tools;
  useLayoutEffect(() => {
    if (!tools) expanded.value = false;
    const compact = matchMedia("(max-width: 60rem)");
    const elements = ["sidebar","main"].map(name => document.getElementById(name)!);
    const sync = () => {
      const overlay = full || compact.matches;
      elements.forEach(el => el.inert = overlay);
      if (overlay && !document.activeElement?.closest("#drawer")) {
        document.querySelector<HTMLElement>("#drawer .current")?.focus();
      }
    };
    sync();
    compact.addEventListener("change",sync);
    return () => {
      compact.removeEventListener("change",sync);
      elements.forEach(el => el.inert = false);
    };
  }, [full,tools]);
  useLayoutEffect(() => () => { expanded.value = false; }, []);
  const closeTools = () => {
    // Return focus in the same interaction, even on a throttled WebView.
    const main = document.getElementById("main");
    if (main) main.inert = false;
    drawerOpen.value = false;
    document.getElementById("drawer-toggle")?.focus();
  };
  const version = tools || id === undefined ? 0 : (changesOf.value.get(id) ?? 0);
  return (
    <aside id="drawer" class={full ? "maximized" : undefined} aria-label="Session tools" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.stopPropagation();
      if (full) { expanded.value = false; return; }
      closeTools();
    }}>
      <div class="analysis-nav">
        <div role="group" class="drawer-tabs" aria-label="Session tools">
          {(["browser","terminal"] as const).map(key => <button type="button" key={key}
            aria-label={key==="browser"?"Browser":"Terminal"}
            aria-description={key==="terminal" && id && activeShells.value.has(id) ? "Shell running" : undefined}
            aria-pressed={tab === key} class={tab === key ? "current" : undefined}
            disabled={key==="terminal" && !id} aria-controls="drawer-panel"
            title={key === "browser" ? "Browse websites and project files" : id ? "Project terminal" : "Open a session to start a terminal"}
            onClick={() => { drawerTab.value = key; }}>
            <svg viewBox="0 0 20 20" width="16" height="16" stroke="currentColor" stroke-width="1.5" fill="none" aria-hidden="true">
              {key === "browser" ? <><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.5" ry="8"/><path d="M2 10h16"/></> :
                <path d="m3 5 5 5-5 5m6 0h8"/>}
            </svg>{key === "browser" ? "Browser" : "Terminal"}
            {key==="terminal" && id && activeShells.value.has(id) && <span class="shell-dot" title="Terminal running" aria-label="Terminal running" role="status"/>}
          </button>)}
          <select id="analysis-view" aria-label="Analysis view" aria-controls="drawer-panel" class={!tools ? "current" : undefined}
            value={tools ? "" : tab} onChange={e => {drawerTab.value = e.currentTarget.value as DrawerTab;}}>
            {tools && <option disabled value="">Analysis</option>}
            {[["Review this session",2,5],["Requests and context",5,7],["Team and feedback",7,9]].map(([label,start,end]) =>
              <optgroup key={label} label={String(label)}>{DRAWER_TABS.slice(Number(start),Number(end)).map(([key,name]) =>
                <option value={key} key={key} disabled={!id && key !== "proposals"}>{name}</option>)}</optgroup>)}
          </select>
        </div>
        {tools && <button class="panel-expand" type="button" aria-label={full ? "Restore panel" : "Maximize panel"}
          title={full ? "Restore panel" : "Maximize panel"} onClick={()=>expanded.value = !full}>
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d={full ? "M2 7h5V2m6 0v5h5M2 13h5v5m6 0v-5h5" : "M3 8V3h5m4 0h5v5M3 12v5h5m4 0h5v-5"}/>
          </svg>
        </button>}
        <ToolGuide session={!!id}/>
      <button type="button" class="analysis-close" aria-label="Close tools" title="Close tools (Esc)" onClick={closeTools}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button>
      </div>
      <div role="region" tabIndex={0} id="drawer-panel" class={tools ? "drawer-panel tools" : "drawer-panel"} aria-label={tab}>
        {tab === "browser" ? <BrowserPanel key={(id ?? "web")+":"+previewRevision.value} id={id}/> :
          tab === "terminal" && id ? <TerminalPanel key={id} id={id}/> :
          // Kept mounted as the session changes: its figures are read again (`LoadVersion`) and replaced as they arrive.
          <LoadVersion.Provider value={version}>
            {tab === "proposals" || id === undefined ? <ProposalsPanel key="proposals" /> : <Panel key={`${id} ${tab}`} id={id} tab={tab} />}
          </LoadVersion.Provider>}
      </div>
    </aside>
  );
}

/** One tab's view of session `id`. A failure to load is told here, not in the middle pane. */
function Panel({ id, tab }: { id: string; tab: DrawerTab }) {
  const problem = useSignal<string | undefined>(undefined);
  // A failure is told until the session next changes, when the tab is read again.
  const version = useContext(LoadVersion);
  useEffect(() => {
    problem.value = undefined;
  }, [version]);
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
  // A check's evidence (#110): the turn whose requests to open.
  const [focusTurn] = useState(() => takeFocus("inspector")?.turn);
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
  return list.requests.length === 0 ? <p class="muted">No requests yet.</p> : <RequestsSection id={id} list={list} open={setPicked} heading={false} focusTurn={focusTurn} />;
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
