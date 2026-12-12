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

/** ADR-0002, third amendment: hand off at 50% of the capped context window and carry on, up to ten in a row. */
export const DEFAULT_HANDOFF_SETTINGS: HandoffSettings = { contextShare: 0.5, autoContinue: true, autoContinueLimit: 10 };

/**
 * `contextCap` in the settings: the share of the model's context limit that the context shares
 * (`handoff.contextShare`, `warnings.contextShare`, `masking.contextShare`) are measured against.
 * The model's own limit is still what is shown and recorded.
 */
export const DEFAULT_CONTEXT_CAP = 0.9;

/** The tokens the context shares are measured against: `cap` of the model's limit. */
export const cappedLimit = (limit: number, cap: number) => Math.floor(limit * cap);

/** Beside a context's share of the limit, its share of the cap, which is what a threshold is judged on; nothing when there is no cap. */
export const capWords = (tokens: number, limit: number, cap: number) =>
  cap < 1 ? `; ${((tokens / cappedLimit(limit, cap)) * 100).toFixed(1)}% of the ${cappedLimit(limit, cap).toLocaleString("en-US")}-token cap` : "";

/** Why the runner asks for a Handoff on its own: the turn that reached the share, and the figures. */
export type HandoffTrigger = {
  turn: number;
  /** The turn's context, as in its `turn_usage`; the limit is always known here. */
  context: TurnUsage["context"] & { limit: number };
  threshold: number;
  /** `contextCap` when the trigger was judged; left out when it was 1. */
  cap?: number;
};

/**
 * The automatic trigger, judged on a finished turn's usage: a trigger when
 * the context share is at or past the setting and the limit is known,
 * otherwise undefined.
 */
export function handoffTrigger(settings: HandoffSettings, usage: TurnUsage, cap = 1): HandoffTrigger | undefined {
  const threshold = settings.contextShare;
  const { tokens, limit } = usage.context;
  if (threshold === null || !limit || tokens / cappedLimit(limit, cap) < threshold) return undefined;
  return { turn: usage.turn, context: { ...usage.context, limit }, threshold, ...(cap < 1 ? { cap } : {}) };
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
    `turn ${trigger.turn} context is ${count(tokens)} of ${count(limit)} tokens (${((tokens / limit) * 100).toFixed(1)}%${capWords(tokens, limit, trigger.cap ?? 1)}` +
    `${countedLocally ? ", counted locally" : ""}), at or past handoff.contextShare of ${+(trigger.threshold * 100).toFixed(2)}%`
  );
}
