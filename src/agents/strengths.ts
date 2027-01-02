import { isProvider, type ProviderName } from "../providers.ts";
export const STRENGTHS = ["fast", "standard", "strong"] as const;
export type Strength = (typeof STRENGTHS)[number];
export type StrengthOverrides = Partial<Record<ProviderName, Partial<Record<Strength, string[]>>>>;
export type Rankings = Record<ProviderName, Record<Strength, string[]>>;
export const rankings: Rankings = {
  // Keep the selected model unless the user ranks these account-specific catalogues.
  openrouter: { fast: [], standard: [], strong: [] },
  opencode: { fast: [], standard: [], strong: [] },
  "opencode-go": { fast: [], standard: [], strong: [] },
  codex: { fast: ["gpt-6-luna", "gpt-5.6-luna"], standard: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra"], strong: ["gpt-6.3-astra", "gpt-6.2-astra"] },
  anthropic: { fast: ["claude-haiku-4-5", "claude-haiku-4-5-20251001"], standard: ["claude-sonnet-4-6", "claude-sonnet-4-5"], strong: ["claude-opus-4-7", "claude-opus-4-6"] },
  copilot: { fast: ["gpt-5.4-nano", "claude-haiku-4.5", "mai-code-2-flash"], standard: ["claude-sonnet-4.6", "mai-code-2", "gpt-5.3-codex"], strong: ["claude-sonnet-5.5", "claude-sonnet-5", "gpt-5.3-codex"] },
};

export function rankingProblem(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "needs a provider map";
  for (const [provider, groups] of Object.entries(value)) {
    if (!isProvider(provider) || !groups || typeof groups !== "object" || Array.isArray(groups)) return "needs a strength map for each known provider";
    for (const [strength, ids] of Object.entries(groups)) {
      if (!Object.hasOwn(rankings[provider], strength) || !Array.isArray(ids) || !ids.every(id => typeof id === "string" && id.trim())) return "needs a model list for fast, standard or strong";
    }
  }
}
