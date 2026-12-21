import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Routes each provider request to the session whose turn sent it. Part of the
 * provider gateway.
 *
 * Pi's providers call the global `fetch`, so the wrappers that record
 * requests, retry failed attempts and read responses for usage must sit on
 * it. Several sessions can run in one process (`qm serve`), so they cannot
 * each wrap the global `fetch`: every session would then see every other
 * session's requests. Instead the global `fetch` is replaced once, by one
 * that looks up the fetch of the running turn in an async context and hands
 * the request to it. A request made outside any turn (model listings,
 * logins, token renewal before a session starts) goes to the real `fetch`
 * untouched, as it did before any session wrapped it.
 */

export type Fetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => Promise<Response>;

const turnFetch = new AsyncLocalStorage<Fetch>();
let realFetch: Fetch | undefined;

/** Install the routing `fetch` (once per process) and return the real one beneath it. */
export function routeRequests(): Fetch {
  if (!realFetch) {
    const real = globalThis.fetch;
    realFetch = real;
    const routed: Fetch = (input, init) => (turnFetch.getStore() ?? real)(input, init);
    globalThis.fetch = Object.assign(routed, real) as typeof fetch;
  }
  return realFetch;
}

/**
 * The real `fetch`, beneath any routing: what a call that is not a model
 * request uses, so it never enters a session's record even when it is made
 * inside a turn (a token renewed just before a request). Only the network log's
 * wrapper (`src/network-log.ts`) calls it.
 */
export function unroutedFetch(): Fetch {
  return realFetch ?? globalThis.fetch;
}

/** Run `work` so that every `fetch` it makes, however deep, goes through `sessionFetch`. */
export function withSessionFetch<T>(sessionFetch: Fetch, work: () => T): T {
  return turnFetch.run(sessionFetch, work);
}

/**
 * Run `work` with `read` given a copy of each successful response body its requests get, on top of whatever
 * the session's own fetch does: for what a response says that the provider layer drops (a search's sources).
 */
export function tapResponses<T>(read: (body: ReadableStream<Uint8Array>) => void, work: () => T): T {
  const inner = turnFetch.getStore() ?? unroutedFetch();
  return withSessionFetch(async (input, init) => {
    const response = await inner(input, init);
    if (!response.ok || !response.body) return response;
    const [forCaller, forReader] = response.body.tee();
    read(forReader);
    return new Response(forCaller, { status: response.status, statusText: response.statusText, headers: response.headers });
  }, work);
}

/** A local refusal must never be classified as a failed HTTP attempt or retried. */
export class BudgetRefused extends Error {}
