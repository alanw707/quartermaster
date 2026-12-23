/**
 * The Studio's dialog: which kind of run to set up, or how the one here is going. Picking asks for nothing: it
 * marks the next message, and the model asks what it needs (ADR-0037).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PlanPick } from "../../../src/plan-draft.ts";
import { templates, type Plan } from "../../../src/studio.ts";
import { api } from "../../api.ts";
import { messageOf } from "../../format.ts";
import { openSessions } from "../../state/sessions.ts";
import { Icon } from "../studio-icon.tsx";
import { Dashboard } from "./dashboard.tsx";
import { choose, endpoint, hide, type dialog } from "./shared.ts";

type Library = { saved: Plan[]; project: Plan[]; warnings: string[] };

export function Planner({ initial }: { initial: NonNullable<typeof dialog.value> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Library>({ saved: [], project: [], warnings: [] });
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const open = openSessions.value.get(initial.id ?? "");
  const session = open?.running ? open : undefined;
  const run = initial.mode === "progress" ? session?.run.value : undefined;
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let current = true;
    if (!run) api<Library>((session ? endpoint(session.id) : "/api") + "/templates").then(
      (library) => { if (current) setData(library); },
      (problem) => { if (current) setError(messageOf(problem)); });
    return () => { current = false; };
  }, [session?.id]);
  const words = search.trim().toLowerCase();
  const item = (pick: PlanPick, title: string, hint: string) => (
    <button class="library-item" type="button" key={title} onClick={() => { hide(); choose(pick, session); }}>
      <Icon name={pick.kind} />
      <span><strong>{title}</strong><small>{hint}</small></span>
    </button>
  );
  const section = (title: string, plans: Plan[]) => {
    const shown = plans.filter(plan => `${plan.name} ${plan.description}`.toLowerCase().includes(words));
    return shown.length > 0 && <section><h3>{title}</h3>
      {shown.map(plan => item({ kind: plan.kind, name: plan.name }, plan.name, plan.description || plan.steps.map(step => step.name).join(", ")))}
    </section>;
  };
  // The developer's copy or the project's stands in for a built-in one of the same name, as it does when run.
  const own = new Set([...data.saved, ...data.project].map(plan => plan.name.toLowerCase()));
  const found = [section("Yours", data.saved), section("From this project", data.project), section("Workflows", templates.filter(plan => !own.has(plan.name.toLowerCase())))];
  return (
    <dialog ref={ref} class="studio" aria-label={run ? "Progress" : "Set up a run"} onCancel={(event) => { event.preventDefault(); hide(); }}>
      <div class="studio-shell">
        <header>
          <div class="studio-between">
            <h2>{run ? "Progress" : "What should run?"}</h2>
            <button type="button" aria-label="Close" onClick={hide}><Icon name="close" /></button>
          </div>
        </header>
        <div class="studio-body">
          {run ? <Dashboard session={session!} r={run} error={setError} /> : <>
            <p class="studio-guide">Pick one and say what you want. The model asks for anything it needs, then shows you the plan. Nothing runs until you press Start.</p>
            {!words && <section>
              {item({ kind: "goal" }, "Goal", "Keep working until the result you describe is met")}
              {item({ kind: "workers" }, "Delegate", "Split independent work between up to four workers")}
              {item({ kind: "workflow" }, "New workflow", "Describe steps of your own, to use again")}
            </section>}
            <input type="search" aria-label="Find a workflow" placeholder="Find a workflow" value={search} onInput={(event) => setSearch(event.currentTarget.value)} />
            {data.warnings.map(warning => <p class="error">{warning}</p>)}
            {found}
            {!found.some(Boolean) && <p role="status">No workflow matches your search.</p>}
          </>}
        </div>
        {error && <div role="alert" class="error">{error}</div>}
      </div>
    </dialog>
  );
}
