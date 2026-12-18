import { Icon } from "./studio-icon.tsx";
export { Icon };
import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { goalBudget, DEFAULT_GOAL_TOKENS, limitReached, blockReason, canQueueResume, answerableDecisionKey, runStatus, blankPlan, step, templates, type Assignment, type Plan, type Progress, type Step } from "../../src/studio.ts";
import { api, ApiProblem, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { catalogue, loadCatalogue } from "../state/model-menu.ts";
import { sessionName } from "../state/session-list.ts";
import { currentSessionId, go, route } from "../state/route.ts";
import { openSessions, type LiveSession } from "../state/sessions.ts";
import { openCombined } from "./workers.tsx";

type Mode = Plan["kind"] | "progress";
const dialog = signal<{ id?: string; mode: Mode; plan?: Plan } | undefined>();
const pending = signal<Plan | undefined>();
const show = (id?: string, mode: Mode = "workflow") => {
  dialog.value = { id, mode };
};
const hide = () => {
  dialog.value = undefined;
};
const endpoint = (id: string) => "/api/sessions/" + encodeURIComponent(id);
const active = (r?: Progress) => !!r && !["complete", "stopped"].includes(r.status);
const names = { workflow: "Workflows", goal: "Set goal", workers: "Delegate", progress: "Progress" };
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

function Model({ value, onPick, label = "Model" }: { value?: string; onPick: (s: string) => void; label?: string }) {
  useEffect(() => {
    void loadCatalogue();
  }, []);
  const options = (catalogue.value ?? []).flatMap((p) => p.models.map((m) => p.provider + "/" + m.id));
  return (
    <label>
      {label}
      <select value={value || ""} onFocus={() => void loadCatalogue()} onChange={(e) => onPick(e.currentTarget.value)}>
        <option value="">Use session model</option>
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option value={o}>{o}</option>
        ))}
        {catalogue.value
          ?.filter((g) => g.problem)
          .map((g) => (
            <option disabled>{g.provider} unavailable</option>
          ))}
      </select>
    </label>
  );
}

function Count({
  name,
  value,
  min = 1,
  max,
  onPick,
}: {
  name: string;
  value: number;
  min?: number;
  max: number;
  onPick: (n: number) => void;
}) {
  return (
    <label>
      {name}
      <input
        type="number"
        min={min}
        max={max}
        value={value || value === 0 ? value : ""}
        onInput={(e) => onPick(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}
function Assignments({ jobs, change }: { jobs: Assignment[]; change: (j: Assignment[]) => void }) {
  const update = (i: number, patch: Partial<Assignment>) => change(jobs.map((j, n) => (n === i ? { ...j, ...patch } : j)));
  return (
    <div class="assignments">
      {jobs.map((j, i) => (
        <div class="assignment">
          <div class="studio-between">
            <strong>Worker {i + 1}</strong>
            <button type="button" onClick={() => change(jobs.filter((_, n) => n !== i))}>
              Remove
            </button>
          </div>
          <label>
            Brief
            <textarea
              rows={2}
              placeholder="What should this worker deliver?"
              value={j.brief}
              onInput={(e) => update(i, { brief: e.currentTarget.value })}
            />
          </label>
          <div class="studio-fields">
            <Model label="Worker model" value={j.model} onPick={(model) => update(i, { model })} />
            <label>
              Access
              <select value={j.access} onChange={(e) => update(i, { access: e.currentTarget.value as Assignment["access"] })}>
                <option value="read">Read only</option>
                <option value="write">Write in Git worktree</option>
              </select>
            </label>
          </div>
          {j.access === "write" && <p>Starts from Git HEAD. Review and accept the patch in Workers.</p>}
          <details>
            <summary>Scope and limits</summary>
            <label>
              Files in brief
              <input
                placeholder="src/app.ts, test/app.ts"
                value={j.files?.join(",") ?? ""}
                onInput={(e) => update(i, { files: e.currentTarget.value.split(",") })}
              />
            </label>
            <div class="studio-fields">
              <Count
                name="Worker minutes"
                value={j.timeLimitMinutes ?? 30}
                max={1440}
                onPick={(timeLimitMinutes) => update(i, { timeLimitMinutes })}
              />
              <label>
                Token limit
                <input
                  type="number"
                  min={1}
                  placeholder="Optional"
                  value={j.tokenLimit ?? ""}
                  onInput={(e) => update(i, { tokenLimit: e.currentTarget.valueAsNumber || undefined })}
                />
              </label>
            </div>
          </details>
        </div>
      ))}
      {jobs.length < 4 && (
        <button class="outline-add" type="button" onClick={() => change([...jobs, { brief: "", access: "read" }])}>
          <Icon name="add" />
          Add worker
        </button>
      )}
    </div>
  );
}
function Editor({ steps, change, skills }: { steps: Step[]; change: (s: Step[]) => void; skills: string[] }) {
  const [index, setIndex] = useState(0);
  const drag = useRef(-1);
  const current = steps[index]!;
  const patch = (data: Partial<Step>) => change(steps.map((s, i) => (i === index ? { ...s, ...data } : s)));
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= steps.length || from === to) return;
    const next = steps.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
    setIndex(to);
  }
  return (
    <div class="stage-editor">
      <div class="studio-between">
        <strong>Stages</strong>
        <span>Drag to reorder</span>
      </div>
      <ol class="stage-list">
        {steps.map((s, i) => (
          <li
            draggable
            onDragStart={(e) => {
              drag.current = i;
              e.dataTransfer?.setData("text/plain", String(i));
            }}
            onDragEnd={() => (drag.current = -1)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              move(drag.current, i);
              drag.current = -1;
            }}
            class={i === index ? "current" : ""}
          >
            <button type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
              <Icon name="grip" />
              <b>{i + 1}</b>
              <span>{s.name || "Untitled"}</span>
              {s.gate && <small>Approval</small>}
              {!!s.jobs.length && (
                <small>
                  {s.jobs.length} {s.jobs.length === 1 ? "worker" : "workers"}
                </small>
              )}
            </button>
            <button type="button" disabled={!i} aria-label={"Move " + s.name + " up"} onClick={() => move(i, i - 1)}>
              <Icon name="up" />
            </button>
            <button
              type="button"
              disabled={i === steps.length - 1}
              aria-label={"Move " + s.name + " down"}
              onClick={() => move(i, i + 1)}
            >
              <Icon name="down" />
            </button>
          </li>
        ))}
      </ol>
      {steps.length < 20 && (
        <button
          type="button"
          class="outline-add"
          onClick={() => {
            change([...steps, step("Stage " + (steps.length + 1))]);
            setIndex(steps.length);
          }}
        >
          <Icon name="add" />
          Add stage
        </button>
      )}
      <div class="edit-stage" key={index}>
        <div class="studio-between">
          <strong>Stage {index + 1}</strong>
          {steps.length > 1 && (
            <button
              type="button"
              onClick={() => {
                change(steps.filter((_, i) => i !== index));
                setIndex(Math.max(0, index - 1));
              }}
            >
              Remove stage
            </button>
          )}
        </div>
        <label>
          Stage name
          <input value={current.name} onInput={(e) => patch({ name: e.currentTarget.value })} />
        </label>
        <label>
          Instructions
          <textarea rows={3} value={current.instructions} onInput={(e) => patch({ instructions: e.currentTarget.value })} />
        </label>
        <div class="studio-fields">
          <Model label="Stage model" value={current.model} onPick={(model) => patch({ model })} />
          <label>
            Skill
            <input
              list="studio-skills"
              placeholder="Optional"
              value={current.skill || ""}
              onInput={(e) => patch({ skill: e.currentTarget.value })}
            />
          </label>
          <datalist id="studio-skills">
            {skills.map((s) => (
              <option value={s} />
            ))}
          </datalist>
          <label>
            Checks
            <input
              placeholder="all, names or blank"
              value={current.checks === "all" ? "all" : current.checks.join(",")}
              onInput={(e) => {
                const v = e.currentTarget.value;
                patch({ checks: v === "all" ? "all" : v ? v.split(",") : [] });
              }}
            />
          </label>
          <Count name="Retries" value={current.retries} min={0} max={5} onPick={(retries) => patch({ retries })} />
        </div>
        <label class="gate-switch">
          <input type="checkbox" checked={current.gate} onChange={(e) => patch({ gate: e.currentTarget.checked })} />
          Require my approval after this stage
        </label>
        <Assignments jobs={current.jobs} change={(jobs) => patch({ jobs })} />
      </div>
    </div>
  );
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

function Dashboard({ session, r, error }: { session: LiveSession; r: Progress; error: (s: string) => void }) {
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
      if (e instanceof ApiProblem && e.status === 409) setTurnConflict(true);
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
        : exhausted && !unconfirmed ? `${r.note} Choose Adjust limits to raise the exhausted limit before resuming.`
        : busy && canQueue ? `Choose ${actionLabel} to continue your goal after this reply.`
        : turnConflict ? "A reply was in progress. Please try again when it finishes." : r.note}</div>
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
            Stop run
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
type Library = {
  saved: Plan[];
  project: Plan[];
  warnings: string[];
  skills?: string[];
  budgets?: import("../../src/budgets.ts").BudgetSettings;
};
function Planner({ initial }: { initial: NonNullable<typeof dialog.value> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const drafts = useRef<Partial<Record<Plan["kind"], Plan>>>({});
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [plan, setPlan] = useState<Plan | undefined>(initial.plan);
  const [data, setData] = useState<Library>({ saved: [], project: [], warnings: [] });
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [working, setWorking] = useState(false);
  const [label, setLabel] = useState("");
  const [selected, select] = useState(initial.id || "");
  const destination = (s: LiveSession) => {
    const title = sessionName(s.id, s.session);
    const folder = s.session.cwd?.split(/[\\/]/).pop();
    return [title, folder && !title.includes(folder) && folder, s.session.model].filter(Boolean).join(" · ");
  };
  const sessions = [...openSessions.value.values()].filter((s) => s.running);
  const session = sessions.find((s) => s.id === selected);
  const run = session?.run.value;
  const load = () => api<Library>((session ? endpoint(session.id) : "") + "/templates");
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let here = true;
    load().then(
      (v) => {
        if (here) setData(v);
      },
      (e) => {
        if (here) setError(messageOf(e));
      },
    );
    return () => {
      here = false;
    };
  }, [session?.id]);
  function edit(value: Plan) {
    setMode(value.kind);
    setPlan(structuredClone(value));
    setSaving(false);
    setError("");
    ref.current?.querySelector(".studio-body")?.scrollTo(0, 0);
  }
  function switchMode(tab: Mode) {
    if (plan) drafts.current[plan.kind] = plan;
    setMode(tab);
    setPlan(tab === "progress" ? undefined : (drafts.current[tab] ?? (tab === "workflow" ? undefined : blankPlan(tab))));
    ref.current?.querySelector(".studio-body")?.scrollTo(0, 0);
    setSaving(false);
    setError("");
    setSearch("");
  }
  function libraryHome() {
    if (plan) delete drafts.current[plan.kind];
    setMode("workflow");
    setPlan(undefined);
    setSaving(false);
    setError("");
    setSearch("");
    ref.current?.querySelector(".studio-body")?.scrollTo(0, 0);
  }
  const update = (patch: Partial<Plan>) => setPlan({ ...plan!, ...patch });
  const replacement = data.saved.some((t) => t.name.toLowerCase() === label.trim().toLowerCase());
  async function submit() {
    if (!plan || working) return;
    setWorking(true);
    setError("");
    try {
      const copy = {
        ...plan,
        steps: plan.steps.map((s) => ({
          ...s,
          jobs: s.jobs.map((j) => ({ ...j, files: j.files?.map((f) => f.trim()).filter(Boolean) })),
          model: s.model || undefined,
          skill: s.skill?.trim() || undefined,
          checks: s.checks === "all" ? ("all" as const) : s.checks.map((c) => c.trim()).filter(Boolean),
        })),
      };
      if (saving) {
        await post("/api/templates", { plan: { ...copy, name: label.trim() }, replace: replacement });
        setData(await load());
        libraryHome();
      } else if (!session) {
        pending.value = copy;
        hide();
        go({ view: "new" });
      } else {
        await post(endpoint(session.id) + "/run", { action: "start", plan: copy });
        hide();
        if (currentSessionId.value !== session.id || route.value.route.view !== "live") go({ view: "live", id: session.id });
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setWorking(false);
    }
  }
  function section(title: string, items: Plan[]) {
    const shown = items.filter((t) => (t.name + " " + t.description).toLowerCase().includes(search.trim().toLowerCase()));
    if (!shown.length) return null;
    return (
      <section>
        <h3>{title}</h3>
        {shown.map((t) => (
          <button class="library-item" type="button" onClick={() => edit(t)}>
            <span>
              <strong>{t.name}</strong>
              <small>{t.description || names[t.kind]}</small>
            </span>
            <small>{t.kind === "workflow" ? t.steps.length + " stages" : names[t.kind]}</small>
            <Icon name="down" />
          </button>
        ))}
      </section>
    );
  }
  const library = mode === "workflow" && !plan;
  return (
    <dialog
      ref={ref}
      class="studio"
      aria-label="Workflows, goals and workers"
      onCancel={(e) => {
        e.preventDefault();
        hide();
      }}
    >
      <div class="studio-shell">
        <header>
          <div class="studio-between">
            <h2>{plan && mode === "workflow" ? plan.name || "Untitled workflow" : names[mode]}</h2>
            <button type="button" aria-label="Close workspace" onClick={hide}>
              <Icon name="close" />
            </button>
          </div>
          <nav aria-label="Run mode">
            {(["workflow", "goal", "workers", ...(run ? ["progress"] : [])] as Mode[]).map((tab) => (
              <button type="button" aria-pressed={tab === mode} onClick={() => switchMode(tab)}>
                <Icon name={tab} />
                {names[tab]}
              </button>
            ))}
          </nav>
        </header>
        <div class="studio-body">
          {mode === "progress" && session && run && <Dashboard session={session} r={run} error={setError} />}
          {library && (
            <>
              <p class="studio-guide">Choose a workflow for repeatable steps, set a goal for multiple rounds, or delegate independent tasks.</p>
              <div class="studio-search">
                <input
                  type="search"
                  aria-label="Search templates"
                  placeholder="Find a workflow"
                  value={search}
                  onInput={(e) => setSearch(e.currentTarget.value)}
                />
                <button type="button" onClick={() => edit(blankPlan("workflow"))}>
                  <Icon name="add" />
                  New workflow
                </button>
              </div>
              {data.warnings.map((w) => (
                <p class="error">{w}</p>
              ))}
              {section("Saved templates", data.saved)}
              {section("From this project", data.project)}
              {section("Built in", templates)}
              {![...templates, ...data.saved, ...data.project].some((t) =>
                (t.name + " " + t.description).toLowerCase().includes(search.trim().toLowerCase()),
              ) && <p role="status">No templates match your search. <button class="back" type="button" onClick={() => setSearch("")}>Clear search</button></p>}
            </>
          )}
          {plan && (
            <>
              <div class="studio-between">
                <button class="back" type="button" onClick={libraryHome}>
                  <Icon name="back" />
                  Library
                </button>
                <button
                  class="back"
                  type="button"
                  onClick={() => {
                    setLabel(plan.name);
                    setSaving(!saving);
                  }}
                >
                  {saving ? "Cancel save" : "Save as template"}
                </button>
              </div>
              {saving && (
                <label>
                  Save on this computer as
                  <input value={label} onInput={(e) => setLabel(e.currentTarget.value)} />
                </label>
              )}
              {mode === "workflow" && (
                <div class="studio-fields">
                  <label>
                    Workflow name
                    <input value={plan.name} onInput={(e) => update({ name: e.currentTarget.value })} />
                  </label>
                  <label>
                    Description
                    <input value={plan.description} onInput={(e) => update({ description: e.currentTarget.value })} />
                  </label>
                </div>
              )}
              <label>
                {mode === "goal" ? "Goal" : mode === "workers" ? "Shared context" : "Request"}
                <textarea
                  rows={mode === "goal" ? 3 : 2}
                  value={plan.request}
                  placeholder={mode === "workers" ? "Optional context for every worker" : "What should this session accomplish?"}
                  onInput={(e) => update({ request: e.currentTarget.value })}
                />
              </label>
              {!plan.request && session?.draft.value.trim() && (
                <button type="button" class="outline-add" onClick={() => update({ request: session.draft.value })}>
                  Use message draft
                </button>
              )}
              {mode === "goal" && (
                <>
                  <label>
                    Success criteria
                    <textarea
                      rows={3}
                      value={plan.criteria}
                      placeholder="One measurable outcome per line"
                      onInput={(e) => update({ criteria: e.currentTarget.value })}
                    />
                  </label>
                  <p>
                    Each round runs the work, checks the project and asks the model to review the evidence. Missing evidence or a limit
                    can pause the run.
                  </p>
                </>
              )}
              {mode === "workflow" ? (
                <Editor steps={plan.steps} change={(steps) => update({ steps })} skills={data.skills ?? []} />
              ) : (
                <>
                  {mode === "workers" && (
                    <p>Run up to four jobs in parallel. Each gets its brief and shared context. Workers use your provider quota.</p>
                  )}
                  <Assignments jobs={plan.steps[0]!.jobs} change={(jobs) => update({ steps: [{ ...plan.steps[0]!, jobs }] })} />
                </>
              )}
              <div class="studio-limits">
                <strong>Run limits</strong>
                <div class="studio-fields">
                  {mode === "goal" ? <Count name="Token budget" value={goalBudget(plan)} max={Number.MAX_SAFE_INTEGER} onPick={tokenLimit => update({ tokenLimit })} /> : <>
                  <Count name="Requests" value={plan.requests!} max={1000} onPick={(requests) => update({ requests })} />
                  <Count name="Minutes" value={plan.minutes!} max={1440} onPick={(minutes) => update({ minutes })} />
                  </>}
                </div>
                <p>{mode === "goal" ? "Includes input, output, cache reads and writes, and workers. In-flight requests can exceed this total." : "Requests include workers and retries."} Configured spending limits also apply.</p>
                {Object.entries(data.budgets ?? {}).map(
                  ([scope, b]) =>
                    b && (
                      <small>
                        {scope} · {b.amount} {b.unit}
                        {b.notional ? " (estimated)" : ""}
                        {b.hard ? " · hard limit" : ""}
                      </small>
                    ),
                )}
              </div>
            </>
          )}
        </div>
        {error && (
          <div role="alert" class="error">
            {error}
          </div>
        )}
        {mode !== "progress" && (
          <footer>
            <label>
              Session
              <select
                value={session?.id ?? ""}
                onChange={(e) => {
                  select(e.currentTarget.value);
                  setError("");
                }}
              >
                <option value="">New session…</option>
                {sessions.map((s) => (
                  <option value={s.id}>
                    {destination(s)}
                  </option>
                ))}
              </select>
            </label>
            {plan && !saving && session && <span class="run-cost">Uses provider quota</span>}
            {plan && (
              <button
                type="button"
                class="primary"
                disabled={working || (!saving && (!!session?.busy.value || active(run)))}
                onClick={submit}
              >
                {!saving && <Icon name="run" />}
                {working
                  ? "Working…"
                  : saving
                    ? replacement
                      ? "Replace template"
                      : "Save template"
                    : !session
                      ? "Choose session"
                      : active(run)
                        ? "Run active"
                        : session.busy.value
                          ? "Session busy"
                          : mode === "goal"
                            ? "Start goal"
                            : mode === "workers"
                              ? "Start workers"
                              : "Run workflow"}
              </button>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}
