/** Shared by all composer menus. Refresh on demand, never by polling. */
import { signal } from "@preact/signals";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import type { ContextWindow, ModelChoice } from "./sessions.ts";

export type MenuModel = { id: string; name: string; contextWindows: ContextWindow[]; thinkingLevels: string[] };
/** One provider's models, or why they could not be listed. */
export type ProviderModels = { provider: string; models: MenuModel[]; problem?: string };

/** The providers logged in to and their models; undefined until loaded. */
export const catalogue = signal<ProviderModels[] | undefined>(undefined);
export const refreshingModels = signal(false);
const FRESH_MS = 15 * 60_000;
let loadedAt = -Infinity;
let loading: Promise<void> | undefined;

/** Never reuse another account's entries or accept its late response. */
export function invalidateCatalogue(): void {
  loading = undefined;
  loadedAt = -Infinity;
  catalogue.value = undefined;
  refreshingModels.value = false;
}

export function loadCatalogue(force = false): Promise<void> {
  if (loading) return loading;
  if (!force && Date.now() - loadedAt < FRESH_MS) return Promise.resolve();
  const previous = catalogue.peek() ?? [];
  refreshingModels.value = true;
  const request = fetchCatalogue(previous, force).then(next => {
    if (loading !== request) return;
    loadedAt = next.some(group => group.problem) ? -Infinity : Date.now();
    catalogue.value = next;
  }).finally(() => {
    if (loading === request) {
      loading = undefined;
      refreshingModels.value = false;
    }
  });
  loading = request;
  return request;
}

async function fetchCatalogue(previous: ProviderModels[], force: boolean): Promise<ProviderModels[]> {
  let providers: { name: string; loggedIn: boolean }[];
  try {
    providers = (await api("/api/providers")).providers;
  } catch (error) {
    return [...previous.filter(p => p.provider !== "providers"), { provider: "providers", models: [], problem: messageOf(error) }];
  }
  return Promise.all(providers.filter(p => p.loggedIn).map(async ({ name: provider }) => {
    const cached = previous.find(p => p.provider === provider);
    if (cached && !cached.problem && !force && provider !== "copilot") return cached;
    try {
      const { models } = await api(`/api/providers/${encodeURIComponent(provider)}/models`);
      return { provider, models };
    } catch (error) {
      return { provider, models: cached?.models ?? [], problem: messageOf(error) };
    }
  }));
}

/** A provider's name as the menu shows it. */
export const PROVIDER_LABEL: Record<string, string> = { openrouter: "OpenRouter", opencode: "OpenCode Zen", "opencode-go": "OpenCode Go", anthropic: "Anthropic", copilot: "Copilot", codex: "Codex" };

/** Tokens in short: 200k, 1M. */
export function shortTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

/** A thinking level as the controls name it: "Low", "Extra high". */
export const levelName = (level: string) => (level === "xhigh" ? "Extra high" : level.charAt(0).toUpperCase() + level.slice(1));

/** A model with only one choice uses that level regardless of the session default. */
export const displayedEffort = (choice: ModelChoice) => choice.thinkingLevels.length === 1 ? choice.thinkingLevels[0]! : choice.thinking;

/** The model's name as its listing gives it, else its id. */
export function modelName(provider: string, id: string): string {
  return catalogue.value?.find((p) => p.provider === provider)?.models.find((m) => m.id === id)?.name ?? id;
}
