/**
 * Under a `delegate` card (milestone ten, ticket 07): each job's worker, with a link to its own
 * session (its past-session view, read from its record, live or ended) and one to its Inspector
 * (that session with the drawer open on Inspector). The workers are the session list's entries
 * whose `brief` names this session and this call, so a worker shows as soon as it starts, and
 * where it stands (running, reported) as the list's stream tells it.
 */
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { listed, openListed, statusWords, workersOfCall, type ListEntry } from "../state/session-list.ts";

/** Open a worker's session with the drawer on its Inspector. */
function openInspector(worker: ListEntry): void {
  drawerTab.value = "inspector";
  drawerOpen.value = true;
  openListed(worker);
}

export function WorkerLinks({ chief, callId }: { chief: string; callId: string }) {
  const workers = workersOfCall(listed.value, chief, callId);
  if (workers.length === 0) return null;
  return (
    <ul class="worker-links" aria-label="Workers of this call">
      {workers.map((worker) => (
        <li key={worker.id} data-worker={worker.id}>
          <span class="worker-job">{`Job ${worker.brief!.job}`}</span>
          <span class="worker-model">{worker.model ?? "?"}</span>
          <span class="worker-status">{statusWords(worker)}</span>
          <a
            href="#"
            class="worker-open"
            title={worker.title ?? worker.id}
            onClick={(event) => {
              event.preventDefault();
              openListed(worker);
            }}
          >
            Open worker
          </a>
          <a
            href="#"
            class="worker-inspector"
            onClick={(event) => {
              event.preventDefault();
              openInspector(worker);
            }}
          >
            Inspector
          </a>
        </li>
      ))}
    </ul>
  );
}
