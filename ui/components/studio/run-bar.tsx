/** The run bar, the ways to start and the Studio's buttons; the Planner itself is loaded when first opened (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { Icon } from "../studio-icon.tsx";
import { useEffect, useState } from "preact/hooks";
import { goalBudget, runStatus, blankPlan, type Progress } from "../../../src/studio.ts";
import { post } from "../../api.ts";
import { messageOf } from "../../format.ts";
import { currentSessionId, route } from "../../state/route.ts";
import { openSessions, type LiveSession } from "../../state/sessions.ts";
import { active, dialog, endpoint, pending, show } from "./shared.ts";
import { lazy } from "../../lazy.tsx";

/** The Planner, its editor and the run's dashboard: loaded as the Studio first opens. */
const Planner = lazy(() => import("./planner.tsx").then(module => module.Planner));

export function SessionStart({ session }: { session: LiveSession }) {
  const options = [
    ["workflow", "Run a workflow", "Follow a sequence of steps"],
    ["goal", "Set a goal", "Repeat until checks pass or limits are reached"],
    ["workers", "Delegate", "Split independent tasks between workers"],
  ] as const;
  return <section class="session-start" aria-label="Ways to start">
    <h3>What would you like to work on?</h3>
    <p>Send a message below, or choose how to organize the work.</p>
    {options.map(([kind, title, hint]) => (
      <button type="button" onClick={() => {
        dialog.value = { id: session.id, mode: kind, ...(kind === "workflow" ? {} : { plan: blankPlan(kind) }) };
      }}>
        <Icon name={kind} />
        <span><strong>{title}</strong><small>{hint}</small></span>
        <Icon name="down" />
      </button>
    ))}
  </section>;
}

export function LibraryButton() {
  return (
    <button type="button" class="studio-link" onClick={() => show(currentSessionId.value)}>
      <Icon name="workflow" />
      Workflows
    </button>
  );
}
export function StudioButton({ session }: { session: LiveSession }) {
  return (
    <button
      type="button"
      class="studio-trigger"
      title="Workflows, goals and workers"
      aria-label="Run workflows, goals and workers"
      onClick={() => show(session.id)}
    >
      <Icon name="workflow" />
      <span>Run</span>
    </button>
  );
}
const describe = (r: Progress) => (r.plan.kind === "workflow" ? r.plan.steps[r.stage]?.name : r.plan.request || r.plan.name);
export function RunBar({ session }: { session: LiveSession }) {
  const r = session.run.value;
  const [hidden, setHidden] = useState("");
  const [pendingStop, setPendingStop] = useState("");
  if (!r || hidden === r.id || !session.running) return null;
  const goal = r.plan.kind === "goal";
  if (goal && r.status === "stopped") return null;
  const stop = async () => {
    setPendingStop(r.id);
    try {
      await post(endpoint(session.id) + "/run", { action: "stop", id: r.id });
    } catch (error) {
      session.problem.value = messageOf(error);
    } finally {
      setPendingStop("");
    }
  };
  return (
    <div class="run-bar" data-status={r.status}>
      <button type="button" class="run-label" onClick={() => show(session.id, "progress")} title={r.note}>
        <Icon name={r.plan.kind} />
        <strong>{runStatus(r)}</strong>
        <span>
          {r.plan.kind === "workflow" && r.stage + 1 + "/" + r.plan.steps.length + " · "}
          {describe(r)}
        </span>
      </button>
      <span class="run-count">
        {r.plan.kind === "goal" ? `${(r.tokensUsed ?? 0).toLocaleString("en-US")}/${goalBudget(r.plan).toLocaleString("en-US")} tokens` : `${r.used}/${r.plan.requests} requests`}
      </span>
      <button type="button" onClick={() => show(session.id, "progress")}>
        {r.call ? "Reports" : r.status === "paused" && r.plan.kind === "goal" ? "Review & resume" : "Progress"}
      </button>
      {goal && active(r) && !r.resumeQueued && (
        <button type="button" onClick={stop} disabled={pendingStop === r.id || (r.status !== "running" && session.busy.value)}
          title="Stop this goal and its background work. Keep the conversation.">
          {r.status === "running" ? "Stop goal" : "Remove goal"}
        </button>
      )}
      {!active(r) && (
        <button type="button" aria-label="Dismiss progress" onClick={() => setHidden(r.id)}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

export function Studio() {
  const selected = dialog.value;
  const id = currentSessionId.value;
  const ready = id && openSessions.value.get(id)?.running;
  useEffect(() => {
    if (pending.value && ready && route.value.route.view === "live") {
      const plan = pending.value;
      pending.value = undefined;
      dialog.value = { id, plan, mode: plan.kind };
    }
    if (route.value.route.view !== "new" && route.value.route.view !== "live") pending.value = undefined;
  }, [id, ready, route.value.seq]);
  return selected ? <Planner initial={selected} /> : null;
}

/** Keep the model output inspectable, including a malformed response. */
export function GoalReview({ text }: { text: string }) {
  let review;
  try {
    review = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""));
  } catch {}
  const verdict = review?.verdict;
  const lines = Array.isArray(review?.evidence) ? review.evidence.filter((line: unknown) => typeof line === "string") : [];
  return (
    <div class="goal-review">
      <strong>
        Goal review · {verdict === "met" ? "Model reports success" : verdict === "retry" ? "Another round needed" : "Needs attention"}
      </strong>
      {!!lines.length && (
        <ul>
          {lines.map((line: string) => (
            <li>{line}</li>
          ))}
        </ul>
      )}
      {typeof review?.reason === "string" && <p>{review.reason}</p>}
      <details>
        <summary>Original response</summary>
        <pre class="studio-report">{text}</pre>
      </details>
    </div>
  );
}

