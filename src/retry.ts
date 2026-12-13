import { isContextOverflow, type AssistantMessage } from "@mariozechner/pi-ai";
import type { SessionRecord } from "./record.ts";
import { BudgetRefused, type Fetch } from "./request-routing.ts";
import type { LimitKind } from "./model-roles.ts";

/**
 * Provider errors and retries, part of the provider gateway.
 *
 * The provider SDK's own retries are off, so that no request goes out which
 * the session record does not see (ADR-0003). Retries happen here instead, in
 * a wrapper around `fetch` that sits outside the one that records requests:
 * each attempt is a new `fetch` call, so each gets its own `request` event,
 * number and hash. Every failed attempt and every decision to retry is written
 * to the record as well.
 *
 * Two event types are written here, each after the `request` event it is about:
 *
 *   request_failed  { request, status, errorType, message, code, retryable, sent, contextTooLong }
 *                   One attempt failed. `request` is the failed request's
 *                   number. `status` is the HTTP status, or null when no
 *                   response came (then `code` holds the network error code).
 *                   `sent` is false only when the provider could not be reached
 *                   at all, so the request never left the machine.
 *   request_retry   { request, retry, of, waitMs, waitFrom, retryAfterMs }
 *                   The failed request will be sent again after `waitMs`.
 *                   `waitFrom` is "retry-after" when the provider asked for the
 *                   wait (`retryAfterMs` is what it asked for), else "backoff".
 *                   After a 401 from a provider whose access token can be
 *                   renewed (Copilot), `waitFrom` is "renewed-token", `retry`
 *                   is null and `waitMs` 0: the token was renewed and the
 *                   request sent again at once, once, not counted as a retry.
 *                   With `by` (e.g. "pi"), the provider layer sends the retry
 *                   itself after `waitMs`, not qm (`ProviderRetries`, Codex).
 *
 * Which failures are retried:
 *   - Passing: 408, 409, 429, any 5xx (529 is Anthropic's "overloaded"), a
 *     dropped connection, and an unreachable host. Retried up to
 *     QM_MAX_RETRIES times (default 3).
 *   - Rejected: every other 4xx (bad key, unknown model, a request larger than
 *     the context window, a malformed request). Never retried.
 *   - A failure after the reply has begun to stream is not seen here and is
 *     not retried: part of the reply has already been shown and recorded.
 *
 * The wait before retry k is QM_RETRY_BASE_MS (default 1000) times 2^(k-1),
 * or what the provider's `retry-after-ms` / `retry-after` header asks for,
 * and never more than QM_RETRY_MAX_WAIT_MS (default 60000).
 */

export type RetryPolicy = { maxRetries: number; baseDelayMs: number; maxDelayMs: number };

/**
 * For a provider whose layer in Pi retries on its own and cannot be told not
 * to (Codex: 3 retries, waiting 1s, 2s, 4s). qm then sends nothing again
 * itself: it records each of Pi's attempts and announces each retry Pi will
 * make, so one failure is never retried by both layers. Pi retries nearly
 * every failure, even a rejection such as a 400; qm stops it there (by
 * failing the fetch as an abort, which ends Pi's loop), since a rejection
 * does not pass by retrying. Passing failures are left to Pi.
 */
export type ProviderRetries = {
  /** Who retries, for the record, e.g. "pi". */
  by: string;
  maxRetries: number;
  baseDelayMs: number;
  /** True when the provider layer gives up at once on this failure (a usage limit). */
  final?(failure: Failure): boolean;
};

/**
 * Thrown to end the provider layer's own retries: Pi's Codex provider stops
 * retrying on an abort, and the turn then ends with the failure qm recorded.
 */
function stopProviderRetries(failure: Failure): Error {
  const error = new Error(`rejected: ${failure.status ?? failure.code ?? "error"}`);
  error.name = "AbortError";
  return error;
}

function setting(name: string, fallback: number): number {
  const text = process.env[name];
  const value = text === undefined || text === "" ? NaN : Number(text);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function retryPolicy(): RetryPolicy {
  return {
    maxRetries: setting("QM_MAX_RETRIES", 3),
    baseDelayMs: setting("QM_RETRY_BASE_MS", 1000),
    maxDelayMs: setting("QM_RETRY_MAX_WAIT_MS", 60_000),
  };
}

/** One failed attempt, as the provider or the network reported it. */
export type Failure = {
  /** HTTP status, or null when no response came. */
  status: number | null;
  /** The provider's error type, such as `rate_limit_error`. */
  errorType: string | null;
  /** The provider's own reason, or the network error's message. */
  message: string;
  /** Network error code, such as ECONNREFUSED, when no response came. */
  code: string | null;
  retryable: boolean;
  /** False when the provider could not be reached, so nothing left the machine. */
  sent: boolean;
  contextTooLong: boolean;
  /** The host the request was for. */
  host: string;
  /** What the provider asked to wait before trying again, if it said. */
  retryAfterMs: number | null;
  /** The provider's error code (`error.code`), when it gave one. Not recorded on its own. */
  errorCode?: string | null;
};

/**
 * `retry` counts the retries a passing failure has used, from 1. A resend with
 * a renewed access token (`waitFrom: "renewed-token"`) is not a retry: its
 * `retry` is null and it uses up none of them.
 */
export type RetryDecision = {
  retry: number | null;
  of: number;
  waitMs: number;
  waitFrom: "retry-after" | "backoff" | "renewed-token";
  /** Present when the provider layer, not qm, sends the retry (`ProviderRetries.by`). */
  by?: string;
};

/**
 * Asked once per request when the provider answers 401: fresh auth headers
 * to send the same request again with, or undefined when there is nothing to
 * renew. It may throw when renewing is refused; the 401 then stands.
 */
export type Renew = (signal: AbortSignal | undefined) => Promise<Record<string, string> | undefined>;

/** Told about every failed attempt, before any retry is sent. */
export interface AttemptReporter {
  /** `attempt` counts from 1 for the first time this request was sent. */
  failed(failure: Failure, attempt: number, next: RetryDecision | undefined): void;
}

const PASSING_STATUS = (status: number) => status === 408 || status === 409 || status === 429 || status >= 500;
const UNREACHABLE = new Set(["ECONNREFUSED", "ConnectionRefused", "FailedToOpenSocket", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UnableToConnect"]);
/**
 * A rejection at the context limit, read from the error type, code and
 * message: Anthropic's "prompt is too long", OpenAI's `context_length_exceeded`
 * and "exceeds the context window", Copilot's `model_max_prompt_tokens_exceeded`
 * and "prompt token count of N exceeds the limit of M".
 */
const CONTEXT_TOO_LONG =
  /prompt is too long|context window|context[ _]length|maximum context|too many (input )?tokens|request_too_large|max_prompt_tokens_exceeded|prompt token count of \d+ exceeds the limit of \d+/i;

function oneLine(text: string, max = 300): string {
  // Bun's network errors end with a hint about its own fetch options; it is noise here.
  const line = text.replace(/\s+/g, " ").replace(/ For more information, pass `verbose: true`.*$/, "").trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

function retryAfter(headers: Headers): number | null {
  const ms = Number(headers.get("retry-after-ms"));
  if (headers.has("retry-after-ms") && Number.isFinite(ms) && ms >= 0) return ms;
  const value = headers.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

async function fromResponse(response: Response, host: string): Promise<Failure> {
  let errorType: string | null = null;
  let errorCode: string | null = null;
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const text = await response.clone().text();
    try {
      const body = JSON.parse(text) as { error?: { type?: unknown; code?: unknown; message?: unknown } | string; message?: unknown };
      const error = typeof body.error === "object" && body.error ? body.error : undefined;
      if (typeof error?.type === "string") errorType = error.type;
      if (typeof error?.code === "string") errorCode = error.code;
      const reason = error?.message ?? body.message ?? (typeof body.error === "string" ? body.error : undefined);
      if (typeof reason === "string" && reason) message = reason;
    } catch {
      if (text.trim() && !text.trimStart().startsWith("<")) message = text;
    }
  } catch {
    // The body could not be read; the status has to do.
  }
  message = oneLine(message);
  const status = response.status;
  return {
    status,
    errorType,
    message,
    code: null,
    retryable: PASSING_STATUS(status),
    sent: true,
    contextTooLong: (status === 400 || status === 413) && CONTEXT_TOO_LONG.test(`${errorType} ${errorCode} ${message}`),
    host,
    retryAfterMs: retryAfter(response.headers),
    errorCode,
  };
}

function fromError(error: unknown, host: string): Failure {
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : null;
  const message = oneLine(error instanceof Error ? error.message : String(error));
  return {
    status: null,
    errorType: null,
    message,
    code,
    retryable: true,
    sent: !(code && UNREACHABLE.has(code)),
    contextTooLong: false,
    host,
    retryAfterMs: null,
  };
}

function sleep(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** A request can be sent again only if its body was not a one-shot stream. */
function replayable(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): boolean {
  if (typeof input !== "string" && !(input instanceof URL)) return false;
  const body = init?.body;
  return body === undefined || body === null || typeof body === "string" || body instanceof Uint8Array || body instanceof ArrayBuffer;
}

/**
 * Wrap `inner` so that requests whose URL starts with `baseUrl` are retried
 * after a passing failure. Wrap it around the wrapper that records requests,
 * so that every attempt passes through that one.
 */
export function retryRequests(
  inner: Fetch,
  baseUrl: string,
  reporter: AttemptReporter,
  options: { policy?: RetryPolicy; renew?: Renew; providerRetries?: ProviderRetries } = {},
): Fetch {
  const policy = options.policy ?? retryPolicy();
  const byProvider = options.providerRetries;
  /** The body of the last request that failed, and how many times in a row it has: the provider layer's next attempt repeats it. */
  let lastFailed: { body: unknown; attempts: number } | undefined;
  return async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(baseUrl) || !replayable(input, init)) return inner(input, init);
    const host = new URL(url).host;
    let renewed = false;
    if (byProvider) {
      const body = init?.body;
      const attempt = lastFailed && body !== undefined && body === lastFailed.body ? lastFailed.attempts + 1 : 1;
      lastFailed = undefined;
      for (;;) {
        let response: Response | undefined;
        let thrown: unknown;
        let failure: Failure;
        try {
          response = await inner(input, init);
          if (response.ok) return response;
          failure = await fromResponse(response, host);
        } catch (error) {
          if (error instanceof BudgetRefused || init?.signal?.aborted) throw error;
          thrown = error;
          failure = fromError(error, host);
        }
        if (failure.status === 401 && options.renew && !renewed) {
          renewed = true;
          let fresh: Record<string, string> | undefined;
          try {
            fresh = await options.renew(init?.signal ?? undefined);
          } catch (error) {
            if (init?.signal?.aborted) throw error;
            failure = { ...failure, message: `${failure.message}; renewing the access token failed: ${oneLine(error instanceof Error ? error.message : String(error))}` };
          }
          if (fresh) {
            reporter.failed(failure, attempt, { retry: null, of: byProvider.maxRetries, waitMs: 0, waitFrom: "renewed-token" });
            await response?.body?.cancel().catch(() => {});
            const headers = new Headers(init?.headers);
            for (const [name, value] of Object.entries(fresh)) headers.set(name, value);
            init = { ...init, headers };
            continue;
          }
        }
        if (byProvider.final?.(failure)) failure = { ...failure, retryable: false };
        const again = failure.retryable && attempt <= byProvider.maxRetries;
        reporter.failed(
          failure,
          attempt,
          again
            ? { retry: attempt, of: byProvider.maxRetries, waitMs: byProvider.baseDelayMs * 2 ** (attempt - 1), waitFrom: "backoff", by: byProvider.by }
            : undefined,
        );
        if (again) lastFailed = { body, attempts: attempt };
        // A rejection is not retried: end the provider layer's retries here.
        if (!failure.retryable && !byProvider.final?.(failure)) {
          await response?.body?.cancel().catch(() => {});
          throw stopProviderRetries(failure);
        }
        if (response) return response;
        throw thrown;
      }
    }
    for (let retry = 1; ; retry++) {
      let response: Response | undefined;
      let thrown: unknown;
      let failure: Failure;
      try {
        response = await inner(input, init);
        if (response.ok) return response;
        failure = await fromResponse(response, host);
      } catch (error) {
        if (error instanceof BudgetRefused || init?.signal?.aborted) throw error;
        thrown = error;
        failure = fromError(error, host);
      }

      // A refused access token is renewed once and the request sent again at
      // once. That is not a retry: the request was never going to pass with it.
      if (failure.status === 401 && options.renew && !renewed) {
        renewed = true;
        let fresh: Record<string, string> | undefined;
        try {
          fresh = await options.renew(init?.signal ?? undefined);
        } catch (error) {
          if (init?.signal?.aborted) throw error;
          failure = { ...failure, message: `${failure.message}; renewing the access token failed: ${oneLine(error instanceof Error ? error.message : String(error))}` };
        }
        if (fresh) {
          reporter.failed(failure, retry, { retry: null, of: policy.maxRetries, waitMs: 0, waitFrom: "renewed-token" });
          await response?.body?.cancel().catch(() => {});
          const headers = new Headers(init?.headers);
          for (const [name, value] of Object.entries(fresh)) headers.set(name, value);
          init = { ...init, headers };
          retry--;
          continue;
        }
      }

      const again = failure.retryable && retry <= policy.maxRetries;
      const backoff = policy.baseDelayMs * 2 ** (retry - 1);
      const next: RetryDecision | undefined = again
        ? {
            retry,
            of: policy.maxRetries,
            waitMs: Math.min(failure.retryAfterMs ?? backoff, policy.maxDelayMs),
            waitFrom: failure.retryAfterMs === null ? "backoff" : "retry-after",
          }
        : undefined;
      reporter.failed(failure, retry, next);
      if (!next) {
        if (response) return response;
        throw thrown;
      }
      await response?.body?.cancel().catch(() => {});
      await sleep(next.waitMs, init?.signal);
    }
  };
}

// ------------------------------------------------------- rate limits, typed

/**
 * A request that still failed with a rate limit or an overload once every retry was spent (milestone
 * twelve, ADR-0026): what the runner may take a fallback on, and nothing else. Read off the final
 * failure by `AttemptLog.limit`.
 */
export class ProviderLimitError extends Error {
  constructor(
    readonly kind: LimitKind,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
  }
}
/** A 429, or an error the provider types as a rate limit. */
export class RateLimited extends ProviderLimitError {}
/** Anthropic's 529, or a server error the provider calls overloaded. */
export class Overloaded extends ProviderLimitError {}

/** Whether a failure is a rate limit or an overload, and which; undefined for any other failure. */
export function limitKind(failure: Pick<Failure, "status" | "errorType" | "errorCode" | "message">): LimitKind | undefined {
  const text = `${failure.errorType ?? ""} ${failure.errorCode ?? ""} ${failure.message}`;
  if (failure.status === 529) return "overloaded";
  if (failure.status === 429) return "rate_limit";
  if (failure.status === null) return undefined;
  if (/rate_limit_error|rate_limit_exceeded/i.test(`${failure.errorType ?? ""} ${failure.errorCode ?? ""}`)) return "rate_limit";
  if (failure.status >= 500 && /overloaded/i.test(text)) return "overloaded";
  return undefined;
}

/** The typed error for a failure that is a rate limit or an overload; undefined otherwise. */
export function limitError(failure: Failure): ProviderLimitError | undefined {
  const kind = limitKind(failure);
  if (kind === "rate_limit") return new RateLimited(kind, failure.status, failure.message);
  if (kind === "overloaded") return new Overloaded(kind, failure.status, failure.message);
  return undefined;
}

// ---------------------------------------------------------------- reporting

function describe(failure: Failure): string {
  if (failure.status !== null) {
    return `${failure.status}${failure.errorType ? ` ${failure.errorType}` : ""}: ${failure.message}`;
  }
  if (!failure.sent) return `could not reach ${failure.host} (${failure.code ?? failure.message}); the request was not sent`;
  return `the connection dropped before a response came (${failure.code ?? failure.message})`;
}


/** Text as a sentence: a full stop added unless the provider's message already ends one. */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
function kind(failure: Failure): string {
  if (failure.status === 429) return "a rate limit";
  if (failure.status === 529) return "the provider being overloaded";
  if (failure.status !== null && failure.status >= 500) return "a server error";
  if (failure.status !== null) return `a ${failure.status} response`;
  return failure.sent ? "a dropped connection" : "an unreachable provider";
}

/** What to do about a request past the model's context window. */
const CONTEXT_ADVICE = "The request is larger than the model's context window. Nothing was compacted (ADR-0002): start a new session to go on.";

function rejectionAdvice(failure: Failure): string {
  if (failure.contextTooLong) return CONTEXT_ADVICE;
  switch (failure.status) {
    case 401:
      return "The provider refused the credentials: log in again (qm login <provider>).";
    case 403:
      return "The credentials do not allow this request.";
    case 404:
      return "The provider does not know the model or the address: check --model.";
    case 413:
      return "The request is too large for the provider.";
    default:
      return "The provider rejected the request as it stands.";
  }
}

/**
 * Writes failures and retry decisions to the session record, announces each
 * retry on stderr, and keeps the explanation of a request that finally failed
 * for the end of the turn.
 */
export class AttemptLog implements AttemptReporter {
  private finalFailure: { index: number; failure: Failure; attempts: number } | undefined;
  /** Why the last request could not be sent at all (no usable credentials). */
  private refusal: string | undefined;

  /** The last request recorded before the turn's current step: one above it was sent in this step. */
  private stepBase = 0;

  /** The gateway could not get credentials for a request, so it was never sent. */
  refused(reason: string): void {
    this.refusal = reason;
  }

  /**
   * The runner calls this before each request of a turn is made (at the start
   * of the turn, and after each tool call). A failure with no request recorded
   * since then failed before anything was sent.
   */
  startStep(): void {
    this.stepBase = this.currentRequest();
  }

  /** `currentRequest` returns the number of the request most recently recorded. */
  constructor(
    private readonly record: SessionRecord,
    private readonly currentRequest: () => number,
    private readonly print: (line: string) => void = (line) => console.error(line),
  ) {}

  failed(failure: Failure, attempt: number, next: RetryDecision | undefined): void {
    const index = this.currentRequest();
    this.record.append("request_failed", {
      request: index,
      status: failure.status,
      errorType: failure.errorType,
      message: failure.message,
      code: failure.code,
      retryable: failure.retryable,
      sent: failure.sent,
      contextTooLong: failure.contextTooLong,
    });
    if (next) {
      this.record.append("request_retry", { request: index, ...next, retryAfterMs: failure.retryAfterMs });
      if (next.waitFrom === "renewed-token") {
        this.print(`qm: request ${index} failed: ${sentence(describe(failure))} The provider refused the access token; renewed it and sending again (not counted as a retry).`);
        return;
      }
      const seconds = (next.waitMs / 1000).toFixed(next.waitMs < 1000 ? 2 : 1);
      const who = next.by ? `the provider layer (${next.by}) retries` : "retrying";
      this.print(`qm: request ${index} failed: ${sentence(describe(failure))} This is ${kind(failure)}, which may pass; ${who} in ${seconds}s (retry ${next.retry} of ${next.of}).`);
      return;
    }
    this.finalFailure = { index, failure, attempts: attempt };
  }

  /**
   * The last request of the step failed for good with a rate limit or an overload: the typed error,
   * for a fallback (milestone twelve). Undefined for any other ending. Leaves the failure for `explain`.
   */
  limit(): ProviderLimitError | undefined {
    const final = this.finalFailure;
    if (!final || final.index !== this.currentRequest() || this.refusal) return undefined;
    return limitError(final.failure);
  }

  /** A fallback answered the last failure: it no longer explains the turn. */
  forget(): void {
    this.finalFailure = undefined;
  }

  /**
   * Plain words for why a turn ended in an error. Uses what this log saw of
   * the last request when it failed outright, and otherwise reads the
   * provider layer's message (the reply was cut off after it had begun).
   */
  explain(message: AssistantMessage | undefined): string {
    const final = this.finalFailure;
    this.finalFailure = undefined;
    const refusal = this.refusal;
    this.refusal = undefined;
    if (refusal) return `the provider request was not sent: ${refusal}`;
    if (final && final.index === this.currentRequest()) {
      const { failure, index, attempts } = final;
      if (!failure.retryable) {
        return `the provider request failed: request ${index} was rejected: ${sentence(describe(failure))} ${rejectionAdvice(failure)} It was not retried, since retrying would not help.`;
      }
      return (
        `the provider request failed: request ${index} failed: ${sentence(describe(failure))} This is ${kind(failure)}, ` +
        `and it gave up after ${attempts} attempt${attempts === 1 ? "" : "s"}. Sending the message again may work later.`
      );
    }
    const reason = message?.errorMessage ?? "unknown error";
    if (message?.stopReason === "error" && this.currentRequest() === this.stepBase) {
      return `the provider request was not sent: ${sentence(oneLine(reason))} Nothing reached the provider.`;
    }
    const replied = (message?.content ?? []).some((block) => block.type === "text" && block.text.length > 0);
    // An overflow reported inside the stream (Codex sends an `error` event in a 200
    // response), read as Pi reads it, the same check the Handoff's fallback uses.
    if (message?.stopReason === "error" && !replied && isContextOverflow(message)) {
      return `the provider request failed before the reply began: ${sentence(oneLine(reason))} ${CONTEXT_ADVICE}`;
    }
    if (message?.stopReason === "error" && !replied) {
      return (
        `the provider request failed before the reply began: ${sentence(oneLine(reason))} It was not retried. ` +
        `To try again, send the message again.`
      );
    }
    if (message?.stopReason === "error") {
      return (
        `the provider request failed partway through the reply: ${sentence(oneLine(reason))} It was not retried, because part ` +
        `of the reply had already arrived; the partial reply is in the record. To try again, send the message again.`
      );
    }
    return `the provider request failed: ${reason}`;
  }
}
