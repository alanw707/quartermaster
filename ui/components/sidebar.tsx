/**
 * The sessions sidebar: every session, grouped by folder, each with where it
 * stands (running, idle, waiting for permission, ended, interrupted), kept
 * live from the session list's stream (state/session-list.ts). A session
 * this core runs opens in its tab; any other opens its past-session view,
 * and can be deleted from its item (its record goes to the trash). A folder's
 * heading says its branch and, for a worktree, which repository it is a
 * worktree of (milestone eight, ticket 08, read by the core); a pencil marks a
 * session that changed files in its current turn. A chief's workers nest under it (milestone ten,
 * ticket 07), collapsed at first behind how many there are and how many run, open when one is shown.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { localTime, messageOf } from "../format.ts";
import { signal } from "@preact/signals";
import {
  deleteSession,
  openListed,
  foldersGit,
  gitWords,
  listed,
  listKnown,
  statusWords,
  treeByFolder,
  workersWords,
  type ListEntry,
  type ListNode,
} from "../state/session-list.ts";
import { folderLabels } from "../state/session-words.ts";
import { currentSessionId, go, route } from "../state/route.ts";
import { LibraryButton } from "./studio.tsx";
import { UpdateBanner } from "./update-banner.tsx";
import { update, type UpdateState } from "../state/update.ts";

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
  const groups = treeByFolder(listed.value);
  const labels = folderLabels(groups.map((group) => group.folder));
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
        <LibraryButton />
      </p>
      {/* The sessions scroll on their own, so the banner and the links below stay in view. */}
      <div class="sidebar-sessions">
        {route.value.route.view !== "error" && !listKnown.value && listed.value.length === 0 && <p class="muted">Loading sessions…</p>}
        {listKnown.value && groups.length === 0 && <p class="muted">No sessions yet.</p>}
        {/* Keyed by folder and id: groups reorder by their newest session, and a folder's collapse goes with it. */}
        {groups.map(({ folder, nodes }) => (
          <details open class="folder" key={folder.toLowerCase()}>
            <FolderHeading folder={folder} label={labels.get(folder) ?? folder} />
            <ul>
              {nodes.map((node) => (
                <Node key={node.session.id} node={node} current={current} />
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

/** A folder group's heading: its name, then its branch and "worktree of <repo>" when it is in git. */
function FolderHeading({ folder, label }: { folder: string; label: string }) {
  const git = gitWords(foldersGit.value.get(folder.toLowerCase()));
  return (
    <summary title={folder}>
      <svg class="folder-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 16V4a1 1 0 0 1 1-1h5l2 2h6a1 1 0 0 1 1 1v2" />
        <path class="folder-closed" d="M17 8v8H2" />
        <path class="folder-open" d="M2 16l2-8h15l-2 8z" />
      </svg>
      <span class="folder-name">{label}</span>
      {git.branch && (
        <span class="folder-git">
          <span class="folder-branch" title={`branch ${git.branch}`}>
            {git.branch}
          </span>
          {git.worktree && <span class="folder-worktree">{git.worktree}</span>}
        </span>
      )}
    </summary>
  );
}

/** The pencil on a session that changed files in its current turn (or its last, until the next starts). */
function Pencil() {
  return (
    <span class="writing-mark" role="img" aria-label="changed files this turn" title="changed files this turn">
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <path d="M11.3 1.3a1 1 0 0 1 1.4 0l2 2a1 1 0 0 1 0 1.4l-8.5 8.5-3.4 1a.5.5 0 0 1-.6-.6l1-3.4z" fill="currentColor" />
      </svg>
    </span>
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

/** Each chief's workers shown or hidden as the developer left them; a chief not in it shows them only when one of its sessions is shown. */
const workersOpen = signal<ReadonlyMap<string, boolean>>(new Map());

const inTree = (node: ListNode, id: string | undefined): boolean => node.workers.some((w) => w.session.id === id || inTree(w, id));

/** A session's item, and under it, when it is a chief, its workers in a list of their own. */
function Node({ node, current }: { node: ListNode; current: string | undefined }) {
  const id = node.session.id;
  const open = workersOpen.value.get(id) ?? inTree(node, current);
  return (
    <>
      <Item entry={node.session} current={id === current} worker={node.session.brief !== undefined} />
      {node.workers.length > 0 && (
        <li class="workers-of" data-chief={id}>
          <details
            class="workers"
            open={open}
            onToggle={(event) => {
              const now = (event.currentTarget as HTMLDetailsElement).open;
              if (now !== open) workersOpen.value = new Map(workersOpen.value).set(id, now);
            }}
          >
            <summary aria-label={`Workers of session ${id}`}>{workersWords(node)}</summary>
            <ul>
              {node.workers.map((worker) => (
                <Node key={worker.session.id} node={worker} current={current} />
              ))}
            </ul>
          </details>
        </li>
      )}
    </>
  );
}

function Item({ entry, current, worker = false }: { entry: ListEntry; current: boolean; worker?: boolean }) {
  const words = statusWords(entry);
  const stamp = localTime(entry.started);
  const compact = stamp.startsWith(localTime(new Date().toISOString()).slice(0, 10))
    ? stamp.slice(11) : stamp.slice(0, 4) === String(new Date().getFullYear()) ? stamp.slice(5, 10) : stamp.split(" ")[0];
  const state = entry.live ? (entry.live.status === "waiting" ? "waiting" : entry.live.busy ? "busy" : "idle") : entry.status;
  /** Why the last delete was refused, shown in the item until the next try. */
  const [problem, setProblem] = useState<string | undefined>(undefined);
  return (
    <li
      data-session={entry.id}
      class={`session-item ${state}${worker ? " worker" : ""}${current ? " current" : ""}`}
      aria-current={current ? "true" : undefined}
    >
      <a
        href="#"
        title={`${entry.title ? `${entry.title}\n` : ""}${entry.id}\n${entry.provider ?? "?"}, ${entry.model ?? "?"}\n${entry.cwd ?? "?"}`}
        onClick={(event) => {
          event.preventDefault();
          openListed(entry);
        }}
      >
        {/* Titled by its first message; until one is sent, by its model. */}
        <span class="title">{entry.title ?? entry.model ?? "?"}</span>
        <span class="when" title={stamp}><span class="stamp-full">{stamp}</span><span aria-hidden="true">{compact}</span></span>
      </a>
      <div class="item-foot">
        <span class="item-meta">
          {entry.live?.writing && <Pencil />}
          <span class="status">{words}</span>
          {entry.title && entry.model && <span class="item-model">{` · ${entry.model}`}</span>}
        </span>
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
