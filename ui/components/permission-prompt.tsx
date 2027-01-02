/**
 * A permission prompt in a live session (ticket 09): for `write` and `edit`
 * the change as a line diff, for a rename the recorded patch per file, for any
 * other call the whole of what will be run, as the command line shows it.
 *
 * "Always allow" (ticket 04) allows the call and saves a rule in the project.
 * For a shell call the rule is for commands starting with a prefix: the
 * core's proposal is offered in a box to confirm or edit first. The rule
 * saved comes back on the stream's `permission_decided` and shows as a line
 * after the prompt.
 *
 * Answered from the keyboard too (milestone six critique): a prompt arrives without
 * moving the focus. Enter answers a focused button; Escape denies while the focus is in it.
 * While a prompt waits, Enter in the composer brings the focus here instead
 * of steering (composer.tsx, `focusWaitingPrompt`).
 */
import { useLayoutEffect, useState } from "preact/hooks";
import { renamePreview } from "../state/changes.ts";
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
  /** A worker's prompt, routed to its chief (milestone ten, ticket 03): which worker asks. */
  worker?: { id: string; job: number };
};

export type Answer = "allow" | "deny" | "always";

/** Put the focus on the waiting prompt's first control (Allow, or the prefix being confirmed); false when none waits. */
export function focusWaitingPrompt(): boolean {
  const control = document.querySelector<HTMLElement>(".item.prompt .answer input, .item.prompt .answer button");
  control?.focus();
  return control !== null;
}

/** Answers the prompt; resolves to why the core refused, if it did. */
type Answering = (answer: Answer, prefix?: string, desktopAnswer?: string) => Promise<string | undefined>;

export function PermissionPrompt({ prompt, waiting, answer }: { prompt: Prompt; waiting: boolean; answer: Answering }) {
  const asDiff = (prompt.name === "write" || prompt.name === "edit") && prompt.arguments !== undefined;
  const rename = prompt.name === "rename" ? renamePreview(prompt.description) : undefined;
  const [heading = ""] = prompt.description.split("\n", 1);
  // Focus lands on a decision. Give it context without reading the entire patch aloud.
  const description = (prompt.worker ? `Worker ${prompt.worker.job} asks. ` : "") + heading;
  return (
    <div role="group" aria-label={description} class={`item meta prompt${prompt.worker ? " from-worker" : ""}`} data-tool={prompt.name} {...(prompt.worker ? { "data-worker": prompt.worker.id } : {})}>
      {prompt.worker && (
        <p class="worker-asks">{`Worker ${prompt.worker.job} asks:`}</p>
      )}
      {asDiff ? (
        <>
          <pre>{heading}</pre>
          <ChangeDiff name={prompt.name} args={prompt.arguments} previous={prompt.previous} />
        </>
      ) : rename ? (
        <>
          <pre class="rename-heading">{heading}</pre>
          <div class="rename-review" role="region" aria-label="Proposed rename changes" tabIndex={0}>
            {rename.map(file => (
              <table class="diff">
                <caption>{file.path}</caption>
                <tbody>
                  {file.lines.map(line => (
                    <tr class={line.kind === "note" ? "fold" : line.kind}>
                      <td class="ln">{line.old ?? ""}</td>
                      <td class="ln">{line.next ?? ""}</td>
                      <td class="mark">{line.kind === "del" ? "-" : line.kind === "add" ? "+" : ""}</td>
                      <td class="code">{line.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
        </>
      ) : (
        <pre>{prompt.description}</pre>
      )}
      {waiting && <Buttons key={prompt.toolCallId} prompt={prompt} answer={answer} description={description} />}
    </div>
  );
}

function Buttons({ prompt, answer, description }: { prompt: Prompt; answer: Answering; description: string }) {
  /** The shell prefix being confirmed, once "Always allow…" is pressed. */
  const [prefix, setPrefix] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const shell = prompt.name === "shell";
  const desktop = prompt.name === "windows_desktop";
  const [response, setResponse] = useState("");
  const challenge = desktop && /\bType (yes [a-f0-9]{8}) within/.exec(prompt.description)?.[1];
  // When the answer removes the controls, return lost focus to the composer.
  useLayoutEffect(() => {
    return () => {
      setTimeout(() => {
        if (document.activeElement === document.body || document.activeElement === null) document.querySelector<HTMLElement>("#composer textarea")?.focus();
      });
    };
  }, [prompt.toolCallId]);
  // One answer per prompt: a second press before the core's decision comes back would be refused as already decided.
  const [sending, setSending] = useState(false);
  const send = async (choice: Answer, given?: string) => {
    if (sending) return;
    setSending(true);
    const refused = await answer(choice, given, desktop && choice === "allow" ? response.trim() : undefined);
    setProblem(refused);
    // Refused (a prefix the core will not take): the prompt still waits, and can be answered again.
    if (refused !== undefined) setSending(false);
  };

  if (shell && prefix !== undefined) {
    return (
      <form
        class="answer always"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          setPrefix(undefined);
          setProblem(undefined);
          // Back on the buttons, the focus on Allow.
          setTimeout(focusWaitingPrompt);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void send("always", prefix.trim());
        }}
      >
        <label>
          Always allow commands starting with{" "}
          <input type="text" name="prefix" value={prefix} size={30} ref={(input) => input?.focus()} onInput={(event) => setPrefix(event.currentTarget.value)} /> in this project
        </label>{" "}
        <button type="submit" aria-description={description} disabled={sending || prefix.trim() === ""}>
          Save rule and allow
        </button>{" "}
        <button type="button" onClick={() => (setPrefix(undefined), setProblem(undefined))}>
          Back
        </button>
        {problem && <p role="alert" class="error">{problem}</p>}
      </form>
    );
  }
  return (
    <div
      class="answer"
      aria-busy={sending}
      onKeyDown={(event) => {
        // Enter answers with the button that has the focus, as a button does; Escape denies.
        if (event.key !== "Escape" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault();
        void send("deny");
      }}
    >
      <p>
        {desktop && <label class="desktop-confirm">One-time answer{" "}
          <input autoComplete="off" spellcheck={false} maxLength={12} value={response}
            onInput={event => setResponse(event.currentTarget.value)} aria-description={description} />
        </label>}{" "}
        <button type="button" disabled={desktop && response.trim() !== challenge} aria-description={description} onClick={() => void send("allow")}>
          {desktop || prompt.proposal === "" ? "Allow once" : prompt.name === "baseline" ? "Run baseline" : "Allow"}
        </button>{" "}
        <button type="button" aria-description={description} onClick={() => void send("deny")}>
          {prompt.name === "baseline" ? "Skip baseline" : "Deny"}
        </button>{" "}
        {desktop || prompt.name === "baseline" || (!shell && prompt.proposal === "") ? null : shell ? (
          // A command with nothing to propose (no first word) can still be allowed once.
          prompt.proposal !== "" && (
            <button type="button" aria-description={description} onClick={() => setPrefix(prompt.proposal ?? "")}>
              Always allow…
            </button>
          )
        ) : (
          // The rule is saved in the session folder's .quartermaster/permissions.json: every later session there has it.
          <button type="button" aria-description={`${description} Applies to all future ${prompt.name} calls in this project.`} title={`Saves a rule in this folder's .quartermaster/permissions.json: every ${prompt.name} call in this project is allowed from now on`} onClick={() => void send("always")}>
            {`Always allow ${prompt.name} in this project`}
          </button>
        )}{" "}
        {sending && <span role="status">Sending decision…</span>}
        <span class="keys">
          <kbd>Enter</kbd> answers · <kbd>Esc</kbd> denies
        </span>
      </p>
      {problem && <p role="alert" class="error">{problem}</p>}
    </div>
  );
}
