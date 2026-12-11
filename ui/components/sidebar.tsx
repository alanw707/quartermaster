/**
 * The sessions sidebar: every session, grouped by folder, each with where it
 * stands (running, idle, waiting for permission, ended, interrupted), kept
 * live from the session list's stream (state/session-list.ts). A session
 * this core runs opens in its tab; any other opens its past-session view,
 * and can be deleted from its item (its record goes to the trash).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { messageOf } from "../format.ts";
import { byFolder, deleteSession, listed, listKnown, statusWords, type ListEntry } from "../state/session-list.ts";
import { currentSessionId, go, openSessionView, route } from "../state/route.ts";
import { UpdateBanner } from "./update-banner.tsx";
import { update, type UpdateState } from "../state/update.ts";

/** "2026-12-09 14:03" in local time, from an ISO time (the record's UTC is in the tooltip). */
function shortTime(iso?: string): string {
  const date = iso ? new Date(iso) : undefined;
  if (!date || Number.isNaN(date.getTime())) return iso?.slice(0, 16).replace("T", " ") ?? "?";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** The last folder of a path, for a group's heading; the whole path is its title. */
const lastFolder = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** A link in the sidebar that opens a view, marked as the current page when it is shown. */
function Place({ view, id, label }: { view: "suggestions" | "providers" | "settings"; id?: string; label: string }) {
  return (
    <a
      href="#"
      id={id}
      aria-current={route.value.route.view === view ? "page" : undefined}
      onClick={(event) => {
        event.preventDefault();
        go({ view });
      }}
    >
      {label}
    </a>
  );
}

export function Sidebar() {
  const groups = byFolder(listed.value);
  const current = currentSessionId.value;
  return (
    <nav id="sidebar" aria-label="Sessions by folder">
      <h1 class="brand">
        <a
          href="#"
          id="home"
          onClick={(event) => {
            event.preventDefault();
            go({ view: "sessions" });
          }}
        >
          Quartermaster
        </a>
      </h1>
      <p class="sidebar-actions">
        <a
          href="#"
          id="new-session"
          class="new-session"
          onClick={(event) => {
            event.preventDefault();
            go({ view: "new" });
          }}
        >
          New session
        </a>
      </p>
      {/* The sessions scroll on their own, so the banner and the links below stay in view. */}
      <div class="sidebar-sessions">
        {!listKnown.value && listed.value.length === 0 && <p class="muted">Loading sessions…</p>}
        {listKnown.value && groups.length === 0 && <p class="muted">No sessions yet.</p>}
        {/* Keyed by folder and id: groups reorder by their newest session, and a folder's collapse goes with it. */}
        {groups.map(({ folder, sessions }) => (
          <details open class="folder" key={folder.toLowerCase()}>
            <summary title={folder}>{lastFolder(folder)}</summary>
            <ul>
              {sessions.map((entry) => (
                <Item key={entry.id} entry={entry} current={entry.id === current} />
              ))}
            </ul>
          </details>
        ))}
      </div>
      <UpdateBanner />
      <footer class="sidebar-footer">
        <Place view="suggestions" id="suggestions-link" label="Suggestions" />
        <Place view="providers" label="Providers" />
        <Place view="settings" label="Settings" />
        <Version />
      </footer>
    </nav>
  );
}

/** How this copy was installed, for the version's tooltip. */
const INSTALLED: Record<UpdateState["install"], string> = {
  npm: "installed with npm",
  npx: "run through npx",
  "npm-local": "a project's npm copy",
  other: "installed from a release file, or built from source",
};

/** The version running, at the foot of the sidebar; its commit and install in the tooltip. */
function Version() {
  const state = update.value;
  if (!state) return null;
  // "updates itself" only when it can: an npm install missing its launcher's details cannot.
  const how = `${INSTALLED[state.install]}${state.canUpdate ? ", updates itself" : ""}`;
  return (
    <p id="app-version" class="sidebar-version" title={`commit ${state.commit}, ${how}`}>
      Quartermaster {state.current}
    </p>
  );
}

function Item({ entry, current }: { entry: ListEntry; current: boolean }) {
  const words = statusWords(entry);
  const state = entry.live ? (entry.live.status === "waiting" ? "waiting" : entry.live.busy ? "busy" : "idle") : entry.status;
  /** Why the last delete was refused, shown in the item until the next try. */
  const [problem, setProblem] = useState<string | undefined>(undefined);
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
        <span class="when" title={entry.started ? `started ${entry.started.slice(0, 16).replace("T", " ")} UTC` : undefined}>
          {shortTime(entry.started)}
        </span>
      </a>
      <div class="item-foot">
        <span class="status">{words}</span>
        {entry.status !== "running" && !(entry.status === "interrupted" && !entry.recoverable) && <DeleteControl id={entry.id} onProblem={setProblem} />}
      </div>
      {problem && (
        <p class="error delete-problem" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}

/**
 * A session's Delete, shown on hover and on keyboard focus of its item (a
 * session that is not running). The first press asks in place, "Delete?"
 * with Yes and No (no browser confirm: the app runs in a webview); Yes moves
 * its record to the trash and the list drops it. A refusal goes to `onProblem`.
 */
function DeleteControl({ id, onProblem }: { id: string; onProblem: (message: string | undefined) => void }) {
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  /** Whether the developer has pressed it yet: focus moves with the control only then, never on first showing. */
  const pressed = useRef(false);
  // Focus follows the control as it changes, so the keyboard stays on it.
  useEffect(() => {
    if (!pressed.current) return;
    (asking ? yes : button).current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        ref={button}
        type="button"
        class="delete-session"
        aria-label={`Delete session ${id}`}
        onClick={() => {
          pressed.current = true;
          onProblem(undefined);
          setAsking(true);
        }}
      >
        Delete
      </button>
    );
  }
  return (
    <span class="delete-confirm" role="group" aria-label={`Delete session ${id}?`}>
      Delete?
      <button
        ref={yes}
        type="button"
        disabled={deleting}
        onClick={async () => {
          setDeleting(true);
          try {
            await deleteSession(id);
          } catch (error) {
            onProblem(messageOf(error));
            setDeleting(false);
            setAsking(false);
          }
        }}
      >
        Yes
      </button>
      <button type="button" disabled={deleting} onClick={() => setAsking(false)}>
        No
      </button>
    </span>
  );
}
