/** Live progress belongs in Activity; the expanded delegation keeps controls and evidence. */
import { Beacon } from "./team.tsx";
import { combinedCall, workerRows, type WorkerRow } from "../state/combined.ts";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { listed, openListed } from "../state/session-list.ts";
import { openSessions } from "../state/sessions.ts";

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

export function delegateRows(chief: string, callId: string) {
  const session = openSessions.value.get(chief);
  return workerRows(chief, callId, session ? [...session.workers.value.values()] : [], listed.value);
}

export function DelegateWorkers({ chief, callId, rows }: { chief: string; callId: string; rows: WorkerRow[] }) {
  const session = openSessions.value.get(chief);
  if (rows.length === 0) return null;
  return (
    <>
    <ul class="delegate-workers" aria-label="Workers of this call">
      {rows.map((row) => (
        <li key={row.id} class={`worker ${row.state}`} data-worker={row.id}>
          {row.running && <Beacon active />}
          <a href="#" class="worker-open worker-job" title={`Open worker for job ${row.job}`} onClick={link(() => openListed(row.entry))}>
            Job {row.job}
          </a>
          <span class="worker-model">{row.model}</span>
          <span class="worker-status">{row.words}</span>
          <a href="#" class="worker-inspector" onClick={link(() => openInspector(row))}>
            Inspector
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
    <a href="#" class="worker-combined" onClick={link(() => openCombined(chief, callId))}>Combined view</a>
    </>
  );
}

function WorkerProgress({ action = "Starting" }: { action?: string }) {
  return <span class="team-status" title={action}>{action}</span>;
}
