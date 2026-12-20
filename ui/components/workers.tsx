/**
 * The workers of a `delegate` call, under its card (milestone ten, tickets 05 to 07): one row per job, with
 * its model and where it stands (running, reported, stopped, cancelled, failed); Open worker (its own
 * session, read from its record) and Inspector (that session with the drawer on its Inspector); Cancel while
 * it runs, which stops it and keeps its worktree and record; and Combined view, the drawer's Workers tab on
 * this call, where its changes are accepted or discarded (ticket 06).
 *
 * The rows come from the chief's live session while this page watches it run (`worker_started`,
 * `worker_ended`), else from the session list, whose stream tells a worker's start and end.
 */
import { Beacon } from "./team.tsx";
import { combinedCall, workerRows, type WorkerRow } from "../state/combined.ts";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { listed, openListed } from "../state/session-list.ts";
import { openSessions } from "../state/sessions.ts";
import { showMarks } from "../state/appearance.ts";

/** Open a worker's session with the drawer on its Inspector. */
function openInspector(row: WorkerRow): void {
  drawerTab.value = "inspector";
  drawerOpen.value = true;
  openListed(row.entry);
}

/** Open the drawer's Workers tab on this call's Combined view. */
export function openCombined(chief: string, toolCallId: string): void {
  combinedCall.value = { chief, toolCallId };
  drawerTab.value = "workers";
  drawerOpen.value = true;
}

const link = (action: () => void) => (event: Event) => {
  event.preventDefault();
  action();
};

export function DelegateWorkers({ chief, callId }: { chief: string; callId: string }) {
  const session = openSessions.value.get(chief);
  const rows = workerRows(chief, callId, session ? [...session.workers.value.values()] : [], listed.value);
  if (rows.length === 0) return null;
  return (
    <ul class="delegate-workers" aria-label="Workers of this call">
      {rows.map((row) => (
        <li key={row.id} class={`worker ${row.state}`} data-worker={row.id}>
          {row.running && <Beacon active />}
          <span class="worker-job">{showMarks.value ? "Worker" : `Job ${row.job}`}</span>
          <span class="worker-model">{row.model}</span>
          <span class="worker-status">{row.words}</span>
          <a href="#" class="worker-open" title={`Open job ${row.job}`} onClick={link(() => openListed(row.entry))}>
            Open worker
          </a>
          <a href="#" class="worker-inspector" onClick={link(() => openInspector(row))}>
            Inspector
          </a>
          <a href="#" class="worker-combined" title="Its changes beside the other workers', to accept or discard" onClick={link(() => openCombined(chief, callId))}>
            Combined view
          </a>
          {row.running && session && <WorkerProgress action={session.workers.value.get(row.id)?.activity?.action} />}
          {row.running && session && (
            <button type="button" class="cancel-worker" title={`Cancel job ${row.job}; its worktree and record are kept`} onClick={() => void session.cancelWorker(row.id)}>
              Cancel
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function WorkerProgress({ action = "Starting" }: { action?: string }) {
  return <span class="team-status" title={action}>{action}</span>;
}
