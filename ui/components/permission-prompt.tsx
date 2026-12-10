/**
 * A permission prompt in a live session (ticket 09): for `write` and `edit`
 * the change as a line diff rather than the whole old and new text; for any
 * other call the whole of what will be run, as the command line shows it.
 */
import { ChangeDiff, type PreviousContent } from "./tool-card.tsx";

export type Prompt = {
  toolCallId: string;
  name: string;
  /** The whole of what will be written or run, in the command line's words; its first line says what is asked. */
  description: string;
  arguments?: unknown;
  previous?: PreviousContent;
};

export type Answer = "allow" | "deny";

export function PermissionPrompt({ prompt, waiting, answer }: { prompt: Prompt; waiting: boolean; answer: (answer: Answer) => void }) {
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
      {waiting && (
        <p class="answer">
          <button type="button" onClick={() => answer("allow")}>
            Allow
          </button>{" "}
          <button type="button" onClick={() => answer("deny")}>
            Deny
          </button>
          {/*
            ALWAYS ALLOW (ticket 04): an "Always allow" button goes here once the permission answer
            route accepts `{ answer: "always", prefix? }`. For a shell call it proposes the command's
            first word or two as the prefix. Not on this branch: ticket 04 is not merged yet.
          */}
        </p>
      )}
    </div>
  );
}
