import { applyMasks, chooseBatch, estimateRequest, maskItems, maskThreshold, type Masking } from "./masking.ts";
import { applySummary, chooseSummary, type Summary, type Summarising } from "./summary.ts";

export type PlanInput = {
  messages: readonly unknown[];
  masks: ReadonlyMap<string, string>;
  summary: Summary | null;
  fixedChars: number;
  limit: number;
  model?: string;
  provider?: string;
};

/** Use identical pre-dispatch sizing and cache evidence in the runner and replay. */
export function planMasks(input: PlanInput, masking: Masking) {
  const { messages, masks, summary, fixedChars, limit } = input;
  const visible = applySummary(messages, summary);
  const tokens = estimateRequest(applyMasks(visible, masks), fixedChars);
  if (tokens <= maskThreshold(masking, limit)) return null;
  const items = maskItems(visible, true);
  const last = visible.findLast(m => (m as { role?: string }).role === "assistant") as
    { model?: string; provider?: string; usage?: { input: number; cacheRead: number; cacheWrite: number }; stopReason?: string } | undefined;
  // Pi records the wire provider on replies. Model switches record the Quartermaster name.
  const wire = input.provider === "codex" ? "openai-codex" : input.provider === "copilot" ? "github-copilot" : input.provider;
  const cache = last && last.model === input.model && (last.provider === input.provider || last.provider === wire) &&
    last.stopReason !== "error" && last.stopReason !== "aborted" ? last.usage : undefined;
  const batch = chooseBatch(items, new Set(masks.keys()), { tokens, limit, masking, cache });
  if (!batch) return null;
  const ids = new Set(batch.toolCallIds);
  const lines = new Map(items.filter(item => ids.has(item.id)).map(item => [item.id, item.mask!]));
  return { ...batch, tokens, lines };
}

export function planSummary(input: PlanInput, summarising: Summarising) {
  const sent = applyMasks(input.messages, input.masks);
  const tokens = estimateRequest(applySummary(sent, input.summary), input.fixedChars);
  const batch = chooseSummary(sent, input.summary, { tokens, limit: input.limit, summarising });
  return batch ? { ...batch, tokens } : null;
}
