/** What an ended session offers: Continue, or its Handoff when it ended in one. */
import { useSignal } from "@preact/signals";
import { messageOf } from "../format.ts";
import { continueSession } from "../state/sessions.ts";
import { ProblemLine } from "./common.tsx";

/**
 * An ended session's way on: Continue (`POST /api/sessions/:id/continue`,
 * ticket 06) when it ended any way but a Handoff, which reopens it in its
 * tab. One that ended in a Handoff goes on through its Handoff, shown beside
 * this, so Continue is not offered. Nothing for a session with no recorded
 * end (`endReason` undefined), unless `recover`: qm stopped without ending
 * it (a crash, a kill), no process holds it, and Continue recovers it.
 */
export function ContinueOffer({ id, endReason, recover = false }: { id: string; endReason: string | undefined; recover?: boolean }) {
  const problem = useSignal<string | undefined>(undefined);
  if (endReason === undefined && !recover) return null;
  if (endReason === "handoff") return <p class="continue-offer">This session ended in a Handoff: it goes on through its Handoff, not by continuing.</p>;
  return (
    <div class="continue-offer">
      <p>
        {/* The page's one action, so primary; named in full, not glued to the sentence after it. */}
        <button
          type="button"
          class="primary"
          onClick={async () => {
            problem.value = undefined;
            try {
              await continueSession(id);
            } catch (error) {
              problem.value = messageOf(error);
            }
          }}
        >
          Continue this session
        </button>{" "}
        <span class="muted">
          {recover
            ? "Quartermaster stopped without ending it. It goes on in its own record; a tool call that was cut off is marked so, and the model is told."
            : "It goes on in its own record, on the same model, prompt and tools."}
        </span>
      </p>
      <ProblemLine problem={problem} />
    </div>
  );
}
