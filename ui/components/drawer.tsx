/**
 * The drawer: the current session's analysis views, one click from the
 * conversation. Its tabs are the existing views: Cost (the per-turn table),
 * Context (the context usage report), Inspector (the requests, each taken
 * apart in place) and Handoff (the session's Handoff, to start or as
 * started), and Proposals (ticket 10: every ended session's Improvement
 * Proposals waiting for a decision, open or not). Each view reloads when the session changes (a turn ends, a
 * prompt is asked, it ends), from the session list's stream.
 */
import { useSignal } from "@preact/signals";
import { useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { DRAWER_TABS, drawerTab, type DrawerTab } from "../state/drawer.ts";
import { readyHandoff } from "../state/handoff.ts";
import { currentSessionId } from "../state/route.ts";
import { changesOf } from "../state/session-list.ts";
import { ContextView } from "../views/context.tsx";
import { InspectorScreen, RequestsSection, requestsPath } from "../views/inspector.tsx";
import { CostTable } from "../views/session.tsx";
import { Link, LoadFailure, Notes, useLoad } from "./common.tsx";
import { HandoffPanel, HandoffStarted } from "./handoff.tsx";
import { ProposalsPanel } from "./proposals.tsx";

export function Drawer() {
  const id = currentSessionId.value;
  const tab = drawerTab.value;
  const version = id === undefined ? 0 : (changesOf.value.get(id) ?? 0);
  return (
    <aside id="drawer" aria-label="Session analysis">
      <div role="tablist" class="drawer-tabs">
        {DRAWER_TABS.map(([key, label]) => (
          <button type="button" role="tab" aria-selected={tab === key} class={tab === key ? "current" : undefined} onClick={() => (drawerTab.value = key)}>
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" class="drawer-panel">
        {tab === "proposals" ? (
          <ProposalsPanel key={`proposals ${version}`} />
        ) : id === undefined ? (
          <p class="muted">Open a session to see its cost, context, requests and Handoff here.</p>
        ) : (
          <Panel key={`${id} ${tab} ${version}`} id={id} tab={tab} />
        )}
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
      {tab === "cost" && <CostPanel id={id} />}
      {tab === "context" && <ContextView id={id} embedded />}
      {tab === "inspector" && <InspectorPanel id={id} />}
      {tab === "handoff" && <HandoffPanelOf id={id} />}
    </LoadFailure.Provider>
  );
}

function CostPanel({ id }: { id: string }) {
  const cost = useLoad(() => api(`/api/sessions/${encodeURIComponent(id)}/cost`));
  if (!cost) return null;
  return (
    <>
      <h3>Cost</h3>
      <Notes notes={cost.notes} />
      <CostTable cost={cost} id="drawer-cost" />
    </>
  );
}

/** The session's requests; one picked is taken apart in the drawer. */
function InspectorPanel({ id }: { id: string }) {
  const [picked, setPicked] = useState<number>();
  const requests = useLoad(() => api(requestsPath(id)).then((read) => read.requests as any[]));
  if (!requests) return null;
  if (picked !== undefined)
    return (
      <>
        <p>
          <Link action={() => setPicked(undefined)}>All requests</Link>
        </p>
        <InspectorScreen id={id} n={picked} />
      </>
    );
  return requests.length === 0 ? <p class="muted">No requests yet.</p> : <RequestsSection id={id} requests={requests} open={setPicked} />;
}

/** The session's Handoff: its panel when not yet started, what it started when it has, or none yet. */
function HandoffPanelOf({ id }: { id: string }) {
  const loaded = useLoad(() =>
    api(`/api/sessions/${encodeURIComponent(id)}/handoff`).then(async ({ handoff }) =>
      !handoff ? { none: true as const } : handoff.startedSessionId ? { started: handoff } : { ready: await readyHandoff(handoff) },
    ),
  );
  if (!loaded) return null;
  if ("none" in loaded) return <p class="muted">No Handoff in this session yet.</p>;
  return "started" in loaded ? <HandoffStarted handoff={loaded.started} /> : <HandoffPanel ready={loaded.ready} />;
}
