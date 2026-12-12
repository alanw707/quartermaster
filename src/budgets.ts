/**
 * Budgets (milestone twelve, ticket 03; grilling question 4): a limit per session, per Session Tree
 * and per calendar day or month, each in one unit: an amount of money as a price table gives it (USD, Copilot's
 * credits), real or notional and never the two added, or tokens. Reaching one pauses new requests
 * across the whole tree at the next request boundary, and the developer is asked to raise it or stop.
 *
 * Pure and free of Node: `budgetState` reads only the events it is given (each session's
 * `turn_usage` and the `budget_decided` raises), so the record rebuilds the same state; the app
 * imports the words. The runner (budget-ledger.ts) gathers the events and asks.
 *
 * A turn whose price is unknown (ticket 04) is never counted as nothing in a money budget: it is
 * counted apart, in tokens, and the budget says "price unknown". A token budget counts every turn.
 */
import { unknownTurnsWords } from "./cost-words.ts";

/** One budget: `amount` in `unit` ("USD", "credits", or "tokens"); `notional` counts notional costs instead of billed ones. */
export type Budget = { amount: number; unit: string; notional?: boolean };

/** The `budgets` setting: each scope's budget, or null for none. */
export type BudgetSettings = { session: Budget | null; tree: Budget | null; day: Budget | null; month?: Budget | null };

export const BUDGET_SCOPES = ["session", "tree", "day", "month"] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

/** What is wrong with a `budgets.<scope>` value, in the settings loader's words, or undefined when it is right. */
export function budgetProblem(v: unknown): string | undefined {
  const shape = 'is not a budget such as { "amount": 5, "unit": "USD" } or { "amount": 2000000, "unit": "tokens" }, or null for none';
  if (v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) return shape;
  const { amount, unit, notional, ...rest } = v as Record<string, unknown>;
  if (typeof amount !== "number" || !(amount > 0) || !Number.isFinite(amount)) return `${shape}: its "amount" is not above zero`;
  if (typeof unit !== "string" || unit.trim() === "") return `${shape}: its "unit" is not a unit`;
  if (notional !== undefined && typeof notional !== "boolean") return `${shape}: its "notional" is not true or false`;
  if (unit === "requests" && (!Number.isSafeInteger(amount) || notional !== undefined)) return "request budgets require a whole number and no notional flag";
  if (unit === "tokens" && notional !== undefined) return `${shape}: a token budget counts every turn, so it has no "notional"`;
  if (Object.keys(rest).length > 0) return `${shape}: "${Object.keys(rest)[0]}" is not part of a budget`;
  return undefined;
}

/** What `budgetState` reads of an event: its type and time, and the fields of `turn_usage` and `budget_decided`. */
type BudgetEvent = { type: string; time?: string; [field: string]: unknown };

/**
 * The events a budget is judged on. `session`: the session's own; `tree`: every session of its
 * Session Tree, the session included (each one array); `day`: every session's, any tree (each one
 * array). A missing `tree` is the session alone; a missing `day` is the tree.
 */
export type BudgetEvents = {
  sessionId: string;
  session: readonly BudgetEvent[];
  tree?: readonly (readonly BudgetEvent[])[];
  day?: readonly (readonly BudgetEvent[])[];
};

/** One scope's budget, judged. */
export type ScopeState = {
  scope: BudgetScope;
  budget: Budget;
  /** The budget with the developer's raises added. */
  limit: number;
  /** What the raises added. */
  raised: number;
  /** Counted in the budget's unit. */
  spent: number;
  /** Turns that got a response but whose price is unknown: in no `spent`, counted here in tokens. Never in a token budget. */
  unknown: { turns: number; tokens: number };
  /** Turns priced in another unit, or notional for a billed budget (or the other way): never added to it. */
  apart: number;
  reached: boolean;
};

export type BudgetState = {
  scopes: ScopeState[];
  /** The first scope reached, session before tree before day; absent when none is. */
  reached?: ScopeState;
};

const sum = (t: { input: number; output: number; cacheRead: number; cacheWrite: number }) => t.input + t.output + t.cacheRead + t.cacheWrite;

type TurnFigures = { requests?: number; tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number }; cost?: { unit: string; amount: number; notional?: boolean; alsoIn?: { unit: string; amount: number }[] } | null };

/** One turn against one budget: counted, unknown (no price), apart (another unit, or notional against billed), or nothing (no response). */
export function turnSpend(turn: TurnFigures, budget: Budget): { kind: "counted"; amount: number } | { kind: "unknown"; tokens: number } | { kind: "apart" } | { kind: "none" } {
  if (!turn.requests || !turn.tokens) return { kind: "none" };
  if (budget.unit === "tokens") return { kind: "counted", amount: sum(turn.tokens) };
  const cost = turn.cost;
  if (!cost) return { kind: "unknown", tokens: sum(turn.tokens) };
  if (Boolean(cost.notional) !== Boolean(budget.notional)) return { kind: "apart" };
  if (cost.unit === budget.unit) return { kind: "counted", amount: cost.amount };
  const also = cost.alsoIn?.find((x) => x.unit === budget.unit);
  return also ? { kind: "counted", amount: also.amount } : { kind: "apart" };
}

/** The local calendar day of an ISO time, "2026-12-12". */
function localDay(time: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
}

/**
 * Each budget set, judged on `events`: what is spent in its unit, with the developer's raises
 * (`budget_decided` with `decision: "raise"`) added to its limit, and whether it is reached
 * (spent at or past the limit). A day is this machine's calendar day of `now`. Pure.
 */
export function budgetState(events: BudgetEvents, settings: BudgetSettings, now: Date = new Date()): BudgetState {
  const tree = events.tree ?? [events.session];
  const today = localDay(now);
  const inPeriod = (event: BudgetEvent, scope: BudgetScope) => {
    if (scope !== "day" && scope !== "month") return true;
    if (!event.time) return false;
    const date = localDay(new Date(event.time));
    return scope === "day" ? date === today : date.slice(0, 7) === today.slice(0, 7);
  };
  const scopes: ScopeState[] = [];
  for (const scope of BUDGET_SCOPES) {
    const budget = settings[scope];
    if (!budget) continue;
    const sets = scope === "session" ? [events.session] : scope === "tree" ? tree : (events.day ?? tree);
    const all = sets.flat().filter((event) => inPeriod(event, scope));
    // A session's raises are recorded where they were asked, which may be its chief's record: any of the tree's, for it.
    const raises = (scope === "session" ? tree.flat() : all).filter(
      (event) => event.type === "budget_decided" && event.decision === "raise" && event.scope === scope && (event.unit === undefined || event.unit === budget.unit) && (event.notional === undefined || !!event.notional === !!budget.notional) && (scope !== "session" || event.session === events.sessionId),
    );
    const raised = raises.reduce((n, event) => n + (typeof event.by === "number" ? event.by : 0), 0);
    const state: ScopeState = { scope, budget, limit: budget.amount + raised, raised, spent: 0, unknown: { turns: 0, tokens: 0 }, apart: 0, reached: false };
    for (const event of all) {
      if (budget.unit === "requests") {
        if (event.type === "request") state.spent++;
        continue;
      }
      if (event.type !== "turn_usage") continue;
      const spend = turnSpend(event as TurnFigures, budget);
      if (spend.kind === "counted") state.spent += spend.amount;
      else if (spend.kind === "unknown") {
        state.unknown.turns += 1;
        state.unknown.tokens += spend.tokens;
      } else if (spend.kind === "apart") state.apart += 1;
    }
    state.reached = state.spent >= state.limit;
    scopes.push(state);
  }
  const reached = scopes.find((s) => s.reached);
  return { scopes, ...(reached ? { reached } : {}) };
}

// ---------------------------------------------------------------------------
// Words, shared by `qm run` and the app
// ---------------------------------------------------------------------------

const SCOPE_WORDS: Record<BudgetScope, string> = { session: "the session's", tree: "the Session Tree's", day: "today's", month: "this month's" };

/** An amount in a budget's unit: "$5.00", "1,200,000 tokens", "40.00 credits", "$2.00 (notional)". */
export function budgetAmount(amount: number, budget: Pick<Budget, "unit" | "notional">): string {
  if (budget.unit === "requests") return amount.toLocaleString("en-US") + (amount === 1 ? " request" : " requests");
  if (budget.unit === "tokens") return `${Math.round(amount).toLocaleString("en-US")} tokens`;
  const digits = amount !== 0 && Math.abs(amount) < 1 ? 4 : 2;
  const figure = budget.unit === "USD" ? `$${amount.toFixed(digits)}` : `${amount.toFixed(digits)} ${budget.unit}`;
  return budget.notional ? `${figure} (notional)` : figure;
}

/** What a budget leaves out, said: "price unknown for 2 turns (12,000 tokens), not counted"; empty when nothing. */
export function budgetLeftOut(state: ScopeState): string[] {
  return [
    ...(state.unknown.turns > 0
      ? [`price unknown: ${unknownTurnsWords(state.unknown.turns)} (${state.unknown.tokens.toLocaleString("en-US")} tokens) not counted`]
      : []),
    ...(state.apart > 0 ? [`${state.apart === 1 ? "1 turn" : `${state.apart} turns`} in another unit${state.budget.unit === "tokens" ? "" : " or notional"} not counted`] : []),
  ];
}

/** "the Session Tree's budget of $5.00 is reached: $5.12 spent", with what it leaves out. */
export function budgetWords(state: ScopeState): string {
  const raised = state.raised > 0 ? ` (raised by ${budgetAmount(state.raised, state.budget)})` : "";
  const left = budgetLeftOut(state);
  return (
    `${SCOPE_WORDS[state.scope]} budget of ${budgetAmount(state.limit, state.budget)}${raised} is ${state.reached ? "reached" : "not reached"}: ` +
    `${budgetAmount(state.spent, state.budget)} spent${left.length > 0 ? `; ${left.join("; ")}` : ""}`
  );
}

/** The question put to the developer when a budget is reached. */
export function budgetQuestion(state: ScopeState): string {
  return `Budget reached: ${budgetWords(state)}. New requests are paused across the Session Tree.`;
}

/** The amount a raise suggests: the budget as set, once more. */
export const suggestedRaise = (state: ScopeState): number => state.budget.amount;

/** The developer's answer: a raise by a positive amount ("5", "+5", "raise 5", "r 5"), else stop (empty, "s", "stop", no answer). */
export type BudgetDecision = { decision: "raise"; by: number } | { decision: "stop" };

export function parseBudgetAnswer(answer: string | undefined): BudgetDecision {
  const found = /^\s*(?:r(?:aise)?\s*(?:by\s*)?)?\+?\s*\$?(\d+(?:\.\d+)?|\.\d+)\s*$/i.exec(answer ?? "");
  const by = found ? Number(found[1]) : NaN;
  return by > 0 && Number.isFinite(by) ? { decision: "raise", by } : { decision: "stop" };
}
