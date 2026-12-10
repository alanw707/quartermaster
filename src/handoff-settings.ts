import type { TurnUsage } from "./cost.ts";

/**
 * The Handoff settings, `handoff` in the layered settings (settings.ts), and
 * the automatic trigger they drive (spec: Trigger). Apart from `warnings`:
 * `warnings.contextShare` warns, `handoff.contextShare` hands off.
 */

export type HandoffSettings = {
  /**
   * Share of the context window, above 0 and at most 1, at or past which a
   * Handoff is drafted after the turn. Null turns the automatic trigger off;
   * `/handoff` works either way.
   */
  contextShare: number | null;
  /**
   * Whether an automatic Handoff starts its new session at once, on the old
   * session's provider, model, folder and permission level, instead of
   * waiting for the developer (ADR-0002: opt-in). `/handoff` always waits.
   */
  autoContinue: boolean;
  /**
   * Automatic Handoffs in a row, a whole number above zero, after which
   * auto-continue waits for the developer as if it were off. A message the
   * developer types counts them afresh.
   */
  autoContinueLimit: number;
};

/** The smart zone (milestone five; ADR-0002, amended): hand off at 40% of the context window and carry on, up to ten in a row. */
export const DEFAULT_HANDOFF_SETTINGS: HandoffSettings = { contextShare: 0.4, autoContinue: true, autoContinueLimit: 10 };

/** Why the runner asks for a Handoff on its own: the turn that reached the share, and the figures. */
export type HandoffTrigger = {
  turn: number;
  /** The turn's context, as in its `turn_usage`; the limit is always known here. */
  context: TurnUsage["context"] & { limit: number };
  threshold: number;
};

/**
 * The automatic trigger, judged on a finished turn's usage: a trigger when
 * the context share is at or past the setting and the limit is known,
 * otherwise undefined.
 */
export function handoffTrigger(settings: HandoffSettings, usage: TurnUsage): HandoffTrigger | undefined {
  const threshold = settings.contextShare;
  const { tokens, limit } = usage.context;
  if (threshold === null || !limit || tokens / limit < threshold) return undefined;
  return { turn: usage.turn, context: { ...usage.context, limit }, threshold };
}

const count = (n: number) => n.toLocaleString("en-US");

/** How a client says auto-continue reached `handoff.autoContinueLimit` and the Handoff waits; `qm run` adds "qm: ". */
export function describeAutoContinueStop(limit: number): string {
  return `auto-continue stopped after ${limit} automatic Handoff${limit === 1 ? "" : "s"} in a row, the limit set by handoff.autoContinueLimit; the Handoff waits for you.`;
}

/** How a client says the trigger fired, with the figure: `turn 2 context is … at or past handoff.contextShare of 80%`. */
export function describeTrigger(trigger: HandoffTrigger): string {
  const { tokens, limit, countedLocally } = trigger.context;
  return (
    `turn ${trigger.turn} context is ${count(tokens)} of ${count(limit)} tokens (${((tokens / limit) * 100).toFixed(1)}%` +
    `${countedLocally ? ", counted locally" : ""}), at or past handoff.contextShare of ${+(trigger.threshold * 100).toFixed(2)}%`
  );
}
