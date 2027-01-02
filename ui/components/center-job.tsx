import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { count, messageOf } from "../format.ts";
import { go, type WorkPosition } from "../state/route.ts";
import { workerSteps, type ListEntry } from "../state/session-list.ts";
import { type CombinedWorker } from "../state/combined.ts";
import { CombinedCall } from "./combined.tsx";
import { api, post } from "../api.ts";
import type { LiveEvidence } from "../../src/serve/combined-api.ts";
import { RestorePreview } from "./changes.tsx";
import type { PlanView } from "../state/changes.ts";
import { diffCounts } from "./diff.tsx";

function RunningEvidence({ entry }: { entry: ListEntry }) {
  const [data, setData] = useState<LiveEvidence>();
  const [problem, setProblem] = useState("");
  const [retry, refresh] = useState(0);
  const step = workerSteps.value.get(entry.id);
  const owner = entry.brief!.chief;
  useEffect(() => {
    const controller = new AbortController();
    // Refresh on a step change, never on each output chunk or an idle timer.
    const timer = setTimeout(async () => {
      try {
        const result = await api<LiveEvidence>(`/api/sessions/${encodeURIComponent(owner)}/workers/${encodeURIComponent(entry.id)}/evidence`, { signal: controller.signal });
        if (!controller.signal.aborted) { setData(result); setProblem(""); }
      } catch (error) { if (!controller.signal.aborted) setProblem(messageOf(error)); }
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [entry.id, owner, step, retry]);
  const passed = data?.checks.filter(c => c.outcome === "pass") ?? [];
  const other = data?.checks.filter(c => c.outcome !== "pass") ?? [];
  const changes = data?.changes;
  return <div class="cc-evidence">
    {data?.brief && data.brief !== entry.title && <p>{data.brief}</p>}
    <p role="status">{step?.action || "Working"}{!!data?.steps && " · " + data.steps + (data.steps === 1 ? " step" : " steps")}</p>
    {problem && <p role="alert">{problem} <button onClick={() => refresh(retry + 1)}>Retry</button></p>}
    {!data && !problem && <p>Loading job details…</p>}
    {data && <>
      <h3>What changed</h3>
      {!changes ? <p>Read-only job</p> : !changes.total ? <p>No changes yet</p> :
        changes.files.map(file => <p key={file.path}>{file.path} · {file.counts}</p>)}
      {changes && changes.total > changes.files.length && <p>{changes.total - changes.files.length} more files</p>}
      <h3>Checked</h3>
      <p>{passed.map(c => c.name).join(", ") || "No passing checks yet"}</p>
      <h3>Not checked</h3>
      <p>{other.map(c => c.name + " · " + c.outcomeWords).join(", ") || "Final results pending"}</p>
    </>}
    <small>{[entry.route?.name, entry.model, data?.started && Math.max(0, Math.floor((Date.now() - data.started) / 1000)) + "s",
      data?.tokens !== undefined && count(data.tokens) + " tokens"].filter(Boolean).join(" · ")}</small>
  </div>;
}

function Evidence({ worker, entry }: { worker: CombinedWorker; entry: ListEntry }) {
  const [plan, setPlan] = useState<PlanView>();
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const chief = entry.brief!.chief;
  const undo = async () => {
    setLoading(true);
    setNotice("");
    try {
      setPlan(await post(`/api/sessions/${encodeURIComponent(chief)}/restore/plan`, { workerId: entry.id }) as PlanView);
    } catch (error) { setNotice(messageOf(error)); }
    finally { setLoading(false); }
  };
  const checks = worker.verdict?.checks ?? [];
  const passed = checks.filter(c => c.outcome === "pass").map(c => c.name);
  const missing = checks.filter(c => c.outcome !== "pass").map(c => c.name + " · " + c.outcomeWords);
  const { outcome, unchecked } = worker.summary ?? {};
  if (unchecked?.trim()) missing.unshift(unchecked.trim());
  const seconds = (Date.parse(entry.endedAt ?? "") - Date.parse(entry.started ?? "")) / 1000;
  return <div class="cc-evidence">
    {outcome && <p>{outcome.trim().slice(0, 420)}</p>}
    <h3>What changed</h3>
    {!worker.files.length && <p>{worker.note || (worker.discarded ? "Changes discarded" : worker.accepted ? "Review the accepted changes below" : "No current changes")}</p>}
    {worker.files.map(file => <p key={file.path}>{file.path} · {file.binary ? "Binary" : diffCounts(file.before ?? "", file.after ?? "")}</p>)}
    <h3>Checked</h3>
    <p>{passed.join(", ") || "No passing checks recorded"}</p>
    <h3>Not checked</h3>
    <p>{missing.join("\n") || (passed.length && worker.verdict?.verified ? "All configured checks passed" :
      worker.verdict?.whyNot.join("\n") || "No checks recorded")}</p>
    <small>{[entry.route?.name, worker.model, seconds >= 0 && Math.round(seconds) + "s",
      worker.tokens !== undefined && count(worker.tokens) + " tokens"].filter(Boolean).join(" · ")}</small>
    {plan ? <RestorePreview id={chief} plan={plan} cancel={() => setPlan(undefined)} done={({ files }) => {
      const changed = files.filter(f => f.result !== "applied" || f.partial);
      setNotice(changed.length ? "Some changes could not be undone. Check " + changed.map(f => f.path).join(", ") : "Job changes undone.");
      setPlan(undefined);
    }} /> : !!worker.accepted?.applied && <button disabled={loading} onClick={undo}>Undo job changes…</button>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

// Only unsent text lives across navigation, never a pending action or approval.
const jobDrafts = new Map<string, { text: string; steer: boolean }>();

export function CenterJob({ entry, all, close, choose, conversation, top, intent, position, remember }: {
  position?: WorkPosition; remember: (pos: WorkPosition) => void;
  intent?: "accept" | "discard";
  conversation?: string; top?: number;
  entry?: ListEntry; all: ListEntry[]; close: () => void; choose: (entry: ListEntry) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, search] = useState(position?.query ?? "");
  const [problem, setProblem] = useState("");
  const [saved, saveDraft] = useState(() => entry ? jobDrafts.get(entry.id) : undefined);
  const draft = saved?.text ?? "";
  const editDraft = (text: string, steer: boolean) => {
    if (!entry) return;
    const next = text ? { text, steer } : undefined;
    if (next) jobDrafts.set(entry.id, next);
    else jobDrafts.delete(entry.id);
    saveDraft(next);
  };
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [stopping, setStopping] = useState(false);
  const brief = entry?.brief;
  const active = entry?.status === "running";
  const title = entry?.title || entry?.route?.name || (brief ? "Job " + brief.job : "Conversation");
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (!entry && position) {
      const result = Array.from(dialog.querySelectorAll<HTMLButtonElement>(".cc-result")).find(el => el.dataset.row === position.row);
      (result ?? dialog.querySelector("input"))?.focus({ preventScroll: true });
      dialog.scrollTop = position.scroll;
    } else if (top) dialog.scrollTop = top;
    return () => dialog.close();
  }, []);
  const stop = async () => {
    if (!brief || !entry || stopping) return;
    setStopping(true);
    try {
      await post(`/api/sessions/${encodeURIComponent(brief.chief)}/workers/${encodeURIComponent(entry.id)}/cancel`, {});
    } catch (e) { setProblem(messageOf(e)); }
    finally { setStopping(false); }
  };
  const results = entry ? [] : all.filter(row => [row.title, row.cwd, row.route?.name, row.latest, row.model]
    .some(word => word?.toLowerCase().includes(query.trim().toLowerCase())) || !query.trim());
  const siblings = brief && all.filter(row => row.brief?.chief === brief.chief && row.brief.toolCallId === brief.toolCallId);
  return <dialog ref={ref} class="cc-report cc-work" aria-labelledby="cc-work-title" onCancel={e => { e.preventDefault(); close(); }}>
    <header><button onClick={close}>← Back</button><h2 id="cc-work-title">{entry ? title : "All work"}</h2></header>
    {entry && !brief ? <>
      <p>{entry.cwd}</p>
      <p>{entry.statusText} · {entry.model}</p>
      {entry.latest && <p>{entry.latest}</p>}
      <button class="cc-report-link" onClick={() => go({ view: "session", id: entry.id, backToJob: {
        job: entry.id, conversation, workPosition: position, threadTop: document.querySelector(".cc-thread")?.scrollTop, jobTop: ref.current?.scrollTop ?? 0,
      } })}>See every step ↗</button>
    </> : entry && brief ? <>
      {!active && <p role="status">{entry.statusText === "ended" ? "Job ended" : entry.statusText}</p>}
      {active ? <><RunningEvidence entry={entry} />
        <button disabled={stopping} onClick={stop}>Stop this job</button>
        <p>Stopping leaves any changes in the job’s worktree.</p></> :
        <CombinedCall intent={intent} id={brief.chief} callId={brief.toolCallId} only={entry.id}
          progress={siblings?.map(row => row.id + row.status + row.changedFiles).join(",")}
          summary={worker => <Evidence worker={worker} entry={entry} />} />}
      {saved?.steer && !active ? <section>
        <p role="status">This job finished before you sent your message.</p>
        <p class="cc-unsent">{draft}</p>
        <button onClick={() => editDraft(draft, false)}>Use as correction</button>{" "}
        <button onClick={() => editDraft("", false)}>Discard draft</button>
      </section> : <form onSubmit={async event => {
        event.preventDefault();
        if (!draft.trim() || sending) return;
        setSending(true);
        setProblem("");
        try {
          const base = "/api/sessions/" + encodeURIComponent(brief.chief);
          if (active) await post(`${base}/workers/${encodeURIComponent(entry.id)}/messages`, { text: draft });
          else await post(`${base}/combined/${encodeURIComponent(brief.toolCallId)}/correct`, { text: draft, workerId: entry.id });
          if (jobDrafts.get(entry.id) === saved) editDraft("", false);
          setSent(true);
        } catch (e) { setProblem(messageOf(e)); }
        finally { setSending(false); }
      }}>
        <label>{active ? "Message this job" : "Correction for a new job"}<input value={draft} disabled={sending} onInput={e => { setSent(false); editDraft(e.currentTarget.value, active); }} /></label>
        <button disabled={!draft.trim() || sending}>{active ? "Steer job" : "Start correction"}</button>
      </form>}
      {sent && <p role="status">Message submitted.</p>}
      {problem && <p role="alert">{problem}</p>}
      <button class="cc-report-link" onClick={() => go({ view: "session", id: entry.id, backToJob: {
        job: entry.id, conversation, workPosition: position, threadTop: document.querySelector(".cc-thread")?.scrollTop, jobTop: ref.current?.scrollTop ?? 0,
      } })}>See every step ↗</button>
    </> : <>
      <input type="search" autoFocus placeholder="Search jobs and conversations" aria-label="Search all work"
        value={query} onInput={e => search(e.currentTarget.value)} />
      {!results.length && <p>No matching work</p>}
      {results.map(row => <button class="cc-result" key={row.id} data-row={row.id} onClick={() => {
        remember({ query, scroll: ref.current?.scrollTop ?? 0, row: row.id });
        choose(row);
      }}>
        <strong>{row.title || row.route?.name || row.model || "Conversation"}</strong>
        <small>{row.statusText} · {row.cwd}</small>
      </button>)}
    </>}
  </dialog>;
}
