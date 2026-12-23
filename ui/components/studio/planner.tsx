/** The Planner: the library of plans, a plan being made, and where it runs (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { Icon } from "../studio-icon.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { goalBudget, blankPlan, templates, type Plan } from "../../../src/studio.ts";
import { api, post } from "../../api.ts";
import { messageOf } from "../../format.ts";
import { sessionName } from "../../state/session-list.ts";
import { currentSessionId, go, route } from "../../state/route.ts";
import { openSessions, type LiveSession } from "../../state/sessions.ts";
import { active, dialog, endpoint, hide, names, pending, type Mode } from "./shared.ts";
import { Assignments, Count, Editor } from "./editor.tsx";
import { Dashboard } from "./dashboard.tsx";

type Library = {
  saved: Plan[];
  project: Plan[];
  warnings: string[];
  skills?: string[];
  budgets?: import("../../../src/budgets.ts").BudgetSettings;
};
export function Planner({ initial }: { initial: NonNullable<typeof dialog.value> }) {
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
  const load = () => api<Library>((session ? endpoint(session.id) : "/api") + "/templates");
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

