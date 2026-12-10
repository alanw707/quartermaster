/**
 * Dialogs (milestone five, ticket 04): an extension asks the developer
 * something through `ui.confirm`, `ui.select` or `ui.input`, or tells them
 * something through `ui.notify`.
 *
 * The session's `Dialogs` holds the open ones. Asking one emits
 * `dialog_asked` to the session's client and waits; the client answers with
 * `answer(dialogId, answer)`: `qm run` from the terminal (dialog-cli.ts),
 * `qm serve` from `POST /api/sessions/:id/dialogs/:dialogId`. Each answered
 * dialog is recorded as a `dialog` event, then `dialog_answered` is emitted.
 * A dialog still open when the session ends answers undefined, and is
 * recorded so, with `ended: true`, before `session_end`. `notify` is recorded
 * at once, with no answer, and emitted as `notified`.
 *
 * An extension's factory runs before the session exists, so its `ui` works
 * only once the session has started (`attach`); a dialog asked after the
 * session ended answers undefined at once and is not recorded.
 */
import type { RunnerEvent } from "./events.ts";

/** What a dialog asks for: yes or no, one of a list, or a line of text. */
export type DialogKind = "confirm" | "select" | "input";

/** How a notification is shown. */
export type NotifyLevel = "info" | "warning" | "error";
const LEVELS: readonly NotifyLevel[] = ["info", "warning", "error"];

/** A dialog asked, as `dialog_asked` carries it and the record's `dialog` event begins. */
export type AskedDialog = { dialogId: string; by: string; title: string } & (
  | { kind: "confirm"; message?: string }
  | { kind: "select"; options: string[] }
  | { kind: "input"; placeholder?: string }
);

/** A dialog as an extension asks it, before it has an id. */
type Question = AskedDialog extends infer D ? (D extends AskedDialog ? Omit<D, "dialogId" | "by"> : never) : never;

/** An answer: confirm's boolean, the option selected, the text typed; undefined for none. */
export type DialogAnswer = boolean | string | undefined;

/** How a dialog closed: its answer, absent when none was given; `ended` when the session's end closed it. */
export type DialogOutcome = { answer?: boolean | string; ended?: true };

/** A dialog answered or ended, as `dialog_answered` carries it and the record's `dialog` event holds it. */
export type AnsweredDialog = AskedDialog & DialogOutcome;

/** What an extension calls: `qm.ui`. */
export type ExtensionUi = {
  /** Yes or no: true or false, or undefined when not answered. */
  confirm(title: string, message?: string): Promise<boolean | undefined>;
  /** One of `options`, or undefined when not answered. */
  select(title: string, options: readonly string[]): Promise<string | undefined>;
  /** A line of text, or undefined when not answered. */
  input(title: string, placeholder?: string): Promise<string | undefined>;
  /** Tell the developer something; recorded, and nothing is asked. */
  notify(message: string, level?: NotifyLevel): void;
};

/** How dialogs reach the running session: its record and its client. */
export type DialogHost = {
  record(fields: Record<string, unknown>): void;
  emit(event: RunnerEvent): void;
};

/** An answer for a dialog that is not open, and never was. */
export class UnknownDialog extends Error {}
/** An answer for a dialog already answered or ended. */
export class DialogAlreadyAnswered extends Error {}
/** An answer that does not fit the dialog: not a boolean for confirm, not one of the options, not text. */
export class AnswerDoesNotFit extends Error {}

/** An open dialog, and how to give the extension its answer. */
type Open = { asked: AskedDialog; resolve: (answer: DialogAnswer) => void };

/**
 * A session's dialogs: those open, by id, and those closed, so a second answer is told so.
 * Ids are `d1`, `d2`, ... in the order asked. A `notify` is recorded with its message as `title`:
 * the record's `dialog { by, kind, title }` shape, with no answer.
 */
export class Dialogs {
  private host: DialogHost | undefined;
  private ended = false;
  private next = 1;
  private readonly open = new Map<string, Open>();
  private readonly closed = new Set<string>();

  /** The session has started: dialogs are recorded and sent to its client from now on. */
  attach(host: DialogHost): void {
    this.host = host;
  }

  /** The dialogs waiting for an answer, oldest first. */
  get pending(): AskedDialog[] {
    return [...this.open.values()].map((open) => open.asked);
  }

  /** The `ui` object for the extension named `by`. */
  ui(by: string): ExtensionUi {
    return {
      confirm: (title, message) =>
        this.ask(by, { kind: "confirm", title: String(title), ...(message !== undefined ? { message: String(message) } : {}) }) as Promise<boolean | undefined>,
      select: (title, options) => {
        if (!Array.isArray(options) || options.length === 0) return Promise.reject(new Error(`ui.select("${title}") needs a list of options`));
        return this.ask(by, { kind: "select", title: String(title), options: options.map(String) }) as Promise<string | undefined>;
      },
      input: (title, placeholder) =>
        this.ask(by, { kind: "input", title: String(title), ...(placeholder !== undefined ? { placeholder: String(placeholder) } : {}) }) as Promise<string | undefined>,
      notify: (message, level = "info") => {
        const host = this.started(by);
        if (this.ended) return;
        const fit = LEVELS.includes(level) ? level : "info";
        host.record({ by, kind: "notify", title: String(message), level: fit });
        host.emit({ type: "notified", by, message: String(message), level: fit });
      },
    };
  }

  private started(by: string): DialogHost {
    if (!this.host) throw new Error(`the extension "${by}" used ui before the session started: dialogs can be shown once it has`);
    return this.host;
  }

  private ask(by: string, dialog: Question): Promise<DialogAnswer> {
    let host: DialogHost;
    try {
      host = this.started(by);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.ended) return Promise.resolve(undefined);
    const asked = { dialogId: `d${this.next++}`, by, ...dialog } as AskedDialog;
    return new Promise((resolve) => {
      this.open.set(asked.dialogId, { asked, resolve });
      host.emit({ type: "dialog_asked", ...asked });
    });
  }

  /**
   * Answer an open dialog: recorded, then `dialog_answered`, then the
   * extension's promise resolves. Undefined answers "not answered" (cancel).
   * Refused with `UnknownDialog`, `DialogAlreadyAnswered` or `AnswerDoesNotFit`.
   */
  answer(dialogId: string, answer: DialogAnswer): void {
    const open = this.open.get(dialogId);
    if (!open) {
      if (this.closed.has(dialogId)) throw new DialogAlreadyAnswered(`the dialog ${dialogId} has already been answered`);
      throw new UnknownDialog(`no dialog ${dialogId}`);
    }
    const problem = answer === undefined ? undefined : misfit(open.asked, answer);
    if (problem) throw new AnswerDoesNotFit(problem);
    this.close(open, answer === undefined ? {} : { answer });
  }

  /** The session is ending: every open dialog answers undefined, recorded with `ended: true`; later ones answer undefined at once. */
  end(): void {
    if (this.ended) return;
    for (const open of [...this.open.values()]) this.close(open, { ended: true });
    this.ended = true;
  }

  private close(open: Open, outcome: DialogOutcome): void {
    const { asked } = open;
    this.open.delete(asked.dialogId);
    this.closed.add(asked.dialogId);
    const answered = { ...asked, ...outcome } as AnsweredDialog;
    this.host!.record(answered);
    this.host!.emit({ type: "dialog_answered", ...answered });
    open.resolve(outcome.answer);
  }
}

/** Why `answer` does not fit `dialog`, or undefined when it does. */
function misfit(dialog: AskedDialog, answer: boolean | string): string | undefined {
  switch (dialog.kind) {
    case "confirm":
      return typeof answer === "boolean" ? undefined : "a confirm dialog is answered true or false";
    case "select":
      return typeof answer === "string" && dialog.options.includes(answer) ? undefined : `answer one of: ${dialog.options.join(", ")}`;
    case "input":
      return typeof answer === "string" ? undefined : "an input dialog is answered with text";
  }
}
