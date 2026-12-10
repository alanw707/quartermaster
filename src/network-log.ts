import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "./paths.ts";
import { unroutedFetch } from "./request-routing.ts";

/**
 * The network log: every call to a provider that is not a model request
 * (logins, token exchange and renewal, model listings) goes through
 * `networkFetch`, which appends one line per call to
 * `~/.quartermaster/network.jsonl`. Model requests are not here; they are in
 * the session records (ADR-0003).
 *
 * A line holds the time, method, address with secret query values masked,
 * status, duration, response size and which provider feature made the call.
 * Headers and bodies are never written, so nothing from an `Authorization`
 * header or a form body can reach the log. A call that fails (network error,
 * timeout, abort) is logged with its error in place of a status.
 *
 * A test fails if any other `fetch` appears in `src/` outside the model
 * request path (`test/network-log.test.ts`).
 */

export type NetworkCall = {
  /** The provider called: `copilot`, `codex`. */
  provider: string;
  /** What the call was for: `login`, `token exchange`, `token refresh`, `model listing`. */
  feature: string;
};

export type NetworkEntry = NetworkCall & {
  /** When the call started, ISO 8601. */
  time: string;
  method: string;
  /** The address, its secret query values replaced with `***`. */
  url: string;
  /** The response status; absent when the call failed before one arrived. */
  status?: number;
  /** From the start of the call to the last byte of the response, or to the failure. */
  durationMs: number;
  /** The response body's size in bytes; absent when no body was read. */
  bytes?: number;
  /** Why the call failed; absent when it did not. */
  error?: string;
};

export function networkLogPath(): string {
  return join(qmHome(), "network.jsonl");
}

/** Query parameter names whose values are secrets, or may be: codes, tokens, keys, PKCE and OAuth state. */
const SECRET_NAME = /code|token|key|secret|state|verifier|password|passwd|signature|^sig$|assertion|credential|auth/i;

/**
 * The address as the log keeps it: secret query values masked, any user and
 * password removed, the fragment (never sent) dropped. Text that is not an
 * address is replaced whole, since it cannot be told safe.
 */
export function maskUrl(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "***";
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  const masked = [...url.searchParams].map(([name, value]) => [name, SECRET_NAME.test(name) ? "***" : value] as const);
  url.search = "";
  const query = masked.map(([name, value]) => `${encodeURIComponent(name)}=${value === "***" ? value : encodeURIComponent(value)}`).join("&");
  return url.toString() + (query ? `?${query}` : "");
}

let warned = false;

function append(entry: NetworkEntry): void {
  try {
    mkdirSync(qmHome(), { recursive: true });
    appendFileSync(networkLogPath(), JSON.stringify(entry) + "\n");
  } catch (error) {
    // A log that cannot be written does not stop a login; say so once.
    if (!warned) console.error(`qm: could not write the network log (${(error as Error).message})`);
    warned = true;
  }
}

/** An error as the log states it: its message, with the raw address (which may carry secrets) masked. */
function describe(error: unknown, address: string): string {
  const err = error as { name?: string; message?: string };
  const text = err?.name === "TimeoutError" ? "timed out" : err?.name === "AbortError" ? "aborted" : String(err?.message ?? error);
  return text.split(address).join(maskUrl(address)).trim() || "failed";
}

/**
 * `fetch`, for a call to a provider that is not a model request, written to
 * the network log. Uses the real `fetch` beneath the session routing, so the
 * call never enters a session record. The response body is read in full
 * before returning (these responses are small JSON), so its size and the
 * whole duration are known; the response returned carries the same status,
 * headers, body and `url`.
 */
export async function networkFetch(call: NetworkCall, address: string, init: RequestInit = {}): Promise<Response> {
  const started = Date.now();
  const entry: NetworkEntry = {
    time: new Date(started).toISOString(),
    provider: call.provider,
    feature: call.feature,
    method: (init.method ?? "GET").toUpperCase(),
    url: maskUrl(address),
    durationMs: 0,
  };
  let response: Response;
  try {
    response = await unroutedFetch()(address, init);
  } catch (error) {
    append({ ...entry, durationMs: Date.now() - started, error: describe(error, address) });
    throw error;
  }
  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch (error) {
    append({ ...entry, status: response.status, durationMs: Date.now() - started, error: describe(error, address) });
    throw error;
  }
  append({ ...entry, status: response.status, durationMs: Date.now() - started, bytes: body.byteLength });
  const copy = new Response(response.status === 204 || response.status === 304 ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperty(copy, "url", { value: response.url });
  return copy;
}

/**
 * `networkFetch` for a response that may be a stream (an MCP server's event
 * stream, ticket 08): the response is returned as soon as it arrives, and its
 * line is written when its body ends, fails or is cancelled, with the bytes
 * read by then. A response without a body is written at once. Headers and
 * bodies are never written, as for `networkFetch`.
 */
export async function networkStreamFetch(call: NetworkCall, input: string | URL, init: RequestInit = {}): Promise<Response> {
  const address = String(input);
  const started = Date.now();
  const entry: NetworkEntry = {
    time: new Date(started).toISOString(),
    provider: call.provider,
    feature: call.feature,
    method: (init.method ?? "GET").toUpperCase(),
    url: maskUrl(address),
    durationMs: 0,
  };
  let response: Response;
  try {
    response = await unroutedFetch()(address, init);
  } catch (error) {
    append({ ...entry, durationMs: Date.now() - started, error: describe(error, address) });
    throw error;
  }
  if (!response.body) {
    append({ ...entry, status: response.status, durationMs: Date.now() - started });
    return response;
  }
  let bytes = 0;
  let written = false;
  const finish = (error?: unknown) => {
    if (written) return;
    written = true;
    append({ ...entry, status: response.status, durationMs: Date.now() - started, bytes, ...(error !== undefined ? { error: describe(error, address) } : {}) });
  };
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
          return;
        }
        bytes += value.byteLength;
        controller.enqueue(value);
      } catch (error) {
        finish(error);
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish(reason ?? new DOMException("cancelled", "AbortError"));
      await reader.cancel(reason).catch(() => {});
    },
  });
  const copy = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  Object.defineProperty(copy, "url", { value: response.url });
  return copy;
}

/** A logged call and its place in the log: its line number from 0, stable since the log is only appended to. */
export type NumberedEntry = NetworkEntry & { id: number };

export type NetworkPage = {
  /** Newest first. */
  entries: NumberedEntry[];
  /** The `before` that gives the next (older) page; null when there is none. */
  next: number | null;
};

/**
 * Logged calls, newest first: at most `limit`, and only those before the
 * entry numbered `before` when it is given. A line that does not parse (one
 * being written as this reads) is skipped.
 */
export function readNetworkLog(options: { limit: number; before?: number }): NetworkPage {
  let text: string;
  try {
    text = readFileSync(networkLogPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], next: null };
    throw error;
  }
  const lines = text.split("\n");
  const entries: NumberedEntry[] = [];
  let id = Math.min(options.before ?? lines.length, lines.length) - 1;
  for (; id >= 0 && entries.length < options.limit; id--) {
    const line = lines[id]!.trim();
    if (!line) continue;
    try {
      entries.push({ id, ...(JSON.parse(line) as NetworkEntry) });
    } catch {
      // A partial line; skip it.
    }
  }
  // Anything left below `id` that is a real line makes another page.
  const more = lines.slice(0, id + 1).some((line) => line.trim());
  return { entries, next: more && entries.length ? entries[entries.length - 1]!.id : null };
}
