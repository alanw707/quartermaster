import type { TurnUsage } from "./cost.ts";
import type { ContextReport } from "./context-report.ts";
import type { Repricing } from "./reprice.ts";

/**
 * Suggestions (GLOSSARY): advice drawn from session records by fixed rules,
 * each with the figures that support it and the sessions it came from. The
 * rules are pure functions over a session's facts; nothing here reads or
 * writes a record, and no suggestion changes anything by itself.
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
  /** A same-provider model whose repriced cost is under this share of the session's own cost is suggested. */
  cheaperModelRatio: 0.5,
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

type Rule = (session: SessionFacts, settings: RuleSettings) => Suggestion[];

const count = (n: number) => n.toLocaleString("en-US");

/**
 * Repeated cache misses: turns after the first that got a response but read
 * nothing from cache. A turn counted locally, or whose provider gave no
 * cached-token count, says nothing about the cache and is not judged.
 */
export function repeatedCacheMisses(session: SessionFacts): Suggestion[] {
  const judged = session.turns.filter((t) => t.turn > 1 && t.requests > 0 && !t.countedLocally && t.cacheReported !== false);
  const misses = judged.filter((t) => t.tokens.cacheRead === 0).map((t) => t.turn);
  if (misses.length < THRESHOLDS.cacheMissTurns) return [];
  return [
    {
      rule: "repeated_cache_misses",
      advice:
        `${misses.length} of ${judged.length} turns after the first read nothing from the prompt cache, so they paid full input price for the whole history: ` +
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

/** Context past the configured warning share in some turn, by the context usage report; the fullest turn is shown. */
export function contextNearLimit(session: SessionFacts, settings: RuleSettings): Suggestion[] {
  const threshold = settings.contextShare;
  const limit = session.context.limit.tokens;
  if (threshold === null || limit === null) return [];
  let fullest: { turn: number; total: number; share: number } | undefined;
  for (const t of session.context.turns) {
    if (t.request === null || t.share === null) continue;
    if (t.share > threshold && (!fullest || t.share > fullest.share)) fullest = { turn: t.turn, total: t.total, share: t.share };
  }
  if (!fullest) return [];
  return [
    {
      rule: "context_near_limit",
      advice:
        `Turn ${fullest.turn} used ${percent(fullest.share)} of the ${count(limit)}-token context, past the ${percent(threshold)} warning: ` +
        `start a new session sooner, before the context fills, so each request carries less history.`,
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

/**
 * A priced model of the session's own provider that would have cost under a
 * share of the session's cost for the same tokens, by repricing. A model whose
 * context limit some turn exceeded could not have taken the session and is
 * left out; of the rest, the cheapest is named. The advice points to a new
 * session on that model, never a switch mid-session (ADR-0008).
 */
export function cheaperModel(session: SessionFacts): Suggestion[] {
  let best: Repricing | undefined;
  for (const r of session.repricings) {
    const own = r.total.own.cost;
    const cost = r.total.cost;
    if (!own || !cost || own.amount <= 0 || r.overLimit.length > 0 || r.target.model === session.model) continue;
    if (cost.provider !== own.provider || cost.unit !== own.unit || Boolean(cost.notional) !== Boolean(own.notional)) continue;
    if (cost.amount >= own.amount * THRESHOLDS.cheaperModelRatio) continue;
    if (!best || cost.amount < best.total.cost!.amount) best = r;
  }
  if (!best) return [];
  const ratio = best.total.cost!.amount / best.total.own.cost!.amount;
  const model = best.target.model;
  return [
    {
      rule: "cheaper_model",
      advice:
        `The same tokens on ${model} would have cost ${best.total.costText} against ${best.total.own.costText} on ${session.model ?? "the session's model"} ` +
        `(${percent(ratio)}): for similar work, start a new session on ${model}, not by switching a running session, which would discard its prompt cache.`,
      figures: [
        { name: "model", label: "session's model", value: session.model ?? null },
        { name: "cost", label: "session's cost", value: best.total.own.costText },
        { name: "cheaper_model", label: "cheaper model", value: model },
        { name: "cheaper_cost", label: "cost on the cheaper model", value: best.total.costText },
        { name: "cost_ratio", label: "cost ratio", value: ratio },
      ],
      sessionIds: [session.id],
      notice: best.notice,
    },
  ];
}

const RULES: Rule[] = [repeatedCacheMisses, toolResultsFillContext, contextNearLimit, cheaperModel];

/** Every suggestion the rules draw from the sessions, session by session, rule by rule. */
export function suggest(sessions: readonly SessionFacts[], settings: RuleSettings): Suggestion[] {
  return sessions.flatMap((session) => RULES.flatMap((rule) => rule(session, settings)));
}

export const NOTHING_TO_SUGGEST = "Nothing to suggest: no rule found anything in these sessions.";
