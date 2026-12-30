import { planMasks, planSummary, type PlanInput } from "./strategy.ts";
import { applyMasks, masksInForce, recordedMasking, repeatedResults, type Masking } from "./masking.ts";
import { applySummary, isMessageEvent, recordedSummarising, summaryInForce, type Summary, type Summarising } from "./summary.ts";
import { fixedCharacters } from "./size.ts";
import { cappedLimit } from "../handoff-settings.ts";
import { modelInEffect } from "../model-switch.ts";
import { conversationRequests } from "../requests.ts";
import type { SessionEvent } from "../record.ts";

/**
 * Context planning (ADR-0020, ADR-0028): which old tool outputs go as references, which go as
 * repeats of an identical result still in view, and which older messages go as one summary.
 * One planner makes these decisions for the runner, before each request, and for `qm replay`,
 * which walks a record request by request with the same planner, so a replay reproduces the
 * decisions a live session made (`reproducePlan`). The planner decides and keeps the masks and
 * summary in force; recording each decision is the caller's.
 */

/** What a session plans with, fixed for the session. */
export type ContextPolicy = {
  masking: Masking | null;
  summarising: Summarising | null;
  /** Repeat masking: masking on and the `adaptive` preview rule in the session's rules. */
  repeats: boolean;
  /** The `evidence` preview rule is in the session's rules: repeats are judged as it judges them. */
  evidence: boolean;
};

/** The policy a session's preview rules and settings give. */
export function contextPolicy(masking: Masking | null, summarising: Summarising | null, previewRules: readonly string[]): ContextPolicy {
  return { masking, summarising, repeats: masking !== null && (previewRules.includes("adaptive") || previewRules.includes("maximum-adaptive")), evidence: previewRules.includes("evidence") };
}

/** How a request is measured: the system prompt and tool definitions' characters, and the capped limit (null when unknown). */
export type PlanSizing = { fixedChars: number; limit: number | null; provider?: string; model?: string };

type MaskBatch = NonNullable<ReturnType<typeof planMasks>>;
type SummaryBatch = NonNullable<ReturnType<typeof planSummary>>;

/** One decision, in the order it was made. Each is recorded by the runner before the request it changes. */
export type ContextDecision =
  | { rule: "mask"; batch: MaskBatch }
  | { rule: "summarise"; batch: SummaryBatch }
  | { rule: "repeat"; lines: Map<string, string> };

/** The masks and summary in force. */
export type PlanState = { masks: Map<string, string>; summary: Summary | null };

/**
 * The decisions before one request whose messages (as the conversation has them, nothing masked) are
 * `messages`, made in the runner's order: a masking batch, then a summary, then repeats. Each is applied
 * to `state` as it is made, so a later one sees it.
 */
export function decideContext(state: PlanState, messages: readonly unknown[], sizing: PlanSizing, policy: ContextPolicy): ContextDecision[] {
  const decisions: ContextDecision[] = [];
  const { limit } = sizing;
  // The masks are the state's own map, so the summary is planned with this request's batch applied.
  const plan: PlanInput = { messages, masks: state.masks, summary: state.summary, fixedChars: sizing.fixedChars,
    limit: limit ?? 0, provider: sizing.provider, model: sizing.model };
  if (policy.masking && limit) {
    const batch = planMasks(plan, policy.masking);
    if (batch) {
      for (const [id, line] of batch.lines) state.masks.set(id, line);
      decisions.push({ rule: "mask", batch });
    }
  }
  if (policy.summarising && limit) {
    const batch = planSummary(plan, policy.summarising);
    if (batch) {
      state.summary = { messages: batch.messages, text: batch.text };
      decisions.push({ rule: "summarise", batch });
    }
  }
  if (policy.repeats) {
    const lines = repeatedResults(applySummary(messages, state.summary), state.masks, policy.evidence);
    if (lines.size) {
      for (const [id, line] of lines) state.masks.set(id, line);
      decisions.push({ rule: "repeat", lines });
    }
  }
  return decisions;
}

/** A session's context planner: its policy, and the masks and summary in force. */
export class ContextPlanner implements PlanState {
  readonly masks = new Map<string, string>();
  summary: Summary | null = null;

  constructor(readonly policy: ContextPolicy) {}

  /** Plans by size at all: masking or summaries on. */
  get sized(): boolean {
    return this.policy.masking !== null || this.policy.summarising !== null;
  }

  /** Pick up where a recorded session left off: its masks and summary in force. */
  resume(events: readonly SessionEvent[]): void {
    for (const [id, text] of masksInForce(events)) this.masks.set(id, text);
    this.summary = summaryInForce(events);
  }

  /** The decisions before the next request, applied here. */
  plan(messages: readonly unknown[], sizing: PlanSizing): ContextDecision[] {
    return decideContext(this, messages, sizing, this.policy);
  }

  /** `messages` as they are sent: masks applied, then the summary. */
  sent<T>(messages: readonly T[]): T[] {
    return applySummary(applyMasks(messages, this.masks), this.summary);
  }
}

/** One decision as the record has it, or as the planner reproduces it: the request it came before and what it covered. */
export type PlanStep = { beforeRequest: number; rule: "mask" | "summarise" | "repeat"; toolCallIds?: string[]; messages?: number };

const stepOf = (beforeRequest: number, decision: ContextDecision): PlanStep =>
  decision.rule === "mask" ? { beforeRequest, rule: "mask", toolCallIds: decision.batch.toolCallIds }
    : decision.rule === "summarise" ? { beforeRequest, rule: "summarise", messages: decision.batch.messages }
      : { beforeRequest, rule: "repeat", toolCallIds: [...decision.lines.keys()] };

/** The policy a recorded session planned with: its `session_start`'s masking, summarising and preview rules. */
export function recordedPolicy(events: readonly SessionEvent[]): ContextPolicy {
  const start = events.find((event) => event.type === "session_start");
  const rules = Array.isArray(start?.previewRules) ? start.previewRules.filter((rule): rule is string => typeof rule === "string") : ["cap"];
  return contextPolicy(recordedMasking(start), recordedSummarising(start), rules);
}

/**
 * The decisions a recorded session made, from its `context_masked` and `history_summarised` events, and
 * the ones the planner makes walking the same record request by request with the session's policy. Each
 * decision is put against the first request recorded after it. They are equal when replay reproduces the
 * session's context plan.
 */
export function reproducePlan(events: readonly SessionEvent[], policy = recordedPolicy(events)): { recorded: PlanStep[]; reproduced: PlanStep[] } {
  const start = events.find((event) => event.type === "session_start");
  const requests = conversationRequests(events as SessionEvent[]);
  const recorded: PlanStep[] = [];
  const reproduced: PlanStep[] = [];
  if (!start || (!policy.masking && !policy.summarising && !policy.repeats)) return { recorded, reproduced };
  const contextCap = (start.settings as { contextCap?: number } | undefined)?.contextCap ?? 1;
  const tools = Array.isArray(start.tools) ? start.tools : [];
  let systemPrompt = String(start.systemPrompt ?? "");
  // The limit the runner measures against: the one the session started with or its first turn was measured against, then each model change's.
  const measured = (events.find((event) => event.type === "turn_usage" || event.type === "model_changed")?.context as { limit?: unknown } | undefined)?.limit;
  const startLimit = (start.contextLimit as { tokens?: unknown } | undefined)?.tokens;
  let window: number | null = typeof startLimit === "number" ? startLimit : typeof measured === "number" ? measured : null;
  const planner = new ContextPlanner(policy);
  const messages: unknown[] = [];
  let cursor = 0;
  let pending: SessionEvent[] = [];
  for (const request of requests) {
    while (cursor < events.length && events[cursor]!.seq < request.seq) {
      const event = events[cursor++]!;
      if (isMessageEvent(event)) messages.push(event.message);
      if (event.type === "context_masked" || event.type === "history_summarised") pending.push(event);
      if (event.type === "skills_refreshed" && typeof event.systemPrompt === "string") systemPrompt = event.systemPrompt;
      if (event.type === "model_changed") {
        const stated = (event.contextLimit as { tokens?: number } | undefined)?.tokens;
        const next = events.slice(cursor).find((e) => e.type === "turn_usage" || e.type === "model_changed");
        window = stated ?? (next?.context as { limit?: number } | undefined)?.limit ?? null;
      }
    }
    const index = Number(request.index);
    for (const event of pending) {
      if (event.type === "history_summarised") recorded.push({ beforeRequest: index, rule: "summarise", messages: Number((event.range as { messages?: number } | undefined)?.messages) });
      else recorded.push({ beforeRequest: index, rule: event.rule === "repeat" ? "repeat" : "mask", toolCallIds: (event.toolCallIds as unknown[]).map(String) });
    }
    pending = [];
    const { provider, model } = modelInEffect(events, request.seq);
    const limit = window ? cappedLimit(window, contextCap) : null;
    const sizing: PlanSizing = { fixedChars: limit && planner.sized ? fixedCharacters(systemPrompt, tools) : 0, limit, provider, model };
    for (const decision of planner.plan(messages, sizing)) reproduced.push(stepOf(index, decision));
  }
  return { recorded, reproduced };
}

/** The first request before which the planner's decisions differ from the record's; null when they agree throughout. */
export function planMismatch({ recorded, reproduced }: { recorded: PlanStep[]; reproduced: PlanStep[] }): number | null {
  const key = (step: PlanStep) => JSON.stringify([step.beforeRequest, step.rule, step.toolCallIds ?? null, step.messages ?? null]);
  for (let i = 0; i < Math.max(recorded.length, reproduced.length); i++) {
    const a = recorded[i];
    const b = reproduced[i];
    if (!a || !b || key(a) !== key(b)) return Math.min(a?.beforeRequest ?? Infinity, b?.beforeRequest ?? Infinity);
  }
  return null;
}
