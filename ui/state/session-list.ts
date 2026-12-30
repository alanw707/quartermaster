import type { WorkerFacts } from "../../src/workers/list-facts.ts";
import { newestFirst } from "./session-order.ts";
import { autoCollapseOutput } from "./details.ts";
import type { SidebarPreferences } from "../../src/serve/sidebar.ts";
/**
 * The session list the sidebar shows, kept up to date from the core's
 * `GET /api/sessions/events` stream: a snapshot first, then each session
 * started, each change in where a running one stands (running, waiting for
 * permission, busy), each end, and each session deleted. Nothing is polled. A lost stream is
 * reconnected after a moment, and its snapshot replaces the list.
 */
import { dayTime, localTime } from "../format.ts";
import { batch, computed, signal } from "@preact/signals";
import { api, post, serverEvents } from "../api.ts";
import { currentSessionId, go, openSessionView } from "./route.ts";
import { closeTab, openSessions } from "./sessions.ts";
import { update, type UpdateState } from "./update.ts";
import { endWords } from "./session-words.ts";
import { visibleSessions, type TrashTarget } from "../../src/workers/trash.ts";
import type { TreeNode } from "../../src/workers/tree.ts";

/** One session as the core lists it (`ServedListEntry`). `live` is set while this core runs it. */
export type ListEntry = WorkerFacts & {
  endedAt?: string;
  id: string;
  started?: string;
  provider?: string;
  model?: string;
  cwd?: string;
  /** The first line of the developer's first message; absent before one is sent. */
  title?: string;
  /** The developer's latest message when it differs from the title, and when it was sent. */
  latest?: string;
  askedAt?: string;
  /** When the latest turn was recorded. */
  workedAt?: string;
  turns: number;
  /** Interrupted and held by no process: Continue recovers it (the core's `SessionListEntry.recoverable`). */
  recoverable?: true;
  status: "ended" | "interrupted" | "running";
  statusText: string;
  endReason?: string;
  costText: string;
  from?: string;
  autoFrom?: string;
  continued?: number;
  handoffNotStarted?: boolean;
  /** A Worker's chief, `delegate` call and job (milestone ten, ticket 07); absent for any other session. */
  brief?: { chief: string; toolCallId: string; job: number };
  /** `writing`: its current turn (or its last, until the next starts) changed files (milestone eight, ticket 08). */
  live?: { status: "running" | "waiting"; busy: boolean; background?: number; waitingFor?: { kind: "permission" } | { kind: "budget" } | { kind: "dialog"; by: string } | { kind: "gate"; workflow: string; stage: string }; writing?: true };
};

/** A folder's git facts as the core reads them (`FolderGit`): its branch (null when detached), and the main checkout when it is a worktree. */
export type FolderGit = { branch: string | null; worktreeOf?: string; repo?: string };

/**
 * The git facts of the folders the list's sessions work in, by folder in
 * lower case; null for a folder outside git. Told by the list's stream after
 * its snapshot and when a session starts or ends; a folder not told yet is absent.
 */
export const foldersGit = signal<ReadonlyMap<string, FolderGit | null>>(new Map());

/** What a folder group's heading says of git: its branch ("detached HEAD" when none) and "worktree of <repo>"; nothing outside git or before it is known. */
export function gitWords(facts: FolderGit | null | undefined): { branch?: string; worktree?: string } {
  if (!facts) return {};
  return {
    branch: facts.branch ?? "detached HEAD",
    ...(facts.worktreeOf ? { worktree: `worktree of ${facts.repo ?? facts.worktreeOf}` } : {}),
  };
}

/** Every session, newest first. */
export const listed = signal<ListEntry[]>([]);
const byId = computed(() => new Map(listed.value.map(e => [e.id, e])));

/** Keep manual forks separate. Collapse only confirmed automatic continuations. */
export function conversations(entries: readonly ListEntry[]) {
  const all = new Map(entries.map(e => [e.id, e]));
  return visibleSessions(entries).map(e => {
    if (e.brief || !e.autoFrom) return e;
    const title = conversationTitle(e, all);
    return title ? { ...e, title } : e;
  });
}

export function conversationTitle(entry: ListEntry, all = byId.value) {
  let title = entry.title;
  let previous = entry.autoFrom;
  const visited = new Set<string>();
  while (previous && !visited.has(previous)) {
    visited.add(previous);
    const parent = all.get(previous);
    title = parent?.title || title;
    previous = parent?.autoFrom;
  }
  return title;
}

/** When it was last worked on: the latest of its end, its latest turn, its latest message and its start. */
export const lastActive = (e: ListEntry) => [e.endedAt, e.workedAt, e.askedAt, e.started].reduce<string>((latest, time) => time && time > latest ? time : latest, "");

/** Whether the list's stream is connected: until its snapshot arrives, the list is not known. */
export const listKnown = signal(false);

/**
 * How many changes each session has had since the page opened. Views that
 * show figures which grow as a session runs (the drawer) key their loads on
 * it, so they reload after each turn without polling.
 */
export const changesOf = signal<ReadonlyMap<string, number>>(new Map());


function bump(id: string): void {
  changesOf.value = new Map(changesOf.value).set(id, (changesOf.value.get(id) ?? 0) + 1);
}

/** Every listed conversation (`conversations`), worked out again only when the list changes. */
export const conversationList = computed(() => conversations(listed.value));

/** A session listed or changed: replaced where it is, or put in its place (`newestFirst`); the rest are not sorted again. */
function put(entry: ListEntry): void {
  const list = listed.peek();
  const at = list.findIndex((e) => e.id === entry.id);
  const next = list.slice();
  if (at >= 0) next[at] = entry;
  else {
    let low = 0;
    let high = next.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (newestFirst(next[mid]!, entry) <= 0) low = mid + 1;
      else high = mid;
    }
    next.splice(low, 0, entry);
  }
  listed.value = next;
  bump(entry.id);
}

/** One event of the list's stream. */
export function applyListEvent(event: any): void {
  batch(() => {
    switch (event.type) {
      case "snapshot":
        autoCollapseOutput.value = event.autoCollapseOutput === true;
        listed.value = [...event.sessions].sort(newestFirst);
        listKnown.value = true;
        // Anything may have changed while the stream was away.
        for (const entry of event.sessions) bump(entry.id);
        return;
      case "started":
      case "changed":
      case "ended":
        return put(event.session);
      case "deleted":
        return dropSession(event.id);
      case "folders": {
        const next = new Map(foldersGit.value);
        for (const [folder, facts] of Object.entries(event.folders as Record<string, FolderGit | null>)) next.set(folder.toLowerCase(), facts);
        foldersGit.value = next;
        return;
      }
      case "update":
        // Self-update (state/update.ts) rides on this stream.
        update.value = event.update as UpdateState;
        return;
      case "status": {
        const entry = byId.peek().get(event.id);
        if (entry) put({ ...entry, status: "running", live: { status: event.status, busy: event.busy, background: event.background, ...(event.waitingFor ? { waitingFor: event.waitingFor } : {}), ...(event.writing ? { writing: true } : {}) } });
        return;
      }
    }
  });
}

/**
 * A session deleted (its record moved to the trash): gone from the list, its
 * tab closed if one is open, and the sessions home shown if it was the one
 * in the main pane. Told by the list's stream to every open page, and done
 * at once by the page that deleted it; doing it twice changes nothing.
 */
export function dropSession(id: string): void {
  window.dispatchEvent(new CustomEvent("qm-session-deleted", {detail:id}));
  batch(() => {
    listed.value = listed.value.filter((e) => e.id !== id);
    const shown = currentSessionId.value === id;
    if (openSessions.value.has(id)) closeTab(id);
    if (shown) go({ view: "sessions" });
  });
}

export async function deleteSession(id: string): Promise<void> {
  // A new worker or a resumed session invalidates the inline confirmation.
  await post("/api/session-trash", { target: { chief: id }, ids: [id], stop: [] });
  dropSession(id);
}

/** Confirm the whole tree, but stop and drop only the selected rows. */
export async function trashSessions(target: TrashTarget, entries: ListEntry[], selected: ListEntry[], revision?: string) {
  const ids = selected.map(e => e.id);
  const stop = selected.filter(e => e.status === "running").map(e => e.id);
  const reviewed = selected.length === entries.length ? undefined : entries.map(e => e.id);
  await post("/api/session-trash", { target, ids, stop, reviewed, revision });
  batch(() => { for (const id of ids) if (byId.value.has(id)) dropSession(id); });
}

export const sidebar = signal<SidebarPreferences>({ pins: [], sessions: {}, folders: {} });
let preferenceVersion = 0;
let sidebarSaves = Promise.resolve();
export function saveSidebar(kind: "session" | "folder" | "pin" | "archiveDays", key: string, value: string | boolean | number): Promise<void> {
  // Each save returns the whole snapshot. Apply them in order, and only
  // invalidate pending loads once a successful save has a snapshot to use.
  const save = sidebarSaves.then(async () => {
    const prefs = await post("/api/sidebar", { kind, key, value });
    preferenceVersion++;
    sidebar.value = prefs;
  });
  sidebarSaves = save.catch(() => {}); // A failed save must not block the next one.
  return save;
}

/** Keep pins and display labels on the same conversation across automatic handoffs. */
export function conversationKey(entry: ListEntry) {
  const all = byId.value;
  for (let n = 0; entry.autoFrom && n < all.size; n++) {
    const previous = all.get(entry.autoFrom);
    if (!previous) break;
    entry = previous;
  }
  return entry.id;
}

let listConnection: AbortController | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

/** Replace the sidebar subscription on refresh. Do not reload the document,
 * which would discard drafts, session streams and the memory-only token. */
export function followSessionList(): void {
  clearTimeout(retry);
  listConnection?.abort();
  const stop = new AbortController();
  listConnection = stop;
  const version = preferenceVersion;
  api("/api/sidebar").then(prefs => {
    if (!stop.signal.aborted && version === preferenceVersion) sidebar.value = prefs;
  }, () => {});
  serverEvents("/api/sessions/events", event => {
    if (!stop.signal.aborted) applyListEvent(event);
  }, stop.signal)
    .catch(() => {})
    .finally(() => {
      if (stop.signal.aborted) return;
      listKnown.value = false;
      retry = setTimeout(followSessionList, 2000);
    });
}

/** The list's entry for a session, if listed. */
/** A stable name across automatic continuations. IDs remain internal routing keys. */
export function needsAttention(e: ListEntry) {
  return !!e.failed || e.live?.status === "waiting" || !!e.recoverable || !!e.handoffNotStarted;
}

/** What tells each conversation from others of its name ("continue"): its latest message, and when it started if that is not enough. */
const marks = computed(() => {
  const named = new Map<string, ListEntry[]>();
  for (const entry of conversationList.value) {
    const name = shortName(entry);
    const same = named.get(name);
    if (same) same.push(entry); else named.set(name, [entry]);
  }
  const marks = new Map<string, { latest?: string; mark: string }>();
  for (const same of named.values()) {
    if (same.length < 2) continue;
    const times = new Map<string, number>();
    for (const { latest } of same) if (latest) times.set(latest, (times.get(latest) ?? 0) + 1);
    for (const { id, latest, started, brief } of same) {
      const said = brief ? `worker ${brief.job}` : latest;
      marks.set(id, { latest: brief ? undefined : latest, mark: !brief && latest && times.get(latest) === 1 ? latest : [said, dayTime(started)].filter(Boolean).join(" · ") });
    }
  }
  return marks;
});

/** The latest message that tells a conversation from others of its name, for a list that shows its time beside it. */
export const toldApartBy = (entry: ListEntry): string | undefined => marks.value.get(entry.id)?.latest;

/** What to add to a conversation's name where it stands alone; undefined when its name is its own. */
export function markOf(entry: ListEntry): string | undefined {
  // A part an automatic continuation replaced has the whole conversation's name.
  const replaced = byId.value.has(entry.id) && !conversationIds.value.has(entry.id);
  return replaced ? `earlier part, ${dayTime(entry.started)}` : marks.value.get(entry.id)?.mark;
}

const conversationIds = computed(() => new Set(conversationList.value.map(e => e.id)));

/** A conversation's name wherever it stands alone, told apart from others of the same name. */
export function sessionName(id: string, fallback?: ListEntry) {
  const entry = entryOf(id) ?? fallback;
  const mark = entry && markOf(entry);
  return mark ? `${plainName(id, fallback)} · ${mark}` : plainName(id, fallback);
}

/** Its name alone, for its own heading and where its latest message is shown beside it. */
export function plainName(id: string, fallback?: ListEntry) {
  const entry = entryOf(id) ?? fallback;
  if (!entry) return "Conversation";
  const name = sidebar.value.sessions[conversationKey(entry)] ?? conversationTitle(entry)?.trim();
  if (name && name !== id) return name;
  if (entry.brief) return "Worker " + entry.brief.job;
  const folder = entry.cwd?.split(/[\\/]/).filter(Boolean).pop();
  return [folder || "New conversation", entry.started && localTime(entry.started)].filter(Boolean).join(" · ");
}

/** A session's name where the folder and time are not wanted (its tab, its row in the sidebar): untitled until its first message names it. */
export function shortName(entry: ListEntry): string {
  return sidebar.value.sessions[conversationKey(entry)] ?? (conversationTitle(entry)?.trim() || (entry.brief ? `Worker ${entry.brief.job}` : "Untitled"));
}

export function entryOf(id: string): ListEntry | undefined {
  return byId.value.get(id);
}

/** What a waiting session waits for, in words: a permission prompt, or an extension's dialog (ticket 11). */
export function waitingWords(waitingFor: { kind: string; by?: string; stage?: string } | undefined): string {
  // Milestone thirteen: a workflow stage waiting at its gate.
  if (waitingFor?.kind === "gate") return `waiting for approval of stage ${waitingFor.stage}`;
  if (waitingFor?.kind === "budget") return "budget paused";
  return waitingFor?.kind === "dialog" ? `waiting for an answer to ${waitingFor.by}'s dialog` : "waiting for permission";
}

export function statusWords(entry: ListEntry): string {
  const live = entry.live;
  if (live) {
    if (live.status === "waiting") return waitingWords(live.waitingFor);
    if (live.busy) return "running";
    return live.background ? `background · ${live.background} active` : "idle";
  }
  if (entry.status === "ended") return endWords(entry.endReason, entry.handoffNotStarted);
  // No end in the record: held by another qm, or left by one that stopped (a crash), which Continue recovers.
  return entry.status === "interrupted" && entry.recoverable ? "interrupted, can be continued" : entry.status;
}

// The sidebar's grouping and tree (milestone ten, ticket 07) are pure, in session-tree.ts, so a test reads them without a page.
export { byFolder, isRunning, treeByFolder, workersOfCall, workersWords } from "./session-tree.ts";

/** A session in the sidebar's tree: the session and its workers nested under it. */
export type ListNode = TreeNode<ListEntry>;

/**
 * Open a listed session: its tab when this core runs it, else its past-session view. A worker always
 * opens in the past-session view, read from its record: it runs inside its chief's turn, not as a tab.
 */
export function openListed(entry: Pick<ListEntry, "id" | "status" | "brief">): void {
  openSessionView(entry.id, entry.brief ? undefined : entry.status);
}
