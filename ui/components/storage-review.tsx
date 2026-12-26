import { useState } from "preact/hooks";
import type { worktreeUsage } from "../../src/serve/worktree-usage.ts";
import type { storageInventory } from "../../src/serve/storage.ts";
import type { EmptyPreview } from "../../src/serve/empty-trash.ts";
import type { RestorePreview } from "../../src/serve/restore-trash.ts";
import { api, post } from "../api.ts";
import { dayTime, messageOf, plural } from "../format.ts";
import { conversationKey, entryOf, followSessionList, lastActive, plainName, sidebar, toldApartBy } from "../state/session-list.ts";

export function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const unit = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return (bytes / 1024 ** unit).toFixed(2) + " " + ["B", "KiB", "MiB", "GiB"][unit];
}

export function WorktreeSizes() {
  const [result, setResult] = useState<ReturnType<typeof worktreeUsage>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div>
    <button disabled={busy} onClick={async () => {
      setBusy(true); setError(""); setResult(undefined);
      try { setResult(await api("/api/maintenance/worktrees")); }
      catch (e) { setError(messageOf(e)); }
      finally { setBusy(false); }
    }}>{busy ? "Measuring worktrees…" : "Measure worktree sizes"}</button>
    {error && <p role="alert">{error}</p>}
    {result && <>
      <p role="status">{size(result.bytes)} across {plural(result.rows.length, "entry", "entries")} · {size(result.generated)} in target, dist or node_modules paths.</p>
      <p class="muted">Included in the total, not guaranteed savings. Check ownership and uncommitted changes before cleanup.</p>
      {!!result.unknown && <p role="alert">Incomplete scan: links, unavailable paths or scan limit reached.</p>}
      <ol>{result.rows.map(row => <li key={row.name}>{row.name} · {size(row.bytes)} · Build and dependency paths {size(row.generated)}{row.unknown ? " · incomplete" : ""}</li>)}</ol>
    </>}
  </div>;
}

type Row = Awaited<ReturnType<typeof storageInventory>>["sessions"][number];
/** What a row calls its session, as the rest of the app does; a trashed one by what the core read from its record. */
const nameOf = (row: Row) => row.trash ? sidebar.value.sessions[row.id] ?? (row.title && (row.latest ? `${row.title} · ${row.latest}` : row.title)) : liveName(row.id);
/** Its row shows when it was last active, so only the latest message is added. */
function liveName(id: string) {
  const entry = entryOf(id);
  return entry && [plainName(id), toldApartBy(entry)].filter(Boolean).join(" · ");
}
const activeOf = (row: Row) => { const entry = row.trash ? undefined : entryOf(row.id); return entry ? lastActive(entry) : row.active; };
/** "2 drafts · 1 output file", without the kinds there are none of. */
const some = (...counts: [number, string, string?][]) => counts.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)).join(" · ");
type RestoreStatus = { phase?: "prepare" | "publish" | "cleanup"; recoverable: boolean };
const stopped = (status: RestoreStatus) => status.phase === "cleanup" ? "A restore placed every copy, then stopped while clearing Trash."
  : status.phase === "publish" ? "A restore stopped while placing copies. Every original is still in Trash."
  : status.phase === "prepare" ? "A restore stopped before placing anything. Nothing was moved."
  : "A restore journal could not be read. Back up both session folders and inspect restore-trash.journal.";
const settleLabel = (status: RestoreStatus) => status.phase === "cleanup" ? "Finish interrupted restore" : status.phase === "publish" ? "Undo interrupted restore" : "Clear interrupted restore";
export function SessionSizes({ rows, refresh, interrupted }: { rows: Row[]; refresh: (message: string) => void; interrupted?: RestoreStatus }) {
  const [review, setReview] = useState<{ id: string; plan: RestorePreview }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState(false);
  const [filter, setFilter] = useState("");
  const groups = new Map<string, Row[]>();
  // Trash is looked through for a session to bring back, the latest worked on first; the rest for what is large.
  const recent = rows.filter(row => row.trash).sort((a, b) => (b.active ?? "").localeCompare(a.active ?? ""));
  for (const row of [...rows.filter(row => !row.trash), ...recent]) {
    const entry = row.trash ? undefined : entryOf(row.id);
    if (older && (!entry?.endedAt || entry.status !== "ended" || !(Date.parse(entry.endedAt) < Date.now() - 90 * 86400000) ||
        row.draft || entry.brief || sidebar.value.pins.includes(conversationKey(entry)))) continue;
    const folder = row.trash ? "Trash" : entryOf(row.id)?.cwd || "Without a linked folder";
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder)!.push(row);
  }
  const [empty, setEmpty] = useState<EmptyPreview>();
  const [confirmation, setConfirmation] = useState("");
  async function emptyTrash(revision?: string) {
    if (busy) return;
    setBusy(true); setReview(undefined); setError(""); setConfirmation(""); setEmpty(undefined);
    try {
      const result = await post("/api/maintenance/empty-trash", { revision, confirmation });
      if (result.preview?.ids.length) setEmpty(result.preview);
      else refresh(result.preview ? "Trash is empty." : `Permanently deleted ${plural(result.deleted, "trashed session")}.`);
    } catch (e) { setError(messageOf(e)); }
    finally { setBusy(false); }
  }
  async function recover(id: string, revision?: string) {
    if (busy) return;
    setBusy(true); setError(""); setReview(undefined); setEmpty(undefined);
    try {
      const result = await post("/api/maintenance/restore", { id, revision });
      if (result.preview) setReview({ id, plan: result.preview });
      else {
        followSessionList();
        refresh(`Restored ${plural(result.restored, "session")}.` + (result.remaining ? ` ${plural(result.remaining, "storage entry needs", "storage entries need")} review. Inspect both locations before further changes.` : ""));
      }
    } catch (e) {
      // A restore that stopped with copies left reloads Storage, so its settle prompt shows at once.
      if (revision !== undefined) refresh(messageOf(e)); else setError(messageOf(e));
    }
    finally { setBusy(false); }
  }
  async function settle() {
    if (busy) return;
    setBusy(true); setError(""); setReview(undefined);
    try {
      const result = await post("/api/maintenance/restore/recover", {});
      followSessionList();
      const done = result.phase === "publish" ? `Undid an interrupted restore: ${plural(result.undone, "copy", "copies")} removed, originals kept in Trash.`
        : result.phase === "cleanup" ? `Finished an interrupted restore: ${plural(result.finished, "original")} cleared from Trash.`
        : "Cleared an interrupted restore that had not placed anything yet.";
      refresh(done + (result.kept ? ` ${plural(result.kept, "entry was", "entries were")} left for review: a copy changed since, or a file was in neither place.` : ""));
    } catch (e) { setError(messageOf(e) + " Preview again to see where it stands."); }
    finally { setBusy(false); }
  }
  const plan = review?.plan;
  /** A session ID, or a file named by one, with the name its row shows. */
  const named = (text: string) => { const row = rows.find(r => r.trash && text.startsWith(r.id)); const name = row && nameOf(row); return name ? `${name} (${text})` : text; };
  return <section style={{overflowWrap:"anywhere"}}>
    <h3>Session sizes and recovery</h3>
    <p>Deleted sessions keep their space until you empty Trash.</p>
    {interrupted && (interrupted.recoverable
      ? <div role="alert" class="interrupted-restore">
        <p>{stopped(interrupted)} Restoring and emptying Trash wait until it is settled. Settling compares every file with its original first and never removes one that changed.</p>
        <button type="button" disabled={busy} onClick={() => void settle()}>{settleLabel(interrupted)}</button>
      </div>
      : <p role="status" class="interrupted-restore">{interrupted.phase ? "A restore is in progress, or the Quartermaster running it is still open. Refresh the inventory when it finishes." : stopped(interrupted)}</p>)}
    {rows.some(row => row.trash) && !empty && <button type="button" disabled={busy} onClick={() => void emptyTrash()}>Empty Trash…</button>}
    {empty && <fieldset>
      <legend>Empty all session Trash?</legend>
      <p>This permanently deletes {some([empty.ids.length, "record"], [empty.drafts, "saved draft"], [empty.outputs, "stored output"])} across all projects, including sessions your search hides. This cannot be undone.</p>
      <p>Up to {size(empty.bytes)} is freed. Live sessions, project files, worktrees and shared checkpoints stay. Links to deleted sessions will break.</p>
      <details><summary>Review all sessions</summary><ul>{empty.ids.map(id => <li key={id}>{named(id)}</li>)}</ul></details>
      <label>Type EMPTY to confirm <input value={confirmation} onInput={e => setConfirmation(e.currentTarget.value)} /></label>{" "}
      <button type="button" onClick={() => setEmpty(undefined)}>Cancel</button>{" "}
      <button type="button" disabled={busy || confirmation !== "EMPTY"} onClick={() => void emptyTrash(empty.revision)}>Permanently delete all trashed sessions</button>
    </fieldset>}
    <div class="storage-filters">
    <label><input type="checkbox" checked={older} onChange={e => setOlder(e.currentTarget.checked)} /> Review unpinned sessions ended over 90 days ago</label>
    <label>Find a session <input type="search" value={filter} onInput={e => setFilter(e.currentTarget.value)} /></label>
    </div>
    {older && <p>Excludes workers and saved drafts. Age alone does not mean a session is safe to remove.</p>}
    {!groups.size && <p>No matching sessions.</p>}
    {[...groups].map(([name, items]) => {
      const visible = items.filter(row => [row.id, nameOf(row), row.cwd].some(text => text?.toLowerCase().includes(filter.trim().toLowerCase())));
      return visible.length > 0 && <details key={name} open={!!filter || name === "Trash"}>
        <summary>{name} · {visible.length} · {size(visible.reduce((n, row) => n + row.bytes, 0))}</summary>
        <ul class="storage-rows">{visible.map(row => <li key={row.id} title={row.id}>
          <div><span class="record-title">{nameOf(row) ?? row.id}</span>
            <span class="muted">{[row.active && "last active " + dayTime(activeOf(row)), row.trash && row.cwd?.split(/[\\/]/).filter(Boolean).pop(), size(row.bytes), row.outputs > 0 && "outputs " + size(row.outputs), row.draft > 0 && "draft " + size(row.draft), !row.record && "missing record"].filter(Boolean).join(" · ")}</span></div>
          {row.record && row.trash && <><button disabled={busy} onClick={() => void recover(row.id)}>Preview restore</button></>}
          {review?.id === row.id && plan && <div role="region" aria-label="Restore selection">
            <p>Restore {plural(plan.ids.length, "session")}{plan.workers + plan.interrupted > 0 && ` (${some([plan.workers, "worker"], [plan.interrupted, "interrupted", "interrupted"]).replace(" · ", ", ")})`}{" · "}{[some([plan.drafts, "draft"], [plan.outputs, "output file"], [plan.checks, "recorded check"]), `needs ${size(plan.bytes)} while it copies`].filter(Boolean).join(" · ")}. The project folder was not checked.</p>
            {(plan.missingCheckpoints > 0 || plan.missingOutputs > 0) && <p>Not found: {some([plan.missingCheckpoints, "checkpoint"], [plan.missingOutputs, "saved output"])}.</p>}
            {plan.unavailable > 0 && <p role="alert">{plural(plan.unavailable, "piece", "pieces")} of evidence could not be verified. Restoring does not repair or bring back evidence.</p>}
            {plan.ids.length > 256 && <p role="alert">More than 256 sessions cannot be locked safely.</p>}
            {plan.ids.length > 1 && <p>{plan.ids.map(named).join(", ")}</p>}
            {plan.retained.length > 0 && <p>{plural(plan.retained.length, "linked session is", "linked sessions are")} already in history.</p>}
            {plan.interruptedRestore && <div role="alert">
              <p>{stopped(plan.interruptedRestore)}</p>
              {plan.interruptedRestore.recoverable
                ? <button disabled={busy} onClick={() => void settle()}>{settleLabel(plan.interruptedRestore)}</button>
                : plan.interruptedRestore.phase && <p>Its Quartermaster may still be running. Close other Quartermaster windows, then check again.</p>}
            </div>}
            {plan.locked && !plan.interruptedRestore && <p role="alert">Storage is locked. Wait for the current operation. If it was interrupted, close all Quartermaster processes and back up both folders before inspecting restore-trash.lock. Never clear a lock while its owner may be active.</p>}
            {plan.stages.length > 0 && !plan.interruptedRestore && <p role="alert">Possible unfinished restores in sessions: {plan.stages.join(", ")}. Preserve these staging folders until you verify the live and Trash copies.</p>}
            {plan.draftLocks.length > 0 && <p role="alert">Draft locks: {plan.draftLocks.map(named).join(", ")}. Check for active writers before retrying.</p>}
            {plan.conflicts.length > 0 && <p role="alert">Destination conflicts: {plan.conflicts.map(named).join(", ")}. Back up both locations and preserve conflicting live files separately before retrying. Nothing will be overwritten.</p>}
            {plan.blocked && <button disabled={busy} onClick={() => void recover(row.id)}>Check again</button>}
            {(plan.unknown > 0 || plan.missing.length > 0) && <p role="alert">Cannot verify linked sessions: {plan.unknown} unreadable records, {plan.missing.length} missing links.</p>}
            <button onClick={() => setReview(undefined)}>Cancel</button>{" "}
            <button disabled={plan.blocked} onClick={() => void recover(row.id, plan.revision)}>Restore linked sessions</button>
          </div>}
        </li>)}</ul>
      </details>;
    })}
    {busy && <p role="status">Checking linked sessions…</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
