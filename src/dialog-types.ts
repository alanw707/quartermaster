/**
 * Dialogs' shapes (dialogs.ts), apart from it, so the runner's events (events.ts) carry them without
 * importing the module that emits them (scripts/check-imports.ts fails on any import cycle, type-only
 * ones included). Each is re-exported from dialogs.ts.
 */

/** What a dialog asks for: yes or no, one of a list, or a line of text. */
export type DialogKind = "confirm" | "select" | "input";

/** How a notification is shown. */
export type NotifyLevel = "info" | "warning" | "error";

/** A dialog asked, as `dialog_asked` carries it and the record's `dialog` event begins. */
export type AskedDialog = { dialogId: string; by: string; title: string } & (
  | { kind: "confirm"; message?: string }
  | { kind: "select"; options: string[] }
  | { kind: "input"; placeholder?: string }
);

/** An answer: confirm's boolean, the option selected, the text typed; undefined for none. */
export type DialogAnswer = boolean | string | undefined;

/** How a dialog closed: its answer, absent when none was given; `ended` when the session's end closed it. */
export type DialogOutcome = { answer?: boolean | string; ended?: true };

/** A dialog answered or ended, as `dialog_answered` carries it and the record's `dialog` event holds it. */
export type AnsweredDialog = AskedDialog & DialogOutcome;
