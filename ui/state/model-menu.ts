/**
 * The composer's model menu (ADR-0018): every model of every provider the
 * developer is logged in to, with each one's thinking levels and context
 * windows (`GET /api/providers/:name/models`), loaded once for the page and
 * again when asked.
 */
import { signal } from "@preact/signals";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import type { ContextWindow, ModelChoice } from "./sessions.ts";

export type MenuModel = { id: string; name: string; contextWindows: ContextWindow[]; thinkingLevels: string[] };
/** One provider's models, or why they could not be listed. */
export type ProviderModels = { provider: string; models: MenuModel[]; problem?: string };

/** The providers logged in to and their models; undefined until loaded. */
export const catalogue = signal<ProviderModels[] | undefined>(undefined);
let loading: Promise<void> | undefined;

/** Load the catalogue (once; `again` to read it afresh, after a login). */
export function loadCatalogue(again = false): Promise<void> {
  if (loading && !again) return loading;
  loading = (async () => {
    let providers: { name: string; loggedIn: boolean }[] = [];
    try {
      providers = (await api("/api/providers")).providers;
    } catch (error) {
      catalogue.value = [{ provider: "providers", models: [], problem: messageOf(error) }];
      return;
    }
    catalogue.value = await Promise.all(
      providers
        .filter((p) => p.loggedIn)
        .map(async ({ name }): Promise<ProviderModels> => {
          try {
            return { provider: name, models: (await api(`/api/providers/${encodeURIComponent(name)}/models`)).models };
          } catch (error) {
            return { provider: name, models: [], problem: messageOf(error) };
          }
        }),
    );
  })();
  return loading;
}

/** A provider's name as the menu shows it. */
export const PROVIDER_LABEL: Record<string, string> = { anthropic: "Anthropic", copilot: "Copilot", codex: "Codex" };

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
