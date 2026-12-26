/**
 * The sessions sidebar: every session, grouped by folder, each with where it
 * stands (including background work between turns), kept
 * live from the session list's stream (state/session-list.ts). A session
 * this core runs opens in its tab; any other opens its past-session view,
 * and can be deleted from its item (its record goes to the trash). A folder's
 * heading says its branch and, for a worktree, which repository it is a
 * worktree of (milestone eight, ticket 08, read by the core). A chief's workers nest under it (milestone ten,
 * ticket 07), collapsed at first behind how many there are and how many run, open when one is shown.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { post } from "../api.ts";
import type { trashPreview as previewStorage } from "../../src/serve/trash-preview.ts";
import { localTime, messageOf, plural } from "../format.ts";
import { splitLinks, trashGroup, type TrashTarget } from "../../src/workers/trash.ts";
import { signal } from "@preact/signals";
import {
  sidebar, saveSidebar, conversationKey,
  deleteSession, trashSessions,
  openListed,
  foldersGit,
  gitWords,
  listed,
  needsAttention,
  listKnown,
  statusWords,
  conversationList,
  sessionName, shortName, toldApartBy,
  treeByFolder,
  workersWords,
  type ListEntry,
  type ListNode,
} from "../state/session-list.ts";
import { folderLabels } from "../state/session-words.ts";
import { currentSessionId, go, route } from "../state/route.ts";
import { openSessions } from "../state/sessions.ts";
import { findPlaces, searchSettings, type Place } from "../state/places.ts";
import { LibraryButton } from "./studio.tsx";
import { UpdateBanner } from "./update-banner.tsx";
import { collapsed, SidebarToggle } from "./panes.tsx";
import { update, type UpdateState } from "../state/update.ts";

/** The sidebar's dialogs, kept outside it: a narrow window hides the sidebar, and a dialog inside would go with it. */
export function SidebarDialogs() {
  return <>
    <RenameDialog />
    {trashPreview.value && <TrashConfirmation {...trashPreview.value} />}
  </>;
}

export function Sidebar() {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const [attention, setAttention] = useState(false);
  const all = conversationList.value;
  const prefs = sidebar.value;
  const waiting = needsAttention;
  const places = findPlaces(search, currentSessionId.value !== undefined);
  const visit = (open: Place["open"]) => { setSearch(""); open(); };
  const filtering = !!query || attention;
  const open = openSessions.value;
  const current = currentSessionId.value;
  // Grouped again only when the list, the preferences, the search or the open tabs change, not on every redraw.
  const { needs, entries, direct, groups, labels, pinned } = useMemo(() => {
    const needs = all.filter(waiting).length;
    const cutoff = Date.now() - (prefs.archiveDays ?? 0) * 86400000;
    const protectedIds = new Set(all.flatMap(e => [e.from, e.autoFrom, e.brief?.chief].filter(Boolean)));
    const entries = filtering || !prefs.archiveDays ? all : all.filter(e =>
      e.status !== "ended" || e.brief || e.from || e.autoFrom || waiting(e) || protectedIds.has(e.id) ||
      open.has(e.id) || e.id === current || prefs.pins.includes(conversationKey(e)) ||
      !e.endedAt || !(Date.parse(e.endedAt) < cutoff));
    const matches = (entry: ListEntry) => (!attention || waiting(entry)) && [prefs.sessions[conversationKey(entry)], prefs.folders[entry.cwd?.toLowerCase() ?? ""], entry.title, entry.cwd, entry.id, entry.model, entry.provider, statusWords(entry)]
      .some(value => value?.toLowerCase().includes(query));
    // Keep workers with their parent even when the title filter hides other projects.
    const direct = new Set(filtering ? entries.filter(matches).map(e => e.id) : []);
    const ids = new Set(direct);
    if (filtering) {
      const parents = new Map(entries.map(e => [e.id, e.brief?.chief]));
      for (const id of ids) {
        const parent = parents.get(id);
        if (parent) ids.add(parent);
      }
    }
    const groups = treeByFolder(filtering ? entries.filter(e => ids.has(e.id)) : entries);
    const labels = folderLabels(groups.map((group) => group.folder));
    const byKey = new Map(entries.filter(e => !filtering || direct.has(e.id)).map(e => [conversationKey(e), e]));
    const pinned = prefs.pins.map(key => byKey.get(key)).filter((e): e is ListEntry => !!e);
    return { needs, entries, direct, groups, labels, pinned };
  }, [all, prefs, query, attention, open, current]);
  return (
    <nav id="sidebar" aria-label="Sessions by folder">
      <div class="sidebar-brand-row">
        <p class="brand">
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
        </p>
        <SidebarToggle />
      </div>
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
      <div class="session-search">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.8"/><path d="m13 13 4.6 4.6"/>
        </svg>
        <input type="search" id="find-session" aria-label="Find sessions, settings and tools" aria-keyshortcuts="Control+k" placeholder="Find anything" value={search}
          onInput={e => setSearch(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.isComposing) return;
            if (e.key === "Escape" && search) { e.stopPropagation(); e.preventDefault(); setSearch(""); }
            if (e.key === "Enter" && query) {
              e.preventDefault();
              const link = Array.from(document.querySelectorAll<HTMLAnchorElement>(".sidebar-sessions li[data-session] > a")).find(a => direct.has(a.parentElement!.dataset.session!));
              if (link) { setSearch(""); link.click(); }
              else if (places[0]) visit(places[0].open);
            }
            if (e.key === "ArrowDown" && query) {
              const first = document.querySelector<HTMLElement>(".find-places button, .sidebar-sessions li[data-session] > a");
              if (first) { e.preventDefault(); first.focus(); }
            }
          }}/>
        {!search && <kbd aria-hidden="true">Ctrl K</kbd>}
      </div>
      {(needs > 0 || attention) && <button class="needs-review" aria-pressed={attention} onClick={() => setAttention(!attention)}>
        {attention ? "Show all sessions" : "Needs you · " + needs}
      </button>}
      {query && <span role="status" class="session-count">{direct.size === 0 ? "No sessions found" : direct.size === 1 ? "1 match" : `${direct.size} matches`}</span>}
      {query.length > 1 && <div class="find-places" role="group" aria-label="Go to">
        {places.map(place => <button key={place.kind + place.label} type="button" onClick={() => visit(place.open)}>
          <span>{place.label}</span><span class="muted">{place.kind}</span>
        </button>)}
        <button type="button" onClick={() => visit(() => searchSettings(search))}><span>Search settings for “{search.trim()}”</span></button>
      </div>}
      {entries.length < all.length && <button class="needs-review" onClick={() => go({view:"sessions"})}>{all.length - entries.length} older · View history</button>}
      {/* The sessions scroll on their own, so the banner and the links below stay in view. */}
      <div class="sidebar-sessions">
        {route.value.route.view !== "error" && !listKnown.value && listed.value.length === 0 && <p class="muted">Loading sessions…</p>}
        {listKnown.value && groups.length === 0 && !all.length && <p class="muted">No sessions yet.</p>}
        {pinned.length > 0 && <section class="pinned-sessions" aria-label="Pinned sessions">
          <strong>Pinned</strong>
          {pinned.map(entry => <div key={entry.id} onKeyDown={event => rowKeys(event)}>
            <a href="#" aria-description="Right arrow to unpin" title={entry.cwd} aria-current={current === entry.id ? "page" : undefined}
              onClick={event => { event.preventDefault(); openListed(entry); }}>{sessionName(entry.id)}</a>
            <Pin entry={entry} />
          </div>)}
        </section>}
        {/* Keyed by folder and id: groups reorder by their newest session, and a folder's collapse goes with it. */}
        {groups.map(({ folder, nodes }) => (
          <div class="folder-group" key={(filtering ? "filter:" + query + ":" : "") + folder} onKeyDown={event => rowKeys(event, ":scope > .folder > summary, :scope > .folder-actions button")}>
          <details open class="folder">
            <FolderHeading folder={folder} label={prefs.folders[folder.toLowerCase()] ?? labels.get(folder) ?? folder} />
            <ul aria-label={`Sessions in ${prefs.folders[folder.toLowerCase()] ?? labels.get(folder) ?? folder}`}>
              {nodes.map((node) => (
                <Node key={node.session.id} node={node} current={current} reveal={filtering} />
              ))}
            </ul>
          </details>
          <FolderActions folder={folder} label={prefs.folders[folder.toLowerCase()] ?? labels.get(folder) ?? folder} />
          </div>
        ))}
      </div>
      <UpdateBanner />
      <footer class="sidebar-footer">
        <Version />
      </footer>
    </nav>
  );
}

const canEdit = (folder: string) => !!folder && folder !== "(unknown folder)";

/** Rename and remove, over the heading's end: beside the summary, not in it, where a screen reader would lose them. */
function FolderActions({ folder, label }: { folder: string; label: string }) {
  if (!folder) return null;
  return <span class="folder-actions">
    <RenameButton kind="folder" id={folder.toLowerCase()} name={label} />
    {canEdit(folder) && <button type="button" tabIndex={-1} class="sidebar-edit remove-folder" title="Remove folder from Quartermaster" aria-label={`Remove folder: ${label}`}
      onClick={() => askTrash({ folder }, label)}><TrashIcon /></button>}
  </span>;
}

/** A folder group's heading: its name, then its branch and "worktree of <repo>" when it is in git. */
function FolderHeading({ folder, label }: { folder: string; label: string }) {
  const git = gitWords(foldersGit.value.get(folder.toLowerCase()));
  return (
    <summary title={folder} aria-description={canEdit(folder) ? "Right arrow to rename or remove" : undefined}>
      <span class="folder-head">
        <svg class="folder-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 16V4a1 1 0 0 1 1-1h5l2 2h6a1 1 0 0 1 1 1v2" />
          <path class="folder-closed" d="M17 8v8H2" />
          <path class="folder-open" d="M2 16l2-8h15l-2 8z" />
        </svg>
        <span class="folder-name" title={label}>{label}</span>
      </span>
      {git.branch && (
        <span class="folder-git">
          <span class="folder-branch" title={`branch ${git.branch}`}>
            {git.branch}
          </span>
          {git.worktree && <span class="folder-worktree" title={git.worktree}>{git.worktree}</span>}
        </span>
      )}
    </summary>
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
function Node({ node, current, reveal }: { node: ListNode; current: string | undefined; reveal: boolean }) {
  const id = node.session.id;
  const open = reveal || (workersOpen.value.get(id) ?? inTree(node, current));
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
              if (!reveal && now !== open) workersOpen.value = new Map(workersOpen.value).set(id, now);
            }}
          >
            <summary aria-label={`${workersWords(node)} of ${sessionName(id)}`}>{workersWords(node)}</summary>
            <ul>
              {node.workers.map((worker) => (
                <Node key={worker.session.id} node={worker} current={current} reveal={reveal} />
              ))}
            </ul>
          </details>
        </li>
      )}
    </>
  );
}

/**
 * A session is one Tab stop: its link. Right goes on to Pin, Rename and Delete, Left back, so a long list
 * is not four stops a session on the way to the conversation. A folder is one too: its heading, then its `stops`. Yes and No, once asked, are stops as usual.
 */
function rowKeys(event: KeyboardEvent & { currentTarget: HTMLElement }, wanted = "a, button:not(:disabled)") {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(wanted)];
  const at = stops.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  stops[at + (event.key === "ArrowRight" ? 1 : -1)]?.focus();
}

function Item({ entry, current, worker = false }: { entry: ListEntry; current: boolean; worker?: boolean }) {
  const words = statusWords(entry);
  const key = conversationKey(entry);
  const label = shortName(entry);
  const latest = toldApartBy(entry);
  const stamp = localTime(entry.started);
  const compact = stamp.startsWith(localTime(new Date().toISOString()).slice(0, 10))
    ? stamp.slice(11) : stamp.slice(0, 4) === String(new Date().getFullYear()) ? stamp.slice(5, 10) : stamp.split(" ")[0];
  const state = entry.live ? (entry.live.status === "waiting" ? "waiting" : entry.live.busy || entry.live.background ? "busy" : "idle") : entry.status;
  const [problem, setProblem] = useState<string | undefined>(undefined);
  return (
    <li
      data-session={entry.id}
      class={`session-item ${state}${worker ? " worker" : ""}${current ? " current" : ""}`}
      aria-current={current ? "true" : undefined}
      onKeyDown={event => rowKeys(event)}
    >
      <a
        href="#"
        aria-description="Right arrow for pin, rename and delete"
        title={`${latest ? `${label} · ${latest}` : label} · ${words}${entry.live?.writing ? " · changed files this turn" : ""}\n${entry.provider ?? "?"}, ${entry.model ?? "?"}\n${entry.cwd ?? "?"}`}
        onClick={(event) => {
          event.preventDefault();
          openListed(entry);
        }}
      >
        <span class="status" title={words}>{words}</span>
        <span class="title">{latest ? <><span class="name">{label}</span><span class="latest">{latest}</span></> : label}</span>
        {entry.live?.writing && <span class="stamp-full">changed files this turn</span>}
        <span class="when" title={stamp}><span class="stamp-full">{stamp}</span><span aria-hidden="true">{compact}</span></span>
      </a>
      <div class="item-foot">
        <Pin entry={entry} />
        <RenameButton kind="session" id={key} name={label} />
        {entry.status === "running"
          ? !worker && entry.live && <button class="delete-session" type="button" tabIndex={-1} aria-label={`Delete session: ${sessionName(entry.id)}`}
            title="Stop and move this session to Trash" onClick={() => askTrash({ chief: entry.id }, sessionName(entry.id))}><TrashIcon /></button>
          : !(entry.status === "interrupted" && !entry.recoverable) && <DeleteControl id={entry.id} onProblem={setProblem} />}
      </div>
      {current && <span class="touch-meta" aria-hidden="true">{words} · {stamp}{entry.live?.writing && " · changed files"}</span>}
      {problem && (
        <p class="error delete-problem" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}

function TrashIcon() {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 5h14M7 5V3h6v2M5 5l.8 12h8.4L15 5M8.5 8v6M11.5 8v6" />
  </svg>;
}

type TrashPreview = { target: TrashTarget; name: string; entries: ListEntry[] };
const trashPreview = signal<TrashPreview | undefined>(undefined);

function askTrash(target: TrashTarget, name: string, entries = trashGroup(listed.value, target)) {
  if (entries.length) trashPreview.value = { target, name, entries };
}

function StorageImpact({ ids, onReview }: { ids: string[]; onReview: (revision: string | null) => void }) {
  const [report, setReport] = useState<ReturnType<typeof previewStorage>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <div>
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true);
      setError("");
      setReport(undefined);
      onReview(null);
      try {
        const result = await post("/api/session-trash/preview", { ids });
        setReport(result);
        onReview(result.revision);
      }
      catch (e) { setError(messageOf(e)); }
      finally { setBusy(false); }
    }}>{busy ? "Checking storage…" : report ? "Refresh storage preview" : "Preview storage"}</button>
    {error && <p role="alert">{error}</p>}
    {report && <div role="status">
      <p>Saved drafts: {report.drafts} · Output files: {report.outputs} · Recorded checks: {report.checks}</p>
      <p>Checkpoint references: {report.checkpoints} · Also referenced elsewhere: {report.shared}</p>
      <p>{report.bytes.toLocaleString()} logical bytes. Moving to Trash does not free this space. Project folder availability is unverified.</p>
      {report.interrupted > 0 && <p>Interrupted sessions: {report.interrupted} (no clean end). Saved files from an unfinished command count as checkpoint references.</p>}
      {(report.missingCheckpoints > 0 || report.missingOutputs > 0) && <p>Not found at expected paths: {report.missingCheckpoints} checkpoint references · {report.missingOutputs} saved outputs.</p>}
      {report.unknown > 0 && <p class="discard-warning">Incomplete preview: {plural(report.unknown, "entry", "entries")} could not be verified.</p>}
    </div>}
  </div>;
}

/** Keep confirmation mounted across live-to-ended transitions and sidebar reordering. */
function TrashConfirmation({ target, name, entries }: TrashPreview) {
  const modal = useRef<HTMLDialogElement>(null);
  const deleting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [include, setInclude] = useState(false);
  const [storage, setStorage] = useState<{ key: string; revision: string | null }>();
  useEffect(() => { modal.current?.showModal(); }, []);
  const chief = "chief" in target ? entries.find(e => e.id === target.chief) : undefined;
  const workers = entries.length - 1;
  const selected = chief && !include ? [chief] : entries;
  const key = selected.map(e => e.id).join(",");
  const revision = storage?.key === key ? storage.revision : undefined;
  const split = splitLinks(listed.value, selected);
  const live = selected.filter(e => e.status === "running").length;
  const hasDraft = selected.some(e => {
    const s = openSessions.value.get(e.id);
    return s && (s.draft.value || s.draftImages.value.length || s.queue.value.length);
  });
  const heading = chief ? "Delete session?" : "Remove folder?";
  const action = chief ? live ? "Stop and delete" : "Delete" : live ? "Stop and remove" : "Remove folder";
  const count = selected.length;
  const close = () => { trashPreview.value = undefined; };
  return <dialog ref={modal} class="dialog delete-live" aria-label={heading} onClose={close}
    onCancel={event => { if (deleting.current) event.preventDefault(); }}>
    <h3>{heading}</h3>
    <p><strong>{name}</strong>{"folder" in target && <span class="trash-path">{target.folder}</span>}</p>
    {chief && workers > 0 && <label class="trash-workers">
      <input type="checkbox" checked={include} disabled={pending} onChange={e => setInclude(e.currentTarget.checked)} />
      Also delete {workers} worker session{workers === 1 ? "" : "s"}
    </label>}
    <p>{chief ? "" : "This removes the folder from the sidebar, including nested workers and earlier handoffs. "}
      {count === 1 ? "One session will" : `${count} sessions will`} move to Trash. Project files stay as they are.</p>
    {chief && workers > 0 && !include && <p>Worker sessions will stay in your history.</p>}
    {chief?.autoFrom && <p>Earlier sessions from automatic handoffs will remain in your history.</p>}
    {split.handoffs > 0 && <p class="discard-warning">This breaks {split.handoffs} Handoff link{split.handoffs === 1 ? "" : "s"} in your history.</p>}
    {split.workers > 0 && <p class="discard-warning">This separates {split.workers} worker session{split.workers === 1 ? "" : "s"} from the chief.</p>}
    {live > 0 && <p class="discard-warning">This stops {live === 1 ? "the active session" : `${live} active sessions`} and any running work.</p>}
    {hasDraft && <p class="discard-warning">Unsent drafts, attachments and queued messages will be lost.</p>}
    {selected.some(e => sidebar.value.pins.includes(conversationKey(e))) && <p class="discard-warning">Includes a pinned conversation.</p>}
    <StorageImpact key={key} ids={selected.map(e => e.id)} onReview={revision => setStorage({ key, revision })} />
    {error && <p role="alert" class="error">{error}</p>}
    <div class="answer">
      <button type="button" autofocus disabled={pending} onClick={() => modal.current?.close()}>Cancel</button>
      <button type="button" class="danger" disabled={pending || !!error || revision === null} onClick={async () => {
        if (deleting.current) return;
        deleting.current = true;
        setPending(true);
        try {
          await trashSessions(target, entries, selected, revision ?? undefined);
          close();
        } catch (err) {
          deleting.current = false;
          setPending(false);
          setError(messageOf(err));
        }
      }}>{pending ? "Moving to Trash…" : action}</button>
    </div>
  </dialog>;
}

/**
 * A session's Delete, shown on hover and on keyboard focus of its item, Right arrow reaching it (a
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
  useLayoutEffect(() => {
    if (!pressed.current) return;
    (asking ? yes : button).current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        ref={button}
        type="button"
        tabIndex={-1}
        class="delete-session"
        title="Move this session to Trash"
        aria-label={`Delete session: ${sessionName(id)}`}
        onClick={() => {
          const target = { chief: id };
          const entries = trashGroup(listed.value, target);
          if (entries.length > 1) {
            askTrash(target, sessionName(id), entries);
            return;
          }
          pressed.current = true;
          onProblem(undefined);
          setAsking(true);
        }}
      >
        <TrashIcon />
      </button>
    );
  }
  return (
    <span class="delete-confirm" onKeyDown={event => { if (event.key === "Escape" && !deleting) { event.stopPropagation(); setAsking(false); } }} role="group" aria-label={`Delete session ${sessionName(id)}?`}>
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

function Pin({ entry }: { entry: ListEntry }) {
  const key = conversationKey(entry);
  const pinned = sidebar.value.pins.includes(key);
  const action = pinned ? "Unpin session" : "Pin session";
  const [error, setError] = useState<string>();
  return <><button type="button" tabIndex={-1} class="sidebar-edit" aria-pressed={pinned} aria-label={action + ": " + sessionName(entry.id)} title={action}
    onClick={() => { setError(undefined); saveSidebar("pin", key, !pinned).catch(e => setError(messageOf(e))); }}>
    <svg width="15" height="15" viewBox="0 0 20 20" fill={pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M8 3h9v9l-3-1-4 4-5-5 4-4zM7.5 12.5 2 18"/></svg>
  </button>{error && <span role="alert">{error}</span>}</>;
}

type RenameTarget = { kind: "session" | "folder"; id: string; name: string };
const renaming = signal<RenameTarget | undefined>(undefined);
function RenameButton(target: RenameTarget) {
  const action = "Rename " + target.kind;
  return <button type="button" tabIndex={-1} class="sidebar-edit" aria-label={action + ": " + target.name} title={action} onClick={e => {
    e.preventDefault();
    e.stopPropagation();
    renaming.value = target;
  }}><svg width="15" height="15" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><path d="m3 13 10-10 4 4-10 10H3zM11 5l4 4"/></svg></button>;
}

function RenameDialog() {
  const target = renaming.value;
  const modal = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (target) { modal.current?.showModal(); input.current?.select(); }
  }, [target]);
  if (!target) return null;
  const heading = "Rename " + target.kind;
  return <dialog ref={modal} class="dialog sidebar-rename" aria-label={heading} onCancel={e => { if (saving) e.preventDefault(); }} onClose={() => { renaming.value = undefined; setError(undefined); }}>
    <form onSubmit={async e => {
      e.preventDefault();
      if (saving) return;
      setSaving(true);
      try { await saveSidebar(target.kind, target.id, input.current!.value); modal.current?.close(); }
      catch (err) { setError(messageOf(err)); }
      finally { setSaving(false); }
    }}>
      <h3>{heading}</h3>
      <input ref={input} aria-label="Display name" defaultValue={target.name} maxLength={120} />
      <p>Leave blank to restore the original name. {target.kind === "folder" && "This only changes the sidebar label, not the folder or Git repository."}</p>
      {error && <p role="alert">{error}</p>}
      <div class="answer"><button type="button" disabled={saving} onClick={() => modal.current?.close()}>Cancel</button><button type="submit" disabled={saving}>Save</button></div>
    </form>
  </dialog>;
}
