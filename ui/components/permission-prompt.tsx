/**
 * A permission prompt in a live session (ticket 09): for `write` and `edit`
 * the change as a line diff rather than the whole old and new text; for any
 * other call the whole of what will be run, as the command line shows it.
 *
 * "Always allow" (ticket 04) allows the call and saves a rule in the project.
 * For a shell call the rule is for commands starting with a prefix: the
 * core's proposal is offered in a box to confirm or edit first. The rule
 * saved comes back on the stream's `permission_decided` and shows as a line
 * after the prompt.
 */
import { useState } from "preact/hooks";
import { ChangeDiff, type PreviousContent } from "./tool-card.tsx";

export type Prompt = {
  toolCallId: string;
  name: string;
  /** For a `use_tool` call (ticket 02), the tool it calls, which is what is asked about. */
  inner?: string;
  /** The whole of what will be written or run, in the command line's words; its first line says what is asked. */
  description: string;
  arguments?: unknown;
  previous?: PreviousContent;
  /** For a shell call: the prefix "always" proposes. */
  proposal?: string;
};

export type Answer = "allow" | "deny" | "always";

/** Answers the prompt; resolves to why the core refused, if it did. */
type Answering = (answer: Answer, prefix?: string) => Promise<string | undefined>;

export function PermissionPrompt({ prompt, waiting, answer }: { prompt: Prompt; waiting: boolean; answer: Answering }) {
  const asDiff = (prompt.name === "write" || prompt.name === "edit") && prompt.arguments !== undefined;
  const [heading = ""] = prompt.description.split("\n", 1);
  return (
    <div class="item meta prompt" data-tool={prompt.name}>
      {asDiff ? (
        <>
          <pre>{heading}</pre>
          <ChangeDiff name={prompt.name} args={prompt.arguments} previous={prompt.previous} />
        </>
      ) : (
        <pre>{prompt.description}</pre>
      )}
      {waiting && <Buttons prompt={prompt} answer={answer} />}
    </div>
  );
}

function Buttons({ prompt, answer }: { prompt: Prompt; answer: Answering }) {
  /** The shell prefix being confirmed, once "Always allow…" is pressed. */
  const [prefix, setPrefix] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const shell = prompt.name === "shell";
  // One answer per prompt: a second press before the core's decision comes back would be refused as already decided.
  const [sending, setSending] = useState(false);
  const send = async (choice: Answer, given?: string) => {
    if (sending) return;
    setSending(true);
    const refused = await answer(choice, given);
    setProblem(refused);
    // Refused (a prefix the core will not take): the prompt still waits, and can be answered again.
    if (refused !== undefined) setSending(false);
  };

  if (shell && prefix !== undefined) {
    return (
      <form
        class="answer always"
        onSubmit={(event) => {
          event.preventDefault();
          void send("always", prefix.trim());
        }}
      >
        <label>
          Always allow commands starting with{" "}
          <input type="text" name="prefix" value={prefix} size={30} onInput={(event) => setPrefix(event.currentTarget.value)} />
        </label>{" "}
        <button type="submit" disabled={sending || prefix.trim() === ""}>
          Save rule and allow
        </button>{" "}
        <button type="button" onClick={() => (setPrefix(undefined), setProblem(undefined))}>
          Back
        </button>
        {problem && <p class="error">{problem}</p>}
      </form>
    );
  }
  return (
    <div class="answer">
      <p>
        <button type="button" onClick={() => void send("allow")}>
          Allow
        </button>{" "}
        <button type="button" onClick={() => void send("deny")}>
          Deny
        </button>{" "}
        {shell ? (
          // A command with nothing to propose (no first word) can still be allowed once.
          prompt.proposal !== "" && (
            <button type="button" onClick={() => setPrefix(prompt.proposal ?? "")}>
              Always allow…
            </button>
          )
        ) : (
          <button type="button" title={`Allow every ${prompt.name} call in this project from now on`} onClick={() => void send("always")}>
            {`Always allow ${prompt.name}`}
          </button>
        )}
      </p>
      {problem && <p class="error">{problem}</p>}
    </div>
  );
}
