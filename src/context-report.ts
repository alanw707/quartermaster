import { loadPriceTable, type PriceTable } from "./cost.ts";
import { inspectRequest, listRequests, type PartCategory, type Split, type SplitPart } from "./inspect.ts";
import type { SessionEvent } from "./record.ts";
import { modelInEffect } from "./model-switch.ts";

/**
 * The Context Usage Report (GLOSSARY): a pure function of a session's events
 * (and its provider's price table, for the context limit when the record
 * gives none). For the last successful request of each turn it gives the
 * tokens per category by the Estimated Split (see inspect.ts), the total
 * against the model's context limit; and the largest parts of the session's
 * last successful request. Nothing here writes to the record.
 */

/** The categories in the order a request carries them. */
export const CATEGORIES: readonly PartCategory[] = ["system_prompt", "tool_definitions", "user_message", "model_reply", "tool_result"];

/** Where the limit came from: the provider at session start, a model switch's choice (ADR-0018), or the price table. */
export type ContextLimitSource = "session_start" | "model_changed" | "price_table";

/** One turn of the report. */
export type TurnContext =
  | {
      turn: number;
      /** The turn's last successful request, whose context this is. */
      request: number;
      /** Estimated tokens per category, every category present; they add up to `total`. */
      categories: Record<PartCategory, number>;
      /** The request's reported input total (input + cached-read + cache-write), or its local count. */
      total: number;
      /** `total` as a share of the context limit, or null when no limit is known. */
      share: number | null;
      basis: Split["basis"];
      /** The figures were counted locally: the response reported no usage. */
      countedLocally: boolean;
    }
  | {
      turn: number;
      request: null;
      /** Why the turn has no figures, in words. */
      reason: string;
    };

/** One of the largest parts of the session's last successful request. */
export type LargestPart = {
  /** The part's position in that request, from 0. */
  position: number;
  /** The turn that added the part: the first turn whose last successful request carried it. */
  turn: number;
  category: PartCategory;
  estimatedTokens: number;
  /** As the Inspector marks the part: wholly cached, cached in part (the cached prefix ends inside it), and its estimated cached tokens. */
  cached: boolean;
  partlyCached: boolean;
  cachedTokens: number;
  characters: number;
  /** The start of the part's text, on one line. */
  excerpt: string;
};

export type ContextReport = {
  /** Every token figure is an estimated split; always true. */
  estimated: true;
  label: string;
  /** The model's context limit and where it came from; tokens null when unknown. */
  limit: { tokens: number | null; source: ContextLimitSource | null };
  turns: TurnContext[];
  /** The session's last successful request, or null when there was none. */
  lastRequest: number | null;
  /** The ten largest parts of `lastRequest`, largest first. */
  largestParts: LargestPart[];
};

/** How many of the largest parts are listed. */
export const LARGEST_PARTS = 10;
const EXCERPT_CHARACTERS = 120;

const LABEL = "estimated split: each request's reported input total shared out over its parts by characters";

/**
 * The context limit: the one the provider stated at session start, else the
 * price table's for the session's model.
 */
function contextLimit(events: readonly SessionEvent[], table: PriceTable | null | undefined): ContextReport["limit"] {
  // The model in effect at the end: after a switch, its limit and its model's (ADR-0018).
  const inEffect = modelInEffect(events);
  const stated = inEffect.contextLimit?.tokens ?? 0;
  if (stated > 0) return { tokens: stated, source: inEffect.changedAt !== undefined ? "model_changed" : "session_start" };
  const model = inEffect.model;
  const listed = model ? table?.models[model]?.contextLimit : undefined;
  if (typeof listed === "number" && listed > 0) return { tokens: listed, source: "price_table" };
  return { tokens: null, source: null };
}

function defaultTable(events: readonly SessionEvent[]): PriceTable | undefined {
  const provider = modelInEffect(events).provider;
  return typeof provider === "string" ? loadPriceTable(provider) : undefined;
}

/**
 * A session's Context Usage Report. `table` is the session's provider's price
 * table, used only for the context limit when the record states none; it is
 * loaded as the meter loads it unless given. Null: no table, so the limit
 * comes from the record alone.
 */
/** The session's context limit as the report states it: the provider's, a model switch's, or the price table's. */
export function contextLimitOf(events: SessionEvent[], table: PriceTable | null | undefined = defaultTable(events)): ContextReport["limit"] {
  return contextLimit(events, table);
}

export function contextReport(events: SessionEvent[], table: PriceTable | null | undefined = defaultTable(events)): ContextReport {
  const limit = contextLimit(events, table);
  const requests = listRequests(events);
  const turnCount = Math.max(0, ...events.filter((e) => e.type === "turn_usage").map((e) => Number(e.turn)), ...requests.map((r) => r.turn));

  const turns: TurnContext[] = [];
  /** The parts of each turn's last successful request, for the largest parts' turns. */
  const partsByTurn: { turn: number; request: number; parts: SplitPart[] }[] = [];
  for (let turn = 1; turn <= turnCount; turn++) {
    const last = requests.filter((r) => r.turn === turn && !r.failed).at(-1);
    if (!last) {
      turns.push({ turn, request: null, reason: "no successful request" });
      continue;
    }
    const inspection = inspectRequest(events, last.index)!;
    if (!inspection.verified) {
      turns.push({ turn, request: null, reason: `request ${last.index} could not be verified: ${inspection.reason}` });
      continue;
    }
    partsByTurn.push({ turn, request: last.index, parts: inspection.parts });
    const categories = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<PartCategory, number>;
    for (const part of inspection.parts) categories[part.category] += part.estimatedTokens;
    const total = inspection.split.total;
    turns.push({
      turn,
      request: last.index,
      categories,
      total,
      share: limit.tokens ? total / limit.tokens : null,
      basis: inspection.split.basis,
      countedLocally: inspection.split.basis === "counted_locally",
    });
  }

  const last = partsByTurn.at(-1);
  return { estimated: true, label: LABEL, limit, turns, lastRequest: last?.request ?? null, largestParts: last ? largestParts(last, partsByTurn) : [] };
}

/**
 * The largest parts of the last request, each with the turn that added it:
 * the first turn whose last successful request carried the same content at
 * the same position.
 */
function largestParts(last: { turn: number; parts: SplitPart[] }, byTurn: { turn: number; parts: SplitPart[] }[]): LargestPart[] {
  const addedIn = (part: SplitPart) => byTurn.find((t) => t.parts[part.position]?.hash === part.hash)?.turn ?? last.turn;
  return [...last.parts]
    .sort((a, b) => b.estimatedTokens - a.estimatedTokens || a.position - b.position)
    .slice(0, LARGEST_PARTS)
    .map((part) => ({
      position: part.position,
      turn: addedIn(part),
      category: part.category,
      estimatedTokens: part.estimatedTokens,
      cached: part.cached,
      partlyCached: part.partlyCached,
      cachedTokens: part.cachedTokens,
      characters: part.characters,
      excerpt: excerpt(part.text),
    }));
}

/** The start of a text on one line: whitespace runs as single spaces, cut with an ellipsis. */
function excerpt(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > EXCERPT_CHARACTERS ? `${line.slice(0, EXCERPT_CHARACTERS)}…` : line;
}
