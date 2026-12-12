/** The new-session form: provider, model, project folder and permission level; Start opens the session live. */
import { post } from "../api.ts";
import { messageOf } from "../format.ts";
import { go } from "../state/route.ts";
import { startForm } from "../state/start-settings.ts";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { ProblemLine, useLoad } from "../components/common.tsx";
import { StartFields } from "../components/start-fields.tsx";

export function NewSessionView() {
  const problem = useSignal<string | undefined>(undefined);
  const form = useLoad(() => startForm(problem));
  const cwd = form?.cwd.value;
  // Where the session works is offered for a git folder (ticket 07): asked once typing pauses.
  useEffect(() => {
    if (!form || cwd === undefined) return;
    const timer = setTimeout(() => void form.loadWorkIn(cwd), 250);
    return () => clearTimeout(timer);
  }, [form, cwd]);
  if (!form) return null;
  // What is still to choose before Start can start anything: said beside it, as it stays disabled.
  const missing = [
    ...(form.provider.value ? (form.model.value ? [] : ["a model"]) : ["a provider"]),
    ...(form.cwd.value.trim() ? [] : ["a project folder"]),
  ];
  return (
    <>
      <h2>New session</h2>
      <p class="facts">The model and its settings can be switched later, from the composer.</p>
      <form
        id="new-session-form"
        onSubmit={async (event) => {
          event.preventDefault();
          problem.value = undefined;
          try {
            const started = await post("/api/sessions", form.values());
            go({ view: "live", id: started.id });
          } catch (error) {
            problem.value = messageOf(error);
          }
        }}
      >
        <StartFields form={form} workIn />
        <p class="start-row">
          <button type="submit" disabled={missing.length > 0} aria-describedby={missing.length > 0 ? "start-missing" : undefined}>
            Start
          </button>
          {missing.length > 0 && (
            <span id="start-missing" class="muted">
              {`Choose ${missing.join(" and ")} to start.`}
            </span>
          )}
        </p>
        <ProblemLine problem={problem} />
      </form>
    </>
  );
}
