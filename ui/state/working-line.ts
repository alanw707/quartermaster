/**
 * The Working Line's words (milestone six, spec section 6): how long the turn
 * has run, what it waits on, its tokens so far and how full the context is.
 * Pure, so bun test reaches it.
 */
import { money, tokens as short, type Money } from "../format.ts";

export type TurnTokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Context = { tokens: number; limit: number | null; countedLocally?: boolean };

/** What the page knows of the running (or last) turn's usage. */
export type TurnProgress = {
  /** The turn's tokens over the responses the core has read (`usage_progress`). */
  turn: TurnTokens;
  /** The context at the last response; undefined before the first. */
  context?: Context;
  /** Characters streamed since the last `usage_progress`: the response arriving now, counted locally. */
  streamed: number;
};

/** The core's local estimate (src/cost.ts countTokensLocally): one token per four characters. */
export const localTokens = (characters: number) => Math.ceil(characters / 4);

/** The turn's tokens so far, and whether part of it is a local count ("~"). */
export function turnTokens(progress: TurnProgress): { tokens: number; estimated: boolean } {
  const t = progress.turn;
  const reported = t.input + t.output + t.cacheRead + t.cacheWrite;
  return { tokens: reported + localTokens(progress.streamed), estimated: progress.streamed > 0 };
}

/** The context as a share of the limit (0 to 1, capped), or null with no limit known. */
export const contextShare = (context: Context) => (context.limit ? Math.min(1, context.tokens / context.limit) : null);

/** "context 41%", or "context 72.1k" with no limit known. */
export function contextWords(context: Context): string {
  const share = contextShare(context);
  return share === null ? `context ${short(context.tokens)}` : `context ${Math.round(share * 100)}%`;
}

/** "18.4k tokens", "~18.4k tokens" while part of it is counted locally. */
export function tokenWords(progress: TurnProgress): string {
  const { tokens, estimated } = turnTokens(progress);
  return `${estimated ? "~" : ""}${short(tokens)} tokens`;
}

/** The context is at or past where a Handoff is due (the composer meter's "full", 80%). */
export const contextWarns = (context: Context) => (contextShare(context) ?? 0) >= 0.8;

/**
 * A turn's usage on one quiet line, where an opened turn lists its work (critique live#10):
 * "18.4k tokens · $0.062". Its full account (every kind of token, the provider, the unit) is
 * folded under it. `cost` undefined: priced at nothing known, so the tokens alone.
 */
export function usageWords(tokens: TurnTokens, cost?: Money): string {
  const all = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return `${short(all)} tokens${cost ? ` · ${money(cost)}` : ""}`;
}

/** The cost in a record's cost text ("$0.061800 (anthropic, USD)", "1.500000 (copilot, credits, notional)"); undefined when it names none. */
export function costOfText(text: string): Money | undefined {
  const found = /^(\$?)(\d+(?:\.\d+)?) \(([^,)]+), ([^,)]+)([^)]*)\)/.exec(text);
  if (!found) return undefined;
  const [, , amount, provider, unit, marks] = found;
  return { provider: provider!, unit: unit!, amount: Number(amount), ...(marks!.includes("notional") ? { notional: true as const } : {}) };
}
