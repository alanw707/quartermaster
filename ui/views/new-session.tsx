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
  const starting = useSignal(false);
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
      <p class="facts">Choose a project and the access to give Quartermaster. You can switch models while you work.</p>
      <form
        id="new-session-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (starting.peek() || missing.length) return;
          starting.value = true;
          problem.value = undefined;
          try {
            const started = await post("/api/sessions", form.values());
            go({ view: "live", id: started.id });
          } catch (error) {
            problem.value = messageOf(error);
            starting.value = false;
          }
        }}
      >
        <StartFields form={form} workIn />
        <p class="start-row">
          <button type="submit" aria-busy={starting.value} disabled={starting.value || missing.length > 0} aria-describedby={missing.length > 0 ? "start-missing" : undefined}>
            {starting.value ? "Starting…" : "Start"}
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
