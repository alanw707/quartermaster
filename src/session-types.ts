/**
 * Types several modules share about sessions and their records, apart from
 * the modules that make them, so a type-only import never closes a cycle
 * (scripts/check-imports.ts --types lists the cycles left). Each is
 * re-exported where it used to live.
 */

/** One event of a session record (ADR-0003); `record.ts` writes and reads them. */
export type SessionEvent = {
  /** Position in the record, from 0. */
  seq: number;
  /** ISO time the event was written. */
  time: string;
  type: string;
  [field: string]: unknown;
};

/** One request in a session's list. */
export type RequestSummary = {
  /** The request's number in the session, from 1. */
  index: number;
  /** The turn that sent it, from 1. */
  turn: number;
  /** Bytes sent, or null when the body could not be captured. */
  byteLength: number | null;
  /** Only explicit runner evidence attributes a stop. Old aborts stay neutral. */
  interruption?: "steered" | "cancelled" | "interrupted";
  /** The provider refused it, the connection failed, or its reply ended in an error. */
  failed: boolean;
  /** Set when a tool sent it for itself, not the conversation: `web_search`. */
  purpose?: string;
  /** It resent the request before it, which had failed. */
  retry: boolean;
  /**
   * What the response reported, in tokens: `sent` is the whole input (input + cached-read +
   * cache-write), of which `input` was neither read from nor written to the cache, `cached` was
   * read from cache and `written` written to it. Null, never zeros, when nothing answered the
   * request or the response carried no usage: not reported is not the same as none.
   */
  tokens: RequestTokens | null;
  /** Why the reply stopped, as the provider said: `toolUse`, `stop`, `length`, `error`, `aborted`; null when nothing answered. */
  stop: string | null;
  /** The tools the reply called, in order, their long text arguments cut short. */
  calls: RequestCall[];
  /** From the request to its reply, in milliseconds; null when either time is missing. */
  ms: number | null;
  /** It read fewer tokens from cache than the answered request before it, which read some: the cache broke here. */
  cacheMiss: boolean;
};

/**
 * One request's tokens as its response reported them (see `RequestSummary.tokens`).
 * `cacheReported` is false when the request's turn noted a response with no
 * cached-token count (TurnUsage.cacheReported): any cached reads are then
 * inside `input`, and `cached` and `written` say nothing.
 */
export type RequestTokens = { sent: number; input: number; cached: number; written: number; output: number; cacheReported: boolean };

/** A tool call a reply made, as the record has it, text arguments longer than `CALL_TEXT` cut. */
export type RequestCall = { name: string; arguments: unknown };

/** What writes to a session record: `SessionRecord` in record.ts, for a module the record itself imports. */
export type RecordAppender = {
  append(type: string, fields?: Record<string, unknown>): SessionEvent;
  appendBlocks?(blocks: ReadonlyMap<string, unknown>): void;
};
