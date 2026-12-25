/** A run's progress: its stage, limits and reports, and what can be done with it (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { unprefixed } from "../reply-text.tsx";
import { useState } from "preact/hooks";
import { goalBudget, DEFAULT_GOAL_TOKENS, limitReached, blockReason, canQueueResume, answerableDecisionKey, runStatus, type Plan, type Progress } from "../../../src/studio.ts";
import { ApiProblem, post } from "../../api.ts";
import { messageOf } from "../../format.ts";
import { go } from "../../state/route.ts";
import { type LiveSession } from "../../state/sessions.ts";
import { openCombined } from "../workers.tsx";
import { active, endpoint, hide } from "./shared.ts";

function Count({ name, value, min = 1, max, onPick }: { name: string; value: number; min?: number; max: number; onPick: (n: number) => void }) {
  return <label>
    {name}
    <input type="number" min={min} max={max} value={value || value === 0 ? value : ""} onInput={(event) => onPick(event.currentTarget.valueAsNumber)} />
  </label>;
}

export function Dashboard({ session, r, error }: { session: LiveSession; r: Progress; error: (s: string) => void }) {
  const [waiting, setWaiting] = useState(false);
  const [limits, setLimits] = useState<Pick<Plan, "requests" | "minutes" | "tokenLimit">>();
  const [turnConflict, setTurnConflict] = useState(false);
  const act = async (action: string, nextLimits?: typeof limits) => {
    setTurnConflict(false);
    setWaiting(true);
    error("");
    try {
      await post(endpoint(session.id) + "/run", { action, id: r.id, limits: nextLimits });
      setLimits(undefined);
    } catch (e) {
      if (action !== "cancelResume" && e instanceof ApiProblem && e.status === 409) setTurnConflict(true);
      else error(messageOf(e));
    } finally {
      setWaiting(false);
    }
  };
  const p = r.plan;
  const canAdjust = r.status === "paused" || r.status === "blocked";
  const busy = canAdjust && session.busy.value;
  const canQueue = canQueueResume(r);
  const unconfirmed = r.status === "blocked" && blockReason(r) === "unconfirmedExit";
  const goal = p.kind === "goal";
  const used = goal ? r.tokensUsed ?? 0 : r.used;
  const total = goal ? goalBudget(p) : p.requests!;
  const exhausted = canAdjust && limitReached(r);
  const actionLabel = r.status === "running" ? "Pause" : r.status === "blocked" && !answerableDecisionKey(r) ? "Retry" : "Resume";
  const minRequests = Math.max(p.requests ?? 0, r.used + 1);
  const minMinutes = Math.max(p.minutes ?? 0, Math.floor(r.elapsed / 60000) + 1);
  const validLimits = limits && (goal
    ? Number.isSafeInteger(limits.tokenLimit) && limits.tokenLimit! >= total && limits.tokenLimit! > used
    : Number.isInteger(limits.requests) && limits.requests! >= minRequests && limits.requests! <= 1000
      && Number.isInteger(limits.minutes) && limits.minutes! >= minMinutes && limits.minutes! <= 1440);
  const workers = [...session.workers.value.values()].filter((w) => w.state === "running" || w.state === "cancelling");
  return (
    <>
      <div class="studio-between">
        <strong>{p.name}</strong>
        <span class="run-state">{runStatus(r)}</span>
      </div>
      {p.request && <p class="run-objective">{p.request}</p>}
      <div role="status">{r.resumeQueued ? "Resume queued. Your goal will continue after this reply finishes."
        : exhausted && goal ? "Token budget reached. Increase the total to continue."
        : goal && r.status === "blocked" && ["rounds", "limit"].includes(blockReason(r) ?? "") ? "Choose Retry to continue with the token budget."
        : exhausted && !unconfirmed ? `${unprefixed(r.note)} Choose Adjust limits to raise the exhausted limit before resuming.`
        : busy && canQueue ? `Choose ${actionLabel} to continue your goal after this reply.`
        : turnConflict ? "A reply was in progress. Please try again when it finishes."
        : goal ? unprefixed(r.note)?.replace(/ · round \d+$/, "") : unprefixed(r.note)}</div>
      {r.status === "running" && session.asking.value && (
        <button type="button" onClick={hide}>
          Return to session to answer
        </button>
      )}
      <progress aria-label={goal ? "Tokens used" : "Requests used"} value={used} max={total} />
      <div class="studio-between">
        <span>
          {goal ? `${used.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} tokens` : `${used} of ${total} requests`}
        </span>
        <span>{p.kind === "goal" ? "Round " + r.attempt : p.minutes + " min limit"}</span>
      </div>
      {p.kind === "workflow" && (
        <ol class="stage-list">
          {p.steps.map((s, i) => (
            <li class={i === r.stage ? "current" : ""}>
              <b>{i + 1}</b>
              <span>{s.name}</span>
              <small>{i < r.stage || r.status === "complete" ? "Done" : i === r.stage ? r.status : "Pending"}</small>
            </li>
          ))}
        </ol>
      )}
      {p.criteria && (
        <div class="run-objective">
          <strong>Success criteria</strong>
          <p>{p.criteria}</p>
        </div>
      )}
      {!!r.evidence?.length && (
        <div>
          <strong>Model evidence</strong>
          <ul>
            {r.evidence.map((line) => (
              <li>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {workers.map((w) => (
        <div class="studio-between">
          <span>
            Worker {w.job} · {w.model}
          </span>
          <button type="button" disabled={w.state === "cancelling"} onClick={() => void session.cancelWorker(w.workerId)}>
            Cancel worker
          </button>
        </div>
      ))}
      {r.call && (
        <button
          type="button"
          onClick={() => {
            hide();
            go({ view: "live", id: session.id });
            openCombined(session.id, r.call!);
          }}
        >
          Review worker changes
        </button>
      )}
      {r.report && <pre class="studio-report">{r.report}</pre>}
      {active(r) && (
        <div class="run-actions">
          {r.resumeQueued ? (
            <button type="button" disabled={waiting} onClick={() => act("cancelResume")}>Cancel resume</button>
          ) : r.status === "approval" ? (
            <button type="button" onClick={hide}>
              Return to approval
            </button>
          ) : (
            <button
              type="button"
              class="primary"
              disabled={waiting || (busy && !canQueue) || exhausted || unconfirmed}
              onClick={() => act(r.status === "running" ? "pause" : "resume")}
            >
              {actionLabel}
            </button>
          )}
          {canAdjust && !unconfirmed && !r.resumeQueued && <button type="button" disabled={waiting} aria-expanded={!!limits}
            onClick={() => setLimits(limits ? undefined : goal ? { tokenLimit: exhausted ? used + DEFAULT_GOAL_TOKENS : total } : { requests: Math.min(1000, minRequests), minutes: Math.min(1440, minMinutes) })}>
            {goal ? "Adjust token budget" : "Adjust limits"}
          </button>}
          <button type="button" disabled={waiting || busy} onClick={() => act("stop")}>
            {!goal ? "Stop run" : r.status === "running" ? "Stop goal" : "Remove goal"}
          </button>
        </div>
      )}
      {canAdjust && !unconfirmed && !r.resumeQueued && limits && (
        <fieldset class="run-limits" disabled={waiting}>
          <legend>{goal ? "Adjust token budget" : "Adjust limits"}</legend>
          <p>{goal ? "Enter the new total. Tokens already used still count." : "These are totals. Requests and time already used still count."}</p>
          <div class="run-actions">
            {goal ? <Count name="Token budget" value={limits.tokenLimit!} min={Math.max(total, used + 1)} max={Number.MAX_SAFE_INTEGER} onPick={tokenLimit => setLimits({ tokenLimit })} /> : <>
            <Count name="Request limit" value={limits.requests!} min={Math.min(1000, minRequests)} max={1000} onPick={(requests) => setLimits({ ...limits, requests })} />
            <Count name="Time limit (minutes)" value={limits.minutes!} min={Math.min(1440, minMinutes)} max={1440} onPick={(minutes) => setLimits({ ...limits, minutes })} />
            </>}
            <button type="button" class="primary" disabled={(busy && !canQueue) || !validLimits} onClick={() => act("resume", limits)}>{goal ? "Resume with budget" : "Resume with limits"}</button>
          </div>
        </fieldset>
      )}
    </>
  );
}
