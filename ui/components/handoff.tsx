/**
 * Handoffs in the page: the panel that shows a Handoff in an editable text
 * area with the settings to start from it (the same fields as the new-session
 * form, defaulting to the old session's), what a started Handoff started, and
 * the choices after a drafting failure.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { messageOf } from "../format.ts";
import { NO_HANDOFF, startFromHandoff, type ReadyHandoff } from "../state/handoff.ts";
import { entryOf } from "../state/session-list.ts";
import { go } from "../state/route.ts";
import { openSessions, type LiveSession } from "../state/sessions.ts";
import { Field, ProblemLine, SessionLink } from "./common.tsx";
import { StartFields } from "./start-fields.tsx";

/** A Handoff's heading, marked when it was built by fixed rules. */
const Heading = ({ handoff }: { handoff: any }) => <h3>{handoff.drafted === "rules" ? "Handoff (rule-built)" : "Handoff"}</h3>;

/**
 * A Handoff not yet started: its text to edit, marked rule-built when it is,
 * the provider, model, folder and permission level to start with, and Start
 * and Leave. Start opens the new session's live view; Leave starts nothing,
 * and the Handoff can be started later from the session's view. With
 * `reveal`, the panel scrolls into view as it appears.
 */
export function HandoffPanel({ ready, reveal = false }: { ready: ReadyHandoff; reveal?: boolean }) {
  const [left, setLeft] = useState(false);
  const panel = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (reveal) panel.current?.scrollIntoView({ block: "start" });
  }, [ready]);
  if (left) return <p class="facts">Handoff left unstarted. It can be started later from this session's view.</p>;
  const { handoff, text, form, problem } = ready;
  return (
    <form
      id="handoff-panel"
      ref={panel}
      onSubmit={async (event) => {
        event.preventDefault();
        problem.value = undefined;
        try {
          const id = await startFromHandoff(ready);
          const source = openSessions.peek().get(ready.handoff.sessionId);
          if (source) source.continuedIn.value = { id, auto: false };
          go({ view: "live", id });
        } catch (error) {
          // A second start names the session already started from this Handoff.
          problem.value = messageOf(error);
        }
      }}
    >
      <Heading handoff={handoff} />
      {handoff.drafted === "rules" && <p class="notice">Built by fixed rules from the record: Decisions made, Next steps and Open questions are left empty.</p>}
      <Field label="Handoff text">
        <textarea name="text" rows={16} cols={90} value={text.value} onInput={(event) => (text.value = event.currentTarget.value)} />
      </Field>
      <StartFields form={form} />
      <p>
        <button type="submit">Start new session</button>{" "}
        <button type="button" onClick={() => setLeft(true)}>
          Leave
        </button>
      </p>
      <ProblemLine problem={problem} />
    </form>
  );
}

/** A Handoff already started: the session it started, and its text as drafted. */
export function HandoffStarted({ handoff }: { handoff: any }) {
  return (
    <div id="handoff-started">
      <Heading handoff={handoff} />
      <p>
        This Handoff started session <SessionLink id={handoff.startedSessionId} status={entryOf(handoff.startedSessionId)?.status} />.
      </p>
      <details>
        <summary>Handoff as drafted</summary>
        <pre>{handoff.text}</pre>
      </details>
    </div>
  );
}

/**
 * After a drafting failure (not at the context limit) or a reply with no
 * text, the same choice `qm run` offers: retry drafting, or build the Handoff
 * by fixed rules. Either answer arrives on the session's stream.
 */
export function DraftingChoices({ session, reason, error }: { session: LiveSession; reason: string; error?: string }) {
  return (
    <div class="item failure" id="drafting-choices">
      <pre>{`No Handoff yet: ${NO_HANDOFF[reason] ?? reason}${error ? `: ${error}` : ""}.`}</pre>
      <p>
        <button type="button" onClick={() => void session.chooseDrafting("retry")}>
          Retry drafting
        </button>{" "}
        <button type="button" onClick={() => void session.chooseDrafting("rules")}>
          Build by fixed rules
        </button>
      </p>
    </div>
  );
}
