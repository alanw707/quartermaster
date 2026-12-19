/**
 * A slash command as the page sees it (composer-api.ts), apart from it, so a live session can tell its
 * page the commands changed without importing the composer (scripts/check-imports.ts fails on any
 * import cycle, type-only ones included). Re-exported from composer-api.ts.
 */

/** A slash command as the page sees it. */
export type SlashCommand = {
  /** Typed as `/name`. */
  name: string;
  /** One line for the completion menu. */
  description: string;
  /** What follows the name, if anything (shown in the menu); absent for a command that takes nothing. */
  argument?: string;
  /** Running it starts a turn (as drafting a Handoff does): the composer shows a turn running at once. */
  startsTurn: boolean;
  /** It may run while a turn runs (as ending does); otherwise it waits, as Send does. */
  whileBusy: boolean;
  /** Running it sends the developer's message, as a skill does (ticket 06): the page shows what was typed, as Send does. */
  sendsMessage?: boolean;
  /** A skill whose body the session's system prompt already holds (`skills.alwaysOn`, issue #101). */
  alwaysOn?: true;
};
