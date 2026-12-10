/**
 * The sessions sidebar: every session, grouped by folder, each with where it
 * stands (running, idle, waiting for permission, ended, interrupted), kept
 * live from the session list's stream (state/session-list.ts). A session
 * this core runs opens in its tab; any other opens its past-session view.
 */
import { byFolder, listed, listKnown, statusWords, type ListEntry } from "../state/session-list.ts";
import { currentSessionId, go, openSessionView, route } from "../state/route.ts";

/** "2026-12-09 14:03", from an ISO time. */
const shortTime = (iso?: string) => (iso ? iso.slice(0, 16).replace("T", " ") : "?");

/** The last folder of a path, for a group's heading; the whole path is its title. */
const lastFolder = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function Sidebar() {
  const groups = byFolder(listed.value);
  const current = currentSessionId.value;
  return (
    <nav id="sidebar" aria-label="Sessions by folder">
      <p class="sidebar-actions">
        <button type="button" onClick={() => go({ view: "new" })}>
          + New
        </button>
      </p>
      {!listKnown.value && listed.value.length === 0 && <p class="muted">Loading sessions…</p>}
      {listKnown.value && groups.length === 0 && <p class="muted">No sessions yet.</p>}
      {groups.map(({ folder, sessions }) => (
        <details open class="folder">
          <summary title={folder}>{lastFolder(folder)}</summary>
          <ul>
            {sessions.map((entry) => (
              <Item entry={entry} current={entry.id === current} />
            ))}
          </ul>
        </details>
      ))}
      <footer class="sidebar-footer">
        <button type="button" aria-current={route.value.route.view === "providers" ? "page" : undefined} onClick={() => go({ view: "providers" })}>
          Providers
        </button>
        <button type="button" aria-current={route.value.route.view === "settings" ? "page" : undefined} onClick={() => go({ view: "settings" })}>
          Settings
        </button>
      </footer>
    </nav>
  );
}

function Item({ entry, current }: { entry: ListEntry; current: boolean }) {
  const words = statusWords(entry);
  const state = entry.live ? (entry.live.status === "waiting" ? "waiting" : entry.live.busy ? "busy" : "idle") : entry.status;
  return (
    <li data-session={entry.id} class={`session-item ${state}${current ? " current" : ""}`} aria-current={current ? "true" : undefined}>
      <a
        href="#"
        title={`${entry.id}\n${entry.provider ?? "?"}, ${entry.model ?? "?"}\n${entry.cwd ?? "?"}`}
        onClick={(event) => {
          event.preventDefault();
          openSessionView(entry.id, entry.status);
        }}
      >
        <span class="model">{entry.model ?? "?"}</span>
        <span class="when">{shortTime(entry.started)}</span>
      </a>
      <span class="status">{words}</span>
    </li>
  );
}
