/**
 * Unknown prices in words (milestone twelve, ticket 04): a cost whose price is not known is
 * shown as "unknown", never as $0, and a total that leaves such turns out says so
 * ("$1.20 + 2 turns at unknown prices"). Pure and free of Node, so the core's texts
 * (`qm run`, `qm cost`, `qm sessions`, the tree's totals, eval) and the app's short
 * figures (the Usage tab, a session's head, an Exchange's usage line) share one wording.
 */

/** Turns at unknown prices, per provider, in the order first seen. */
export type UnknownTurns = Record<string, number>;

/** The word every display uses for a cost whose price is not known. */
export const UNKNOWN = "unknown";

/** The turns in a set of unknown turns, over every provider. */
export const unknownTurnCount = (unknown: UnknownTurns | undefined): number => Object.values(unknown ?? {}).reduce((sum, n) => sum + n, 0);

/** "1 turn at an unknown price", "2 turns at unknown prices". */
export function unknownTurnsWords(turns: number): string {
  return turns === 1 ? "1 turn at an unknown price" : `${turns} turns at unknown prices`;
}

/** "2 turns at unknown prices (copilot)", or undefined when there are none. */
export function unknownPart(unknown: UnknownTurns | undefined): string | undefined {
  const n = unknownTurnCount(unknown);
  if (n === 0) return undefined;
  return `${unknownTurnsWords(n)} (${Object.keys(unknown!).join(", ")})`;
}

/**
 * A known figure with the turns it leaves out: `known` alone when none are,
 * `"<known> + 2 turns at unknown prices (copilot)"` when some are. With no known
 * figure at all, "unknown" and why: `"unknown (2 turns at unknown prices, copilot)"`.
 * Undefined with neither.
 */
export function withUnknown(known: string | undefined, unknown: UnknownTurns | undefined): string | undefined {
  const part = unknownPart(unknown);
  if (known === undefined) return part === undefined ? undefined : `${UNKNOWN} (${unknownTurnsWords(unknownTurnCount(unknown))}, ${Object.keys(unknown!).join(", ")})`;
  return part === undefined ? known : `${known} + ${part}`;
}

/** One cost with no price: "unknown (no price for claude-x, anthropic)", with the turn's marks. */
export function unknownCostText(provider: string | undefined, model?: string, countedLocally = false): string {
  return `${UNKNOWN} (no price for ${model ? `${model}, ` : ""}${provider ?? "unknown provider"}${countedLocally ? ", counted locally" : ""})`;
}

/** True when a cost text says its price is unknown (`unknownCostText`, `withUnknown` with nothing known). */
export const isUnknownCostText = (text: string): boolean => /^unknown\b/.test(text);

/**
 * A total in short, for the app: the known parts as given (already short, `$0.42`), then the
 * unknown turns; "unknown" with no known part; undefined with nothing at all.
 * `["$0.42"]` with 2 unknown turns is "$0.42 + 2 turns at unknown prices".
 */
export function shortTotal(known: readonly string[], unknown: UnknownTurns | undefined): string | undefined {
  const n = unknownTurnCount(unknown);
  if (known.length === 0) return n > 0 ? UNKNOWN : undefined;
  return n > 0 ? `${known.join(" + ")} + ${unknownTurnsWords(n)}` : known.join(" + ");
}
