import { activityAlert, jobOutcome } from "../state/activity-outcomes.ts";
import type { JobStatus } from "../../src/tools/job.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { workerRows } from "../state/combined.ts";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { listed, openListed } from "../state/session-list.ts";
import { openSessions, type LiveSession } from "../state/sessions.ts";

export function Beacon({ active }: { active: boolean }) {
  return <svg class={active ? "beacon moving" : "beacon"} width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="11" fill="currentColor" opacity=".13"/>
    <g stroke="currentColor" stroke-width="2" stroke-linecap="round">
      {[8,12,16].map(x => <path key={x} d={`M${x} 9v6`}/>)}
    </g>
  </svg>;
}

function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.floor((now - start) / 1000));
  return <span>{s >= 60 ? Math.floor(s / 60) + "m " : ""}{s % 60}s</span>;
}

const purpose = (job: JobStatus) => job.purpose || "Shell task";
function testResult(job: JobStatus) {
  const plain = job.output?.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "") ?? "";
  const summary = [...plain.matchAll(/^\s*(\d+)\s+(pass|fail)\s*$/gm)];
  if (!summary.length) return "";
  return "Recent output: " + summary.slice(-2).map(([, count, kind]) => count + (kind === "pass" ? " passed" : " failed")).join(" \u00B7 ");
}

type Observation = { passed?: number; failed?: number; lastOutputAt?: number };
function Progress({ data, check }: { data: Observation; check?: boolean }) {
  return <span class="activity-progress">
    {data.passed !== undefined && <span>{data.passed} passed · </span>}
    {data.failed !== undefined && <span>{data.failed} failed · </span>}
    {data.lastOutputAt !== undefined ? <>Last output <Elapsed start={data.lastOutputAt}/> ago</> : check ? "Output unavailable" : "No output yet"}
  </span>;
}

export function ActivityCard({ session }: { session: LiveSession }) {
  const showInDrawer = drawerOpen.value && drawerTab.value === "workers";
  const moveFocus = useRef(false);
  const output = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (showInDrawer && moveFocus.current) {
      moveFocus.current = false;
      const command = output.current === undefined ? null : document.getElementById(`activity-output-${output.current}`);
      output.current = undefined;
      if (command instanceof HTMLDetailsElement) {
        command.open = true;
        command.querySelector("summary")?.focus();
      } else document.getElementById("analysis-view")?.focus();
    }
  }, [showInDrawer]);
  const openDetails = () => {
    moveFocus.current = true;
    drawerTab.value = "workers";
    drawerOpen.value = true;
  };
  const notice = session.connectionNotice.value;
  const reconnecting = session.awaitingSnapshot.value;
  const warning = notice && <span class="team-status notice" role="status">{notice}</span>;
  const visible = useRef<string[]>([]);

  const last = session.busy.value ? session.entries.value.at(-1) : undefined;
  const result = last?.kind === "exchange" && last.item.kind === "tool_result" ? last.item : undefined;
  const processing = result && (result.name === "job" || result.name === "delegate");
  const wait = last?.kind === "tool" && last.name === "job" ? last.arguments as { id?: number; wait?: number } : undefined;
  // While the Workers tab is visible, its TeamMap owns activity and history.
  // Keep the component mounted so returning to the card doesn't undo dismissal.
  if (showInDrawer) return warning || null;

  const agents = [...session.workers.value.values()].filter(w => w.state === "running" || w.state === "cancelling");
  const checks = session.activeChecks.value;
  const alertText = activityAlert(session.backgroundJobs.value, [...session.workers.value.values()].filter(w => w.state === "failed").length);
  const needsInput = session.asking.value || !!session.gate.value || session.dialogs.value.length > 0;
  const jobs = session.backgroundJobs.value.filter(j => j.endedAt === undefined);
  const total = agents.length + jobs.length + Number(!!checks);
  // Completed work belongs in history, not in the main interface. The card is
  // transient: once the last active worker or command ends, it disappears.
  if (!total) {
    visible.current = [];
    if (warning) return warning;
    if (alertText) return <button type="button" class="activity-failure" onClick={openDetails}>{alertText} · Review activity ›</button>;
    return warning || (processing ? <div role="status" class="team-status">Processing results…</div> : null);
  }

  const briefLine = (text: string | undefined) => {
    const line = text?.trim().split("\n")[0] ?? "";
    return line.length > 96 ? `${line.slice(0, 93).trimEnd()}…` : line;
  };
  const workers = agents.map(a => ({
    key: a.workerId,
    action: "Open",
    open: () => {
      const row = workerRows(session.id, a.toolCallId, [a], listed.value).find(row => row.id === a.workerId);
      if (row) openListed(row.entry);
    },
    label: briefLine(a.activity?.brief) || `Worker ${a.job}`,
    detail: a.activity?.action || a.model,
    start: a.activity?.started,
    waiting: a.state === "cancelling" || /waiting|blocked|approval/i.test(a.activity?.action ?? ""),
    progress: undefined,
    jobId: undefined as number | undefined,
  }));
  const commands = jobs.map(j => ({
    key: `job-${j.id}`,
    action: "Output",
    open: () => { output.current = j.id; openDetails(); },
    label: j.purpose && j.purpose !== "Shell task" ? j.purpose : j.command.trim() || purpose(j),
    detail: wait?.wait && wait.id === j.id ? "Waiting for command" : "Command",
    start: j.startedAt,
    waiting: !!wait?.wait && wait.id === j.id,
    progress: j,
    jobId: j.id as number | undefined,
  }));
  const project = checks ? [{
    key: "checks-" + checks.started,
    action: "Checks",
    open: () => { drawerTab.value = "checks"; drawerOpen.value = true; },
    label: checks.names[checks.index] ?? "Finishing checks",
    detail: "Check " + Math.min(checks.index + 1, checks.names.length) + "/" + checks.names.length,
    start: checks.started,
    waiting: false,
    progress: checks,
    jobId: undefined,
  }] : [];
  const active = !reconnecting && !needsInput && !session.ended.value;
  // Keep the two visible tasks until each finishes.
  const candidates = [...project, ...workers.slice(0, 1), ...commands.slice(0, 1), ...workers.slice(1), ...commands.slice(1)];
  const retained = visible.current.flatMap(key => candidates.find(t => t.key === key) ?? []);
  const ordered = [...retained, ...candidates.filter(t => !visible.current.includes(t.key))];
  // The one the reply waits on is always among them: the conversation leaves it to be told here.
  const awaited = ordered.findIndex(t => t.waiting && t.key.startsWith("job-"));
  const tasks = awaited > 1 ? [ordered[0]!, ordered[awaited]!] : ordered.slice(0, 2);
  visible.current = tasks.map(t => t.key);
  const more = total - tasks.length;
  // What must be seen without opening anything; the rest of the summary is for a screen reader.
  const alert = warning || (needsInput ? "Needs input" : alertText);
  return <div class="activity-card">
    <button type="button" class="team-strip" onClick={openDetails}>
      <span class={total > 1 ? "activity-count" : "spoken"}>Activity · {total} active </span>
      <span class="spoken">{[agents.length && `${agents.length} ${agents.length === 1 ? "worker" : "workers"}`, jobs.length && `${jobs.length} ${jobs.length === 1 ? "command" : "commands"}`, checks && "checks"].filter(Boolean).join(" · ")}</span>
      <span class="activity-tasks">{tasks.map(task => <span class="activity-task" key={task.key} data-task={task.key} data-executing={active && !task.waiting ? "" : undefined}>
        <span class="activity-label" title={task.jobId === undefined ? task.label : `#${task.jobId} · ${task.label}`}><i class="activity-dot" aria-hidden="true" />{task.label}</span>
        <small title={task.detail}>{task.start !== undefined && <><Elapsed start={task.start}/> · </>}{task.detail}{task.jobId !== undefined && <span class="spoken">{` #${task.jobId}`}</span>}</small>
        {/* Alone it has the second line; beside another, only results are worth the room. */}
        {task.progress && (tasks.length === 1 || (task.progress as Observation).passed !== undefined || (task.progress as Observation).failed !== undefined) && <Progress data={task.progress} check={task.progress === checks}/>}
      </span>)}</span>
      <span class="activity-link" data-alert={alert ? "" : undefined}>{alert}{alert && more > 0 && " · "}{more > 0 && `+${more} more`}<span class="spoken"> View details</span><span aria-hidden="true"> ›</span></span>
    </button>
    <div class="activity-actions">{tasks.map(task => <button key={task.key} type="button" onClick={task.open}
      aria-label={task.action + ": " + task.label}>{task.action} ›</button>)}</div>
  </div>;
}

export function TeamMap({ id }: { id: string }) {
  const session = openSessions.value.get(id);
  const live = [...(session?.workers.value.values() ?? [])];
  const entries = listed.value.filter(e => e.brief?.chief === id);
  const calls = new Set([...entries.map(e => e.brief!.toolCallId), ...live.map(w => w.toolCallId)]);
  const rows = [...calls].flatMap(call => workerRows(id, call, live, entries));
  const jobs = session?.backgroundJobs.value ?? [];
  const checks = session?.activeChecks.value;
  if (!rows.length && !jobs.length && !checks) return null;
  const activeRows = rows.filter(r => r.state === "running" || r.state === "cancelling" || r.entry.live?.status === "waiting");
  const finished = rows.filter(r => !activeRows.includes(r));
  const reviewed = new Set(listed.value.find(e => e.id === id)?.reviewedWorkers);
  const review = finished.filter(r => r.entry.changedFiles && !reviewed.has(r.id)).length;
  const member = (row: typeof rows[number]) => {
    const a = session?.workers.value.get(row.id)?.activity;
    const active = row.state === "running";
    return <li key={row.id} data-worker={row.id}>
      <button type="button" class="team-member" onClick={() => openListed(row.entry)}>
        <Beacon active={active}/>
        <strong>{a?.brief || entries.find(e => e.id === row.id)?.title || "Worker " + row.job}</strong>
        <span class={active ? "team-status" : ""}>{row.entry.failed ? "Failed" : active && a ? a.action : row.words}</span>
        {active && a?.action === "Writing" && a.reply && <q>{a.reply.slice(-150)}</q>}
        {active && a?.output && <q>{a.output.trim().split("\n").at(-1)?.slice(-140)}</q>}
        <small>{row.model}{a && <> · {a.steps} tool {a.steps === 1 ? "call" : "calls"}{active && <> · <Elapsed start={a.started}/></>}</>}</small>
        <span class="team-link">Open conversation ›</span>
      </button>
    </li>;
  };
  const count = activeRows.length + jobs.filter(j => j.endedAt === undefined).length + Number(!!checks);
  return <section class="team-map" aria-label="Team activity">
    <header><Beacon active={!!session?.busy.value}/><strong>Chief</strong>
      <span>{count ? count + " active" : "No active tasks"}</span></header>
    {(count > 0 || jobs.length > 0) && <details class="activity-history" open={count > 0}>
    <summary>{count ? "Live activity" : "Activity history"}</summary>
    <ul>
      {checks && <li><button class="team-member" type="button" onClick={() => drawerTab.value = "checks"}>
        <strong>{checks.names[checks.index] ?? "Finishing checks"}</strong>
        <small>Project checks · <Elapsed start={checks.started}/></small>
        <Progress data={checks} check />
        <span class="team-link">Open Checks ›</span>
      </button></li>}
      {activeRows.map(member)}
      {jobs.map(job => <li key={"job-" + job.id}>
        <div class="team-member">
          <Beacon active={job.endedAt === undefined}/>
          <strong>{purpose(job)}</strong>
          <small>Background command #{job.id}{testResult(job) && <> · {testResult(job)}</>}</small>
          {job.endedAt === undefined && <Progress data={job}/>}
          {job.lastOutputAt !== undefined && <small>Output at <time dateTime={new Date(job.lastOutputAt).toISOString()}>{new Date(job.lastOutputAt).toLocaleTimeString()}</time></small>}
          <details class="job-command" id={`activity-output-${job.id}`}><summary>Command and recent output</summary>
            <code>{job.command}</code>
            {job.output && <pre class="job-preview">{job.output.trim().split("\n").slice(-3).join("\n")}</pre>}
          </details>
          {job.endedAt === undefined ? <span class="team-status">Running · <Elapsed start={job.startedAt}/></span>
            : <small>{jobOutcome(job)}</small>}
        </div>
      </li>)}
    </ul>
    </details>}
    {finished.length > 0 && <details class="activity-history" open={finished.some(r => r.entry.failed)}>
      <summary>{finished.length} finished{review > 0 && (", " + review + " to review")}</summary>
      <ul>{finished.map(member)}</ul>
    </details>}
  </section>;
}
