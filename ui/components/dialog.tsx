/**
 * An extension's dialogs (milestone five, ticket 04): a modal over the
 * conversation pane while one waits, as the permission prompt waits in the
 * log; `ui.notify` as a toast that goes by itself.
 *
 * Confirm is Yes or No, select one of its options, input a line of text;
 * Cancel (or Escape) answers none, which the extension gets as undefined.
 * The answer recorded comes back on the stream as `dialog_answered`.
 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** A dialog as `dialog_asked` carries it. */
export type AskedDialog = {
  dialogId: string;
  by: string;
  kind: "confirm" | "select" | "input";
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
};

/** An answer: Yes or No, the option chosen, the text typed; undefined for Cancel. */
export type DialogAnswer = boolean | string | undefined;

/** A notification shown as a toast. */
export type Toast = { id: number; by: string; message: string; level: "info" | "warning" | "error" };

/** The waiting dialog over the middle pane; `answer` resolves to why the core refused, if it did. */
export function DialogModal({ dialog, answer }: { dialog: AskedDialog; answer: (answer: DialogAnswer) => Promise<string | undefined> }) {
  const [problem, setProblem] = useState<string>();
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const send = async (given: DialogAnswer) => setProblem(await answer(given));
  // The first control takes the focus before the dialog is painted, so the keyboard answers at once.
  useLayoutEffect(() => {
    box.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [dialog.dialogId]);
  // Escape cancels wherever the focus is: it may not have reached the dialog yet, or left it.
  // Listened for before the dialog is painted: a key pressed the moment it shows is not lost.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      void send(undefined);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialog.dialogId]);
  const titleId = `dialog-title-${dialog.dialogId}`;
  return (
    <div class="dialog-backdrop">
      <div
        ref={box}
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-dialog={dialog.kind}
      >
        <div class="who">{dialog.by}</div>
        <h3 id={titleId}>{dialog.title}</h3>
        {dialog.message && <p>{dialog.message}</p>}
        {dialog.kind === "confirm" && (
          <p class="answer">
            <button type="button" onClick={() => void send(true)}>
              Yes
            </button>{" "}
            <button type="button" onClick={() => void send(false)}>
              No
            </button>{" "}
            <button type="button" onClick={() => void send(undefined)}>
              Cancel
            </button>
          </p>
        )}
        {dialog.kind === "select" && (
          <>
            <ul class="options">
              {(dialog.options ?? []).map((option) => (
                <li>
                  <button type="button" onClick={() => void send(option)}>
                    {option}
                  </button>
                </li>
              ))}
            </ul>
            <p class="answer">
              <button type="button" onClick={() => void send(undefined)}>
                Cancel
              </button>
            </p>
          </>
        )}
        {dialog.kind === "input" && (
          <form
            class="answer"
            onSubmit={(event) => {
              event.preventDefault();
              void send(text);
            }}
          >
            <input type="text" aria-label={dialog.title} placeholder={dialog.placeholder} value={text} size={40} onInput={(event) => setText(event.currentTarget.value)} />{" "}
            <button type="submit">OK</button>{" "}
            <button type="button" onClick={() => void send(undefined)}>
              Cancel
            </button>
          </form>
        )}
        {problem && <p class="error">{problem}</p>}
      </div>
    </div>
  );
}

/** The notifications shown now, newest last. */
export function Toasts({ toasts, dismiss }: { toasts: readonly Toast[]; dismiss: (id: number) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} class={`toast ${toast.level}`} onClick={() => dismiss(toast.id)}>
          <span class="who">{toast.by}</span> {toast.message}
        </div>
      ))}
    </div>
  );
}

/** A recorded dialog in the Exchange: who asked what, and the answer. */
export function DialogLine({ item }: { item: any }) {
  if (item.dialog === "notify") {
    return <div class={`item meta dialog-item ${item.level ?? "info"}`}>{`${item.by}: ${item.title}`}</div>;
  }
  const answer = item.ended
    ? "no answer (the session ended)"
    : item.answer === undefined
      ? "no answer"
      : item.dialog === "confirm"
        ? item.answer
          ? "yes"
          : "no"
        : JSON.stringify(item.answer);
  return <div class="item meta dialog-item" data-dialog={item.dialog}>{`${item.by} asked (${item.dialog}): ${item.title} → ${answer}`}</div>;
}
