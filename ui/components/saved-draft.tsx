import { useEffect, useState } from "preact/hooks";
import type { Signal } from "@preact/signals";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";

type Saved = { text: string; revision: string };

/** A deliberate save, never a keystroke logger. Restoring does not submit or overwrite. */
type Props = { id: string; draft: Signal<string> };

export function SavedDraft(props: Props) {
  const [open, setOpen] = useState(false);
  return <details class="saved-draft" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Saved draft</summary>
    {open && <DraftPanel {...props} />}
  </details>;
}

export function DraftPanel({ id, draft }: Props) {
  const path = `/api/drafts/${encodeURIComponent(id)}`;
  const [saved, setSaved] = useState<Saved>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function update(text?: string) {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      setSaved(text === undefined ? await api<Saved>(path) : await post(path, { text, revision: saved?.revision }));
    } catch (error) { setProblem(messageOf(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void update(); }, [id]);
  return <div class="draft-panel">
      <p>Saved locally as text only. No images. Sending keeps the saved copy. Don’t save secrets.</p>
      {problem && <p role="alert">{problem}</p>}
      {saved && <>
        {saved.text && <pre>{saved.text}</pre>}
        <button type="button" disabled={busy || !draft.value.trim() || draft.value === saved.text} onClick={() => void update(draft.peek())}>{saved.text ? "Replace saved draft" : "Save draft locally"}</button>
        {saved.text && <>
          <button type="button" disabled={busy || !!draft.value} onClick={() => { if (!draft.peek()) draft.value = saved.text; }}>Restore into empty message</button>
          <button type="button" disabled={busy} onClick={() => void update("")}>Remove saved draft</button>
        </>}
      </>}
  </div>;
}
