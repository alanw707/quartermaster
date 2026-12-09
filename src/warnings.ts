import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { formatCost, type Cost, type TurnUsage } from "./cost.ts";
import { qmHome } from "./paths.ts";
import type { SentRequest } from "./requests.ts";

/**
 * Warnings printed after a turn, from its `turn_usage` figures: a turn that
 * cost more than a threshold, a context past a share of the window, and a
 * turn that got nothing from the provider's prompt cache. None of them stops
 * the session.
 *
 * Each warning printed is also recorded as a `warning` event:
 *
 *   { kind: "turn_cost",     turn, text, cost, threshold }
 *   { kind: "context_share", turn, text, context, threshold }
 *   { kind: "no_cache",      turn, text, prefixChange }
 */

// ---------------------------------------------------------------- settings

export type WarningSettings = {
  /** Per-turn cost threshold by unit, for example `{ USD: 0.5 }`. A unit with no entry is never warned about. */
  turnCost: Record<string, number>;
  /** Share of the context window, from 0 to 1, past which to warn. Null turns the warning off. */
  contextShare: number | null;
};

/** Copilot's 50 credits are $0.50 at $0.01 a credit, the same line as the dollar default. */
export const DEFAULT_WARNINGS: WarningSettings = { turnCost: { USD: 0.5, credits: 50 }, contextShare: 0.8 };

/** The user's config file: `<Quartermaster home>/config.json`. */
export function configPath(): string {
  return join(qmHome(), "config.json");
}

/**
 * One top-level section of the config file (`warnings`, `handoff`):
 * undefined when the file or the section is missing. `bad` makes an error
 * that names the file. Throws, naming the file, when it is not valid JSON.
 */
export function readConfigSection(name: string): { section: unknown; bad: (what: string) => Error } {
  const path = configPath();
  const bad = (what: string) => new Error(`the config file ${path} ${what}`);
  if (!existsSync(path)) return { section: undefined, bad };
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw bad(`is not valid JSON: ${(error as Error).message}`);
  }
  return { section: (config as Record<string, unknown> | null)?.[name], bad };
}

/**
 * The warning thresholds: the defaults, with any set under `warnings` in the
 * config file replacing them. Throws, naming the file, when the file cannot be used.
 */
export function loadWarningSettings(): WarningSettings {
  const settings: WarningSettings = { turnCost: { ...DEFAULT_WARNINGS.turnCost }, contextShare: DEFAULT_WARNINGS.contextShare };
  const { section: warnings, bad } = readConfigSection("warnings");
  if (warnings === undefined) return settings;
  if (typeof warnings !== "object" || warnings === null) throw bad(`has a "warnings" that is not an object`);
  const { turnCost, contextShare } = warnings as Record<string, unknown>;

  if (turnCost !== undefined) {
    if (typeof turnCost !== "object" || turnCost === null || Array.isArray(turnCost)) {
      throw bad(`has a "warnings.turnCost" that is not an object of amounts by unit, such as { "USD": 0.5 }`);
    }
    for (const [unit, amount] of Object.entries(turnCost)) {
      if (typeof amount !== "number" || !(amount >= 0)) throw bad(`has a "warnings.turnCost.${unit}" that is not an amount of zero or more`);
    }
    settings.turnCost = turnCost as Record<string, number>;
  }
  if (contextShare !== undefined) {
    if (contextShare !== null && (typeof contextShare !== "number" || !(contextShare > 0 && contextShare <= 1))) {
      throw bad(`has a "warnings.contextShare" that is not a share above 0 and at most 1, such as 0.8 for 80%, or null for none`);
    }
    settings.contextShare = contextShare;
  }
  return settings;
}

// ------------------------------------------------------------ prefix watch

type Json = any;

/** A message with the provider's cache marker taken off its content parts, since the marker moves on each request. */
function unmarked(message: Json): Json {
  if (!message || !Array.isArray(message.content)) return message;
  return { ...message, content: message.content.map((part: Json) => {
    if (!part || typeof part !== "object") return part;
    const { cache_control: _, ...rest } = part;
    return rest;
  }) };
}

/**
 * Where a request's cacheable prefix first differs from the request before
 * it, in the order the provider caches: tools, system, then messages. Null
 * when the new request repeats all of the earlier one.
 */
export function prefixChange(before: Json, after: Json): string | null {
  if (before.model !== after.model) return "the model";
  if (JSON.stringify(before.tools) !== JSON.stringify(after.tools)) return "the tool definitions";
  // `instructions` and `input` are the responses format's system prompt and messages (Codex).
  if (JSON.stringify(before.system ?? before.instructions) !== JSON.stringify(after.system ?? after.instructions)) return "the system prompt";
  const history = (body: Json): Json[] => (Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : []);
  const earlier = history(before);
  const later = history(after);
  for (let k = 0; k < earlier.length; k++) {
    if (k >= later.length) return `message ${k + 1} (no longer sent)`;
    if (JSON.stringify(unmarked(earlier[k])) !== JSON.stringify(unmarked(later[k]))) return `message ${k + 1}`;
  }
  return null;
}

// ----------------------------------------------------------------- warnings

export type Warning =
  | { kind: "turn_cost"; turn: number; text: string; cost: Cost; threshold: number }
  | { kind: "context_share"; turn: number; text: string; context: TurnUsage["context"]; threshold: number }
  | { kind: "no_cache"; turn: number; text: string; prefixChange: string | null };

const count = (n: number) => n.toLocaleString("en-US");

function formatThreshold(amount: number, unit: string): string {
  if (unit !== "USD") return `${amount} ${unit}`;
  return "$" + (Number.isInteger(Math.round(amount * 1e6) / 1e4) ? amount.toFixed(2) : String(amount));
}

/**
 * Watches one session's requests and judges each turn's usage. The runner
 * shows it every request sent, tells it when a turn starts, and asks for the
 * turn's warnings once the turn's usage is known.
 */
export class TurnWarnings {
  private last: Json | undefined;
  /** The first change to the prefix seen in the current turn's requests. */
  private change: string | null = null;

  constructor(readonly settings: WarningSettings = loadWarningSettings()) {}

  startTurn(): void {
    this.change = null;
  }

  /** Show it a request as it is sent. */
  observeRequest(request: SentRequest): void {
    if (!request.bytes) return;
    let body: Json;
    try {
      body = JSON.parse(new TextDecoder().decode(request.bytes));
    } catch {
      return;
    }
    if (!body || typeof body !== "object") return;
    if (this.last && this.change === null) this.change = prefixChange(this.last, body);
    this.last = body;
  }

  /**
   * The warnings for a finished turn, in the order they are printed. `handoff`
   * says how the turn stands to a Handoff: `next` when the automatic trigger
   * fires after it (the context warning says so rather than ask to wrap up),
   * `drafting` for the drafting turn itself, which ends the session and is not
   * warned about the context it filled.
   */
  endTurn(usage: TurnUsage, handoff?: "next" | "drafting"): Warning[] {
    const warnings: Warning[] = [];
    const { turn } = usage;

    // The cost's own unit is judged first; failing a threshold for it, any other
    // unit the same cost is given in (a Copilot cost in credits is also in USD).
    const cost = usage.cost;
    const judged = cost
      ? [{ unit: cost.unit, amount: cost.amount }, ...(cost.alsoIn ?? [])].find((x) => this.settings.turnCost[x.unit] !== undefined)
      : undefined;
    const threshold = judged ? this.settings.turnCost[judged.unit]! : undefined;
    if (cost && judged && threshold !== undefined && judged.amount > threshold) {
      warnings.push({
        kind: "turn_cost",
        turn,
        cost,
        threshold,
        text: `warning: turn ${turn} cost ${formatCost(cost, usage.countedLocally, usage.cacheReported === false)}, over the per-turn threshold of ${formatThreshold(threshold, judged.unit)}`,
      });
    }

    const share = this.settings.contextShare;
    const { tokens, limit } = usage.context;
    if (share !== null && limit && tokens / limit > share && handoff !== "drafting") {
      warnings.push({
        kind: "context_share",
        turn,
        context: usage.context,
        threshold: share,
        text:
          `warning: turn ${turn} context is ${count(tokens)} of ${count(limit)} tokens (${((tokens / limit) * 100).toFixed(1)}%` +
          `${usage.context.countedLocally ? ", counted locally" : ""}), past the ${+(share * 100).toFixed(2)}% threshold. ${handoff === "next" ? "A Handoff is drafted next." : "Time to wrap up this session."}`,
      });
    }

    // The first turn has nothing cached to read, a turn counted locally has no
    // figures to judge, and a turn whose responses gave no cached-token count
    // says nothing about the cache: its zero is "not reported", not "no hits".
    if (turn > 1 && usage.requests > 0 && !usage.countedLocally && usage.cacheReported !== false && usage.tokens.cacheRead === 0) {
      const why = this.change
        ? `The request prefix changed at ${this.change}, which discards the cache from there on.`
        : "The request prefix was unchanged, so the cache may have expired or the prefix may be shorter than the model will cache.";
      warnings.push({
        kind: "no_cache",
        turn,
        prefixChange: this.change,
        text: `notice: turn ${turn} got no cache benefit (0 cached-read tokens). ${why}`,
      });
    }
    return warnings;
  }
}
