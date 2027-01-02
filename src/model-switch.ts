import type { SessionEvent } from "./record.ts";
import { isThinkingSetting, type ThinkingSetting } from "./settings.ts";
import type { ContextLimit } from "./gateway.ts";
import { readReason, reasonText, roleOf, type SwitchReason } from "./model-roles.ts";

/**
 * Switching model mid-session (ADR-0018). A session starts on the provider,
 * model, wire and context limit its `session_start` names, and the thinking
 * level of its settings; each `model_changed` event after that replaces all
 * five from the next request on:
 *
 *   model_changed { provider, model, wire, thinking, contextLimit?, reason? }
 *
 * `reason` (milestone twelve, ADR-0026) says why: `{ kind: "developer" }`, `{ kind: "role", role }`,
 * `{ kind: "fallback", from, to, role?, error }` or `{ kind: "budget" }`; a record from before has none,
 * which is the developer's. `session_start.role` names the role a session started for, if one.
 *
 * `contextLimit` is `{ tokens, source }` as on `session_start`; left out, the
 * price table's limit for the model applies. The tool set never changes
 * (ADR-0006).
 */

/** What a session runs on at a point in its record. */
export type ModelInEffect = {
  provider?: string;
  model?: string;
  wire?: string;
  contextLimit?: ContextLimit;
  /** Undefined for a record made before the `thinking` setting, whose requests sent none. */
  thinking?: ThinkingSetting;
  /** The `seq` of the `model_changed` it comes from; undefined when it is `session_start`'s. */
  changedAt?: number;
  /** Why the last `model_changed` switched; undefined for `session_start`'s and a record from before. */
  reason?: SwitchReason;
  /** The role the model is in effect for: `session_start.role`, a role switch's, or a fallback's; none after the developer's pick. */
  role?: string;
};

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function limitOf(value: unknown): ContextLimit | undefined {
  const limit = value as { tokens?: unknown; source?: unknown } | undefined;
  return typeof limit?.tokens === "number" && limit.tokens > 0 ? { tokens: limit.tokens, source: String(limit.source ?? "") } : undefined;
}

/**
 * The provider, model, wire, context limit and thinking level in effect
 * after the record's events up to `before` (a `seq`; all of them when left
 * out): `session_start`'s, replaced by the last `model_changed` before it.
 */
export function modelInEffect(events: readonly SessionEvent[], before = Infinity): ModelInEffect {
  const start = events.find((event) => event.type === "session_start");
  const startThinking = (start?.settings as { thinking?: unknown } | undefined)?.thinking;
  let current: ModelInEffect = {
    provider: text(start?.provider),
    model: text(start?.model),
    wire: text(start?.wire),
    contextLimit: limitOf(start?.contextLimit),
    thinking: isThinkingSetting(startThinking) ? startThinking : undefined,
    role: text(start?.role),
  };
  for (const event of events) {
    if (event.seq >= before) break;
    if (event.type !== "model_changed") continue;
    current = {
      provider: text(event.provider),
      model: text(event.model),
      wire: text(event.wire),
      contextLimit: limitOf(event.contextLimit),
      thinking: isThinkingSetting(event.thinking) ? event.thinking : current.thinking,
      changedAt: event.seq,
      reason: readReason(event.reason),
      role: roleOf(readReason(event.reason)),
    };
  }
  // Without undefined fields, so it reads as the record does.
  return Object.fromEntries(Object.entries(current).filter(([, value]) => value !== undefined)) as ModelInEffect;
}

/** A provider's name as the app shows it. */
const PROVIDER_LABEL: Record<string, string> = { openrouter: "OpenRouter", opencode: "OpenCode Zen", "opencode-go": "OpenCode Go", anthropic: "Anthropic", copilot: "Copilot", codex: "Codex" };

/** Tokens in short: 400k, 1M, 1.5M. */
export function shortTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

/**
 * The exchange's line for a `model_changed`: "Switched to gpt-5.5 (Codex), thinking high, 400k context", with why
 * when it was not the developer's pick: "… for the explore role", "… after a rate limit on anthropic/claude-sonnet-4-5".
 */
export function switchedText(change: { provider?: string; model?: string; thinking?: string; contextLimit?: { tokens: number }; reason?: unknown }): string {
  const provider = change.provider ? ` (${PROVIDER_LABEL[change.provider] ?? change.provider})` : "";
  const thinking = change.thinking ? `, thinking ${change.thinking}` : "";
  const context = change.contextLimit ? `, ${shortTokens(change.contextLimit.tokens)} context` : "";
  return `Switched to ${change.model ?? "?"}${provider}${thinking}${context}${reasonText(readReason(change.reason))}`;
}

/** A thinking level or context window the model does not offer, chosen as a session starts. */
export class ChoiceRefused extends Error {}

/**
 * The connection a session starts on when the developer chose a thinking
 * level or a context window for it (the new-session form, the Handoff panel):
 * the same connection with that window as its limit. Each must be one the
 * model offers, as at a switch; left out, the settings' level and the model's
 * default window apply. Throws `ChoiceRefused`.
 */
export function withStartChoice<C extends { model: { id: string }; thinkingLevels: string[]; contextWindows: ContextLimit[]; contextLimit?: ContextLimit; withContext?: (limit: ContextLimit) => C }>(
  reached: C,
  choice: { thinking?: ThinkingSetting; contextWindow?: number },
): C {
  if (choice.thinking !== undefined && !reached.thinkingLevels.includes(choice.thinking)) {
    throw new ChoiceRefused(`${reached.model.id} takes thinking ${reached.thinkingLevels.join(", ")}, not ${choice.thinking}`);
  }
  if (choice.contextWindow === undefined) return reached;
  const window = reached.contextWindows.find((each) => each.tokens === choice.contextWindow);
  if (!window) throw new ChoiceRefused(`${reached.model.id} has no context window of ${choice.contextWindow} tokens`);
  const connection = reached.withContext ? reached.withContext(window) : reached;
  return { ...connection, contextLimit: window };
}
