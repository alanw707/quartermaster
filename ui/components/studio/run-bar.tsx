/** The run bar, the ways to start and the Studio's buttons; the Planner itself is loaded when first opened (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { unprefixed } from "../reply-text.tsx";
import { Icon } from "../studio-icon.tsx";
import { useEffect, useState } from "preact/hooks";
import { pickLabel, type PlanPick } from "../../../src/plan-draft.ts";
import { goalBudget, runStatus, type Progress } from "../../../src/studio.ts";
import { post } from "../../api.ts";
import { messageOf, tokens } from "../../format.ts";
import { currentSessionId, route } from "../../state/route.ts";
import { openSessions, type LiveSession } from "../../state/sessions.ts";
import { pendingPick } from "../../state/plan-pick.ts";
import { active, choose, dialog, endpoint, show } from "./shared.ts";
import { lazy } from "../../lazy.tsx";

/** The Planner, its editor and the run's dashboard: loaded as the Studio first opens. */
const Planner = lazy(() => import("./planner.tsx").then(module => module.Planner));

export function SessionStart({ session }: { session: LiveSession }) {
  const options = [
    ["workflow", "Run a workflow", "Follow a sequence of steps"],
    ["goal", "Set a goal", "Keep working until the result you describe is met"],
    ["workers", "Delegate", "Split independent tasks between workers"],
  ] as const;
  return <section class="session-start" aria-label="Ways to start">
    <h3>What would you like to work on?</h3>
    <p>Send a message below, or choose how to organize the work.</p>
    {options.map(([kind, title, hint]) => (
      <button type="button" onClick={() => {
        if (kind === "workflow") show(session.id);
        else choose({ kind }, session);
      }}>
        <Icon name={kind} />
        <span><strong>{title}</strong><small>{hint}</small></span>
        <Icon name="down" />
      </button>
    ))}
  </section>;
}

/** The run the message being written is about, above it. Removed, the message is an ordinary one. */
export function PickTag({ pick, remove }: { pick: PlanPick; remove: () => void }) {
  const label = pickLabel(pick);
  return <div class="pick-tag"><Icon name={pick.kind} /><span>{label}</span><button type="button" aria-label={`Remove ${label}`} title="Send an ordinary message instead" onClick={remove}><Icon name="close" /></button></div>;
}
export const pickHint = (pick: PlanPick) =>
  pick.kind === "goal" ? "What should be true when it is done?" : pick.kind === "workers" ? "What should the workers do?"
    : pick.name ? `What is this ${pick.name} for?` : "What are the steps, in your own words?";

export function LibraryButton() {
  return (
    <button type="button" class="studio-trigger" aria-label="Choose workflow, goal or worker" onClick={() => show(currentSessionId.value)}>
      <Icon name="workflow" />
      Choose workflow
    </button>
  );
}
export function StudioButton({ session }: { session: LiveSession }) {
  return (
    <button
      type="button"
      class="studio-trigger"
      title="Set up a goal, workers or a workflow"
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
      <button type="button" class="run-label" onClick={() => show(session.id, "progress")} title={unprefixed(r.note)}>
        <Icon name={r.plan.kind} />
        <strong>{runStatus(r)}</strong>
        <span>
          {r.plan.kind === "workflow" && r.stage + 1 + "/" + r.plan.steps.length + " · "}
          {describe(r)}
        </span>
      </button>
      <span class="run-count" title={r.plan.kind === "goal" ? `${(r.tokensUsed ?? 0).toLocaleString("en-US")} of ${goalBudget(r.plan).toLocaleString("en-US")} tokens` : undefined}>
        {r.plan.kind === "goal" ? `${tokens(r.tokensUsed ?? 0)} of ${tokens(goalBudget(r.plan))} tokens` : `${r.used}/${r.plan.requests} requests`}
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
  // A run picked for a new session is let go when its form is left without starting one.
  const view = route.value.route.view;
  useEffect(() => { if (view !== "new" && view !== "providers") pendingPick.value = undefined; }, [view]);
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

