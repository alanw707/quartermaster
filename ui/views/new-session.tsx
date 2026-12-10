/** The new-session form: provider, model, project folder and permission level; Start opens the session live. */
import { post } from "../api.ts";
import { messageOf } from "../format.ts";
import { go } from "../state/route.ts";
import { startForm } from "../state/start-settings.ts";
import { useSignal } from "@preact/signals";
import { ProblemLine, useLoad } from "../components/common.tsx";
import { StartFields } from "../components/start-fields.tsx";

export function NewSessionView() {
  const problem = useSignal<string | undefined>(undefined);
  const form = useLoad(() => startForm(problem));
  if (!form) return null;
  return (
    <>
      <h2>New session</h2>
      <p class="facts">The model, thinking level and context window chosen here can each be switched later, from the composer.</p>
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
        <StartFields form={form} />
        <p>
          <button type="submit">Start</button>
        </p>
        <ProblemLine problem={problem} />
      </form>
    </>
  );
}
