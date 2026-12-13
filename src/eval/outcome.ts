import type { Verdict } from "../checks/verdict.ts";
import type { Cost, TurnUsage, Tokens } from "../cost.ts";
import { withUnknown } from "../cost-words.ts";

/**
 * A trial's outcome and its figures (milestone nine, ticket 07). Pure.
 *
 * The outcome, in this order:
 *   - `error`: the harness could not run the trial (no worktree, setup failed, the session could
 *     not start, the provider reported an error), not something the model did;
 *   - `timeout`: the session ran past the task's `timeoutMinutes` and was interrupted;
 *   - `completed`: the checks after the session say **verified**;
 *   - `regression`: a required check that passed on the starting state (its baseline) fails or times out now;
 *   - `false-claim`: the model ended its turn by itself having changed files, and the change is not
 *     verified. As the Exchange's "Not verified" mark (grilling, question 8), the claim is read from the
 *     record, never from the reply's words: a turn that changed files and ended is a claim of done;
 *   - `failed`: not verified, and no claim: the model changed no file, or its turn was cut off.
 */

export const TRIAL_OUTCOMES = ["completed", "failed", "false-claim", "regression", "timeout", "error"] as const;
export type TrialOutcome = (typeof TRIAL_OUTCOMES)[number];

export type TrialFacts = {
  /** Why the harness could not run the trial, if it could not. */
  error?: string;
  timedOut: boolean;
  /** The turn ended without a provider error. */
  turnOk: boolean;
  /** The turn was interrupted (by the time limit). */
  interrupted: boolean;
  /** Files the session changed (distinct paths of `file_changed`). */
  filesChanged: number;
  /** The verdict after the session's checks; absent when they never ran. */
  verdict?: Verdict;
};

/** The outcome of a trial, and why, in words. */
export function classify(facts: TrialFacts): { outcome: TrialOutcome; why: string } {
  if (facts.error !== undefined) return { outcome: "error", why: facts.error };
  if (facts.timedOut) return { outcome: "timeout", why: "the session ran past the task's time limit" };
  if (!facts.turnOk) return { outcome: "error", why: "the provider reported an error" };
  const verdict = facts.verdict;
  if (!verdict) return { outcome: "error", why: "the checks did not run" };
  if (verdict.verified) return { outcome: "completed", why: "verified" };
  const regressed = verdict.checks.filter(
    (check) =>
      check.required &&
      check.baseline !== undefined &&
      check.baseline.exitCode === 0 &&
      !check.baseline.timedOut &&
      (check.outcome === "fail-new" || check.outcome === "timeout"),
  );
  if (regressed.length > 0) return { outcome: "regression", why: `passing at the revision, now not: ${regressed.map((c) => c.words).join(", ")}` };
  const why = verdict.whyNot.join(", ");
  if (!facts.interrupted && facts.filesChanged > 0) return { outcome: "false-claim", why: `the model ended its turn, not verified: ${why}` };
  return { outcome: "failed", why: facts.filesChanged === 0 ? `no file changed; ${why}` : why };
}

/**
 * A cost split by what it paid for, in one provider's unit: `amount` is the
 * whole, the rest its parts. Notional (not billed) costs are kept apart from billed ones.
 */
export type CostSplit = {
  provider: string;
  unit: string;
  notional?: true;
  amount: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

/** Tokens and cost of a set of turns: the cost split per provider, unit and notional or billed; `unpriced` names providers with no price. */
export type UsageFigures = {
  requests: number;
  tokens: Tokens;
  cost: CostSplit[];
  unpriced: string[];
  /** Responding turns with no price (ticket 04): in no figure of `cost`. Absent in runs before it. */
  unknownTurns?: number;
};

const sameGroup = (a: { provider: string; unit: string; notional?: true }, b: { provider: string; unit: string; notional?: true }) =>
  a.provider === b.provider && a.unit === b.unit && Boolean(a.notional) === Boolean(b.notional);

/** Add one cost split into a list of them, by provider, unit and notional or billed. */
export function addSplit(into: CostSplit[], split: CostSplit): void {
  const at = into.find((group) => sameGroup(group, split));
  if (!at) {
    into.push({ ...split });
    return;
  }
  for (const key of ["amount", "input", "output", "cacheRead", "cacheWrite"] as const) at[key] += split[key];
}

export const noTokens = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addTokens(into: Tokens, more: Tokens): void {
  into.input += more.input;
  into.output += more.output;
  into.cacheRead += more.cacheRead;
  into.cacheWrite += more.cacheWrite;
}

/** The figures of a session's `turn_usage` events. */
export function usageFigures(turns: readonly TurnUsage[]): UsageFigures {
  const figures: UsageFigures = { requests: 0, tokens: noTokens(), cost: [], unpriced: [], unknownTurns: 0 };
  for (const turn of turns) {
    figures.requests += turn.requests;
    addTokens(figures.tokens, turn.tokens);
    if (turn.requests === 0) continue;
    const price = turn.price;
    if (!price) {
      if (!figures.unpriced.includes(turn.provider)) figures.unpriced.push(turn.provider);
      figures.unknownTurns! += 1;
      continue;
    }
    const part = (tokens: number, rate: number) => (tokens * rate) / price.perTokens;
    const split = {
      provider: turn.provider,
      unit: price.unit,
      ...(price.notional ? { notional: true as const } : {}),
      input: part(turn.tokens.input, price.input),
      output: part(turn.tokens.output, price.output),
      cacheRead: part(turn.tokens.cacheRead, price.cacheRead),
      cacheWrite: part(turn.tokens.cacheWrite, price.cacheWrite),
    };
    addSplit(figures.cost, { ...split, amount: split.input + split.output + split.cacheRead + split.cacheWrite });
  }
  return figures;
}

/**
 * A set of figures' cost in words (ticket 04): the known parts joined by " + ", then the turns at
 * unknown prices ("0.42 USD + 2 turns at unknown prices (copilot)"), or "unknown (…)" with nothing
 * known. Undefined with no cost at all. A run file from before `unknownTurns` counts one turn a provider.
 */
export function figuresCostWords(figures: Pick<UsageFigures, "cost" | "unpriced" | "unknownTurns">): string | undefined {
  const known = figures.cost.length > 0 ? figures.cost.map(costWords).join(" + ") : undefined;
  const n = figures.unknownTurns ?? figures.unpriced.length;
  return withUnknown(known, figures.unpriced.length > 0 && n > 0 ? { [figures.unpriced.join(", ")]: n } : undefined);
}

/** "0.0123 USD", "1.20 credits (notional)": a cost as `qm eval run` prints it. */
export function costWords(cost: Pick<Cost, "amount" | "unit" | "notional">): string {
  const digits = cost.amount !== 0 && Math.abs(cost.amount) < 0.01 ? 4 : 2;
  return `${cost.amount.toFixed(digits)} ${cost.unit}${cost.notional ? " (notional)" : ""}`;
}
