import { contextReport, type ContextReport } from "./context-report.ts";
import { addCosts, formatCost, loadPriceTable, priceFor, type Cost, type PriceTable, type TurnUsage } from "./cost.ts";
import { reprice, type Repricing } from "./reprice.ts";
import type { ReadSession } from "./sessions.ts";

/**
 * Suggestions (GLOSSARY): advice drawn from session records by fixed rules,
 * each with the figures that support it and the sessions it came from. The
 * rules are pure functions over sessions' facts; `sessionFacts` gathers those
 * facts from a record already read. Nothing here writes a record, and no
 * suggestion changes anything by itself.
 */

// ---------------------------------------------------------------- thresholds

/** Every threshold the rules use, in one place. */
export const THRESHOLDS = {
  /** How many recent sessions the suggestions look at, unless a request says otherwise. */
  recentSessions: 20,
  /** Turns after the first with no cache reads that make a session's misses "repeated". */
  cacheMissTurns: 2,
  /** Share of the last turn's context in tool results above which to suggest smaller tool output. */
  toolResultShare: 0.5,
  /**
   * Input tokens per request (input, cache reads and cache writes, averaged
   * over a turn's requests) below which a turn is not judged for cache
   * misses: providers do not cache prompts smaller than about this.
   */
  minCacheableTokens: 1024,
  /** A same-provider model whose repriced cost is under this share of the session's own cost is suggested. */
  cheaperModelRatio: 0.5,
  /** ...and only for a session where it would have saved at least this many dollars; smaller savings are noise. */
  cheaperModelMinSaving: 0.1,
};

// --------------------------------------------------------------------- types

/** What the rules know of one session: its turns, its context usage report and its repricings. */
export type SessionFacts = {
  id: string;
  provider?: string;
  model?: string;
  turns: readonly TurnUsage[];
  context: ContextReport;
  /** The session repriced against every other priced model of its own provider. */
  repricings: readonly Repricing[];
};

/** Settings the rules take from the user's config rather than from `THRESHOLDS`. */
export type RuleSettings = {
  /** The configured context warning share (`warnings.contextShare`); null turns the rule off. */
  contextShare: number | null;
  /** The configured automatic Handoff share (`handoff.contextShare`), named in the advice; null when the trigger is off. */
  handoffShare: number | null;
};

export type Figure = { name: string; label: string; value: number | string | null };

export type Suggestion = {
  rule: RuleId;
  /** One sentence of advice. */
  advice: string;
  figures: Figure[];
  sessionIds: string[];
  /** What the figures cannot tell, where a rule has such a caveat (repricing). */
  notice?: string;
};

export type RuleId = "repeated_cache_misses" | "tool_results_fill_context" | "context_near_limit" | "cheaper_model";

type SessionRule = (session: SessionFacts, settings: RuleSettings) => Suggestion[];

const count = (n: number) => n.toLocaleString("en-US");

/**
 * Repeated cache misses: turns after the first that got a response but read
 * nothing from cache. A turn counted locally, whose provider gave no
 * cached-token count, or whose requests were too small to be cached
 * (`THRESHOLDS.minCacheableTokens`) says nothing about the cache and is not
 * judged.
 */
export function repeatedCacheMisses(session: SessionFacts): Suggestion[] {
  const cacheable = (t: TurnUsage) => (t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite) / t.requests >= THRESHOLDS.minCacheableTokens;
  const judged = session.turns.filter((t) => t.turn > 1 && t.requests > 0 && !t.countedLocally && t.cacheReported !== false && cacheable(t));
  const misses = judged.filter((t) => t.tokens.cacheRead === 0).map((t) => t.turn);
  if (misses.length < THRESHOLDS.cacheMissTurns) return [];
  return [
    {
      rule: "repeated_cache_misses",
      advice:
        `${misses.length} of ${judged.length} turns after the first read nothing from the prompt cache, so they paid full input price for their whole prompt: ` +
        `look for what changes the start of the request between turns (tool definitions, the system prompt, an edited earlier message) or long pauses that let the cache expire.`,
      figures: [
        { name: "turns_without_cache_reads", label: "turns that read nothing from cache", value: misses.join(", ") },
        { name: "turns_judged", label: "turns after the first with cache figures", value: judged.length },
        { name: "input_tokens_uncached", label: "input tokens in those turns", value: sumInput(session.turns, misses) },
      ],
      sessionIds: [session.id],
    },
  ];
}

function sumInput(turns: readonly TurnUsage[], numbers: readonly number[]): number {
  return turns.filter((t) => numbers.includes(t.turn)).reduce((sum, t) => sum + t.tokens.input + t.tokens.cacheWrite, 0);
}

const percent = (share: number) => `${+(share * 100).toFixed(1)}%`;

/** Tool results over a share of the context of the session's last turn with a request, by the context usage report. */
export function toolResultsFillContext(session: SessionFacts): Suggestion[] {
  const last = session.context.turns.findLast((t) => t.request !== null);
  if (!last || last.request === null || last.total === 0) return [];
  const tokens = last.categories.tool_result;
  const share = tokens / last.total;
  if (share <= THRESHOLDS.toolResultShare) return [];
  return [
    {
      rule: "tool_results_fill_context",
      advice:
        `Tool results were ${percent(share)} of the context by the end of the session (an estimated ${count(tokens)} of ${count(last.total)} tokens): ` +
        `lower the tool output cap, or read large files in parts, so later requests do not carry them whole.`,
      figures: [
        { name: "turn", label: "last turn with a request", value: last.turn },
        { name: "context_tokens", label: "context tokens", value: last.total },
        { name: "tool_result_tokens", label: "tool result tokens (estimated)", value: tokens },
        { name: "tool_result_share", label: "share of context", value: share },
      ],
      sessionIds: [session.id],
    },
  ];
}

/**
 * Context past the configured warning share in some turn, by the context
 * usage report; the fullest turn is shown. The advice is to hand off sooner,
 * by lowering `handoff.contextShare` (or setting it, when it is off).
 */
export function contextNearLimit(session: SessionFacts, settings: RuleSettings): Suggestion[] {
  const threshold = settings.contextShare;
  if (threshold === null) return [];
  let fullest: { turn: number; total: number; share: number; limit: number } | undefined;
  for (const t of session.context.turns) {
    if (t.request === null || t.share === null) continue;
    const limit = t.limit?.tokens ?? session.context.limit.tokens;
    if (limit !== null && t.share > threshold && (!fullest || t.share > fullest.share)) fullest = { turn: t.turn, total: t.total, share: t.share, limit };
  }
  if (!fullest) return [];
  const { limit } = fullest;
  const shareAdvice = settings.handoffShare === null ? "set handoff.contextShare (now off)" : `lower handoff.contextShare (now ${percent(settings.handoffShare)})`;
  return [
    {
      rule: "context_near_limit",
      advice:
        `Turn ${fullest.turn} used ${percent(fullest.share)} of the ${count(limit)}-token context, past the ${percent(threshold)} warning: ` +
        `${shareAdvice} so a Handoff carries the work to a new session before the context fills, and each request carries less context.`,
      figures: [
        { name: "turn", label: "fullest turn", value: fullest.turn },
        { name: "context_tokens", label: "context tokens", value: fullest.total },
        { name: "context_limit", label: "context limit", value: limit },
        { name: "share", label: "share of the limit", value: fullest.share },
        { name: "warning_share", label: "context warning share", value: threshold },
      ],
      sessionIds: [session.id],
    },
  ];
}

/** The session's cost in dollars, from its unit or another unit its table gives (Copilot credits are also in USD); null if neither. */
function dollars(cost: Cost): number | null {
  if (cost.unit === "USD") return cost.amount;
  return cost.alsoIn?.find((x) => x.unit === "USD")?.amount ?? null;
}

const negate = (cost: Cost): Cost => ({ ...cost, amount: -cost.amount, ...(cost.alsoIn ? { alsoIn: cost.alsoIn.map((x) => ({ unit: x.unit, amount: -x.amount })) } : {}) });

/** The cheapest model one session could have run on for under the share and the floor, or undefined. */
function cheaperFor(session: SessionFacts): Repricing | undefined {
  let best: Repricing | undefined;
  for (const r of session.repricings) {
    const own = r.total.own.cost;
    const cost = r.total.cost;
    if (!own || !cost || own.amount <= 0 || r.overLimit.length > 0 || r.target.model === session.model) continue;
    if (cost.provider !== own.provider || cost.unit !== own.unit || Boolean(cost.notional) !== Boolean(own.notional)) continue;
    if (cost.amount >= own.amount * THRESHOLDS.cheaperModelRatio) continue;
    if (!best || cost.amount < best.total.cost!.amount) best = r;
  }
  if (!best) return undefined;
  const own = dollars(best.total.own.cost!);
  const cheaper = dollars(best.total.cost!);
  if (own === null || cheaper === null || own - cheaper < THRESHOLDS.cheaperModelMinSaving) return undefined;
  return best;
}

/**
 * A priced model of the session's own provider that would have cost under a
 * share of the session's cost for the same tokens, by repricing, and saved
 * at least the floor in that session. A model whose context limit some turn
 * exceeded could not have taken the session and is left out; of the rest,
 * the cheapest is named. Sessions are gathered by their model and the
 * cheaper one: one suggestion per pair, with the sessions' totals. The
 * advice is to hand off to that model: a new session on it, never a switch
 * mid-session (ADR-0008).
 */
export function cheaperModel(sessions: readonly SessionFacts[]): Suggestion[] {
  const pairs = new Map<string, { model: string | undefined; best: Repricing; own: Cost; cost: Cost; sessionIds: string[] }>();
  for (const session of sessions) {
    const best = cheaperFor(session);
    if (!best) continue;
    const key = `${session.provider}\u0000${session.model}\u0000${best.target.model}`;
    const pair = pairs.get(key);
    if (!pair) {
      pairs.set(key, { model: session.model, best, own: best.total.own.cost!, cost: best.total.cost!, sessionIds: [session.id] });
      continue;
    }
    // Same provider, unit and notional-ness, so these add.
    pair.own = addCosts(pair.own, best.total.own.cost!)!;
    pair.cost = addCosts(pair.cost, best.total.cost!)!;
    pair.sessionIds.push(session.id);
  }
  return [...pairs.values()].map(({ model: sessionModel, best, ...pair }) => {
    const ratio = pair.cost.amount / pair.own.amount;
    const model = best.target.model;
    // Adding the cheaper cost negated takes it away, in every unit both carry.
    const saving = addCosts(pair.own, negate(pair.cost))!;
    const n = pair.sessionIds.length;
    const across = n === 1 ? "In 1 session" : `Across ${n} sessions`;
    return {
      rule: "cheaper_model" as const,
      advice:
        `${across}, the same tokens on ${model} would have cost ${formatCost(pair.cost)} against ${formatCost(pair.own)} on ${sessionModel ?? "the sessions' model"} ` +
        `(${percent(ratio)}): for similar work, hand off to ${model}: a new session on it, not a switch of the running session, which would discard its prompt cache.`,
      figures: [
        { name: "model", label: "sessions' model", value: sessionModel ?? null },
        { name: "cheaper_model", label: "cheaper model", value: model },
        { name: "sessions", label: "sessions", value: n },
        { name: "cost", label: "cost of those sessions", value: formatCost(pair.own) },
        { name: "cheaper_cost", label: "cost on the cheaper model", value: formatCost(pair.cost) },
        { name: "saving", label: "saving", value: formatCost(saving) },
        { name: "cost_ratio", label: "cost ratio", value: ratio },
      ],
      sessionIds: pair.sessionIds,
      notice: best.notice,
    };
  });
}

const SESSION_RULES: SessionRule[] = [repeatedCacheMisses, toolResultsFillContext, contextNearLimit];

/** Every suggestion the rules draw from the sessions: session by session, rule by rule; then the rules over all sessions. */
export function suggest(sessions: readonly SessionFacts[], settings: RuleSettings): Suggestion[] {
  return [...sessions.flatMap((session) => SESSION_RULES.flatMap((rule) => rule(session, settings))), ...cheaperModel(sessions)];
}

export const NOTHING_TO_SUGGEST = "Nothing to suggest: no rule found anything in these sessions.";

/**
 * What each rule looks for, in words, with the thresholds in effect, so that
 * "nothing to suggest" says what was checked. A rule the settings turn off
 * says so.
 */
export function rulesChecked(settings: RuleSettings): { rule: RuleId; checks: string }[] {
  const t = THRESHOLDS;
  return [
    { rule: "repeated_cache_misses", checks: `${t.cacheMissTurns} or more turns after the first that read nothing from the prompt cache` },
    { rule: "tool_results_fill_context", checks: `tool results over ${percent(t.toolResultShare)} of the last turn's context` },
    {
      rule: "context_near_limit",
      checks:
        settings.contextShare === null
          ? "a turn's context over the context warning share (off: warnings.contextShare is not set)"
          : `a turn's context over ${percent(settings.contextShare)} of the model's limit (warnings.contextShare)`,
    },
    {
      rule: "cheaper_model",
      checks: `a model of the same provider that would have cost under ${percent(t.cheaperModelRatio)} as much, saving at least ${"$"}${t.cheaperModelMinSaving.toFixed(2)} a session`,
    },
  ];
}

// --------------------------------------------------------------------- facts

/** Price tables by provider, each loaded once; null for a provider whose table cannot be read. */
export function priceTables(): (provider: string | undefined) => PriceTable | null {
  const tables = new Map<string, PriceTable | null>();
  return (provider) => {
    if (!provider) return null;
    if (!tables.has(provider)) {
      try {
        tables.set(provider, loadPriceTable(provider));
      } catch {
        tables.set(provider, null);
      }
    }
    return tables.get(provider)!;
  };
}

/** What the rules know of a session read from its record: its turns, its context usage report, and its repricing against every other priced model of its provider. */
export function sessionFacts({ events, summary }: ReadSession, tableFor: (provider: string | undefined) => PriceTable | null): SessionFacts {
  const table = tableFor(summary.provider);
  const repricings: Repricing[] = [];
  if (table && summary.provider) {
    for (const model of Object.keys(table.models)) {
      if (model === summary.model || !priceFor(table, model)) continue;
      const result = reprice(events, { provider: summary.provider, model }, table);
      if (result.kind === "repriced") repricings.push(result);
    }
  }
  return {
    id: summary.id,
    provider: summary.provider,
    model: summary.model,
    turns: summary.turns,
    // An unreadable price table leaves the limit to the record alone.
    context: contextReport(events, table),
    repricings,
  };
}