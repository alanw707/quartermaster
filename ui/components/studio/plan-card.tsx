/**
 * The plan a reply ends with (ADR-0037), as a card: what will run, and Start. Talking changes it; only the
 * latest plan of a session that is here and idle can be started.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { PLAN_FENCE, planIn } from "../../../src/plan-draft.ts";
import { goalBudget, type Assignment, type DelegationTarget, type Plan } from "../../../src/studio.ts";
import { api, ApiProblem, post } from "../../api.ts";
import { messageOf } from "../../format.ts";
import { currentSessionId, go } from "../../state/route.ts";
import { openSessions, type LiveSession } from "../../state/sessions.ts";
import { Icon } from "../studio-icon.tsx";
import { active, endpoint } from "./shared.ts";

const START: Record<Plan["kind"], string> = { goal: "Start goal", workers: "Start workers", workflow: "Start workflow" };

/** The text of the last reply here that holds a plan: an earlier card has been replaced by it. */
function latest(session: LiveSession): string | undefined {
  const entries = session.entries.value;
  for (let n = entries.length - 1; n >= 0; n--) {
    const entry = entries[n]!;
    const text = entry.kind === "reply" ? entry.text.value : entry.kind === "exchange" && entry.item.kind === "reply" ? String(entry.item.text ?? "") : "";
    if (text.includes("```" + PLAN_FENCE)) return text;
  }
  return undefined;
}

const same = (a: Plan, b: Plan) => a.kind === b.kind && a.name === b.name && a.request === b.request && a.criteria === b.criteria;

export function PlanReply({ text, streaming, words }: { text: string; streaming: boolean; words: (text: string) => ComponentChildren }) {
  const reply = planIn(text)!;
  return <>
    {reply.before && words(reply.before)}
    {reply.plan ? <PlanCard plan={reply.plan} text={text} />
      : streaming ? <p class="muted" role="status">Writing the plan…</p>
      : <PlanProblem problem={reply.problem ?? "The plan was cut short."} text={text} />}
    {reply.after && words(reply.after)}
  </>;
}

function here(text: string): { session?: LiveSession; current: boolean } {
  const session = openSessions.value.get(currentSessionId.value ?? "");
  return { session, current: !!session?.running && latest(session) === text };
}

function PlanProblem({ problem, text }: { problem: string; text: string }) {
  const { session, current } = here(text);
  return <section class="plan-card" aria-label="Plan">
    <p class="error">{problem} It cannot be started.</p>
    {current && <button type="button" disabled={session!.busy.value} onClick={() => void session!.askModel(`That plan could not be used: ${problem} Please send the whole plan again.`)}>Ask for it again</button>}
  </section>;
}

/** Commands and names between backticks, as code; the rest as written. */
const Words = ({ text }: { text: string }) => <>{text.split(/`([^`\n]+)`/).map((part, n) => n % 2 ? <code>{part}</code> : part)}</>;

type Preview = import("../../../src/studio.ts").AssignmentPreview;
const Workers = ({ jobs, routes }: { jobs: Assignment[]; routes?: Preview[] }) => <ul class="plan-workers">
  {jobs.map((job, i) => {
    const access = routes?.[i]?.access ?? job.access;
    const scope = !access ? "Agent default" : access === "read" ? "Reads only" : job.files?.length ? `May change ${job.files.join(", ")}` : "May change files, in a copy you review";
    return <li><Icon name="workers" /><span><Words text={job.brief} /><small>{[job.agent ?? "Worker", scope, routes?.[i]?.model ?? job.model].filter(Boolean).join(" · ")}</small></span></li>;
  })}
</ul>;

function PlanCard({ plan, text }: { plan: Plan; text: string }) {
  const { session, current } = here(text);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [destination, select] = useState("");
  const [preview, setPreview] = useState<DelegationTarget>();
  const [confirmed, confirm] = useState(false);
  const [sent, setSent] = useState("");
  // Counts refused starts: each reads the target afresh, to be confirmed again.
  const [refused, setRefused] = useState(0);
  const route = destination && session ? `${endpoint(session.id)}/delegate-to/${encodeURIComponent(destination)}` : "";
  useEffect(() => {
    if (!route) return;
    let current = true;
    api(route).then(result => { if (current) setPreview(result); }, error => { if (current) setProblem(messageOf(error)); });
    return () => { current = false; };
  }, [route, refused]);
  // The card is made anew each time its session is shown: where its plan went is the session's to say.
  const askSent = current && plan.kind === "workers" && session ? endpoint(session.id) + "/delegated" : "";
  useEffect(() => {
    if (!askSent) return;
    let current = true;
    api(askSent).then(({ target }) => { if (current && target) setSent(target.root); }, () => { /* A start is still refused by the core. */ });
    return () => { current = false; };
  }, [askSent]);
  const [saved, setSaved] = useState<"saved" | "exists">();
  // With none set up, "all checks" is no check at all.
  const hasChecks = session?.verdict.value?.checks.length !== 0;
  const run = session?.run.value;
  const started = !!run && same(run.plan, plan);
  const targets = current && plan.kind === "workers" ? [...openSessions.value.values()].filter(other =>
    other.running && other.id !== session!.id && !other.start?.chatOnly && other.session.cwd !== session!.session.cwd) : [];
  const selected = targets.find(other => other.id === destination);
  const blocked = sent ? `Sent to ${sent}` : started ? (active(run) ? "Started" : "Finished") : !current ? "Replaced by a later plan" : active(run) ? "Another run is active. Finish or stop it first." : "";
  const target = destination || session?.id;
  const key = !blocked && target && plan.steps.some(step => step.jobs.length) ? JSON.stringify([target, text, (selected ?? session)?.modelChoice.value?.model]) : "";
  const [checked, setChecked] = useState<{ key: string; routes?: Preview[][]; error?: string }>();
  useEffect(() => {
    if (!key || !target) return;
    let current = true;
    post(endpoint(target) + "/preview-plan", { plan }).then(
      routes => { if (current) setChecked({ key, routes }); },
      error => { if (current) setChecked({ key, error: messageOf(error) }); },
    );
    return () => { current = false; };
  }, [key]);
  const result = checked?.key === key ? checked : undefined;
  const start = async () => {
    setWorking(true);
    setProblem("");
    try {
      if (destination) {
        if (!confirmed || !selected || !preview || preview.sessionId !== destination) return;
        await post(route, { plan, confirmTarget: preview });
        setSent(preview.root);
        go({ view: "live", id: destination });
        return;
      }
      // A goal runs on the model set for goals, as one typed as "goal: …" does.
      const role = plan.kind === "goal" && session!.modelChoice.peek()?.roles?.some(each => each.role === "goal");
      await post(endpoint(session!.id) + "/run", { action: "start", plan: role ? { ...plan, steps: plan.steps.map(step => ({ ...step, model: step.model ?? "goal" })) } : plan });
    } catch (error) {
      setProblem(messageOf(error));
      if (destination) {
        confirm(false);
        setPreview(undefined);
        setRefused(count => count + 1);
      }
    }
    finally { setWorking(false); }
  };
  const save = async (replace: boolean) => {
    setProblem("");
    try {
      // What to do is asked afresh each time; the steps are what is kept.
      await post("/api/templates", { plan: { ...plan, request: "", criteria: "" }, replace });
      setSaved("saved");
    } catch (error) {
      if (error instanceof ApiProblem && !replace && /already|exists/i.test(error.message)) setSaved("exists");
      else setProblem(messageOf(error));
    }
  };
  return <section class="plan-card" aria-label={`Plan: ${plan.name}`}>
    <header><Icon name={plan.kind} /><strong>{plan.name}</strong></header>
    <p><Words text={plan.request} /></p>
    {plan.criteria && <><strong>Done when</strong><ul>{plan.criteria.split("\n").map(line => <li><Words text={line} /></li>)}</ul></>}
    {plan.kind === "workflow" ? <ol class="plan-steps">{plan.steps.map((step, i) => <li>
      <details>
        <summary><strong>{step.name}</strong>{" "}
          <small>{[step.jobs.length && `${step.jobs.length} worker${step.jobs.length === 1 ? "" : "s"}`, step.checks === "all" ? hasChecks && "runs all checks" : step.checks.length && `runs ${step.checks.join(", ")}`, step.skill && `skill ${step.skill}`, step.model, step.gate && "stops for your approval"].filter(Boolean).join(" · ")}</small>
        </summary>
        <p><Words text={step.instructions} /></p>
        {step.jobs.length > 0 && <Workers jobs={step.jobs} routes={result?.routes?.[i]} />}
      </details>
    </li>)}</ol> : plan.steps[0]!.jobs.length > 0 && <Workers jobs={plan.steps[0]!.jobs} routes={result?.routes?.[0]} />}
    {!blocked && plan.kind === "workers" && <>
      <label>Target repository
        <select style={{ display: "block", width: "100%", minWidth: 0 }} disabled={working} value={destination}
          onChange={event => { select(event.currentTarget.value); setPreview(undefined); confirm(false); setProblem(""); }}>
          <option value="">This session · {session!.session.cwd}</option>
          {targets.map(t => <option key={t.id} value={t.id}>{t.session.cwd} · {t.id}</option>)}
          {destination && !selected && <option value={destination} disabled>Target closed</option>}
        </select>
      </label>
      {!destination ? <small>Open another repository root in a project tab to delegate there.</small>
        : !selected ? <p role="alert">Choose an open target session.</p>
        : preview ? <>
          <small>All jobs, permissions ({preview.permission}), costs and reviews belong to the target session. Changes require separate acceptance.</small>
          <label><input type="checkbox" checked={confirmed} disabled={working} onChange={e => confirm(e.currentTarget.checked)} /> Send this plan to <code>{preview.root}</code> on <strong>{preview.branch}</strong> ({preview.head.slice(0, 10)})</label>
        </> : !problem && <small role="status">Checking repository…</small>}
    </>}
    <small class="muted">{plan.kind === "goal" ? `Stops at ${goalBudget(plan).toLocaleString("en-US")} tokens.` : `Stops after ${plan.requests} requests or ${plan.minutes} minutes.`} Your spending limits also apply.</small>
    {key && !result && <small role="status">Checking worker assignments…</small>}
    {result?.error && <p class="error" role="alert">{result.error}</p>}
    <div class="answer">
      {blocked ? <span class="muted" role="status">{blocked}</span> : <>
        <button type="button" class="primary" disabled={working || (!!key && !result?.routes) || session!.busy.value || (!!destination && (!selected || !confirmed || selected.busy.value || active(selected.run.value)))} onClick={start}>{working ? "Starting…" : START[plan.kind]}</button>
        <span class="muted">To change it, just say what.</span>
      </>}
      {plan.kind === "workflow" && (saved === "saved" ? <span class="muted" role="status">Saved to your workflows</span>
        : <button type="button" onClick={() => void save(saved === "exists")}>{saved === "exists" ? `Replace your saved “${plan.name}”` : "Save workflow"}</button>)}
    </div>
    {problem && <p class="error" role="alert">{problem}</p>}
  </section>;
}
