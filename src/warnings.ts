import { formatCost, type Cost, type TurnUsage } from "./cost.ts";
import type { SentRequest } from "./requests.ts";
import { cappedLimit, capWords } from "./handoff-settings.ts";

/**
 * Warnings printed after a turn, from its `turn_usage` figures: a turn that
 * cost more than a threshold, a context past a share of the window, and a
 * turn that got nothing from the provider's prompt cache. None of them stops
 * the session.
 *
 * Each warning printed is also recorded as a `warning` event:
 *
 *   { kind: "turn_cost",     turn, text, cost, threshold }
 *   { kind: "context_share", turn, text, context, threshold }
 *   { kind: "no_cache",      turn, text, prefixChange }
 */

// ---------------------------------------------------------------- settings

export type WarningSettings = {
  /** Per-turn cost threshold by unit, for example `{ USD: 0.5 }`. A unit with no entry is never warned about. */
  turnCost: Record<string, number>;
  /** Share of the context window, from 0 to 1, past which to warn. Null turns the warning off. */
  contextShare: number | null;
};

/** The defaults, which settings.ts layers the config files over. Copilot's 50 credits are $0.50 at $0.01 a credit, the same line as the dollar default. */
export const DEFAULT_WARNINGS: WarningSettings = { turnCost: { USD: 0.5, credits: 50 }, contextShare: 0.8 };

// ------------------------------------------------------------ prefix watch

type Json = any;

/** A message with the provider's cache marker taken off its content parts, since the marker moves on each request. */
function unmarked(message: Json): Json {
  if (!message || !Array.isArray(message.content)) return message;
  return { ...message, content: message.content.map((part: Json) => {
    if (!part || typeof part !== "object") return part;
    const { cache_control: _, ...rest } = part;
    return rest;
  }) };
}

/**
 * Where a request's cacheable prefix first differs from the request before
 * it, in the order the provider caches: tools, system, then messages. Null
 * when the new request repeats all of the earlier one.
 */
export function prefixChange(before: Json, after: Json): string | null {
  return prefixChangeAt(before, after)?.text ?? null;
}

/** `prefixChange` with, for a message, its place among the request's messages (from 0) and whether it is no longer sent. */
export type PrefixChange = { what: "model" | "tools" | "system"; text: string } | { what: "message"; item: number; gone: boolean; text: string };

export function prefixChangeAt(before: Json, after: Json): PrefixChange | null {
  if (before.model !== after.model) return { what: "model", text: "the model" };
  if (JSON.stringify(before.tools) !== JSON.stringify(after.tools)) return { what: "tools", text: "the tool definitions" };
  // `instructions` and `input` are the responses format's system prompt and messages (Codex).
  if (JSON.stringify(before.system ?? before.instructions) !== JSON.stringify(after.system ?? after.instructions)) return { what: "system", text: "the system prompt" };
  const history = (body: Json): Json[] => (Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : []);
  const earlier = history(before);
  const later = history(after);
  for (let k = 0; k < earlier.length; k++) {
    if (k >= later.length) return { what: "message", item: k, gone: true, text: `message ${k + 1} (no longer sent)` };
    if (JSON.stringify(unmarked(earlier[k])) !== JSON.stringify(unmarked(later[k]))) return { what: "message", item: k, gone: false, text: `message ${k + 1}` };
  }
  return null;
}

// ----------------------------------------------------------------- warnings

export type Warning =
  | { kind: "turn_cost"; turn: number; text: string; cost: Cost; threshold: number }
  | { kind: "context_share"; turn: number; text: string; context: TurnUsage["context"]; threshold: number }
  | { kind: "no_cache"; turn: number; text: string; prefixChange: string | null }
  /**
   * An extension's warning: `by` names the extension. With `event`, one of its event handlers failed
   * (ticket 03) and the session went on; without it, the extension's own (ticket 08: an MCP tool whose
   * schema changed), between or during turns.
   */
  | { kind: "extension"; by: string; event?: string; text: string };

const count = (n: number) => n.toLocaleString("en-US");

function formatThreshold(amount: number, unit: string): string {
  if (unit !== "USD") return `${amount} ${unit}`;
  return "$" + (Number.isInteger(Math.round(amount * 1e6) / 1e4) ? amount.toFixed(2) : String(amount));
}

/**
 * Watches one session's requests and judges each turn's usage. The runner
 * shows it every request sent, tells it when a turn starts, and asks for the
 * turn's warnings once the turn's usage is known.
 */
export class TurnWarnings {
  private last: Json | undefined;
  /** The first change to the prefix seen in the current turn's requests. */
  private change: string | null = null;
  /** The model changed before the turn now running (ADR-0018): its cache starts over, so its first turn is not warned about. */
  private switched = false;

  /** `settings` is the session's `warnings` setting (settings.ts); `contextCap` the share of the limit `contextShare` is measured against. */
  constructor(readonly settings: WarningSettings, private readonly contextCap = 1) {}

  startTurn(): void {
    this.change = null;
  }

  /**
   * The session switched model, thinking level or context window (ADR-0018).
   * The next request is compared with nothing, and the next turn's empty
   * cache is expected rather than warned about.
   */
  modelChanged(): void {
    this.last = undefined;
    this.switched = true;
  }

  /** Show it a request as it is sent. */
  observeRequest(request: SentRequest): void {
    if (!request.bytes) return;
    let body: Json;
    try {
      body = JSON.parse(new TextDecoder().decode(request.bytes));
    } catch {
      return;
    }
    if (!body || typeof body !== "object") return;
    if (this.last && this.change === null) this.change = prefixChange(this.last, body);
    this.last = body;
  }

  /**
   * The warnings for a finished turn, in the order they are printed. `handoff`
   * says how the turn stands to a Handoff: `next` when the automatic trigger
   * fires after it (the context warning says so rather than ask to wrap up),
   * `drafting` for the drafting turn itself, which ends the session and is not
   * warned about the context it filled.
   */
  endTurn(usage: TurnUsage, handoff?: "next" | "drafting"): Warning[] {
    const warnings: Warning[] = [];
    const { turn } = usage;

    // The cost's own unit is judged first; failing a threshold for it, any other
    // unit the same cost is given in (a Copilot cost in credits is also in USD).
    const cost = usage.cost;
    const judged = cost
      ? [{ unit: cost.unit, amount: cost.amount }, ...(cost.alsoIn ?? [])].find((x) => this.settings.turnCost[x.unit] !== undefined)
      : undefined;
    const threshold = judged ? this.settings.turnCost[judged.unit]! : undefined;
    if (cost && judged && threshold !== undefined && judged.amount > threshold) {
      warnings.push({
        kind: "turn_cost",
        turn,
        cost,
        threshold,
        text: `warning: turn ${turn} cost ${formatCost(cost, usage.countedLocally, usage.cacheReported === false)}, over the per-turn threshold of ${formatThreshold(threshold, judged.unit)}`,
      });
    }

    const share = this.settings.contextShare;
    const { tokens, limit } = usage.context;
    if (share !== null && limit && tokens / cappedLimit(limit, this.contextCap) > share && handoff !== "drafting") {
      warnings.push({
        kind: "context_share",
        turn,
        context: usage.context,
        threshold: share,
        text:
          `warning: turn ${turn} context is ${count(tokens)} of ${count(limit)} tokens (${((tokens / limit) * 100).toFixed(1)}%${capWords(tokens, limit, this.contextCap)}` +
          `${usage.context.countedLocally ? ", counted locally" : ""}), past the ${+(share * 100).toFixed(2)}% threshold. ${handoff === "next" ? "A Handoff is drafted next." : "Time to wrap up this session."}`,
      });
    }

    // The first turn has nothing cached to read, a turn counted locally has no
    // figures to judge, and a turn whose responses gave no cached-token count
    // says nothing about the cache: its zero is "not reported", not "no hits".
    const switched = this.switched;
    this.switched = false;
    if (turn > 1 && !switched && usage.requests > 0 && !usage.countedLocally && usage.cacheReported !== false && usage.tokens.cacheRead === 0) {
      const why = this.change
        ? `The request prefix changed at ${this.change}, which discards the cache from there on.`
        : "The request prefix was unchanged, so the cache may have expired or the prefix may be shorter than the model will cache.";
      warnings.push({
        kind: "no_cache",
        turn,
        prefixChange: this.change,
        text: `notice: turn ${turn} got no cache benefit (0 cached-read tokens). ${why}`,
      });
    }
    return warnings;
  }
}
