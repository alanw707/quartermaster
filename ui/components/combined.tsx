/** Worker review, conflict preview and acceptance (ADR-0023). */
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LoadVersion } from "./common.tsx";
import { listed, listDisconnected } from "../state/session-list.ts";
import { TeamMap } from "./team.tsx";
import { api, post } from "../api.ts";
import { messageOf, plural } from "../format.ts";
import { acceptedWords, assignmentLabel, reviewSummary } from "../state/worker-review.ts";
import { hunkRows } from "../state/changes.ts";
import {
  combinedCall,
  combinedTold,
  countFiles,
  STATE_WORDS,
  type AcceptFile,
  type AcceptPlanView,
  type CombinedView,
  type CombinedWorker,
  type DelegateCall,
  type WorkerConflict,
} from "../state/combined.ts";
import { continueSession, openSessions } from "../state/sessions.ts";
import { verificationLine, type VerdictView } from "../state/verification.ts";
import { diffCounts, LineDiff } from "./diff.tsx";

const path = (id: string, rest: string) => `/api/sessions/${encodeURIComponent(id)}/${rest}`;

export function CombinedPanel({ id }: { id: string }) {
  const chief = listed.value.find(entry => entry.id === id)?.brief?.chief ?? id;
  return <><TeamMap id={chief}/><Changes key={chief} id={chief}/></>;
}

function Changes({ id }: { id: string }) {
  const session = openSessions.value.get(id);
  const reports = session?.reports.value;
  // Refresh only on lifecycle changes, never on streamed output.
  const lifecycle = [...session?.workers.value.values() ?? []].map(w => w.workerId + w.state).join(",");
  const [calls, setCalls] = useState<DelegateCall[]>();
  const [problem, setProblem] = useState<string>();
  const version = useContext(LoadVersion);
  useEffect(() => {
    let current = true;
    (api(path(id, "combined")) as Promise<{ calls: DelegateCall[] }>).then(
      (loaded) => current && setCalls(loaded.calls),
      (error) => current && setProblem(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [id, reports, lifecycle, version]);
  if (problem)
    return (
      <p class="error" role="alert">
        {problem}
      </p>
    );
  if (!calls) return null;
  const groups = calls;
  if (!groups.length && (session?.workers.value.size || session?.backgroundJobs.value.length)) return null;
  if (groups.length === 0) return <p class="muted">No worker activity yet. Use Run → Delegate to assign a task.</p>;
  const picked = combinedCall.value?.chief === id && groups.some((call) => call.toolCallId === combinedCall.value!.toolCallId) ? combinedCall.value.toolCallId : groups.at(-1)!.toolCallId;
  return (
    <div class="combined">
      <label class="worker-group-picker">
        <span>Worker groups</span>
        <select value={picked} onChange={event => (combinedCall.value = { chief: id, toolCallId: event.currentTarget.value })}>
          {groups.map((call, n) => (
            <option key={call.toolCallId} value={call.toolCallId}>
              {call.title ?? ("Assignment " + (n + 1))} · {call.progress ? "Running · " : ""}{call.workers ? call.reported + "/" + call.workers + " reported" : "No reports"}
            </option>
          )).reverse()}
        </select>
      </label>
      <CombinedCall key={picked} id={id} callId={picked} progress={groups.find(g => g.toolCallId === picked)?.progress} />
    </div>
  );
}

/** The chief's verdict on its files now: its live session's, kept up to date by its stream, else the record's. */
function ChiefVerdict({ id, loads }: { id: string; loads: number }) {
  const session = openSessions.value.get(id);
  const live = session?.running ? session.verdict.value : undefined;
  const [continuing, setContinuing] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [loaded, setLoaded] = useState<VerdictView>();
  useEffect(() => {
    if (live) return;
    let current = true;
    (api(path(id, "verdict")) as Promise<VerdictView>).then((view) => current && setLoaded(view), () => {});
    return () => {
      current = false;
    };
  }, [id, loads, live === undefined]);
  const view = live ?? loaded;
  if (!view) return null;
  const line = verificationLine(view);
  return (
    <p class={`combined-chief-verdict ${line?.state ?? "none"}`}>
      {`The chief's files: ${line ? line.words : "no checks are configured"}`}
      {line && !session?.running && session?.endReason !== "handoff" && (
        <button type="button" disabled={continuing} onClick={async () => {
          setContinuing(true);
          setProblem(undefined);
          try {
            await continueSession(id);
            await openSessions.peek().get(id)!.verify();
          } catch (error) {
            setProblem(messageOf(error));
          } finally {
            setContinuing(false);
          }
        }}>{continuing ? "Opening…" : "Continue and verify"}</button>
      )}
      {problem && <span role="alert" class="error">{problem}</span>}
    </p>
  );
}

export function CombinedCall({ id, callId, progress, only, summary, intent }: {
  intent?: "accept" | "discard";
  id: string; callId: string; progress?: string; only?: string;
  summary?: (worker: CombinedWorker) => import("preact").ComponentChildren;
}) {
  const [view, setView] = useState<CombinedView>();
  const [loads, setLoads] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<AcceptPlanView>();
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (problem) alert.current?.focus();
  }, [problem]);
  const toldKey = `${id} ${callId}`;
  const told = combinedTold.value.get(toldKey);
  const setTold = (words: string | undefined) => {
    const next = new Map(combinedTold.value);
    if (words === undefined) next.delete(toldKey);
    else next.set(toldKey, words);
    combinedTold.value = next;
  };
  useEffect(() => {
    let current = true;
    (api(path(id, `combined/${encodeURIComponent(callId)}`)) as Promise<CombinedView>).then(
      (loaded) => current && setView(loaded),
      (error) => current && setProblem(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [id, callId, loads, progress]);
  const reload = () => setLoads((n) => n + 1);
  const reviewFailed = (error: unknown) => {
    setPreview(undefined);
    setProblem(messageOf(error));
    reload();
  };
  const accept = async (worker: CombinedWorker) => {
    setProblem(undefined);
    setTold(undefined);
    setPending(true);
    try {
      setPreview((await post(path(id, `combined/${encodeURIComponent(callId)}/accept/plan`), { workerId: worker.workerId })) as AcceptPlanView);
    } catch (error) {
      reviewFailed(error);
    } finally {
      setPending(false);
    }
  };
  const discard = async (worker: CombinedWorker) => {
    setProblem(undefined);
    setTold(undefined);
    setPending(true);
    try {
      const done = (await post(path(id, `combined/${encodeURIComponent(callId)}/discard`), { workerId: worker.workerId, revision: worker.revision })) as { branchRemoved: boolean };
      setTold(`Discarded worker ${worker.job}. Removed the worktree and ${done.branchRemoved ? "deleted" : "kept"} branch ${worker.worktree?.branch}.`);
      reload();
    } catch (error) {
      reviewFailed(error);
    } finally {
      setPending(false);
    }
  };
  // A shortcut may open the preview or confirmation, never apply it.
  // Consume the intent once, even when a sibling report refreshes the view.
  const initial = useRef(intent);
  const [discarding, setDiscarding] = useState<string>();
  useEffect(() => {
    if (!initial.current || !only || !view) return;
    const action = initial.current;
    initial.current = undefined;
    const worker = view.workers.find(w => w.workerId === only);
    if (!worker || view.pending || !worker.revision || !worker.worktree?.exists || worker.discarded) return;
    if (action === "accept" && worker.files.length) void accept(worker);
    if (action === "discard") setDiscarding(worker.workerId);
  }, [only, view]);
  if (!view) return problem ? <p class="error" role="alert">{problem}</p> : null;
  if (view.pending && !only) return <>
    <p class="muted">Changes can be reviewed when the group finishes.</p>
    {view.assignments?.map(a => <section class="combined-worker" key={a.job}>
      <div class="combined-worker-head"><h3>{assignmentLabel(a.brief, a.job)}</h3>
        <span class="state">{a.state === "running" ? "Running" : a.state === "waiting" ? "Waiting" : STATE_WORDS[a.state]}</span>
      </div>
      {a.brief && <details class="worker-disclosure"><summary>Assignment brief</summary><p class="worker-detail-text">{a.brief}</p></details>}
      {a.report && <details class="worker-disclosure"><summary>Read report</summary><p class="worker-detail-text">{a.report}</p></details>}
    </section>)}
  </>;
  if (preview)
    return (
      <AcceptPreview key={preview.planToken}
        id={id}
        callId={callId}
        plan={preview}
        failed={reviewFailed}
        cancel={() => setPreview(undefined)}
        done={(words) => {
          setPreview(undefined);
          setTold(words);
          reload();
        }}
      />
    );
  return (
    <>
      {!only && <p class="combined-summary" role="status">{reviewSummary(view)}</p>}
      {only && view.pending && <p>Other jobs are still running. Review their changes for conflicts before accepting.</p>}
      <ChiefVerdict id={id} loads={loads} />
      {told && (
        <p class="combined-told" role="status">
          {told}
        </p>
      )}
      {problem && (
        <p ref={alert} tabIndex={-1} class="error" role="alert">
          {problem}
        </p>
      )}
      {view.unstarted?.map((job) => (
        <div class="error combined-note" key={job.job}>
          <strong>{assignmentLabel(job.brief, job.job)} · Did not start</strong>{" "}
          {job.problem}
          {job.brief && <details class="worker-disclosure"><summary>Assignment brief</summary><span class="worker-detail-text">{job.brief}</span></details>}
          {job.worktree && <> Check the remaining worktree at <code>{job.worktree}</code>.</>}
        </div>
      ))}
      {!view.workers.length && !view.unstarted?.length && <p class="muted">{view.problem ?? "No worker reports. Check the delegate result for details."}</p>}
      {view.conflicts.length > 0 && <Conflicts conflicts={view.conflicts} workers={view.workers} />}
      {view.workers.filter(worker => !only || worker.workerId === only).map((worker) => (
        <div key={worker.workerId + (worker.revision ?? "")}>
          {summary?.(worker)}
          <WorkerSection confirmDiscard={discarding === worker.workerId} consumed={() => setDiscarding(undefined)} pending={pending || view.pending} worker={worker} accept={() => void accept(worker)} discard={() => void discard(worker)} />
        </div>
      ))}
    </>
  );
}

const workerNumber = (workers: readonly CombinedWorker[], id: string) => `Worker ${workers.find((w) => w.workerId === id)?.job ?? "?"}`;

function Conflicts({ conflicts, workers }: { conflicts: WorkerConflict[]; workers: CombinedWorker[] }) {
  return (
    <section class="combined-conflicts" aria-label="Conflicts between workers">
      <h3>Conflicts between workers</h3>
      <ul>
        {conflicts.map((conflict) => (
          <li data-path={conflict.path}>
            <code>{conflict.path}</code>
            {`: ${workerNumber(workers, conflict.workers[0])} and ${workerNumber(workers, conflict.workers[1])} ${conflict.reason}`}
            {conflict.lines && ` (${conflict.lines.map(({ a, b }) => range(a) === range(b) ? `${a[0] === a[1] ? "line" : "lines"} ${range(a)}` : `lines ${range(a)} and ${range(b)}`).join("; ")})`}
          </li>
        ))}
      </ul>
      <p class="muted">Choose which change to accept first. The next preview will skip any file that still conflicts.</p>
    </section>
  );
}

const range = ([from, to]: [number, number]) => (from === to ? String(from) : `${from}–${to}`);

function WorkerSection({ worker, accept, discard, pending, confirmDiscard, consumed }: { confirmDiscard?: boolean; consumed?: () => void; pending: boolean; worker: CombinedWorker; accept: () => void; discard: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (confirmDiscard) { setAsking(true); consumed?.(); }
  }, [confirmDiscard]);
  const discardButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useLayoutEffect(() => {
    if (asking) keepButton.current?.focus();
    else if (wasAsking.current) discardButton.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const line = worker.verdict && verificationLine(worker.verdict);
  const open = worker.worktree?.exists === true && !!worker.revision;
  const brief = worker.brief ?? listed.value.find(e => e.id === worker.workerId)?.title;
  const label = assignmentLabel(brief, worker.job);
  const files = [...worker.files].sort((a,b) => Number(b.conflict) - Number(a.conflict));
  return (
    <section class={`combined-worker ${worker.state}`} data-worker={worker.workerId} aria-label={label}>
      <div class="combined-worker-head">
        <h3>{label}</h3>
        <span class="muted state">{STATE_WORDS[worker.state]}</span>
        {files.length > 0 && <span class="muted">{files.length} {files.length === 1 ? "file" : "files"}</span>}
      </div>
      {brief && <details class="worker-disclosure">
        <summary>Assignment brief</summary>
        <p class="worker-detail-text">{brief}</p>
      </details>}
      <p class={`combined-verdict ${line?.state ?? "none"}`}>{worker.access === "read" ? "Read-only assignment" : !worker.verdict ? "Checks unavailable" : line ? `Its checks: ${line.words}` : "Its checks: none configured"}</p>
      {worker.report && <details class="worker-disclosure">
        <summary>{worker.state === "reported" ? "Read report" : "What happened"}</summary>
        <p class="worker-detail-text">{worker.report}</p>
      </details>}
      <details class="review-details">
        <summary>Model, cost{worker.worktree ? " and branch" : ""}</summary>
        <code class="model">{worker.model}</code> <span class="muted cost">{worker.cost}</span>
      {worker.worktree && (
        <p class="muted combined-where">
          {`Branch ${worker.worktree.branch} in `}
          <code>{worker.worktree.path}</code>
        </p>
      )}
      </details>
      {worker.accepted && <p class="combined-accepted">{acceptedWords(worker.accepted)}</p>}
      {worker.note && <p class="muted combined-note">{worker.note}</p>}
      {open && worker.files.length === 0 && !worker.note && <p class="muted">No changes.</p>}
      {files.map((file) => (
        <details key={file.path} class={`changes-file combined-file${file.conflict ? " conflict" : ""}`} data-path={file.path}>
          <summary class="changes-file-head">
            <code>{file.path}</code>
            <span class="muted">{file.before === null && !file.binary ? "created" : file.after === null && !file.binary ? "deleted" : "changed"}</span>
            {!file.binary && <span class="muted counts">{diffCounts(file.before ?? "", file.after ?? "")}</span>}
            {file.conflict && <span class="warn">Conflict</span>}
          </summary>
          {file.binary ? <p class="muted">A binary file, or over 10 MB: not shown.</p> : <LineDiff before={file.before ?? ""} after={file.after ?? ""} numbered />}
        </details>
      ))}
      {open && (
        <div class="combined-actions">
          {worker.files.length > 0 && (
            <button type="button" class="accept-worker" disabled={pending || asking} onClick={accept}>
              Review changes
            </button>
          )}
          {!asking && (
            <button type="button" ref={discardButton} class="discard-worker" disabled={pending} onClick={() => setAsking(true)}>
              Discard
            </button>
          )}
        </div>
      )}
      {open && asking && (
        <div class="discard-confirm" role="alertdialog" onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setAsking(false);
          }
        }} aria-label={`Discard worker ${worker.job}?`}>
          <p>{`Discard worker ${worker.job}? This removes branch ${worker.worktree!.branch} and its worktree, including ignored files. This cannot be undone.`}</p>
          <button
            type="button"
            class="danger"
            disabled={pending}
            onClick={() => {
              setAsking(false);
              discard();
            }}
          >
            Yes, discard
          </button>
          <button ref={keepButton} type="button" onClick={() => setAsking(false)}>
            No
          </button>
        </div>
      )}
    </section>
  );
}

/** What an accept will do to a file, in a few words. */
function plannedWords(file: AcceptFile): string {
  if (file.result === "applied") return file.content === null ? "Will be deleted" : file.now === null ? "Will be created" : "Will be patched";
  if (file.result === "conflict") return "Conflict: the chief's file has changed in the same lines. Left as it is.";
  return `Skipped: ${file.reason}.`;
}

function AcceptPreview({ id, callId, plan, cancel, done, failed }: { failed: (error: unknown) => void; id: string; callId: string; plan: AcceptPlanView; cancel: () => void; done: (words: string) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: "start" });
  }, [plan.planToken]);
  const [writing, setWriting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [queued, setQueued] = useState(false);
  const submitted = useRef(false);
  const owner = listed.value.find(row => row.id === id);
  const tab = openSessions.value.get(id);
  const offline = listDisconnected.value || !!tab?.connectionNotice.value;
  const busy = owner?.live?.busy ?? tab?.busy.value ?? false;
  const background = !!owner?.live?.background;
  const blocked = busy || background;
  const needsTarget = !!plan.target && !confirmed;
  const waiting = owner?.live?.status === "waiting";
  const reason = offline ? "Reconnecting. No files have been applied." :
    needsTarget ? "Confirm the destination folder before accepting." :
    queued ? "Waiting for this session to be idle. Closing the review cancels this request." :
    waiting ? "Answer the pending question in chat before applying changes." :
    blocked ? "This session is busy. Closing the review, disconnecting or a new permission request cancels a pending acceptance." : "";
  const applying = plan.files.filter((file) => file.result === "applied").length;
  const confirm = async () => {
    if (submitted.current || blocked || offline || needsTarget) return;
    submitted.current = true;
    setWriting(true);
    try {
      const result = await post(path(id, `combined/${encodeURIComponent(callId)}/accept`), { planToken: plan.planToken, confirmTarget: confirmed ? plan.target?.sessionId : undefined });
      const checks = result.checks === "started" ? " Checks started." : result.checks === "not run" ? " The chief's checks did not run. Verify the combined files before continuing." : "";
      done(`Worker ${plan.job}: ${acceptedWords(countFiles(result.files))}.${checks}`);
    } catch (error) {
      failed(error);
    }
  };
  // Hold only this explicitly confirmed preview. Never regenerate a plan or
  // transfer approval to a different session after a handoff or disconnect.
  useLayoutEffect(() => {
    if (!queued || submitted.current) return;
    if (offline || !owner?.live || waiting) { setQueued(false); return; }
    if (!blocked && !needsTarget) void confirm();
  }, [queued, blocked, offline, owner?.live, waiting, needsTarget]);
  return (
    <section class="accept-preview" aria-label="Accept preview">
      <h3 ref={heading} tabIndex={-1}>{`Accept changes from worker ${plan.job}`}</h3>
      <p class="muted">{applying} of {plural(plan.files.length, "file")} ready to apply. Nothing is written until you confirm. Files in conflict are left as they are.</p>
      {plan.files.map((file) => (
        <div class={`changes-file planned ${file.result}`} data-path={file.path} data-result={file.result}>
          <div class="changes-file-head">
            <code>{file.path}</code>
            <span class={file.result === "applied" ? "muted" : "warn"}>{plannedWords(file)}</span>
          </div>
          {file.result === "applied" && <LineDiff before={file.now ?? ""} after={file.content ?? ""} numbered />}
          {file.result === "conflict" &&
            file.conflicts.map((hunk) => (
              <div class="conflict-hunk">
                <p class="muted">What the worker did</p>
                <table class="diff">
                  <tbody>
                    {hunkRows(hunk.changeDid).map((row) =>
                      row.kind === "head" ? (
                        <tr class="fold">
                          <td colSpan={2}>{row.text}</td>
                        </tr>
                      ) : (
                        <tr class={row.kind}>
                          <td class="mark">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}</td>
                          <td class="code">{row.text}</td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
                <p class="muted">The chief's file there now</p>
                <pre class="file-now">{hunk.fileNow === "" ? "(no file)" : hunk.fileNow}</pre>
              </div>
            ))}
        </div>
      ))}
      {applying === 0 && <p class="muted">Nothing here can be applied.</p>}
      {plan.target && applying > 0 && <label style={{ overflowWrap: "anywhere" }}>
        <input type="checkbox" checked={confirmed} disabled={writing || queued} onChange={e => setConfirmed(e.currentTarget.checked)} /> Apply only to <code>{plan.target.root}</code> on <strong>{plan.target.branch}</strong> ({plan.target.head.slice(0, 10)})
      </label>}
      <div class="accept-controls">
      {applying > 0 && reason && <p role="status">{reason}</p>}
      <div class="restore-actions">
        {applying > 0 && !queued && (
          <button type="button" class="primary" disabled={writing || offline || needsTarget || waiting || (blocked && !owner?.live)} onClick={() => blocked ? setQueued(true) : void confirm()}>
            {writing ? "Applying…" : `Accept ${applying} ${applying === 1 ? "file" : "files"}${blocked && !waiting ? " when idle" : ""}`}
          </button>
        )}
        <button type="button" disabled={writing} onClick={() => queued ? setQueued(false) : cancel()}>
          {queued ? "Cancel pending accept" : "Cancel"}
        </button>
      </div>
      </div>
    </section>
  );
}
