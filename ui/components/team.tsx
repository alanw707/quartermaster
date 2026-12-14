import type { JobStatus } from "../../src/tools/job.ts";
import { useEffect, useState } from "preact/hooks";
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
const outcome = (job: JobStatus) => job.stopped ? "stopped" : job.exitCode === 0 ? "completed" : "failed";
function testResult(job: JobStatus) {
  const plain = job.output?.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "") ?? "";
  const summary = [...plain.matchAll(/^\s*(\d+)\s+(pass|fail)\s*$/gm)];
  if (!summary.length) return "";
  return "Recent output: " + summary.slice(-2).map(([, count, kind]) => count + (kind === "pass" ? " passed" : " failed")).join(" \u00B7 ");
}

export function TeamStrip({ session }: { session: LiveSession }) {
  const agents = [...session.workers.value.values()].filter(w => w.state === "running");
  const jobs = session.backgroundJobs.value.filter(j => j.endedAt === undefined);
  const total = agents.length + jobs.length;
  const latest = session.backgroundJobs.value.at(-1);
  const [dismissed, dismiss] = useState<number>();
  if (!total) {
    if (!latest || latest.id === dismissed || latest.endedAt === undefined) return null;
    return <div class="job-finished">
      <button type="button" onClick={() => { drawerTab.value = "workers"; drawerOpen.value = true; }}>
        <strong>{purpose(latest)} {outcome(latest)}</strong>{testResult(latest) && <> · {testResult(latest)}</>} · View details
      </button>
      <button type="button" aria-label="Dismiss job update" onClick={() => dismiss(latest.id)}>×</button>
    </div>;
  }
  const tasks = [...agents.map(a => a.activity?.brief ? a.activity.brief + " · " + a.activity.action : a.activity?.action ?? a.model), ...jobs.map(purpose)];
  return <button type="button" class="team-strip" onClick={() => {
    drawerTab.value = "workers";
    drawerOpen.value = true;
  }}>
    <Beacon active /><strong>{total} active</strong>
    <span class="team-inline">{tasks.join(" · ")}</span>
    <span class="team-card-tasks">
      {tasks.slice(0, 3).map((task, i) => <span key={i} title={task}>{task}</span>)}
      {tasks.length > 3 && <small>{tasks.length - 3} more</small>}
    </span>
    <b>Combined view ›</b>
  </button>;
}

export function TeamMap({ id }: { id: string }) {
  const session = openSessions.value.get(id);
  const live = [...(session?.workers.value.values() ?? [])];
  const entries = listed.value.filter(e => e.brief?.chief === id);
  const calls = new Set([...entries.map(e => e.brief!.toolCallId), ...live.map(w => w.toolCallId)]);
  const rows = [...calls].flatMap(call => workerRows(id, call, live, entries));
  const jobs = session?.backgroundJobs.value ?? [];
  if (!rows.length && !jobs.length) return null;
  const count = rows.filter(r => r.state === "running").length + jobs.filter(j => j.endedAt === undefined).length;
  return <section class="team-map" aria-label="Team activity">
    <header><Beacon active={!!session?.busy.value}/><strong>Chief</strong>
      <span>{count ? count + " active" : "No active tasks"}</span></header>
    <details class="activity-history" open={count > 0}>
    <summary>{count ? "Live activity" : "Activity history"}</summary>
    <ul>
      {rows.map(row => {
        const a = session?.workers.value.get(row.id)?.activity;
        const active = row.state === "running";
        return <li key={row.id}>
          <button type="button" class="team-member" onClick={() => openListed(row.entry)}>
            <Beacon active={active}/>
            <strong>{a?.brief || entries.find(e => e.id === row.id)?.title || "Worker " + row.job}</strong>
            <span class={active ? "team-status" : ""}>{active && a ? a.action : row.words}</span>
            {active && a?.action === "Writing" && a.reply && <q>{a.reply.slice(-150)}</q>}
            {active && a?.output && <q>{a.output.trim().split("\n").at(-1)?.slice(-140)}</q>}
            <small>{row.model}{a && <> · {a.steps} tool {a.steps === 1 ? "call" : "calls"}{active && <> · <Elapsed start={a.started}/></>}</>}</small>
            <span class="team-link">Open conversation ›</span>
          </button>
        </li>;
      })}
      {jobs.map(job => <li key={"job-" + job.id}>
        <div class="team-member">
          <Beacon active={job.endedAt === undefined}/>
          <strong>{purpose(job)}</strong>
          <small>Background command #{job.id}{testResult(job) && <> · {testResult(job)}</>}</small>
          <details class="job-command"><summary>Command and recent output</summary>
            <code>{job.command}</code>
            {job.output && <pre class="job-preview">{job.output.trim().split("\n").slice(-3).join("\n")}</pre>}
          </details>
          {job.endedAt === undefined ? <span class="team-status">Running · <Elapsed start={job.startedAt}/></span>
            : <small>{job.stopped ? "Stopped" : job.exitCode === 0 ? "Completed" : "Exit " + job.exitCode}</small>}
        </div>
      </li>)}
    </ul>
    </details>
  </section>;
}
