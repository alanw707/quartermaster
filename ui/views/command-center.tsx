import { useQuestionOwner, WorkerDecision } from "../components/worker-decision.tsx";
import { computed } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { tauri } from "../state/folder-picker.ts";
import { api } from "../api.ts";
import { combinedTold } from "../state/combined.ts";
import { verificationLine } from "../state/verification.ts";
import { count, money, messageOf } from "../format.ts";
import { elapsed } from "../components/turns.tsx";
import { CenterJob } from "../components/center-job.tsx";
import { CenterCore } from "../components/center-core.tsx";
import { useCenterVoice } from "../state/center-voice.ts";
import { CenterWorkspace, type Workspace } from "../components/center-workspace.tsx";
import { Splitter } from "../components/panes.tsx";
import { chatLink } from "../state/preview.ts";
import { ChatJobs, selectJobs, type ChatJob, type Selection } from "../components/chat-jobs.tsx";
import { jobIntent } from "../state/job-intent.ts";
import { Composer } from "../components/composer.tsx";
import { EarlierMessages } from "../components/history.tsx";
import { Markdown } from "../components/markdown.tsx";
import { centerEntries, needsReview, workerOwner, commandCenter, statusQuestion, states, type CenterEntry, type Overview } from "../state/command-center.ts";
import { listed, workerSteps, conversationList, listKnown, listDisconnected, type ListEntry } from "../state/session-list.ts";
import { folderLabels } from "../state/session-words.ts";
import { openSession, openSessions, type LiveSession } from "../state/sessions.ts";
import { go, route } from "../state/route.ts";
import css from "../command-center.css" with { type: "text" };

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const empty: Overview = { tokens: 0, partial: false, actions: {}, stopped: [] };
const focusKey = "qm.center.focus";
let pinned = "";

type Snapshot = { jobs: ReturnType<typeof commandCenter>["jobs"]; data?: Overview; notice: string; projects: Map<string, string> };
type Lookup = NonNullable<ReturnType<typeof statusQuestion>>;

function LocalAnswer({ kind, snapshot, open, dismiss }: {
  kind: Lookup; snapshot: Snapshot; open: (entry: ListEntry) => void; dismiss: () => void;
}) {
  const { jobs, data, notice, projects } = snapshot;
  const matches = jobs.filter(j => j.state === kind);
  const heading = kind === "usage" ? "Usage today" : kind === "waiting" ? "Needs you" : "Running now";
  return <section class="cc-answer" aria-label="Local answer">
    <header><strong>{heading}</strong><small>All projects · Local</small>
      <button type="button" class="cc-report-link" onClick={dismiss} aria-label="Dismiss local answer">Dismiss</button>
    </header>
    {notice || !data ? <p role="status">{notice || "Loading activity…"}</p> :
      kind === "usage" ? <div role="status">
        <p>{count(data.tokens)} tokens from recorded turns{data.partial && " · Partial count"}</p>
        {data.costs?.map((cost, i) => <p key={i}>{cost.provider} · {money(cost)}</p>)}
        {!!data.unpriced && <p>Price unavailable for {count(data.unpriced)} {data.unpriced === 1 ? "turn" : "turns"}.</p>}
      </div> : <>
        <p role="status">{matches.length ? matches.length + (matches.length === 1 ? " item" : " items") :
          kind === "waiting" ? "Nothing needs your attention." : "Nothing is running."}</p>
        {matches.map(({ entry, title, project, step }) => <button type="button" key={entry.id} class="cc-report-link"
          onClick={() => open(entry)}>{project && projects.get(project) ? projects.get(project) + " · " : ""}{title} · {step}</button>)}
      </>}
  </section>;
}

// Keep ticks local so a long transcript never rerenders just to update the clock.
function Activity({ since, action }: { since?: number; action: string }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (since === undefined) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return <div class="cc-activity" aria-live="off">
    <strong>Working{since !== undefined && " " + elapsed(now - since)}</strong>
    {action && <span title={action}>{action}</span>}
  </div>;
}

function Reply({text, preview}: {text:string; preview:(html:string)=>void}) {
  const html = useMemo(() => /^\x60{3}html[ \t]*\r?\n([\s\S]*?)^\x60{3}[ \t]*\r?$/im.exec(text)?.[1], [text]);
  return <>
    {html && <button class="cc-report-link" onClick={() => preview(html)}>Preview prototype</button>}
    <Markdown text={text}/>
  </>;
}

function Conversation({ session, promptOwner = session, open, snapshot, preview, review }: { review:(id:string)=>void; preview: (html?:string)=>void; snapshot: Snapshot; session: LiveSession; promptOwner?: LiveSession; open: (entry: ListEntry, intent?: "accept" | "discard") => void }) {
  const [selection, setSelection] = useState<Selection>();
  const sequence = useRef(0);
  const select = (next?: Selection) => { sequence.current++; setSelection(next); };
  const [lookup, show] = useState<Lookup>();
  const [answered, setAnswered] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  // A render can land between a reader scrolling up and the browser's scroll event.
  // Respect that move immediately. A delayed event from our own scroll is a no-op.
  const syncBottom = (thread: HTMLElement) => {
    if (!follow.current) return;
    const end = thread.scrollHeight - thread.clientHeight;
    if (thread.scrollTop < lastTop.current - 1 && end - thread.scrollTop >= 40) {
      follow.current = false;
      return;
    }
    thread.scrollTop = end;
    lastTop.current = thread.scrollTop;
  };
  useLayoutEffect(() => {
    const from = route.peek().route;
    if (log.current && from.view === "center" && from.conversation === session.id && from.threadTop !== undefined) {
      log.current.scrollTop = from.threadTop;
      lastTop.current = log.current.scrollTop;
      follow.current = log.current.scrollHeight - from.threadTop - log.current.clientHeight < 40;
    }
  }, [session.id]);
  useLayoutEffect(() => {
    const thread = log.current;
    if (!thread?.firstElementChild) return;
    // Earlier segments and streamed Markdown can grow independently of this component.
    const resize = new ResizeObserver(() => {
      syncBottom(thread);
    });
    resize.observe(thread);
    resize.observe(thread.firstElementChild);
    return () => resize.disconnect();
  }, []);
  const assigned = useMemo(() => {
    const groups = new Map<string, ListEntry[]>();
    for (const row of conversationList.value) {
      if (row.brief?.chief !== session.id) continue;
      const id = row.brief.toolCallId;
      const group = groups.get(id) ?? [];
      group.push(row);
      groups.set(id, group);
    }
    for (const rows of groups.values()) rows.sort((a, b) => a.brief!.job - b.brief!.job);
    return groups;
  }, [session.id, conversationList.value]);
  const owners = useMemo(() => new Map(listed.value.map(row => [row.id, row])), [listed.value]);
  const reviews = conversationList.value.filter(row => needsReview(row, owners));
  // Collapsed handoffs display the successor, but the original chief still owns
  // its worker. Always address the exact owner/worker pair from the raw list.
  const controls: ChatJob[] = [];
  for (const {entry, title, project, state, step} of snapshot.jobs) {
    const owner = owners.get(entry.id)?.brief?.chief;
    if (!owner || !entry.live || entry.external || state !== "working" || !owners.get(owner)?.live) continue;
    controls.push({key: owner + "/" + entry.id, title,
      project: snapshot.projects.get(project ?? "") ?? "Worker",
      step: workerSteps.peek().get(entry.id)?.action ?? step, target:{owner, worker:entry.id}});
  }
  for (const job of session.backgroundJobs.value) {
    if (job.endedAt !== undefined || job.stopped) continue;
    controls.push({key: session.id + "/command/" + job.id + "/" + job.startedAt,
      title:job.purpose || job.command, project:"Command " + job.id, step:"Running",
      target:{owner:session.id, command:job.id, startedAt:job.startedAt}});
  }
  const disconnected = !!snapshot.notice || !!session.connectionNotice.value;
  const lastReview = [...combinedTold.value].filter(([key]) => key.startsWith(session.id + " ")).at(-1)?.[1];
  const verdict = session.verdict.value;
  const hasDraft = useMemo(() => computed(() => !!session.draft.value || !!session.draftImages.value.length), [session]).value;
  let lastRequest = "";
  const failure = (reason: string, request: string, index: number) => <div class="cc-failure" key={index}>
    <strong>Couldn’t finish this request</strong>
    <p>{reason}</p>
    {request && <button type="button" class="cc-report-link" disabled={hasDraft} title={hasDraft ? "Finish your draft first" : "Put the original message in the composer"} onClick={() => {
      if (!session.draft.peek() && !session.draftImages.peek().length) session.draft.value = request;
      document.querySelector<HTMLTextAreaElement>(".cc #field-message")?.focus();
    }}>Edit request</button>}
    <button type="button" class="cc-report-link" onClick={() => go({ view: "live", id: session.id })}>See session details</button>
  </div>;
  const working = session.busy.value && !snapshot.notice && !session.connectionNotice.value && owners.get(session.id)?.live?.status !== "waiting";
  const workers = [...session.workers.value.values()].filter(worker => worker.state === "running");
  const action = workers.length > 1 ? workers.length + " assigned here" : workers[0]?.activity?.action ||
    (workers.length ? "Waiting for an agent" : snapshot.data?.actions[session.id] ?? "");
  const transfers = new Map<string, string>();
  const messages = session.entries.value.flatMap((entry, i) => {
    if (entry.kind === "line" && entry.cls === "failure") return [failure(entry.text, lastRequest, i)];
    if (entry.kind === "reply") return [entry.streaming.value ? <Markdown key={i} text={entry.text.value} streaming /> : <Reply key={i} text={entry.text.value} preview={preview} />];
    const call = entry.kind === "tool" ? entry : entry.kind === "exchange" && entry.item.kind === "tool_call" ? entry.item : undefined;
    if (call?.name === "coordinate" && call.arguments?.action === "send")
      transfers.set(call.toolCallId, call.arguments.target);
    const group = call && assigned.get(call.toolCallId);
    if (group) return [<p key={i} class="cc-assigned">Started {group.map((worker: ListEntry) =>
      <button class="cc-report-link" key={worker.id} onClick={() => open(worker)}>{worker.title || worker.route?.name || "Job " + worker.brief?.job}</button>)}</p>];
    if (entry.kind !== "exchange") return [];
    const item = entry.item;
    if (item.kind === "tool_result" && item.name === "coordinate" && !item.isError && /^(Instruction|Steering) (sent|queued)\.$/.test(item.text)) {
      const target = owners.get(transfers.get(item.toolCallId) ?? "");
      if (target) return [<p key={i} class="cc-assigned">{item.text} <button class="cc-report-link" onClick={() => open(target)}>
        {snapshot.projects.get(target.cwd ?? "") ?? target.title ?? "Session"} · {target.live?.status === "waiting" ? "Needs you" : target.live?.busy ? "Working" : target.live ? "Idle" : "Ended"}
      </button></p>];
    }
    if (item.kind === "user" && !item.by && !item.requestedBy) {
      lastRequest = item.image || item.images?.length ? "" : item.typed ?? item.text;
      return [<p key={i} class="cc-user">{item.typed ?? item.text}</p>];
    }
    if (item.kind === "reply" && item.stopReason === "error")
      return [<div key={i}>{item.text && <Markdown text={item.text} />}{failure(item.errorMessage || "The provider did not complete the reply.", lastRequest, i)}</div>];
    return item.kind === "reply" ? [<Reply key={i} text={item.text} preview={preview} />] : [];
  });
  useLayoutEffect(() => {
    const el = log.current;
    if (el) syncBottom(el);
  });
  return <>
    <div class="cc-thread" onClickCapture={e => chatLink(e, { id:session.id, open: () => preview() })} ref={log} role="region" aria-label="Conversation" tabIndex={0}
      onScroll={e => {
        const el = e.currentTarget;
        if (el.scrollTop === lastTop.current && follow.current) return;
        lastTop.current = el.scrollTop;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}>
      <div class="cc-messages">
        {session.session.autoFrom && <EarlierMessages from={session.session.autoFrom} />}
        {messages.length ? messages : !session.session.autoFrom && <p>What would you like to work on?</p>}
        {reviews.map(row => <div class="cc-decision" key={row.id} role="group" aria-label={"Changes from " + (row.title || row.route?.name || "worker")}>
          <strong>{row.title || row.route?.name || "Worker"} · {snapshot.data?.stopped.includes(row.id) ? "Stopped · " : row.failed ? "Failed · " : ""} {row.changedFiles} {row.changedFiles === 1 ? "file" : "files"} to review</strong>
          <button onClick={() => open(row, "accept")}>Accept…</button>
          <button onClick={() => review(row.id)}>View changes</button>
          <button onClick={() => open(row)}>Job details</button>
          <button onClick={() => open(row, "discard")}>Discard…</button>
        </div>)}
        {answered && <p class="cc-assigned" role="status">{answered}</p>}
        {lookup && <LocalAnswer kind={lookup} snapshot={snapshot} open={open} dismiss={() => show(undefined)} />}
        {lastReview && <p role="status">{lastReview} {verdict && verificationLine(verdict)?.words}</p>}
      </div>
    </div>
    {session.connectionNotice.value && <p role="alert">{session.connectionNotice.value}</p>}
    {session.problem.value && <p role="alert">{session.problem.value}</p>}
    <WorkerDecision session={session} promptOwner={promptOwner} onAnswer={setAnswered} />
    {(working || controls.length > 0) && <div class="cc-live-controls">
      {working && <Activity since={session.turnStartedAt} action={action} />}
      {controls.length > 0 && !selection && <button type="button" class="cc-report-link"
        onClick={() => select({kind:"manage",query:"",choices:controls})}>Manage jobs ({controls.length})</button>}
    </div>}
    {selection && <ChatJobs key={sequence.current}
      selection={selection} live={controls} disconnected={disconnected}
      choose={select} close={() => { select(undefined); log.current?.parentElement?.querySelector<HTMLTextAreaElement>("#field-message")?.focus(); }} />}
    <Composer session={session} jobAction={text => {
      const intent = jobIntent(text);
      if (intent) return () => { show(undefined); select(selectJobs(intent, controls)); };
    }} local={text => {
      const kind = statusQuestion(text);
      if (kind) return () => { select(undefined); lastTop.current = 0; follow.current = true; show(kind); };
    }} />
  </>;
}

function AgentReport({ close, data, models, notice }: { close: () => void; data?: Overview; models: Map<string, number>; notice: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<ReturnType<typeof import("../../src/agents/metrics.ts").agentReport>>();
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const controller = new AbortController();
    api("/api/command-center/agents", { signal: controller.signal })
      .then(data => setReport(data), reason => { if (!controller.signal.aborted) setError(messageOf(reason)); });
    return () => { controller.abort(); dialog.close(); };
  }, []);
  return <dialog ref={ref} class="cc-report" aria-labelledby="cc-report-title" onClose={close}>
    <header><h2 id="cc-report-title">Usage</h2>
      <button onClick={() => ref.current?.close()}>Close</button></header>
    <section class="cc-today">
        <h3>Today · {data ? count(data.tokens) : "—"} tokens</h3>
        <small>All projects{notice && data ? " · Last known" : ""}{data?.partial ? " · Partial count" : ""}</small>
        <h3>Models in use</h3>
        {models.size ? [...models].map(([name, n]) => <div class="cc-model" key={name}>{name}<b>{n}</b></div>) : !notice && <small>None running</small>}
    </section>
    <h3>Agent usage · Last 30 days</h3>
    {error ? <p role="alert">{error}</p> : !report ? <p role="status">Loading agent usage…</p>
      : <>
      {!!report.lead?.sessions && <section aria-label="Lead usage">
        <h3>Quartermaster lead</h3>
        <p>{count(report.lead.requests)} requests · {count(report.lead.tokens)} tokens · Excludes workers</p>
        {report.lead.costs.map((c, i) => <p key={i}>{c.provider} · {money(c)}</p>)}
        {!!report.lead.unpriced && <p>{report.lead.unpriced} turns without a price</p>}
      </section>}
      {!report.rows.length && <p>No worker jobs in this period.</p>}
      <p>{report.notice}</p>
      {report.rows.map(r => {
        const delta = r.estimates?.chiefModelSavings;
        return <details key={r.agent ?? ""}>
          <summary>{r.agent ?? "Without agent"} · {r.finished} of {r.jobs} finished · {count(Math.round(r.tokensPerJob))} tokens per job</summary>
          <p>{r.failed} failed · {r.stopped} stopped · {r.incomplete} incomplete · {r.refused} refused calls</p>
          <p>Per job · {r.costPerJob ? money(r.costPerJob) : "Cost unavailable"} · {r.msPerJob === null ? "Time unavailable" : (r.msPerJob / 1000).toFixed(1) + " s"}</p>
          <p>{r.accepted} accepted · {r.sentBack} sent back · {r.discarded} discarded · {r.undecided} undecided</p>
          {r.estimates ? <p>Estimates · {count(Math.abs(r.estimates.tokensNotSent))} tokens {r.estimates.tokensNotSent < 0 ? "extra" : "saved"}
            {delta && " · " + money({ ...delta, amount: Math.abs(delta.amount) }) + (delta.amount < 0 ? " extra" : " saved") + " against the chief model"}</p>
            : <p>No comparison yet. Both groups need 10 completed jobs with size data.</p>}
        </details>;
      })}
      <small>{report.method}</small>
    </>}
    {!!report?.skipped && <p>{report.skipped} records skipped</p>}
  </dialog>;
}

export function CommandCenter() {
  const [reportOpen, setReportOpen] = useState(false);
  const records = listed.value;
  const visible = conversationList.value;
  const entries = useMemo(() => centerEntries(visible, records), [visible, records]);
  const known = listKnown.value;
  const offline = listDisconnected.value;
  const [focus, setFocus] = useState(() => {
    const saved = localStorage.getItem(focusKey);
    return saved === null ? matchMedia("(max-width: 940px)").matches : saved === "1";
  });
  const [showEarlier, setShowEarlier] = useState(false);
  const [timeline, setTimeline] = useState(false);
  const currentRoute = route.value.route;
  const started = currentRoute.view === "center" ? currentRoute.conversation : undefined;
  const [selected, select] = useState(started ?? pinned);
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState("");
  const [openError, setOpenError] = useState("");
  const [retry, setRetry] = useState(0);
  const [day, setDay] = useState(() => new Date().setHours(0,0,0,0));
  useEffect(() => {
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    const timer = setTimeout(() => setDay(new Date().setHours(0,0,0,0)), next.getTime() - Date.now());
    return () => clearTimeout(timer);
  }, [day]);
  useEffect(() => {
    if (!known) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<Overview>("/api/command-center", { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted) { setData(result); setError(""); }
      }, reason => { if (!controller.signal.aborted) setError(messageOf(reason)); });
    }, 100);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [entries, known, retry, day]);

  const projects = useMemo(() => folderLabels([...new Set(entries.flatMap(e => !e.brief && e.cwd ? [e.cwd] : []))]), [entries]);
  const tabs = openSessions.value;
  const live = entries.filter(e => !e.brief && e.live);
  const leads = live.filter(e => e.lead);
  // The list stream can lag the POST response. Keep the requested conversation authoritative.
  const requested = leads.find(e => started && (e.id === started || e.autoFrom === started));
  const loadingChat = started && !requested && tabs.get(started)?.running && !records.some(e => e.id === started && !e.live);
  const current = loadingChat ? undefined : requested
    ?? live.find(e => e.lead && e.autoFrom === selected)
    ?? live.find(e => e.lead && e.id === selected)
    ?? live.find(e => e.lead && tabs.has(e.id))
    ?? live.find(e => e.lead)
    // Standalone browser clients can still explicitly continue a normal session.
    ?? (!tauri() ? live.find(e => tabs.has(e.id)) ?? live[0] : undefined);
  const folder = current?.cwd;
  useEffect(() => {
    if (current?.lead) {
      pinned = current.id;
      select(current.id);
    }
  }, [current?.id, current?.lead]);
  const session = current && tabs.get(current.id);
  const [workspace, change] = useState<Workspace>();
  const [expanded, expand] = useState(false);
  const workspaceButton = useRef<HTMLButtonElement>(null);
  const panel = current && workspace?.owner === current.id ? workspace : undefined;
  useEffect(() => { change(undefined); expand(false); }, [current?.id]);
  const closeWorkspace = () => {
    change(undefined);
    expand(false);
    workspaceButton.current?.focus({preventScroll:true});
  };
  const preview = (html?:string) => {
    if (current) change({owner:current.id, tab:html ? "prototype" : "preview", html, revision:(panel?.revision ?? 0) + 1});
  };
  useEffect(() => {
    if (!tauri() || !current?.lead || session || !known) return;
    let stale = false;
    void openSession(current.id).catch(error => { if (!stale) setOpenError(messageOf(error)); });
    return () => { stale = true; };
  }, [current?.id, session, known]);
  // The next question can belong to any project. Keep a single observer.
  const queue = listed.value.filter(e => !e.brief && e.live?.status === "waiting")
    .sort((a,b) => (a.askedAt ?? "").localeCompare(b.askedAt ?? "") || a.id.localeCompare(b.id));
  const [prioritized, prioritize] = useState<string>();
  const first = queue.find(e => e.id === prioritized) ?? queue[0];
  useEffect(() => {
    if (prioritized && !queue.some(e => e.id === prioritized)) prioritize(undefined);
  }, [prioritized, records]);
  const promptOwner = useQuestionOwner(first, setOpenError);
  const thinking = !!session?.busy.value && current?.live?.status !== "waiting" &&
    ![...session.workers.value.values()].some(worker => worker.state === "running");
  // Rerender the dashboard only when the composer crosses empty/non-empty.
  // The composer owns per-character updates.
  const typing = useMemo(() => computed(() => !!session?.draft.value), [session]).value;
  const summary = useMemo(() => commandCenter(entries, day, data ?? empty, thinking, typing), [entries, day, data, thinking, typing]);
  const { jobs, models, feed } = summary;
  const owners = useMemo(() => new Map(records.map(row => [row.id, row])), [records]);
  const currentJobs = jobs.filter(job => ["waiting", "working", "stuck"].includes(job.state) || needsReview(job.entry, owners));
  const earlier = currentJobs.length ? jobs.length - currentJobs.length : 0;
  const shownJobs = earlier && !showEarlier ? currentJobs : jobs;
  const sharedProject = shownJobs.length > 1 && shownJobs.every(job => job.project === shownJobs[0]?.project)
    ? shownJobs[0]?.project : undefined;
  const notice = offline ? "Connection lost. Reconnecting…" : error ? "Could not refresh activity" : !known || !data ? "Loading activity…" : "";
  const voice = useCenterVoice(jobs, !notice);
  const [highlight, setHighlight] = useState("");
  const core = notice ? "idle" : voice.speech && !thinking ? "listening" : summary.core;

  const workPosition = useRef(currentRoute.view === "center" ? currentRoute.workPosition : undefined);
  const [detail, setDetail] = useState<{ id?: string; fromAll?: boolean; intent?: "accept" | "discard" } | undefined>(() =>
    currentRoute.view === "center" && currentRoute.job ? { id: currentRoute.job, fromAll: !!currentRoute.workPosition } : undefined);
  const open = (entry: CenterEntry, intent?: "accept" | "discard") => {
    if (!entry.brief && entry.live?.status === "waiting" && entry.cwd) {
      const owner = owners.get(entry.decisionOwner ?? entry.id);
      if (owner?.live?.status === "waiting" && owner.cwd === entry.cwd) {
        setDetail(undefined);
        prioritize(owner.id);
        return;
      }
    }
    const chief = entry.brief && entries.find(row => row.id === entry.brief?.chief);
    const owner = workerOwner(entry, owners);
    if (chief && owner?.live?.status === "waiting" && owner.cwd === chief.cwd && (workerSteps.value.get(entry.id)?.action ?? data?.actions[entry.id]) === "Waiting for approval") {
      open({ ...chief, live: owner.live, decisionOwner: owner.id });
      return;
    }
    if (entry.brief) setDetail({ id: entry.id, intent, fromAll: detail?.id === undefined && !!detail });
    else if (entry.id === current?.id) {
      setDetail(undefined);
      void openSession(entry.id).catch(e => setOpenError(messageOf(e)));
    } else setDetail({ id: entry.id, fromAll: !!detail && !detail.id });
  };
  const start = () => go({ view: "new", folder, center: true });
  const attention = jobs.filter(j => j.state === "waiting" && j.entry.id !== first?.id);
  return <section class="cc" data-focus={focus} aria-label="Command center">
    <style>{css}</style>
    {detail && <CenterJob intent={detail.intent} position={!detail.id || detail.fromAll ? workPosition.current : undefined} remember={pos => { workPosition.current = pos; }} conversation={session?.id} top={currentRoute.view === "center" && currentRoute.job === detail.id ? currentRoute.jobTop : undefined} key={detail.id || "all"} all={entries} entry={listed.value.find(e => e.id === detail.id)}
      close={() => setDetail(detail.fromAll ? {} : undefined)} choose={open} />}
    {reportOpen && <AgentReport data={data} models={models} notice={notice} close={() => setReportOpen(false)} />}
    <header class="cc-top">
      <h2>Command center</h2>
      {leads.length > 1 && <select class="cc-chats" aria-label="Quartermaster chats" value={current?.id}
        onChange={event => go({ view: "center", conversation: event.currentTarget.value })}>
        {leads.map(e => <option key={e.id} value={e.id}>
          {projects.get(e.cwd ?? "") ?? "Chat"} · {e.title || "New chat"} · {e.live?.status === "waiting" ? "Needs you" : e.live?.busy ? "Working" : "Idle"}
        </option>)}
      </select>}
      {current?.lead && <button onClick={start} title="Start a fresh Quartermaster conversation">New chat</button>}
      {folder && current?.lead && <button class="cc-home" title={`Start a new chat in another folder. Current folder: ${folder}`} onClick={() => go({view:"new", center:true, choose:true})}>Change folder · {projects.get(folder) ?? folder}</button>}
      {session?.start?.lead && [...session.workers.value.values()].some(w => w.state === "running") &&
        <button onClick={() => void session.handOff(true)} title="Use fresh context and keep jobs running">Hand off now</button>}
      <button onClick={() => go({ view: "bots" })}>Bots</button>
      <button aria-pressed={voice.enabled} disabled={!voice.available && !voice.enabled}
        title={voice.available ? "Speak short updates on this device" : "No local English voice available"} onClick={voice.toggle}>Voice</button>
      <button aria-label="Agent usage" class="cc-usage" title={`${data ? count(data.tokens) : "—"} tokens today across all projects`} onClick={() => setReportOpen(true)}>
        Agent usage
      </button>
      {current && <button ref={workspaceButton} aria-expanded={!!panel} aria-controls="workspace"
        title="Preview project files, prototypes and code changes" onClick={() => panel ? closeWorkspace() : preview()}>Workspace</button>}
      <button aria-pressed={focus && !panel} title={panel ? "Close workspace and focus on chat" : focus ? "Show the work panel" : "Hide the work panel"} onClick={() => {
        if (panel) closeWorkspace();
        const next = !!panel || !focus;
        localStorage.setItem(focusKey, next ? "1" : "0");
        setFocus(next);
        setHighlight("");
      }}>Focus</button>
      <button onClick={() => go({ view: "sessions" })}>Sessions</button>
    </header>
    <div class="cc-layout" data-workspace={panel ? expanded ? "full" : "split" : undefined}>
      {!focus && !panel && <aside class="cc-agents" aria-label="Activity">
        <h3>Work <button class="cc-report-link" onClick={() => { workPosition.current = undefined; setDetail({}); }}>All work</button></h3>
        <div class="cc-switch" role="group" aria-label="Activity view">
          <button aria-pressed={!timeline} onClick={() => setTimeline(false)}>Jobs</button>
          <button aria-pressed={timeline} onClick={() => { setHighlight(""); setTimeline(true); }}>Timeline</button>
        </div>
        {!timeline && sharedProject && <small class="cc-project" title={sharedProject}>{projects.get(sharedProject) ?? sharedProject}</small>}
        {timeline ? <div class="cc-feed">
          {!feed.length && !notice && <p>No changes today</p>}
          {feed.map(row => <button key={row.entry.id + row.event + row.time} onClick={() => open(row.entry)}>
            <time>{clock.format(row.time)}</time><strong>{row.event}</strong><small>{row.title}</small>
          </button>)}
        </div> : <div class="cc-jobs">
          {!jobs.length && !notice && <p>No jobs today</p>}
          {shownJobs.map(({ entry, title, state, step, project }) =>
            <button key={entry.id} class="cc-job" data-state={state} title={title}
              onPointerEnter={() => setHighlight(entry.id)} onPointerLeave={() => setHighlight("")}
              onFocus={() => setHighlight(entry.id)} onBlur={() => setHighlight("")} onClick={() => open(entry)}>
              <strong>{title}</strong>
              <div class="cc-job-meta">
                <span><b aria-hidden="true">{states[state][0]}</b><span class={state === "working" ? "cc-sr" : ""}>{states[state][1]}</span></span>
                <small>{state === "working" && offline ? "Reconnecting…" : state === "working" && entry.brief && (workerSteps.value.get(entry.id)?.action ||
                  tabs.get(entry.brief.chief)?.workers.value.get(entry.id)?.activity?.action) || step}</small>
                {project && !sharedProject && <small title={project}>{projects.get(project) ?? project}</small>}
              </div>
            </button>)}
        </div>}
        {!timeline && earlier > 0 && <button class="cc-earlier" aria-expanded={showEarlier}
          onClick={() => setShowEarlier(!showEarlier)}>{showEarlier ? "Hide earlier jobs" : "Show earlier jobs"} ({earlier})</button>}
      </aside>}
      <div class="cc-middle">
        <div class="cc-core" data-state={core}>
          <CenterCore count={notice ? 0 : summary.orbit.length} sessions={summary.sessions} state={core} lit={summary.orbit.indexOf(highlight)} covered={reportOpen || !!detail || !!(promptOwner ?? session)?.dialogs.value.length} />
          <strong>Quartermaster</strong>
          <span role="status">{notice || summary.sentence}
            {!notice && summary.sessions > 0 && <em class="cc-sessions"> · {summary.sessions} {summary.sessions === 1 ? "session" : "sessions"}</em>}
            {!notice && summary.agents > 0 && <em class="cc-workers"> · {summary.agents} {summary.agents === 1 ? "subagent" : "subagents"}</em>}
          </span>
          {voice.speech && <small>{voice.speech}</small>}
        </div>
        {openError && <p role="alert">{openError}</p>}
        {error && <p role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
        {attention.length > 0 && <div class="cc-attention">{attention.map(j =>
          <button key={j.entry.id} title={j.title} onClick={() => open(j.entry)}>{states[j.state][1]} · {j.title}</button>)}</div>}
        {known && session?.running ? <Conversation preview={preview} review={source => change({owner:session.id,source,tab:"changes"})} key={session.id} snapshot={{ jobs, data, projects, notice }} session={session} promptOwner={promptOwner} open={open} /> :
          known && <div class="cc-begin">
            {promptOwner && <WorkerDecision session={promptOwner} promptOwner={promptOwner} />}
            {!current?.lead && !loadingChat && <button onClick={start}>Start conversation</button>}
            {current && (!tauri() || openError) && <button onClick={() => { setOpenError(""); void openSession(current.id).catch(e => setOpenError(messageOf(e))); }}>Continue conversation</button>}
            <p>{loadingChat ? "Opening conversation…" : current?.lead ? (tauri() ? "Opening Quartermaster…" : current.title || "Quartermaster") : "One conversation for all your projects. Choose a home folder for new work."}</p>
          </div>}
      </div>
      {panel && <>
        {!expanded && <Splitter side="right" center/>}
        <CenterWorkspace jobs={jobs} key={panel.owner} panel={panel} change={change} close={closeWorkspace} expanded={expanded} toggle={() => expand(!expanded)}/>
      </>}
    </div>
  </section>;
}
