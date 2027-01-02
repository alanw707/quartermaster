/**
 * The providers Quartermaster knows, by name, with nothing of Pi's provider
 * layer: settings, model roles and the command line's usage text read these
 * without loading the gateway (`gateway.ts` re-exports them).
 */
export const PROVIDER_LABEL: Record<string, string> = { openrouter: "OpenRouter", opencode: "OpenCode Zen", "opencode-go": "OpenCode Go", anthropic: "Anthropic", copilot: "Copilot", codex: "Codex" };
export const COPILOT = "copilot";
export const CODEX = "codex";

export const PROVIDERS = ["anthropic", COPILOT, CODEX, "openrouter", "opencode", "opencode-go"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** Providers that are logged in to by storing an API key (`qm login <provider>` reads one). */
export const API_KEY_PROVIDERS = ["anthropic", "openrouter", "opencode", "opencode-go"] as const;

export function isProvider(name: string): name is ProviderName {
  return (PROVIDERS as readonly string[]).includes(name);
}

export function isApiKeyProvider(name: string): name is (typeof API_KEY_PROVIDERS)[number] {
  return (API_KEY_PROVIDERS as readonly string[]).includes(name);
}
