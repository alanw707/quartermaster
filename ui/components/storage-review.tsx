import { useState } from "preact/hooks";
import type { worktreeUsage } from "../../src/serve/worktree-usage.ts";
import type { storageInventory } from "../../src/serve/storage.ts";
import type { EmptyPreview } from "../../src/serve/empty-trash.ts";
import type { RestorePreview } from "../../src/serve/restore-trash.ts";
import { api, post } from "../api.ts";
import { messageOf, plural } from "../format.ts";
import { conversationKey, entryOf, followSessionList, sessionName, sidebar } from "../state/session-list.ts";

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
  for (const row of rows) {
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
  return <section style={{overflowWrap:"anywhere"}}>
    <h3>Session sizes and recovery</h3>
    <p>Archive only hides history. Moving to Trash frees 0 bytes. No automatic removal or purge.</p>
    {interrupted && (interrupted.recoverable
      ? <div role="alert" class="interrupted-restore">
        <p>{stopped(interrupted)} Restoring and emptying Trash wait until it is settled. Settling compares every file with its original first and never removes one that changed.</p>
        <button type="button" disabled={busy} onClick={() => void settle()}>{settleLabel(interrupted)}</button>
      </div>
      : <p role="status" class="interrupted-restore">{interrupted.phase ? "A restore is in progress, or the Quartermaster running it is still open. Refresh the inventory when it finishes." : stopped(interrupted)}</p>)}
    {rows.some(row => row.trash) && !empty && <button type="button" disabled={busy} onClick={() => void emptyTrash()}>Empty Trash…</button>}
    {empty && <fieldset>
      <legend>Empty all session Trash?</legend>
      <p>This permanently deletes {plural(empty.ids.length, "record")}, {plural(empty.drafts, "saved draft")} and {plural(empty.outputs, "stored output")} across all projects, including hidden matches. This cannot be undone.</p>
      <p>{size(empty.bytes)} logical size, not guaranteed free space. Live sessions, project files, worktrees and shared checkpoints stay. Links to deleted sessions will break.</p>
      <details><summary>Review all session IDs</summary><ul>{empty.ids.map(id => <li key={id}>{id}</li>)}</ul></details>
      <label>Type EMPTY to confirm <input value={confirmation} onInput={e => setConfirmation(e.currentTarget.value)} /></label>
      <button type="button" onClick={() => setEmpty(undefined)}>Cancel</button>{" "}
      <button type="button" disabled={busy || confirmation !== "EMPTY"} onClick={() => void emptyTrash(empty.revision)}>Permanently delete all trashed sessions</button>
    </fieldset>}
    <div class="storage-filters">
    <label><input type="checkbox" checked={older} onChange={e => setOlder(e.currentTarget.checked)} /> Review unpinned sessions ended over 90 days ago</label>
    <label>Find by session ID <input type="search" value={filter} onInput={e => setFilter(e.currentTarget.value.trim())} /></label>
    </div>
    {older && <p>Excludes workers and saved drafts. Age alone does not mean a session is safe to remove.</p>}
    {!groups.size && <p>No matching sessions.</p>}
    {[...groups].map(([name, items]) => {
      const visible = items.filter(row => row.id.includes(filter));
      return visible.length > 0 && <details key={name} open={!!filter || name === "Trash"}>
        <summary>{name} · {visible.length} · {size(visible.reduce((n, row) => n + row.bytes, 0))}</summary>
        <ul>{visible.map(row => <li key={row.id}>
          {row.trash ? row.title && row.title + " · " : sessionName(row.id) + " · "}{row.id} · {size(row.bytes)} including outputs {size(row.outputs)} and draft {size(row.draft)}
          {!row.record ? " · missing record" : row.trash && <>{" "}<button disabled={busy} onClick={() => void recover(row.id)}>Preview restore</button></>}
          {review?.id === row.id && plan && <div role="region" aria-label="Restore selection">
            <p>Restore {plural(plan.ids.length, "session")} ({plural(plan.workers, "worker")}, {plan.interrupted} interrupted) · {plural(plan.drafts, "draft")} · {plural(plan.outputs, "output file")} · {size(plan.bytes)} temporary space required</p>
            <p>{plural(plan.checks, "recorded check")}. Project folder availability not verified.</p>
            {(plan.missingCheckpoints > 0 || plan.missingOutputs > 0) && <p>Not found at expected paths: {plan.missingCheckpoints} checkpoint references · {plan.missingOutputs} saved outputs.</p>}
            {plan.unavailable > 0 && <p role="alert">{plan.unavailable} evidence references could not be verified. Restoring history cannot recreate missing evidence.</p>}
            {plan.ids.length > 256 && <p role="alert">More than 256 sessions cannot be locked safely.</p>}
            <p>{plan.ids.map(id => { const title = rows.find(r => r.id === id && r.trash)?.title; return title ? `${title} (${id})` : id; }).join(", ")}</p>
            <p>{plural(plan.retained.length, "linked session stays", "linked sessions stay")} in history. Project files and checkpoints are unchanged.</p>
            {plan.interruptedRestore && <div role="alert">
              <p>{stopped(plan.interruptedRestore)}</p>
              {plan.interruptedRestore.recoverable
                ? <button disabled={busy} onClick={() => void settle()}>{settleLabel(plan.interruptedRestore)}</button>
                : plan.interruptedRestore.phase && <p>Its Quartermaster may still be running. Close other Quartermaster windows, then check again.</p>}
            </div>}
            {plan.locked && !plan.interruptedRestore && <p role="alert">Storage is locked. Wait for the current operation. If it was interrupted, close all Quartermaster processes and back up both folders before inspecting restore-trash.lock. Never clear a lock while its owner may be active.</p>}
            {plan.stages.length > 0 && !plan.interruptedRestore && <p role="alert">Possible unfinished restores in sessions: {plan.stages.join(", ")}. Preserve these staging folders until you verify the live and Trash copies.</p>}
            {plan.draftLocks.length > 0 && <p role="alert">Draft locks: {plan.draftLocks.join(", ")}. Check for active writers before retrying.</p>}
            {plan.conflicts.length > 0 && <p role="alert">Destination conflicts: {plan.conflicts.join(", ")}. Back up both locations and preserve conflicting live files separately before retrying. Nothing will be overwritten.</p>}
            {plan.blocked && <button disabled={busy} onClick={() => void recover(row.id)}>Check again</button>}
            {(plan.unknown > 0 || plan.missing.length > 0) && <p role="alert">Cannot verify linked sessions: {plan.unknown} unreadable records, {plan.missing.length} missing links.</p>}
            <button onClick={() => setReview(undefined)}>Cancel</button>
            <button disabled={plan.blocked} onClick={() => void recover(row.id, plan.revision)}>Restore linked sessions</button>
          </div>}
        </li>)}</ul>
      </details>;
    })}
    {busy && <p role="status">Checking linked sessions…</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
