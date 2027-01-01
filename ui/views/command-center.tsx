import { computed } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { api } from "../api.ts";
import { combinedTold } from "../state/combined.ts";
import { verificationLine } from "../state/verification.ts";
import { count, money, messageOf } from "../format.ts";
import { CenterJob } from "../components/center-job.tsx";
import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { BudgetPrompt } from "../components/budget-prompt.tsx";
import { WorkflowGate } from "../components/workflow-gate.tsx";
import { DialogModal } from "../components/dialog.tsx";
import { CenterCore } from "../components/center-core.tsx";
import { useCenterVoice } from "../state/center-voice.ts";
import { Composer } from "../components/composer.tsx";
import { Markdown } from "../components/markdown.tsx";
import { commandCenter, states, type Overview } from "../state/command-center.ts";
import { workerSteps, conversationList, listKnown, listDisconnected, openListed, type ListEntry } from "../state/session-list.ts";
import { folderLabels } from "../state/session-words.ts";
import { openSession, openSessions, type LiveSession } from "../state/sessions.ts";
import { go, route } from "../state/route.ts";
import css from "../command-center.css" with { type: "text" };

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const empty: Overview = { tokens: 0, partial: false, actions: {}, stopped: [] };
const focusKey = "qm.center.focus";
let picked = "";

function Conversation({ session, promptOwner = session, open }: { session: LiveSession; promptOwner?: LiveSession; open: (entry: ListEntry, intent?: "accept" | "discard") => void }) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const from = route.peek().route;
    if (log.current && from.view === "center" && from.conversation === session.id && from.threadTop !== undefined) {
      log.current.scrollTop = from.threadTop;
      follow.current = log.current.scrollHeight - from.threadTop - log.current.clientHeight < 40;
    }
  }, [session.id]);
  const question = promptOwner.entries.value.find(entry => (entry.kind === "prompt" || entry.kind === "budget") && entry.waiting.value);
  const gate = promptOwner.gate.value;
  const dialog = promptOwner.dialogs.value[0];
  const asker = question?.kind === "prompt" && question.prompt.worker?.id || promptOwner.id;
  const asking = conversationList.value.find(row => row.id === asker);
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
  const chief = conversationList.value.find(e => e.id === session.id);
  const reviews = [...assigned.values()].flat().filter(row => row.changedFiles && row.status !== "running" && !chief?.reviewedWorkers?.includes(row.id));
  const lastReview = [...combinedTold.value].filter(([key]) => key.startsWith(session.id + " ")).at(-1)?.[1];
  const verdict = session.verdict.value;
  const messages = session.entries.value.flatMap((entry, i) => {
    if (entry.kind === "reply") return [<Markdown key={i} text={entry.text.value} streaming={entry.streaming.value} />];
    const call = entry.kind === "tool" ? entry : entry.kind === "exchange" && entry.item.kind === "tool_call" ? entry.item : undefined;
    const group = call && assigned.get(call.toolCallId);
    if (group) return [<p key={i} class="cc-assigned">Started {group.map((worker: ListEntry) =>
      <button class="cc-report-link" key={worker.id} onClick={() => open(worker)}>{worker.title || worker.route?.name || "Job " + worker.brief?.job}</button>)}</p>];
    if (entry.kind !== "exchange") return [];
    const item = entry.item;
    if (item.kind === "user" && !item.by && !item.requestedBy)
      return [<p key={i} class="cc-user">{item.typed ?? item.text}</p>];
    return item.kind === "reply" ? [<Markdown key={i} text={item.text} />] : [];
  });
  useLayoutEffect(() => {
    const el = log.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  });
  return <>
    <div class="cc-thread" ref={log} role="region" aria-label="Conversation" tabIndex={0}
      onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
      {messages.length ? messages : <p>What would you like to work on?</p>}
      {reviews.map(row => <div class="cc-decision" key={row.id} role="group" aria-label={"Changes from " + (row.title || row.route?.name || "worker")}>
        <strong>{row.title || row.route?.name || "Worker"} · {row.changedFiles} {row.changedFiles === 1 ? "file" : "files"} to review</strong>
        <button onClick={() => open(row, "accept")}>Accept…</button>
        <button onClick={() => open(row)}>Look first</button>
        <button onClick={() => open(row, "discard")}>Discard…</button>
      </div>)}
      {lastReview && <p role="status">{lastReview} {verdict && verificationLine(verdict)?.words}</p>}
    </div>
    {session.connectionNotice.value && <p role="alert">{session.connectionNotice.value}</p>}
    {session.problem.value && <p role="alert">{session.problem.value}</p>}
    {promptOwner !== session && promptOwner.problem.value && <p role="alert">{promptOwner.problem.value}</p>}
    {(question || gate || dialog) && asking?.title && <strong class="cc-question">Decision for {asking.title}</strong>}
    {question?.kind === "prompt" ? <PermissionPrompt key={promptOwner.id + question.prompt.toolCallId} prompt={question.prompt} waiting={question.waiting.value}
      answer={(answer, prefix) => promptOwner.answer(question.prompt.toolCallId, answer, prefix)} /> :
      question?.kind === "budget" ? <BudgetPrompt question={question.question} waiting={question.waiting.value}
        answer={answer => promptOwner.answerBudget(answer)} /> :
      gate ? <WorkflowGate gate={gate} busy={promptOwner.busy.value} answer={decision => promptOwner.answerGate(gate.stage, decision)} /> :
      dialog && <DialogModal key={dialog.dialogId} dialog={dialog} answer={answer => promptOwner.answerDialog(dialog.dialogId, answer)} />}
    <Composer session={session} />
  </>;
}

function AgentReport({ close }: { close: () => void }) {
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
    <header><h2 id="cc-report-title">Agent usage · Last 30 days</h2>
      <button onClick={() => ref.current?.close()}>Close</button></header>
    {error ? <p role="alert">{error}</p> : !report ? <p role="status">Loading agent usage…</p>
      : !report.rows.length ? <p>No worker jobs in this period.</p> : <>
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
  const entries = conversationList.value;
  const known = listKnown.value;
  const offline = listDisconnected.value;
  const [focus, setFocus] = useState(() => localStorage.getItem(focusKey) === "1");
  const currentRoute = route.value.route;
  const started = currentRoute.view === "center" ? currentRoute.conversation : undefined;
  const [project, setProject] = useState<string | undefined>();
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
  const created = entries.find(e => e.id === started)?.cwd;
  const chosen = project ?? created ?? picked;
  const folder = projects.has(chosen) ? chosen : projects.keys().next().value;
  useEffect(() => { if (folder && (!started || created)) { picked = folder; setProject(folder); } }, [folder, created]);
  const tabs = openSessions.value;
  const [selected, select] = useState(new Map<string, string>());
  const current = entries.find(e => e.id === (selected.get(folder ?? "") ?? started) && e.cwd === folder && e.live)
    ?? entries.find(e => !e.brief && e.cwd === folder && e.live && tabs.has(e.id))
    ?? entries.find(e => !e.brief && e.cwd === folder && e.live);
  useEffect(() => {
    if (folder && current && selected.get(folder) !== current.id) select(new Map(selected).set(folder, current.id));
  }, [folder, current?.id]);
  const session = current && tabs.get(current.id);
  // Keep the draft and conversation anchored while other sessions in this
  // project ask for approval. Subscribe only to the next waiting owner.
  const queue = entries.filter(e => e.cwd === folder && !e.brief && e.live?.status === "waiting")
    .sort((a,b) => (a.askedAt ?? "").localeCompare(b.askedAt ?? "") || a.id.localeCompare(b.id));
  const first = queue.find(e => e.id === current?.id) ?? queue[0];
  useEffect(() => {
    if (first && !openSessions.peek().has(first.id))
      void openSession(first.id).catch(e => setOpenError(messageOf(e)));
  }, [first?.id]);
  const promptOwner = first && tabs.get(first.id);
  const thinking = !!session?.busy.value && current?.live?.status !== "waiting" &&
    ![...session.workers.value.values()].some(worker => worker.state === "running");
  // Rerender the dashboard only when the composer crosses empty/non-empty.
  // The composer owns per-character updates.
  const typing = useMemo(() => computed(() => !!session?.draft.value), [session]).value;
  const summary = useMemo(() => commandCenter(entries, day, data ?? empty, thinking, typing), [entries, day, data, thinking, typing]);
  const { jobs, models, feed } = summary;
  const notice = offline ? "Connection lost. Reconnecting…" : error ? "Could not refresh activity" : !known || !data ? "Loading activity…" : "";
  const voice = useCenterVoice(jobs, !notice);
  const [highlight, setHighlight] = useState("");
  const core = notice ? "idle" : voice.speech && !thinking ? "listening" : summary.core;
  const [detail, setDetail] = useState<{ id?: string; fromAll?: boolean; intent?: "accept" | "discard" } | undefined>(() =>
    currentRoute.view === "center" && currentRoute.job ? { id: currentRoute.job } : undefined);
  const open = (entry: ListEntry, intent?: "accept" | "discard") => {
    const chief = entry.brief && entries.find(row => row.id === entry.brief?.chief);
    if (chief?.live?.status === "waiting" && workerSteps.value.get(entry.id)?.includes("Waiting for approval")) {
      open(chief);
      return;
    }
    if (entry.brief) setDetail({ id: entry.id, intent, fromAll: detail?.id === undefined && !!detail });
    else if (entry.live && entry.cwd) {
      setDetail(undefined);
      setProject(entry.cwd);
      select(new Map(selected).set(entry.cwd, entry.id));
      setOpenError("");
      void openSession(entry.id).catch(e => setOpenError(messageOf(e)));
    } else openListed(entry);
  };
  const start = () => go({ view: "new", folder, center: true });
  const attention = jobs.filter(j => ["waiting", "stuck", "stopped"].includes(j.state));
  return <section class="cc" data-focus={focus} aria-label="Command center">
    <style>{css}</style>
    {detail && <CenterJob intent={detail.intent} conversation={session?.id} top={currentRoute.view === "center" && currentRoute.job === detail.id ? currentRoute.jobTop : undefined} key={detail.id || "all"} all={entries} entry={entries.find(e => e.id === detail.id)}
      close={() => setDetail(detail.fromAll ? {} : undefined)} choose={open} />}
    {reportOpen && <AgentReport close={() => setReportOpen(false)} />}
    <header class="cc-top">
      <h2>Command center</h2>
      {projects.size > 0 && <select aria-label="Conversation project" value={folder}
        onChange={e => { setOpenError(""); setProject(e.currentTarget.value); }}>
        {[...projects].map(([path, label]) => <option key={path} value={path}>{label}</option>)}
      </select>}
      <button aria-pressed={voice.enabled} disabled={!voice.available && !voice.enabled}
        title={voice.available ? "Speak short updates on this device" : "No local English voice available"} onClick={voice.toggle}>Voice</button>
      <button aria-pressed={focus} onClick={() => { localStorage.setItem(focusKey, focus ? "0" : "1"); setFocus(!focus); }}>Focus</button>
      <button onClick={() => go({ view: "sessions" })}>Sessions</button>
    </header>
    <div class="cc-layout">
      {!focus && <aside class="cc-agents" aria-label="Agents">
        <h3>Agents · {jobs.length} <button class="cc-report-link" onClick={() => setDetail({})}>All work</button></h3>
        <div class="cc-jobs">
          {!jobs.length && !notice && <p>No jobs today</p>}
          {jobs.map(({ entry, title, state, step, project }) =>
            <button key={entry.id} class="cc-job" data-state={state}
              onPointerEnter={() => setHighlight(entry.id)} onPointerLeave={() => setHighlight("")}
              onFocus={() => setHighlight(entry.id)} onBlur={() => setHighlight("")} onClick={() => open(entry)}>
              <span><b aria-hidden="true">{states[state][0]}</b> {states[state][1]}</span>
              <strong>{title}</strong>
              <small>{state === "working" && entry.brief && (workerSteps.value.get(entry.id) ||
                tabs.get(entry.brief.chief)?.workers.value.get(entry.id)?.activity?.action) || step}</small>
              {project && project !== folder && <small>{projects.get(project) ?? project}</small>}
            </button>)}
        </div>
      </aside>}
      <div class="cc-middle">
        <div class="cc-core" data-state={core}>
          <CenterCore count={jobs.length} state={core} lit={jobs.findIndex(j => j.entry.id === highlight)} covered={reportOpen || !!detail || !!(promptOwner ?? session)?.dialogs.value.length} />
          <strong>Quartermaster</strong>
          <span role="status">{notice || summary.sentence}</span>
          {voice.speech && <small>{voice.speech}</small>}
        </div>
        {openError && <p role="alert">{openError}</p>}
        {error && <p role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
        {attention.length > 0 && <div class="cc-attention">{attention.map(j =>
          <button key={j.entry.id} onClick={() => open(j.entry)}>{states[j.state][1]} · {j.title}</button>)}</div>}
        {known && session?.running ? <Conversation key={session.id} session={session} promptOwner={promptOwner} open={open} /> :
          known && <div class="cc-begin">
            {current ? <button onClick={() => { setOpenError(""); void openSession(current.id).catch(e => setOpenError(messageOf(e))); }}>Continue conversation</button>
              : <button onClick={start}>Start conversation</button>}
            <p>{current?.title || (folder ? projects.get(folder) : "Choose a project to get started")}</p>
          </div>}
      </div>
      {!focus && <aside class="cc-side" aria-label="Project activity">
        <h3>Live feed</h3>
        <div class="cc-feed">
          {!feed.length && !notice && <p>No changes today</p>}
          {feed.map(row => <button key={row.entry.id + row.event + row.time} onClick={() => open(row.entry)}>
            <time>{clock.format(row.time)}</time><strong>{row.event}</strong><small>{row.title}</small>
          </button>)}
        </div>
        <h3>Tokens today</h3>
        <strong class="cc-total">{data ? count(data.tokens) : "—"}</strong>
        <small>All projects{notice && data ? " · Last known" : ""}{data?.partial ? " · Partial count" : ""}</small>
        <button class="cc-report-link" onClick={() => setReportOpen(true)}>Agent usage ↗</button>
        <h3>Models in use</h3>
        {models.size ? [...models].map(([name, n]) => <div class="cc-model" key={name}>{name}<b>{n}</b></div>) : !notice && <small>None running</small>}
      </aside>}
    </div>
  </section>;
}
