import type { TurnUsage } from "./cost.ts";
import { readConfigSection } from "./warnings.ts";

/**
 * The Handoff settings, from `config.json` under `handoff`, and the automatic
 * trigger they drive (spec: Trigger). Read and checked as `warnings` is, and
 * apart from it: `warnings.contextShare` warns, `handoff.contextShare` hands off.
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

export const DEFAULT_HANDOFF_SETTINGS: HandoffSettings = { contextShare: 0.8, autoContinue: false, autoContinueLimit: 3 };

/**
 * The Handoff settings: the defaults, with any set under `handoff` in the
 * config file replacing them. Throws, naming the file, when the file cannot be used.
 */
export function loadHandoffSettings(): HandoffSettings {
  const settings: HandoffSettings = { ...DEFAULT_HANDOFF_SETTINGS };
  const { section: handoff, bad } = readConfigSection("handoff");
  if (handoff === undefined) return settings;
  if (typeof handoff !== "object" || handoff === null || Array.isArray(handoff)) throw bad(`has a "handoff" that is not an object`);
  const { contextShare, autoContinue, autoContinueLimit } = handoff as Record<string, unknown>;
  if (contextShare !== undefined) {
    if (contextShare !== null && (typeof contextShare !== "number" || !(contextShare > 0 && contextShare <= 1))) {
      throw bad(`has a "handoff.contextShare" that is not a share above 0 and at most 1, such as 0.8 for 80%, or null for off`);
    }
    settings.contextShare = contextShare;
  }
  if (autoContinue !== undefined) {
    if (typeof autoContinue !== "boolean") throw bad(`has a "handoff.autoContinue" that is not true or false`);
    settings.autoContinue = autoContinue;
  }
  if (autoContinueLimit !== undefined) {
    if (typeof autoContinueLimit !== "number" || !Number.isInteger(autoContinueLimit) || autoContinueLimit < 1) {
      throw bad(`has a "handoff.autoContinueLimit" that is not a whole number above zero, such as 3`);
    }
    settings.autoContinueLimit = autoContinueLimit;
  }
  return settings;
}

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
