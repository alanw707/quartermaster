import type { StreamFn } from "@mariozechner/pi-agent-core";
import { createAssistantMessageEventStream, getModels, streamSimple, type Api, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import { COPILOT, COPILOT_HEADERS, CopilotError, copilotAccess, listCopilotModels } from "./copilot.ts";
import { CODEX, CodexError, codexAccess, codexBaseUrl, codexSecrets } from "./codex.ts";
import { getCredential } from "./credentials.ts";
import { captureRequests, type SentRequest } from "./requests.ts";
import { scanResponses, type ResponseScan } from "./response-scan.ts";
import { retryRequests, type AttemptReporter, type ProviderRetries, type Renew } from "./retry.ts";

/**
 * The provider gateway: the only module that knows which provider is in use.
 * It wraps Pi's provider layer (ADR-0001). Everything above it gets a
 * `Connection` and never asks which provider is behind it.
 */
export const PROVIDERS = ["anthropic", COPILOT, CODEX] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** Providers that are logged in to by storing an API key (`qm login <provider>` reads one). */
export const API_KEY_PROVIDERS = ["anthropic"] as const;

export function isProvider(name: string): name is ProviderName {
  return (PROVIDERS as readonly string[]).includes(name);
}

export function isApiKeyProvider(name: string): name is (typeof API_KEY_PROVIDERS)[number] {
  return (API_KEY_PROVIDERS as readonly string[]).includes(name);
}

/** A reason a session cannot start, in words for the developer. */
export class GatewayError extends Error {}

/** A context limit the provider stated at runtime, and where it came from. */
export type ContextLimit = { tokens: number; source: string };

/** What a session holds of its provider. */
export type Connection = {
  provider: ProviderName;
  model: Model<Api>;
  /** From the provider at runtime; when absent the price table's limit applies. */
  contextLimit?: ContextLimit;
  /**
   * For Pi's agent loop: gets current credentials before every request, then
   * streams. The loop's `sessionId` option (the qm session id) is passed on
   * only to a provider that keys its prompt cache on it (Codex).
   */
  stream: StreamFn;
  /**
   * Report every request before it is sent (with credentials left out), every
   * failed attempt, and what each response said about usage. `settled`
   * resolves once every response so far has been read.
   */
  watch(
    listener: (request: SentRequest) => void,
    attempts: AttemptReporter & { refused?(reason: string): void },
    responses: (scan: ResponseScan) => void,
  ): { settled(): Promise<void> };
};

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function apiKeyFor(provider: string): string | undefined {
  const credential = getCredential(provider);
  return credential?.kind === "api-key" ? credential.key : undefined;
}

function anthropicModel(modelId: string): Model<Api> {
  const known = getModels("anthropic").find((m) => m.id === modelId) as Model<Api> | undefined;
  // Pi's list lags behind new releases, so an unknown id is passed through
  // with conservative limits and no price, not rejected.
  const model: Model<Api> = known
    ? { ...known }
    : {
        id: modelId,
        name: modelId,
        api: "anthropic-messages",
        provider: "anthropic",
        baseUrl: "https://api.anthropic.com",
        reasoning: false,
        input: ["text"],
        cost: NO_COST,
        contextWindow: 200_000,
        maxTokens: 8192,
      };
  const override = process.env.QM_ANTHROPIC_BASE_URL;
  if (override) model.baseUrl = override;
  return model;
}

/**
 * A Copilot model as Pi knows it. Pi picks the wire format per model: Claude
 * models go by Anthropic messages, GPT-5 models by OpenAI responses, the rest
 * by chat completions. A model Pi does not know is sent by chat completions,
 * Copilot's chat format, with its limits from Copilot's listing.
 */
function copilotModel(modelId: string, baseUrl: string, listed: { contextWindow?: number; maxOutputTokens?: number }): Model<Api> {
  const known = getModels("github-copilot").find((m) => m.id === modelId) as Model<Api> | undefined;
  const model: Model<Api> = known
    ? { ...known }
    : {
        id: modelId,
        name: modelId,
        api: "openai-completions",
        provider: "github-copilot",
        baseUrl,
        reasoning: false,
        input: ["text"],
        cost: NO_COST,
        contextWindow: listed.contextWindow ?? 128_000,
        maxTokens: listed.maxOutputTokens ?? 8192,
        compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false },
      };
  // `provider: "github-copilot"` makes Pi add Copilot's per-request headers (X-Initiator, Openai-Intent).
  return { ...model, baseUrl, headers: { ...COPILOT_HEADERS } };
}

/**
 * A Codex model as Pi knows it, sent to `QM_CODEX_BASE_URL` (default
 * chatgpt.com/backend-api) by Pi's Codex responses provider. There is no
 * listing to check against, so an id Pi does not know is passed through with
 * Pi's usual Codex limits, as for the Anthropic API.
 */
function codexModel(modelId: string): Model<Api> {
  const known = getModels("openai-codex").find((m) => m.id === modelId) as Model<Api> | undefined;
  const model: Model<Api> = known
    ? { ...known }
    : {
        id: modelId,
        name: modelId,
        api: "openai-codex-responses",
        provider: "openai-codex",
        baseUrl: "",
        reasoning: true,
        input: ["text"],
        cost: NO_COST,
        contextWindow: 272_000,
        maxTokens: 128_000,
      };
  return { ...model, baseUrl: codexBaseUrl() };
}

/** Pi's Codex provider retries 3 times, waiting 1s, 2s and 4s. Neither can be changed. */
const PI_CODEX_RETRIES: ProviderRetries = {
  by: "pi",
  maxRetries: 3,
  baseDelayMs: 1000,
  // Pi retries 429, 500, 502, 503, 504 and errors whose text sounds passing
  // outright. Any other failure it retries only if the error does not name a
  // usage limit; one that does (e.g. a 529 with `usage_limit_reached`) ends it.
  final: (failure) => {
    const text = `${failure.errorType ?? ""} ${failure.errorCode ?? ""} ${failure.message}`;
    const piRetries = [429, 500, 502, 503, 504].includes(failure.status ?? 0) || /rate.?limit|overloaded|service.?unavailable|upstream.?connect|connection.?refused/i.test(text);
    return failure.status !== null && !piRetries && /usage_limit_reached|usage_not_included|rate_limit_exceeded/i.test(text);
  },
};

async function connectCodex(modelId: string): Promise<Connection> {
  try {
    // Checks there is a login, and renews the token now if it has lapsed.
    await codexAccess();
  } catch (error) {
    if (error instanceof CodexError) throw new GatewayError(error.message);
    throw error;
  }
  const known = getModels("openai-codex").some((m) => m.id === modelId);
  const model = codexModel(modelId);
  return connection(
    CODEX,
    model,
    {
      // Called before every request: the access token is renewed near its expiry.
      key: async (signal) => (await codexAccess({ signal })).token,
      secrets: codexSecrets,
      renew: async (signal) => ({ authorization: `Bearer ${(await codexAccess({ forceRenew: true, signal })).token}` }),
      // Plain HTTP, never Pi's default WebSocket, so every request passes the
      // recording wrapper; and the qm session id as the prompt cache key.
      streamOptions: (options) => ({ transport: "sse", sessionId: options?.sessionId }),
      providerRetries: PI_CODEX_RETRIES,
    },
    known ? { tokens: model.contextWindow, source: "Pi's Codex model table" } : undefined,
  );
}

/** An assistant message for a request that was never sent, so the loop records the failure like any other. */
function notSent(model: Model<Api>, reason: string, aborted: boolean) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...NO_COST, totalTokens: 0, cost: { ...NO_COST, total: 0 } },
    stopReason: aborted ? "aborted" : "error",
    errorMessage: reason,
    timestamp: Date.now(),
  };
  stream.push({ type: "error", reason: message.stopReason as "error" | "aborted", error: message });
  stream.end(message);
  return stream;
}

type Access = {
  /** The credential to send, current now. */
  key(signal: AbortSignal | undefined): Promise<string>;
  /** Values that must never be written to the record. */
  secrets(): string[];
  renew?: Renew;
  /** Stream options this provider needs from Pi, given the loop's own options. */
  streamOptions?(options: { sessionId?: string } | undefined): Record<string, unknown>;
  /** Set when Pi's provider retries on its own: qm then records its attempts and retries nothing itself. */
  providerRetries?: ProviderRetries;
};

function connection(provider: ProviderName, model: Model<Api>, access: Access, contextLimit?: ContextLimit): Connection {
  let attemptLog: { refused?(reason: string): void } | undefined;
  return {
    provider,
    model,
    contextLimit,
    stream: async (m, context, options) => {
      let key: string;
      try {
        key = await access.key(options?.signal);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (!options?.signal?.aborted) attemptLog?.refused?.(reason);
        return notSent(m, reason, Boolean(options?.signal?.aborted));
      }
      // The session id changes the bytes sent, so only a provider that asks for it gets it.
      return streamSimple(m, context, { ...options, sessionId: undefined, ...access.streamOptions?.(options), apiKey: key });
    },
    watch(listener, attempts, responses) {
      attemptLog = attempts;
      captureRequests(model.baseUrl, access.secrets, listener);
      // Installed outside the capture, so each retry is recorded as its own request.
      retryRequests(model.baseUrl, attempts, { renew: access.renew, providerRetries: access.providerRetries });
      // Outside the retries, so only the response handed to Pi is read.
      return scanResponses(model.baseUrl, responses);
    },
  };
}

/**
 * Everything a session needs of its provider, checked before the session
 * starts: credentials, the model, and (for Copilot) its limits from the
 * model listing. Throws `GatewayError` with advice when it cannot start.
 */
export async function connect(provider: ProviderName, modelId: string): Promise<Connection> {
  if (provider === "anthropic") {
    const key = apiKeyFor(provider);
    if (!key) throw new GatewayError(`no credentials for ${provider}. Run: qm login ${provider}`);
    return connection(provider, anthropicModel(modelId), {
      key: async () => key,
      secrets: () => [key],
    });
  }

  if (provider === CODEX) return connectCodex(modelId);

  try {
    const first = await copilotAccess();
    const listed = (await listCopilotModels()).find((m) => m.id === modelId);
    if (!listed) {
      throw new GatewayError(`Copilot does not offer the model "${modelId}" to this account. Run: qm models`);
    }
    // The context share is measured against the most a request may carry:
    // Copilot refuses a prompt over max_prompt_tokens even when the model's
    // window is larger. The window is used only when no prompt limit is given.
    const contextLimit: ContextLimit | undefined = listed.maxPromptTokens
      ? { tokens: listed.maxPromptTokens, source: "Copilot model listing: max_prompt_tokens" }
      : listed.contextWindow
        ? { tokens: listed.contextWindow, source: "Copilot model listing: max_context_window_tokens" }
        : undefined;
    return connection(
      provider,
      copilotModel(modelId, first.baseUrl, listed),
      {
        // Called before every request: the short-lived token is renewed near its expiry.
        key: async (signal) => (await copilotAccess({ signal })).token,
        secrets: () => {
          const credential = getCredential(COPILOT);
          return credential?.kind === "copilot" ? [credential.githubToken, credential.copilotToken] : [];
        },
        // Copilot can drop a token before its stated expiry.
        renew: async (signal) => ({ authorization: `Bearer ${(await copilotAccess({ forceRenew: true, signal })).token}` }),
      },
      contextLimit,
    );
  } catch (error) {
    if (error instanceof CopilotError) throw new GatewayError(error.message);
    throw error;
  }
}
