import { addCosts, costOf, formatCost, formatCostParts, loadPriceTable, priceFor, respondedTo, sessionTotal, type Cost, type PriceTable, type Tokens, type TurnUsage } from "./cost.ts";
import { unknownCostText, withUnknown } from "./cost-words.ts";
import type { SessionEvent } from "./record.ts";

/**
 * Repricing (GLOSSARY): a session's recorded token counts run through another
 * model's price table, to show what the same usage would have cost there.
 * A pure function of the record's events and a price table; it writes nothing.
 *
 * It cannot say whether the other model would have done the work as well, or
 * in the same tokens, and every result says so.
 */

export type RepricingTarget = { provider: string; model: string };

/** A cost figure with the text `qm cost` would print for it. `cost` is null when there is none. */
export type CostFigure = { cost: Cost | null; costText: string };

export type RepricedTurn = {
  turn: number;
  tokens: Tokens;
  /** False for a turn no request of which got a response: it is not priced, as in `qm cost`. */
  responded: boolean;
  /** The target's cost for the turn's tokens: in the target table's unit, notional when the table is. */
  cost: Cost | null;
  costText: string;
  /** What the turn cost on the session's own model, as recorded. */
  own: CostFigure;
  /** Context in use after the turn, as recorded. */
  context: number;
  /** True when the turn was priced and its context is more than the target's context limit. */
  overLimit: boolean;
};

export type Repricing = {
  kind: "repriced";
  target: RepricingTarget & {
    unit: string;
    /** Other units the target's costs are also shown in (Copilot: USD). */
    alsoIn: string[];
    notional: boolean;
    /** Null when the target's table gives no limit; then no turn is flagged. */
    contextLimit: number | null;
  };
  turns: RepricedTurn[];
  total: CostFigure & { tokens: Tokens; own: CostFigure };
  /** Turn numbers whose context exceeded the target's limit. */
  overLimit: number[];
  /** Says what a repricing cannot tell. Always present. */
  notice: string;
  notes: string[];
};

/** The target has no complete price: nothing can be repriced against it. */
export type RepricingRefused = { kind: "unpriced"; target: RepricingTarget; error: string };

/**
 * A session's turns repriced against `target`. `table` is the target
 * provider's price table, loaded as the meter loads it unless given (so a
 * caller trying many models of one provider loads it once).
 */
export function reprice(
  events: readonly SessionEvent[],
  target: RepricingTarget,
  table: PriceTable = loadPriceTable(target.provider),
): Repricing | RepricingRefused {
  const price = priceFor(table, target.model);
  if (!price) {
    const why = table.models[target.model] ? "has no complete price" : "is not";
    return {
      kind: "unpriced",
      target,
      error: `${target.model} ${why} in the ${target.provider} price table, so the session cannot be repriced against it`,
    };
  }
  const turns = events.filter((e) => e.type === "turn_usage") as unknown as TurnUsage[];
  const contextLimit = table.models[target.model]?.contextLimit ?? null;

  const repriced: RepricedTurn[] = turns.map((turn) => {
    const responded = respondedTo(turn);
    const cost = responded ? costOf(turn.tokens, price, target.provider) : null;
    const marks = [turn.countedLocally, turn.cacheReported === false] as const;
    const ownCost = responded ? turn.cost : null;
    return {
      turn: turn.turn,
      tokens: turn.tokens,
      responded,
      cost,
      costText: cost ? formatCost(cost, ...marks) : "none (no response)",
      own: {
        cost: ownCost,
        costText: !responded ? "none (no response)" : ownCost ? formatCost(ownCost, ...marks) : unknownCostText(turn.provider, turn.model),
      },
      context: turn.context.tokens,
      // A turn with no response carries the context of the one before; only priced turns are judged.
      overLimit: responded && contextLimit !== null && turn.context.tokens > contextLimit,
    };
  });

  const own = sessionTotal(turns);
  const marks = [own.countedLocally, own.cacheUnreported] as const;
  let total: Cost | null = null;
  for (const turn of repriced) if (turn.cost) total = total ? addCosts(total, turn.cost) : { ...turn.cost };
  const provider = turns[0]?.provider;

  const overLimit = repriced.filter((t) => t.overLimit).map((t) => t.turn);
  const notes: string[] = [];
  if (contextLimit === null) notes.push(`the ${target.provider} price table gives no context limit for ${target.model}, so no turn is checked against one.`);
  if (overLimit.length > 0) {
    notes.push(
      `${overLimit.length === 1 ? "turn" : "turns"} ${overLimit.join(", ")} used more context than ${target.model}'s limit of ${contextLimit!.toLocaleString("en-US")} tokens: ${target.model} could not have taken ${overLimit.length === 1 ? "that turn" : "those turns"} as recorded.`,
    );
  }
  if (table.notional) notes.push(`${target.provider} does not bill this usage per token: the repriced cost is notional.`);

  return {
    kind: "repriced",
    target: {
      provider: target.provider,
      model: target.model,
      unit: table.unit,
      alsoIn: Object.keys(price.alsoIn ?? {}),
      notional: Boolean(table.notional),
      contextLimit,
    },
    turns: repriced,
    total: {
      tokens: own.tokens,
      cost: total,
      costText: total ? formatCost(total, ...marks) : "no usage",
      own: {
        cost: own.cost,
        // A session that switched provider (ADR-0018) has its own costs side by side.
        costText: own.cost ? formatCost(own.cost, ...marks) : (formatCostParts(own) ?? (own.responded === 0 ? "no usage" : (withUnknown(undefined, own.unknownTurns) ?? unknownCostText(provider)))),
      },
    },
    overLimit,
    notice:
      `This is the session's recorded tokens at ${target.model}'s prices. It cannot tell whether ${target.model} would have done the work as well, ` +
      `or used the same tokens to do it.`,
    notes,
  };
}

/** One provider's price table as a repricing target list: its priced models only. */
export type PricedModels = {
  provider: string;
  unit: string;
  alsoIn: string[];
  notional: boolean;
  models: { model: string; contextLimit: number | null }[];
};

/** The priced models of every provider's table, with the user's overrides applied as the meter applies them. */
export function pricedModels(providers: readonly string[]): PricedModels[] {
  return providers.map((provider) => {
    const table = loadPriceTable(provider);
    return {
      provider,
      unit: table.unit,
      alsoIn: Object.keys(table.alsoIn ?? {}),
      notional: Boolean(table.notional),
      models: Object.keys(table.models)
        .filter((model) => priceFor(table, model))
        .sort()
        .map((model) => ({ model, contextLimit: table.models[model]?.contextLimit ?? null })),
    };
  });
}
