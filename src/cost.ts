import { IMAGE_TOKENS, estimate, fixedCharacters } from "./context/size.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import anthropicPrices from "../prices/anthropic.json" with { type: "json" };
import codexPrices from "../prices/codex.json" with { type: "json" };
import copilotPrices from "../prices/copilot.json" with { type: "json" };
import { dataOverridePaths } from "./bundled-data.ts";
import { qmHome } from "./paths.ts";
import { unknownCostText, withUnknown, type UnknownTurns } from "./cost-words.ts";

/**
 * Cost: turns usage plus a price table into a labelled cost, per turn and per
 * session, and counts tokens locally when a response carries no usage.
 *
 * Nothing here knows how a provider is reached. Every cost figure carries its
 * provider and unit, so figures from different providers are never added.
 */

// ---------------------------------------------------------------------------
// Price tables
// ---------------------------------------------------------------------------

/** One model's row in a price table. Prices are per `perTokens` tokens. */
export type ModelPrice = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** A published replacement rate, effective on this UTC calendar date. */
  nextRate?: { from: string; input: number; output: number; cacheRead: number; cacheWrite: number };
  /** The model's context limit in tokens. */
  contextLimit?: number;
};

/** One provider's price table, as stored in `prices/<provider>.json`. */
export type PriceTable = {
  provider: string;
  /** The unit prices are in, for example "USD". */
  unit: string;
  /** How many tokens a price buys, normally 1,000,000. */
  perTokens: number;
  /**
   * Other units the same cost is also shown in, with the value of one `unit`
   * in each. Copilot's table is in credits with `{ "USD": 0.01 }`, so every
   * Copilot cost is shown in credits and in dollars.
   */
  alsoIn?: Record<string, number>;
  /**
   * True when the provider does not bill this usage per token (Codex under a
   * ChatGPT plan): every cost from the table is notional (GLOSSARY), shown
   * as such and never added to a real cost.
   */
  notional?: boolean;
  notes?: string[];
  models: Record<string, ModelPrice>;
};

/** The price that was applied to a turn. Recorded with it, so the cost can be recomputed. */
export type AppliedPrice = {
  unit: string;
  perTokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** As in the price table; absent when the table has none. */
  alsoIn?: Record<string, number>;
  /** Present when the table's prices are notional. */
  notional?: true;
};

/** The tables shipped with Quartermaster, one per provider. Imported so a compiled executable carries them. */
const BUILT_IN: Record<string, PriceTable> = {
  anthropic: anthropicPrices,
  copilot: copilotPrices,
  codex: codexPrices,
};

/** The providers that have a built-in price table. */
export function priceTableProviders(): string[] {
  return Object.keys(BUILT_IN);
}

/** Where a user's own table for a provider lives: `<Quartermaster home>/prices/<provider>.json`. */
export function userPriceTablePath(provider: string): string {
  return join(qmHome(), "prices", `${provider}.json`);
}

/**
 * The price table for a provider: the built-in one, with any models from the
 * user's own file replacing the built-in rows one by one.
 */
export function loadPriceTable(provider: string): PriceTable {
  const builtIn = BUILT_IN[provider];
  const table: PriceTable = builtIn
    ? { ...builtIn, models: { ...builtIn.models } }
    : { provider, unit: "USD", perTokens: 1_000_000, models: {} };

  // The Quartermaster home folder first, then (compiled) the folder the executable is in.
  const path = dataOverridePaths(`prices/${provider}.json`).find((candidate) => existsSync(candidate));
  if (!path) return table;
  let user: Partial<PriceTable>;
  try {
    user = JSON.parse(readFileSync(path, "utf8")) as Partial<PriceTable>;
  } catch (error) {
    throw new Error(`the price table ${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (user.unit) table.unit = user.unit;
  if (user.perTokens) table.perTokens = user.perTokens;
  if (user.alsoIn) table.alsoIn = user.alsoIn;
  if (typeof user.notional === "boolean") table.notional = user.notional;
  for (const [model, row] of Object.entries(user.models ?? {})) {
    if (row?.nextRate === undefined) continue;
    const from = row.nextRate?.from;
    const date = new Date(from);
    if (typeof from !== "string" || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== from) {
      throw new Error(`Invalid nextRate.from for ${model} in ${path}. Use YYYY-MM-DD.`);
    }
  }
  Object.assign(table.models, user.models ?? {});
  return table;
}

/** The price of a model, or `undefined` when the table has no complete price for it. */
export function priceFor(table: PriceTable, model: string, date = new Date().toISOString().slice(0, 10)): AppliedPrice | undefined {
  const row = table.models[model];
  if (!row) return undefined;
  const { input, output, cacheRead, cacheWrite } = row.nextRate && date >= row.nextRate.from ? row.nextRate : row;
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return undefined;
  return {
    unit: table.unit,
    perTokens: table.perTokens,
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(table.alsoIn && Object.keys(table.alsoIn).length > 0 ? { alsoIn: { ...table.alsoIn } } : {}),
    ...(table.notional ? { notional: true as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// Usage and cost
// ---------------------------------------------------------------------------

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };

/**
 * A cost figure. It never travels without its provider and unit. `alsoIn`
 * gives the same cost in other units from the same provider's table (a
 * Copilot cost in credits, also in dollars); it is the same money shown
 * twice, never an amount to add. Records written before it existed lack it.
 * `notional` marks a cost worked out from published prices for usage that
 * was not billed per token (Codex under a ChatGPT plan); it is never added
 * to a cost without it.
 */
export type Cost = { provider: string; unit: string; amount: number; alsoIn?: { unit: string; amount: number }[]; notional?: true };

/** The `turn_usage` event of the session record: everything printed after a turn. */
export type TurnUsage = {
  /** Turn number in the session, from 1. */
  turn: number;
  provider: string;
  model: string;
  /** Requests in the turn that got a response. Failed requests are not counted. */
  requests: number;
  /** True when at least one response carried no usage and was counted locally. */
  countedLocally: boolean;
  /**
   * Present, and false, only when a response carried token counts but no
   * cached-token count: its cached reads (if any) are inside `input`, and the
   * cost prices them as input. Absent means the cache figures were reported,
   * or (in records before this field) were assumed to be.
   */
  cacheReported?: false;
  /** Summed over all requests in the turn. */
  tokens: Tokens;
  /** The price applied, or null when the model is not in the price table. */
  price: AppliedPrice | null;
  /** Null when the price is unknown. Never zero as a stand-in. */
  cost: Cost | null;
  /** Set when it is no turn but a request made after one for its own purpose (`suggestion`, ADR-0033): `turn` is the turn it followed. */
  aside?: string;
  /** Present, and true, when the turn's cost is notional (the provider's table says so). */
  notional?: true;
  /** Context in use after the turn's last request, and the model's limit when known. */
  context: { tokens: number; limit: number | null; countedLocally?: boolean };
  /**
   * Present, and true, when qm stopped during the turn and the figures were
   * worked out at recovery from the turn's recorded messages. A request
   * whose reply was never recorded is not counted.
   */
  recovered?: true;
};

export type SessionTotal = {
  turns: number;
  tokens: Tokens;
  /** Turns in which at least one request got a response. Only these are priced. */
  responded: number;
  /**
   * The responding turns' costs added into one. Null when any responding
   * turn's price is unknown, when no turn got a response, or when the costs
   * cannot be added into one (`costs` then holds them).
   */
  cost: Cost | null;
  /**
   * Present only when `cost` is null and some responding turn is priced: the
   * priced turns' costs added within each provider, unit and real or notional
   * cost, one entry each, in the order first seen. A session that switched
   * provider (ADR-0018) has one per provider. Absent in a session whose costs
   * add into one, so such a total reads as it always has.
   */
  costs?: Cost[];
  /**
   * Present only with `costs`, when some responding turn's price is unknown:
   * those turns' providers, in the order first seen. `costs` is then only the
   * known part of the total, never the whole of it.
   */
  unpriced?: string[];
  /**
   * Present when some responding turn's price is unknown (milestone twelve, ticket 04): how
   * many such turns, per provider, in the order first seen. Such turns are in no figure.
   */
  unknownTurns?: UnknownTurns;
  countedLocally: boolean;
  /** True when any turn's cache figures were not reported. */
  cacheUnreported: boolean;
};

export function costOf(tokens: Tokens, price: AppliedPrice, provider: string): Cost {
  const amount =
    (tokens.input * price.input + tokens.output * price.output + tokens.cacheRead * price.cacheRead + tokens.cacheWrite * price.cacheWrite) /
    price.perTokens;
  const alsoIn = Object.entries(price.alsoIn ?? {}).map(([unit, rate]) => ({ unit, amount: amount * rate }));
  return { provider, unit: price.unit, amount, ...(alsoIn.length > 0 ? { alsoIn } : {}), ...(price.notional ? { notional: true as const } : {}) };
}

/**
 * Two costs added, or null when they cannot be: a different provider or
 * unit, or one notional and the other real. Each `alsoIn` unit is added too,
 * and kept only when both costs carry it.
 */
export function addCosts(a: Cost, b: Cost): Cost | null {
  if (a.provider !== b.provider || a.unit !== b.unit || Boolean(a.notional) !== Boolean(b.notional)) return null;
  const alsoIn = (a.alsoIn ?? []).flatMap((x) => {
    const y = b.alsoIn?.find((other) => other.unit === x.unit);
    return y ? [{ unit: x.unit, amount: x.amount + y.amount }] : [];
  });
  return {
    provider: a.provider,
    unit: a.unit,
    amount: a.amount + b.amount,
    ...(alsoIn.length > 0 ? { alsoIn } : {}),
    ...(a.notional ? { notional: true as const } : {}),
  };
}

/**
 * Costs added wherever they can be: one entry per provider, unit and real or
 * notional cost, in the order first seen. Costs in different entries are
 * never added.
 */
export function groupCosts(costs: readonly Cost[]): Cost[] {
  const groups: Cost[] = [];
  for (const cost of costs) {
    const at = groups.findIndex((group) => addCosts(group, cost) !== null);
    if (at === -1) groups.push({ ...cost });
    else groups[at] = addCosts(groups[at]!, cost)!;
  }
  return groups;
}

/**
 * The running total of one session, from its `turn_usage` events alone. A
 * session may switch model and provider between turns (ADR-0018), so its
 * turns' costs are added within each provider and unit and kept apart across
 * them, never added into a single figure.
 */
export function sessionTotal(turns: readonly TurnUsage[]): SessionTotal {
  const tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const turn of turns) addTokens(tokens, turn.tokens);
  // A turn with no response (a rejection) has nothing to price: it neither
  // prices nor unprices the session. Older records gave such turns a zero
  // cost, so they are judged by their request count, not their cost.
  const responding = turns.filter(respondedTo);
  const groups = groupCosts(responding.flatMap((turn) => (turn.cost ? [turn.cost] : [])));
  const unpriced = [...new Set(responding.filter((turn) => !turn.cost).map((turn) => turn.provider))];
  // `cost` keeps the meaning it had before switching: set only when every
  // responding turn is priced and all of them add into one.
  const cost = unpriced.length === 0 && groups.length === 1 ? groups[0]! : null;
  const unknownTurns: UnknownTurns = {};
  for (const turn of responding) if (!turn.cost) unknownTurns[turn.provider] = (unknownTurns[turn.provider] ?? 0) + 1;
  return {
    turns: turns.filter((turn) => !turn.aside).length,
    responded: responding.length,
    tokens,
    cost,
    ...(!cost && groups.length > 0 ? { costs: groups, ...(unpriced.length > 0 ? { unpriced } : {}) } : {}),
    ...(unpriced.length > 0 ? { unknownTurns } : {}),
    countedLocally: turns.some((t) => t.countedLocally),
    cacheUnreported: turns.some((t) => t.cacheReported === false),
  };
}

/**
 * A session total that is not one cost, as its parts side by side: each
 * part as `formatCost` writes it, joined by ` + `, then ` + 2 turns at unknown prices (<providers>)` when
 * some turns' price is unknown (ticket 04: never left out unsaid). A part also given
 * in another unit is bracketed, so its ` = ` is not read across the ` + `.
 * The session's marks go inside every part's labels. Undefined when the
 * total has no `costs`.
 */
export function formatCostParts(total: SessionTotal): string | undefined {
  if (!total.costs) return undefined;
  const several = total.costs.length + (total.unpriced?.length ?? 0) > 1;
  const parts = total.costs.map((cost) => {
    const text = formatCost(cost, total.countedLocally, total.cacheUnreported);
    return several && cost.alsoIn?.length ? `[${text}]` : text;
  });
  return withUnknown(parts.join(" + "), total.unknownTurns ?? Object.fromEntries((total.unpriced ?? []).map((p) => [p, 1])));
}

/** True when at least one request of the turn got a response. */
export function respondedTo(turn: Pick<TurnUsage, "requests">): boolean {
  return turn.requests > 0;
}

function addTokens(total: Tokens, more: Tokens): void {
  total.input += more.input;
  total.output += more.output;
  total.cacheRead += more.cacheRead;
  total.cacheWrite += more.cacheWrite;
}

// ---------------------------------------------------------------------------
// Counting locally
// ---------------------------------------------------------------------------

/**
 * A local token count for when the provider reports none: one token per four
 * characters, rounded up. It is an approximation, which is why every figure
 * derived from it is marked "counted locally".
 */
export function countTokensLocally(characters: number): number {
  return estimate(characters);
}

/** Text and structured content, with a planning allowance for images unless measuring text alone. */
export function messageCharacters(message: unknown, imageTokens = IMAGE_TOKENS): number {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let characters = 0;
  for (const block of content as Array<Record<string, unknown>>) {
    if (block.type === "text" && typeof block.text === "string") characters += block.text.length;
    else if (block.type === "thinking" && typeof block.thinking === "string") characters += block.thinking.length;
    else if (block.type === "image") characters += imageTokens * 4;
    else characters += JSON.stringify(block).length;
  }
  return characters;
}

/**
 * The tokens to count for one response, from what the provider reported and
 * a local count of the same request (`local`: its prompt and the reply text
 * that arrived). `failed` is true when the reply was cut off (Ctrl+C or a
 * dropped stream) or ended in an error; such a response has some content,
 * or it would not get here.
 *
 * The cases seen on real providers:
 *   - A complete reply always carries usage: trust it as reported.
 *   - Copilot and Codex send usage only in the last chunk, so a cut-off reply
 *     reports nothing at all (all four fields 0).
 *   - Anthropic sends input and cache figures in `message_start` and the
 *     output count only at the end, so a cut-off reply reports real input
 *     and cache figures but 0 output, although reply text arrived.
 *
 * `countedLocally` must be true whenever any figure came from `local`: it
 * marks the turn, the session total and the context share.
 */
export function fillInUsage(reported: Tokens, local: Tokens, failed: boolean): { tokens: Tokens; countedLocally: boolean } {
  const hasUsage = reported.input + reported.output + reported.cacheRead + reported.cacheWrite > 0;
  if (!hasUsage) return { tokens: local, countedLocally: true };
  // A reported 0 output is only suspect when the reply was cut off and text arrived.
  if (failed && reported.output === 0 && local.output > 0) {
    return { tokens: { ...reported, output: local.output }, countedLocally: true };
  }
  return { tokens: reported, countedLocally: false };
}

// ---------------------------------------------------------------------------
// The meter
// ---------------------------------------------------------------------------

/** What the meter reads from a message. Pi's messages fit; so does anything shaped like them. */
export type MeteredMessage = {
  role: string;
  content?: unknown;
  stopReason?: string;
  usage?: Partial<Tokens>;
};

export type MeterOptions = {
  provider: string;
  model: string;
  /** Sent with every request, so counted when counting locally. */
  systemPrompt: string;
  tools: readonly unknown[];
  /**
   * A context limit known from the provider at runtime (Copilot's model
   * listing). When given it wins over the price table's `contextLimit`.
   */
  contextLimit?: number;
};

/**
 * Meters one session. The runner tells it when a turn starts, shows it every
 * message of the turn as it completes, and asks for the turn's figures at the end.
 */
export class UsageMeter {
  readonly turns: TurnUsage[] = [];
  private table: PriceTable;
  private price: AppliedPrice | undefined;
  get appliedPrice(): AppliedPrice | undefined { return this.price; }
  /** The model's context limit in tokens; null when unknown. Changes with the model (`switchTo`). */
  contextLimit: number | null;
  /** Characters sent with every request: the system prompt and tool definitions. */
  private fixedCharacters: number;
  /** Characters of every message that the next request would carry. */
  private contextCharacters = 0;
  private context = { tokens: 0, countedLocally: false };
  private current: { tokens: Tokens; requests: number; countedLocally: boolean; cacheUnreported: boolean } | undefined;

  constructor(private options: MeterOptions) {
    const table = this.table = loadPriceTable(options.provider);
    this.price = priceFor(table, options.model);
    this.contextLimit = options.contextLimit ?? table.models[options.model]?.contextLimit ?? null;
    this.fixedCharacters = fixedCharacters(options.systemPrompt, options.tools);
  }

  updatePrompt(prompt: string) {
    this.fixedCharacters = fixedCharacters(prompt, this.options.tools);
  }

  /** Reprice future turns only. Load first so invalid tables leave the meter intact. */
  switchTo(to: { provider: string; model: string; contextLimit?: number }): void {
    const table = this.table = loadPriceTable(to.provider);
    this.price = priceFor(table, to.model);
    this.contextLimit = to.contextLimit ?? table.models[to.model]?.contextLimit ?? null;
    this.options = { ...this.options, provider: to.provider, model: to.model, ...(to.contextLimit !== undefined ? { contextLimit: to.contextLimit } : {}) };
  }

  /**
   * A continued session's turns before the break, as its record's
   * `turn_usage` events give them: the next turn is numbered after them and
   * the session's total sums across the break.
   */
  carryOn(turns: readonly TurnUsage[]): void {
    this.turns.push(...turns);
  }

  /** Begin a turn. `history` is every message already in the session before it. */
  startTurn(history: readonly unknown[]): void {
    this.price = priceFor(this.table, this.options.model);
    this.sentHistory(history);
    this.current = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, requests: 0, countedLocally: false, cacheUnreported: false };
  }

  /**
   * What a response of the turn said about usage, read from the wire. A
   * response with token counts but no cached-token count marks the turn's
   * cache figures as not reported. One with no counts at all is counted
   * locally already (see `observe`).
   */
  noteResponse(scan: { usage: boolean; cachedTokens: boolean }): void {
    if (this.current && scan.usage && !scan.cachedTokens) this.current.cacheUnreported = true;
  }

  /** Rebase the missing-usage fallback on the actual masked or summarised history. */
  sentHistory(history: readonly unknown[]): void {
    this.contextCharacters = history.reduce<number>((sum, message) => sum + messageCharacters(message), 0);
  }

  /** Show the meter one completed message of the turn, in order: user, assistant or tool result. */
  observe(message: MeteredMessage): number | undefined {
    const turn = this.current;
    if (!turn) return;
    const before = this.contextCharacters;
    this.contextCharacters += messageCharacters(message);
    if (message.role !== "assistant") return;

    const reported: Tokens = {
      input: message.usage?.input ?? 0,
      output: message.usage?.output ?? 0,
      cacheRead: message.usage?.cacheRead ?? 0,
      cacheWrite: message.usage?.cacheWrite ?? 0,
    };
    const hasUsage = reported.input + reported.output + reported.cacheRead + reported.cacheWrite > 0;
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    // A failed request with no usage and no content got no response worth
    // counting; nothing is made up for it. One cut off after content began
    // (Ctrl+C, a dropped stream) was read and partly answered by the
    // provider, whose usage chunk never came: it is counted locally below.
    if (!hasUsage && failed && this.contextCharacters === before) return;

    const local: Tokens = {
      input: countTokensLocally(this.fixedCharacters + before),
      output: countTokensLocally(this.contextCharacters - before),
      cacheRead: 0,
      cacheWrite: 0,
    };
    const { tokens, countedLocally } = fillInUsage(reported, local, failed);
    if (countedLocally) turn.countedLocally = true;
    addTokens(turn.tokens, tokens);
    turn.requests += 1;
    // What the next request will carry: everything this one read, plus its reply.
    this.context = { tokens: tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output, countedLocally };
    return this.context.tokens;
  }

  /**
   * The reply to a request a tool made of its own (a web search): its tokens count in the turn, but it
   * is no part of the context the next request carries. Returns the tokens counted, as `observe` does.
   */
  observeAside(sentCharacters: number, message: MeteredMessage): number | undefined {
    const turn = this.current;
    if (!turn) return;
    const reported: Tokens = {
      input: message.usage?.input ?? 0,
      output: message.usage?.output ?? 0,
      cacheRead: message.usage?.cacheRead ?? 0,
      cacheWrite: message.usage?.cacheWrite ?? 0,
    };
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    const answered = messageCharacters(message);
    if (reported.input + reported.output + reported.cacheRead + reported.cacheWrite === 0 && failed && answered === 0) return;
    const local: Tokens = { input: countTokensLocally(sentCharacters), output: countTokensLocally(answered), cacheRead: 0, cacheWrite: 0 };
    const { tokens, countedLocally } = fillInUsage(reported, local, failed);
    if (countedLocally) turn.countedLocally = true;
    addTokens(turn.tokens, tokens);
    turn.requests += 1;
    return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  }

  /**
   * The running turn's figures so far: its tokens over every response read, and the
   * context the next request will carry. Undefined outside a turn (milestone six).
   */
  progress(): { turn: Tokens; context: { tokens: number; limit: number | null; countedLocally?: boolean } } | undefined {
    const turn = this.current;
    if (!turn) return undefined;
    return {
      turn: { ...turn.tokens },
      context: { tokens: this.context.tokens, limit: this.contextLimit, ...(this.context.countedLocally ? { countedLocally: true } : {}) },
    };
  }

  /** Close the turn and return its figures, ready to be recorded and printed. `aside`: it was no turn, but a request after one. */
  endTurn(aside?: string): TurnUsage {
    const turn = this.current ?? { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, requests: 0, countedLocally: false, cacheUnreported: false };
    this.current = undefined;
    const usage = aside ? { ...this.usageOf(turn), turn: this.turnsDone, aside } : this.usageOf(turn);
    this.turns.push(usage);
    return usage;
  }

  /**
   * The running turn's figures so far, as its `turn_usage` would give them if it ended now (milestone twelve,
   * ticket 03: a budget counts a long turn before it ends). Undefined outside a turn or before its first response.
   */
  provisional(): TurnUsage | undefined {
    const turn = this.current;
    if (!turn || turn.requests === 0) return undefined;
    return this.usageOf({ ...turn, tokens: { ...turn.tokens } });
  }

  /** Turns closed, not counting requests made after one. */
  private get turnsDone(): number {
    return this.turns.filter((turn) => !turn.aside).length;
  }

  private usageOf(turn: { tokens: Tokens; requests: number; countedLocally: boolean; cacheUnreported: boolean }): TurnUsage {
    return {
      turn: this.turnsDone + 1,
      provider: this.options.provider,
      model: this.options.model,
      requests: turn.requests,
      countedLocally: turn.countedLocally,
      ...(turn.cacheUnreported ? { cacheReported: false as const } : {}),
      tokens: turn.tokens,
      price: this.price ?? null,
      // A turn with no response has no cost, not a zero one.
      cost: this.price && turn.requests > 0 ? costOf(turn.tokens, this.price, this.options.provider) : null,
      ...(this.price?.notional ? { notional: true as const } : {}),
      context: { tokens: this.context.tokens, limit: this.contextLimit, ...(this.context.countedLocally ? { countedLocally: true } : {}) },
    };
  }

  total(): SessionTotal {
    return sessionTotal(this.turns);
  }
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

const count = (n: number) => n.toLocaleString("en-US");

/**
 * A cost with its provider and unit, for example `$0.008655 (anthropic, USD)`,
 * or `0.865500 (copilot, credits) = $0.008655 (copilot, USD)` when the same
 * cost is also given in another unit, or `$0.012500 (codex, USD, notional)`
 * for a notional cost. Marks go inside every label.
 */
export function formatCost(cost: Cost, countedLocally = false, cacheUnreported = false): string {
  const marks = `${cost.notional ? ", notional" : ""}${countedLocally ? ", counted locally" : ""}${cacheUnreported ? ", cached tokens not reported" : ""}`;
  const one = (unit: string, amount: number) =>
    `${unit === "USD" ? `$${amount.toFixed(6)}` : amount.toFixed(6)} (${cost.provider}, ${unit}${marks})`;
  return [one(cost.unit, cost.amount), ...(cost.alsoIn ?? []).map((x) => one(x.unit, x.amount))].join(" = ");
}

/** The lines printed after a turn. Built only from the recorded figures. */
export function formatTurnUsage(turn: TurnUsage, total: SessionTotal): string {
  const t = turn.tokens;
  const unreported = turn.cacheReported === false;
  const tokenNotes = [
    ...(turn.countedLocally ? ["counted locally"] : []),
    ...(unreported ? ["cached tokens not reported, so any are counted as input"] : []),
  ];
  const lines = [
    `turn ${turn.turn} tokens: ${count(t.input)} input, ${count(t.output)} output, ${count(t.cacheRead)} cached-read, ${count(t.cacheWrite)} cache-write` +
      (tokenNotes.length > 0 ? ` (${tokenNotes.join("; ")})` : ""),
    `turn ${turn.turn} cost: ` +
      (!respondedTo(turn)
        ? "none (no response)"
        : turn.cost
          ? formatCost(turn.cost, turn.countedLocally, unreported)
          : unknownCostText(turn.provider, turn.model)),
    `session cost: ` +
      (total.cost
        ? formatCost(total.cost, total.countedLocally, total.cacheUnreported)
        : total.costs
          ? formatCostParts(total)!
          : total.responded === 0
            ? "no usage"
            : (withUnknown(undefined, total.unknownTurns) ?? unknownCostText(turn.provider))) +
      ` over ${total.turns} ${total.turns === 1 ? "turn" : "turns"}`,
  ];
  const { tokens, limit, countedLocally } = turn.context;
  if (limit) {
    const share = ((tokens / limit) * 100).toFixed(1);
    lines.push(`context: ${count(tokens)} of ${count(limit)} tokens (${share}%${countedLocally ? ", counted locally" : ""})`);
  } else {
    lines.push(`context: ${count(tokens)} tokens (limit unknown for ${turn.model}${countedLocally ? "; counted locally" : ""})`);
  }
  return lines.join("\n") + "\n";
}
