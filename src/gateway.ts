import { getModels, type Api, type Model } from "@mariozechner/pi-ai";
import { getCredential } from "./credentials.ts";
import { captureRequests, type SentRequest } from "./requests.ts";
import { retryRequests, type AttemptReporter } from "./retry.ts";

/**
 * The provider gateway: the only module that knows which provider is in use.
 * It wraps Pi's provider layer (ADR-0001).
 */
export const PROVIDERS = ["anthropic"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export function isProvider(name: string): name is ProviderName {
  return (PROVIDERS as readonly string[]).includes(name);
}

export function resolveModel(provider: ProviderName, modelId: string): Model<Api> {
  const known = getModels(provider).find((m) => m.id === modelId) as Model<Api> | undefined;
  // Pi's list lags behind new releases, so an unknown id is passed through
  // with conservative limits and no price, not rejected.
  const model: Model<Api> = known
    ? { ...known }
    : {
        id: modelId,
        name: modelId,
        api: "anthropic-messages",
        provider,
        baseUrl: "https://api.anthropic.com",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200_000,
        maxTokens: 8192,
      };
  const override = process.env.QM_ANTHROPIC_BASE_URL;
  if (override) model.baseUrl = override;
  return model;
}

export function apiKeyFor(provider: ProviderName): string | undefined {
  const credential = getCredential(provider);
  return credential?.kind === "api-key" ? credential.key : undefined;
}

/**
 * Report every HTTP request sent to the model's provider, before it is sent,
 * with the exact body bytes and with credentials left out (ADR-0003).
 */
export function watchRequests(
  provider: ProviderName,
  model: Model<Api>,
  listener: (request: SentRequest) => void,
  attempts?: AttemptReporter,
): void {
  captureRequests(model.baseUrl, () => [apiKeyFor(provider) ?? ""], listener);
  // Installed outside the capture, so each retry is recorded as its own request.
  if (attempts) retryRequests(model.baseUrl, attempts);
}
