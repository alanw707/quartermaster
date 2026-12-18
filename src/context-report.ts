import { loadPriceTable, type PriceTable } from "./cost.ts";
import { contextRequests, LARGE_REQUEST_BYTES, type ContextMode, type ContextCategory, type PartCategory, type Split, type SplitPart } from "./inspect.ts";
import { logicalTurns } from "./turns.ts";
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

type CategoryTotals = Record<PartCategory, number> & Partial<Record<Exclude<ContextCategory, PartCategory>, number>>;

/** One turn of the report. */
export type TurnContext =
  | {
      turn: number;
      /** The turn's last successful request, whose context this is. */
      request: number;
      /** Estimated tokens per category, adding up to `total`. */
      categories: CategoryTotals;
      /** The request's reported input total (input + cached-read + cache-write), or its local count. */
      total: number;
      /** `total` as a share of the context limit, or null when no limit is known. */
      limit: ContextReport["limit"];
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
  /** The current split is ready. Historical turns and largest parts require the full report. */
  deferred?: boolean;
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

type ReportPart = Omit<SplitPart, "change">;

/** How many of the largest parts are listed. */
export const LARGEST_PARTS = 10;
const EXCERPT_CHARACTERS = 120;

const LABEL = "estimated split: each request's reported input total allocated by local token estimates";

/**
 * The context limit: the one the provider stated at session start, else the
 * price table's for the session's model.
 */
function contextLimit(events: readonly SessionEvent[], table: PriceTable | null | undefined, before = Infinity, tables = new Map<string, PriceTable>()): ContextReport["limit"] {
  const inEffect = modelInEffect(events, before);
  const stated = inEffect.contextLimit?.tokens ?? 0;
  if (stated > 0) return { tokens: stated, source: inEffect.changedAt !== undefined ? "model_changed" : "session_start" };
  const model = inEffect.model;
  if (table === undefined && inEffect.provider) {
    table = tables.get(inEffect.provider) ?? loadPriceTable(inEffect.provider);
    tables.set(inEffect.provider, table);
  }
  const listed = model ? table?.models[model]?.contextLimit : undefined;
  if (typeof listed === "number" && listed > 0) return { tokens: listed, source: "price_table" };
  return { tokens: null, source: null };
}

/** The session's context limit as the report states it: the provider's, a model switch's, or the price table's. */
export function contextLimitOf(events: SessionEvent[], table?: PriceTable | null): ContextReport["limit"] {
  return contextLimit(events, table);
}

export function contextReport(events: SessionEvent[], table?: PriceTable | null, mode: ContextMode = "full"): ContextReport {
  const tables = new Map<string, PriceTable>();
  const limit = contextLimit(events, table, Infinity, tables);
  const requests = contextRequests(events);
  // Turns as the Inspector and Restore number them (`logicalTurns`): a model fallback does not start a new one.
  const completed = logicalTurns();
  let logical = 0;
  for (const event of events) logical = completed(event);
  const turnCount = Math.max(0, logical, ...requests.map((r) => r.turn));

  const turns: TurnContext[] = [];
  const successes = new Map(requests.filter(r => r.successful).map(r => [r.turn, r]));
  const first = new Map<string, number>();
  let latest: { turn: number; request: number; parts: ReportPart[] } | undefined;
  // The collapsed Usage view only needs the most recent verifiable split.
  // First-seen positions require all turns, so defer them with the history.
  const deferred = mode === "latest" && turnCount > 0;
  for (let i = 1; i <= turnCount; i++) {
    const turn = deferred ? turnCount - i + 1 : i;
    const last = successes.get(turn);
    if (!last) {
      turns.push({ turn, request: null, reason: "no successful request" });
      continue;
    }
    const inspection = last.inspect(mode);
    if (!inspection.ok) {
      turns.push({ turn, request: null, reason: `request ${last.index} could not be verified: ${inspection.reason}` });
      continue;
    }
    latest = { turn, request: last.index, parts: inspection.parts };
    if (!deferred) for (const part of inspection.parts) {
      const key = part.position + "/" + part.hash;
      if (!first.has(key)) first.set(key, turn);
    }
    const turnLimit = contextLimit(events, table, last.seq, tables);
    const categories = Object.fromEntries(CATEGORIES.map(c => [c, 0])) as CategoryTotals;
    for (const part of inspection.parts) for (const section of part.breakdown ?? [part]) {
      categories[section.category] = (categories[section.category] ?? 0) + section.estimatedTokens;
    }
    const total = inspection.split.total;
    turns.push({
      turn,
      request: last.index,
      categories,
      total,
      limit: turnLimit,
      share: turnLimit.tokens ? total / turnLimit.tokens : null,
      basis: inspection.split.basis,
      countedLocally: inspection.split.basis === "counted_locally",
    });
    if (deferred) break;
    // Drop expanded wire bodies between large turns while retaining the split.
    if (last.bytes > LARGE_REQUEST_BYTES) Bun.gc(true);
  }

  if (deferred) return { deferred, estimated: true, label: LABEL, limit, turns: turns.reverse(), lastRequest: latest?.request ?? null, largestParts: [] };
  const last = latest;
  return { estimated: true, label: LABEL, limit, turns, lastRequest: last?.request ?? null, largestParts: last ? largestParts(last, first) : [] };
}

/**
 * The largest parts of the last request, each with the turn that added it:
 * the first turn whose last successful request carried the same content at
 * the same position.
 */
function largestParts(last: { turn: number; parts: ReportPart[] }, first: Map<string, number>): LargestPart[] {
  const addedIn = (part: ReportPart) => first.get(part.position + "/" + part.hash) ?? last.turn;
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
