import type { StreamFn } from "@mariozechner/pi-agent-core";
import { createAssistantMessageEventStream, getModels, getSupportedThinkingLevels, streamSimple, type Api, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import { COPILOT, COPILOT_HEADERS, CopilotError, copilotAccess, listCopilotModels, type CopilotModel } from "./copilot.ts";
import { CODEX, CodexError, codexAccess, codexBaseUrl, codexSecrets, listCodexModels, type CodexModel } from "./codex.ts";
import { getCredential } from "./credentials.ts";
import { routeRequests, withSessionFetch } from "./request-routing.ts";
import { captureRequests, type SentRequest } from "./requests.ts";
import { downgradeImages } from "./image-downgrade.ts";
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
export type ContextLimit = { tokens: number; source: string; /** Provider tier behind the numeric limit, when a window changes request routing. */ tier?: "default" | "long_context" };

/**
 * The context limit a session on a model of the account's listing measures
 * its context share against, from that listing; undefined when it gives
 * none. Copilot refuses a prompt over max_prompt_tokens even when the model's
 * window is larger, so that comes first; the window only when no prompt
 * limit is given. Used by `connect` and the new-session form alike.
 */
export function listedContextLimit(
  provider: typeof COPILOT | typeof CODEX,
  listed: { maxPromptTokens?: number; contextWindow?: number | null },
): ContextLimit | undefined {
  if (provider === COPILOT) {
    if (listed.maxPromptTokens) return { tokens: listed.maxPromptTokens, source: "Copilot model listing: max_prompt_tokens" };
    if (listed.contextWindow) return { tokens: listed.contextWindow, source: "Copilot model listing: max_context_window_tokens" };
    return undefined;
  }
  return listed.contextWindow ? { tokens: listed.contextWindow, source: "Codex model listing: context_window" } : undefined;
}

/**
 * The context windows a session on a model may measure itself against
 * (ADR-0018), from the model's own data only: each distinct figure of
 * `candidates` no larger than `cap` (the limit past which the provider
 * refuses), smallest first. A figure given twice keeps its first source.
 */
export function contextWindows(cap: number | undefined, ...candidates: (ContextLimit | undefined)[]): ContextLimit[] {
  const windows: ContextLimit[] = [];
  for (const candidate of candidates) {
    if (!candidate || !(candidate.tokens > 0) || (cap !== undefined && candidate.tokens > cap)) continue;
    if (!windows.some((window) => window.tokens === candidate.tokens)) windows.push(candidate);
  }
  return windows.sort((a, b) => a.tokens - b.tokens);
}

/** The thinking levels Pi will send to a model (`off` alone for one that cannot reason), as `THINKING_LEVELS` names them. */
export function thinkingLevelsOf(model: Pick<Model<Api>, "reasoning" | "thinkingLevelMap">): string[] {
  return getSupportedThinkingLevels(model as Model<Api>);
}

/** The context windows of an Anthropic API model: Pi's table, the only data there is (ADR-0018). */
export function anthropicWindows(modelId: string): ContextLimit[] {
  const known = getModels("anthropic").find((m) => m.id === modelId);
  return contextWindows(undefined, known ? { tokens: known.contextWindow, source: "Pi's anthropic model table" } : undefined);
}

/** A Copilot model's context windows: none past its prompt limit, which Copilot enforces (ADR-0004). */
export function copilotWindows(listed: { id?: string; maxPromptTokens?: number; contextWindow?: number | null }): ContextLimit[] {
  const base = listedContextLimit(COPILOT, listed);
  if (!base) return [];
  const normal = { ...base, tier: "default" as const };
  // Current Copilot models use a catalog-wide 936K long-context tier. The
  // model listing has no per-model tier declaration, so stay conservative for
  // legacy models while covering the current generation observed in Copilot.
  const longCapable = listed.id && /^(?:claude-(?:haiku|sonnet|opus)-5\.|gemini-[34]|gpt-5|gpt-6|grok-4|mai-code-)/.test(listed.id);
  // MAI 2's default listing already exposes its effective 922K prompt ceiling;
  // Copilot's long_context routing flag does not increase that model to 936K.
  const alreadyLong = listed.id?.startsWith("mai-code-2") && normal.tokens >= 922_000;
  const long: ContextLimit = { tokens: 936_000, source: "Copilot long_context tier", tier: "long_context" };
  return contextWindows(undefined, normal, longCapable && !alreadyLong && normal.tokens !== long.tokens ? long : undefined);
}

/**
 * A Codex model's context windows: the listed `context_window` and the
 * `max_context_window` the backend enforces (ADR-0011); Pi's table when the
 * listing has no entry for it.
 */
export function codexWindows(modelId: string, listed: { contextWindow?: number | null; maxContextWindow?: number | null } | undefined): ContextLimit[] {
  const known = getModels("openai-codex").find((m) => m.id === modelId);
  return contextWindows(
    listed?.maxContextWindow ?? undefined,
    listed && listedContextLimit(CODEX, listed),
    listed?.maxContextWindow ? { tokens: listed.maxContextWindow, source: "Codex model listing: max_context_window" } : undefined,
    !listed && known ? { tokens: known.contextWindow, source: "Pi's Codex model table" } : undefined,
  );
}

/** What a session holds of its provider. */
export type Connection = {
  provider: ProviderName;
  model: Model<Api>;
  /** From the provider at runtime; when absent the price table's limit applies. A model switch may choose another of `contextWindows`. */
  contextLimit?: ContextLimit;
  /** The context windows this model may be measured against (ADR-0018), smallest first; may be empty. */
  contextWindows: ContextLimit[];
  /** The thinking levels Pi sends this model (`thinkingLevelsOf`). */
  thinkingLevels: string[];
  /** Apply a chosen context tier to provider request routing. */
  withContext?(limit: ContextLimit): Connection;
  /**
   * For Pi's agent loop: gets current credentials before every request, then
   * streams. The loop's `sessionId` option (the qm session id) is passed on
   * only to a provider that keys its prompt cache on it (Codex).
   */
  stream: StreamFn;
  /**
   * Report every request before it is sent (with credentials left out), every
   * failed attempt, and what each response said about usage, for requests
   * made inside `within` (a session's turn). Requests made anywhere else,
   * another session's turns included, are not reported. `settled` resolves
   * once every response so far has been read.
   */
  watch(
    listener: (request: SentRequest) => void,
    attempts: AttemptReporter & { refused?(reason: string): void },
    responses: (scan: ResponseScan) => void,
    beforeAttempt?: () => Promise<boolean>,
  ): { settled(): Promise<void>; within<T>(work: () => T): T };
};

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function apiKeyFor(provider: string): string | undefined {
  const credential = getCredential(provider);
  return credential?.kind === "api-key" ? credential.key : undefined;
}

export function anthropicModel(modelId: string): Model<Api> {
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
 * Copilot's endpoints and the wire Pi speaks on each, in order of preference.
 * Anthropic messages first: on Claude models it reports cache writes and
 * takes cache markers, which completions does not. Completions before
 * responses: it is the one known to work on real accounts, and needs no
 * reasoning settings. `ws:` endpoints are never used (every request must be
 * recordable plain HTTP).
 */
const COPILOT_WIRES: [endpoint: string, api: Api][] = [
  ["/v1/messages", "anthropic-messages"],
  ["/chat/completions", "openai-completions"],
  ["/responses", "openai-responses"],
];

/** The wire for a model from its listed endpoints; undefined when none of them is one qm speaks. */
export function copilotWire(endpoints: readonly string[] | undefined): Api | undefined {
  return COPILOT_WIRES.find(([endpoint]) => endpoints?.includes(endpoint))?.[1];
}

/** Pi's per-wire settings for Copilot models, as in its own Copilot table. */
const WIRE_COMPAT: Partial<Record<Api, Model<Api>["compat"]>> = {
  "openai-completions": { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false },
  "anthropic-messages": { supportsEagerToolInputStreaming: false },
};

/**
 * A Copilot model for Pi, on the wire its listing entry names (see
 * `copilotWire`), with its limits from the listing. Pi's own entry is used as
 * it is when it agrees on the wire; an entry that names no endpoint keeps
 * Pi's choice (Claude by messages, GPT-5 by responses, the rest by
 * completions).
 */
export function copilotModel(modelId: string, baseUrl: string, listed: CopilotModel): Model<Api> {
  const known = getModels("github-copilot").find((m) => m.id === modelId) as Model<Api> | undefined;
  // The listing says which endpoints serve the model; Pi's table only guesses
  // from the name, and lags behind (ticket 13). The table decides only when
  // the listing names no endpoint.
  const api = copilotWire(listed.endpoints) ?? known?.api ?? "openai-completions";
  const model: Model<Api> =
    known && known.api === api
      ? { ...known }
      : {
          id: modelId,
          name: known?.name ?? modelId,
          api,
          provider: "github-copilot",
          baseUrl,
          reasoning: known?.reasoning ?? false,
          input: known?.input ?? ["text"],
          cost: NO_COST,
          contextWindow: listed.contextWindow ?? known?.contextWindow ?? 128_000,
          maxTokens: listed.maxOutputTokens ?? known?.maxTokens ?? 8192,
          ...(WIRE_COMPAT[api] ? { compat: WIRE_COMPAT[api] } : {}),
        };
  // The listing's own capabilities win over Pi's table, which lags behind new models
  // (an unlisted one would be text-only and unable to reason). Silence keeps Pi's answer.
  const images = listed.acceptsImages ?? model.input.includes("image");
  const reasoning = listed.reasoning ?? model.reasoning;
  const efforts = listed.reasoningEfforts;
  const thinkingLevelMap = efforts?.length ? Object.fromEntries([
    ["minimal", efforts.includes("minimal") ? "minimal" : efforts.find(effort => effort !== "none") ?? "low"],
    ["low", efforts.includes("low") ? "low" : null],
    ["medium", efforts.includes("medium") ? "medium" : null],
    ["high", efforts.includes("high") ? "high" : null],
    ["xhigh", efforts.includes("xhigh") ? "xhigh" : efforts.includes("max") ? "max" : null],
  ]) : model.thinkingLevelMap;
  const compat = api === "openai-completions" && efforts?.length
    ? { ...model.compat, supportsReasoningEffort: true }
    : model.compat;
  // `provider: "github-copilot"` makes Pi add Copilot's per-request headers (X-Initiator, Openai-Intent).
  return { ...model, reasoning, input: images ? ["text", "image"] : ["text"], thinkingLevelMap, compat, baseUrl, headers: { ...COPILOT_HEADERS } };
}

function adaptiveCopilotRequest(body: string, reasoning?: string): string {
  let payload: Record<string, any>;
  try { payload = JSON.parse(body); } catch { return body; }
  if (payload.thinking?.type !== "enabled") return body;
  payload.thinking = { type: "adaptive", ...(payload.thinking.display ? { display: payload.thinking.display } : {}) };
  if (reasoning && reasoning !== "off") payload.output_config = { ...payload.output_config, effort: reasoning === "minimal" ? "low" : reasoning };
  return JSON.stringify(payload);
}

/**
 * A Codex model as Pi knows it, sent to `QM_CODEX_BASE_URL` (default
 * chatgpt.com/backend-api) by Pi's Codex responses provider. There is no
 * listing to check against, so an id Pi does not know is passed through with
 * Pi's usual Codex limits, as for the Anthropic API.
 */
export function codexModel(modelId: string, listed?: CodexModel): Model<Api> {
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
  // Account listings can include newer models than the bundled Pi table.
  // Prefer explicit capabilities, including a provider's text-only restriction.
  const images = listed?.acceptsImages ?? (model.input.includes("image") ||
    /^gpt-(?:6\.3-astra|6\.2-(?:sol|astra)|6\.1-sol|6-(?:sol|astra)|5\.6-sol)$/.test(modelId));
  return { ...model, input: images ? ["text", "image"] : ["text"], baseUrl: codexBaseUrl() };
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
  let listed: CodexModel | undefined;
  try {
    // Checks there is a login (renewing a lapsed token), and reads the
    // account's model listing for the context limit.
    listed = (await listCodexModels()).find((m) => m.id === modelId);
  } catch (error) {
    if (!(error instanceof CodexError)) throw error;
    // No login is fatal; a listing that cannot be read is not (Pi's table stands in).
    await codexAccess().catch((login) => {
      throw login instanceof CodexError ? new GatewayError(login.message) : login;
    });
    console.error(`qm: could not read the Codex model listing (${error.message}); context limits come from Pi's table.`);
  }
  const known = getModels("openai-codex").some((m) => m.id === modelId);
  const model = codexModel(modelId, listed);
  if (listed?.contextWindow) model.contextWindow = listed.contextWindow;
  const contextLimit = (listed && listedContextLimit(CODEX, listed)) ?? (known ? { tokens: model.contextWindow, source: "Pi's Codex model table" } : undefined);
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
    contextLimit,
    codexWindows(modelId, listed),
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
  /** Rewrite a provider-compatible request before it is captured and sent. */
  rewriteRequest?(body: string, reasoning?: string): string;
  /** Set when Pi's provider retries on its own: qm then records its attempts and retries nothing itself. */
  providerRetries?: ProviderRetries;
};

function connection(provider: ProviderName, model: Model<Api>, access: Access, contextLimit: ContextLimit | undefined, windows: ContextLimit[]): Connection {
  let attemptLog: { refused?(reason: string): void } | undefined;
  let reasoning: string | undefined;
  const made: Connection = {
    provider,
    model,
    contextLimit,
    contextWindows: windows,
    thinkingLevels: thinkingLevelsOf(model),
    stream: async (m, context, options) => {
      reasoning = options?.reasoning;
      let key: string;
      try {
        key = await access.key(options?.signal);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (!options?.signal?.aborted) attemptLog?.refused?.(reason);
        return notSent(m, reason, Boolean(options?.signal?.aborted));
      }
      // Pi derives Copilot's vision header before its wire adapter downgrades images.
      // Downgrade only the outgoing context, not the history saved for later turns.
      if (provider === "copilot" && !m.input.includes("image")) {
        context = { ...context, messages: context.messages.map(message => {
          if (message.role === "user" && Array.isArray(message.content)) return { ...message, content: downgradeImages(message.content, message.role) };
          if (message.role === "toolResult") return { ...message, content: downgradeImages(message.content, message.role) };
          return message;
        }) };
      }
      // The session id changes the bytes sent, so only a provider that asks for it gets it.
      return streamSimple(m, context, { ...options, sessionId: undefined, ...access.streamOptions?.(options), apiKey: key });
    },
    watch(listener, attempts, responses, beforeAttempt) {
      attemptLog = attempts;
      const real = routeRequests();
      const outgoing = access.rewriteRequest
        ? (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => typeof init?.body === "string"
          ? real(input, { ...init, body: access.rewriteRequest!(init.body, reasoning) })
          : real(input, init)
        : real;
      const captured = captureRequests(outgoing, model.baseUrl, access.secrets, listener, beforeAttempt);
      // Outside the capture, so each retry is recorded as its own request.
      const retried = retryRequests(captured, model.baseUrl, attempts, { renew: access.renew, providerRetries: access.providerRetries });
      // Outside the retries, so only the response handed to Pi is read.
      const scanned = scanResponses(retried, model.baseUrl, responses);
      return { settled: scanned.settled, within: (work) => withSessionFetch(scanned.fetch, work) };
    },
  };
  return made;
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
    }, undefined, anthropicWindows(modelId));
  }

  if (provider === CODEX) return connectCodex(modelId);

  try {
    const first = await copilotAccess();
    const listed = (await listCopilotModels()).find((m) => m.id === modelId);
    if (!listed) {
      throw new GatewayError(`Copilot does not offer the model "${modelId}" to this account. Run: qm models`);
    }
    const contextLimit = listedContextLimit(COPILOT, listed);
    const access: Access = {
      // Called before every request: the short-lived token is renewed near its expiry.
      key: async (signal) => (await copilotAccess({ signal })).token,
      secrets: () => {
        const credential = getCredential(COPILOT);
        return credential?.kind === "copilot" ? [credential.githubToken, credential.copilotToken] : [];
      },
      // Copilot can drop a token before its stated expiry.
      renew: async (signal) => ({ authorization: `Bearer ${(await copilotAccess({ forceRenew: true, signal })).token}` }),
      rewriteRequest: listed.adaptiveThinking ? adaptiveCopilotRequest : undefined,
    };
    const windows = copilotWindows(listed);
    const defaultLimit = windows.find((window) => window.tier === "default") ?? contextLimit;
    const reached = connection(provider, copilotModel(modelId, first.baseUrl, listed), access, defaultLimit, windows);
    reached.withContext = (limit) => {
      const boundAccess = limit.tier === "long_context"
        ? { ...access, streamOptions: () => ({ headers: { "X-Copilot-Client-Exp-Assignment-Context": "long_context" } }) }
        : access;
      return { ...connection(provider, reached.model, boundAccess, limit, windows), withContext: reached.withContext };
    };
    return reached;
  } catch (error) {
    if (error instanceof CopilotError) throw new GatewayError(error.message);
    throw error;
  }
}
