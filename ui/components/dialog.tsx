/**
 * An extension's dialogs (milestone five, ticket 04): a modal over the
 * whole page while one waits, as the permission prompt waits in the log;
 * `ui.notify` as a toast, an info or a warning going by itself after a
 * few seconds, an error staying; each has a × to close it.
 *
 * The modal is a native `<dialog>` opened with `showModal()` (milestone six
 * critique): the page behind is inert, Tab stays inside, and the focus goes
 * back where it was once it closes.
 *
 * Confirm is Yes or No, select one of its options, input a line of text;
 * Cancel (Skip on a confirm, so it is not taken for No) or Escape answers
 * none, which the extension gets as undefined.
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

/** The waiting dialog, modal over the page; `answer` resolves to why the core refused, if it did. */
export function DialogModal({ dialog, answer }: { dialog: AskedDialog; answer: (answer: DialogAnswer) => Promise<string | undefined> }) {
  const [problem, setProblem] = useState<string>();
  const [text, setText] = useState("");
  const box = useRef<HTMLDialogElement>(null);
  const send = async (given: DialogAnswer) => setProblem(await answer(given));
  // Shown modal, the first control taking the focus before the dialog is painted, so the keyboard answers at once.
  // Closed (answered, or the next dialog in its place): the focus goes back where it was, if that is still there.
  useLayoutEffect(() => {
    const before = document.activeElement;
    const element = box.current;
    if (element && !element.open) element.showModal();
    element?.querySelector<HTMLElement>("input, .options button, .answer button")?.focus();
    return () => {
      if (element?.open) element.close();
      setTimeout(() => {
        // The next dialog, if one came, has the focus now: leave it.
        if (document.querySelector("dialog.dialog[open]")) return;
        if (before instanceof HTMLElement && before.isConnected) before.focus();
        else document.querySelector<HTMLElement>("#composer textarea")?.focus();
      });
    };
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
    <dialog
      ref={box}
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-dialog={dialog.kind}
      // Escape is answered by the listener above: the dialog is not closed under the extension's feet.
      onCancel={(event) => event.preventDefault()}
      // Tab wraps round its controls: the page behind is inert, but the browser would otherwise take the focus past the last one.
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button, input")].filter((control) => !(control as HTMLButtonElement).disabled);
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !last) return;
        const at = document.activeElement;
        if (event.shiftKey ? at === first || !event.currentTarget.contains(at) : at === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      <div class="who">{dialog.by === "Quartermaster" ? "Quartermaster" : `From the ${dialog.by} extension`}</div>
      <h3 id={titleId}>{dialog.title}</h3>
      {dialog.message && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{dialog.message}</p>}
      {dialog.kind === "confirm" && (
        <p class="answer">
          <button type="button" onClick={() => void send(true)}>
            Yes
          </button>{" "}
          <button type="button" onClick={() => void send(false)}>
            No
          </button>{" "}
          <button type="button" title="Give no answer: the extension decides what that means" onClick={() => void send(undefined)}>
            Skip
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
    </dialog>
  );
}

/** The notifications shown now, newest last. */
export function Toasts({ toasts, dismiss }: { toasts: readonly Toast[]; dismiss: (id: number) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} class={`toast ${toast.level}`}>
          <span class="who">{toast.by}</span> <span class="message">{toast.message}</span>
          <button type="button" class="toast-close" aria-label={`Dismiss: ${toast.message}`} title="Dismiss" onClick={() => dismiss(toast.id)}>
            ×
          </button>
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
