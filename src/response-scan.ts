/**
 * What a provider's response said about usage, read from the wire. Part of
 * the provider gateway.
 *
 * Pi turns a response's usage into four counts and fills in zero for any it
 * did not get, so from Pi alone "no cached tokens" and "the response did not
 * say" look the same. This reads a copy of each streamed response as it
 * passes and notes whether it carried token counts at all, and whether it
 * carried a cached-token count. The figures themselves still come from Pi.
 *
 * Field names looked for, in either wire format:
 *   token counts:  `input_tokens` (Anthropic messages), `prompt_tokens` (chat completions)
 *   cached tokens: `cache_read_input_tokens` (Anthropic), `cached_tokens` (chat completions)
 */
export type ResponseScan = {
  /** The response carried token counts. */
  usage: boolean;
  /** The response carried a cached-token count (zero included). */
  cachedTokens: boolean;
};

const USAGE = /"(input_tokens|prompt_tokens)"\s*:\s*\d/;
const CACHED = /"(cache_read_input_tokens|cached_tokens)"\s*:\s*\d/;
/** Enough of the previous chunk to catch a field name split between chunks. */
const CARRY = 64;

async function scan(body: ReadableStream<Uint8Array>): Promise<ResponseScan> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  const found: ResponseScan = { usage: false, cachedTokens: false };
  let carry = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const text = carry + decoder.decode(value, { stream: true });
    found.usage ||= USAGE.test(text);
    found.cachedTokens ||= CACHED.test(text);
    carry = text.slice(-CARRY);
  }
  return found;
}

/**
 * Wrap the global `fetch` so that every successful response from `baseUrl`
 * is read, on a copy, for what it says about usage. Install it outside the
 * retry wrapper, so only the response the provider layer receives is read.
 * `settled` resolves once every response seen so far has been read.
 */
export function scanResponses(baseUrl: string, listener: (scan: ResponseScan) => void): { settled(): Promise<void> } {
  const inner = globalThis.fetch;
  const pending = new Set<Promise<void>>();
  const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const response = await inner(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(baseUrl) || !response.ok || !response.body) return response;
    const [forCaller, forScan] = response.body.tee();
    const job = scan(forScan)
      .then(listener)
      // A stream cut off (interrupt, dropped connection) says nothing reliable.
      .catch(() => {})
      .finally(() => pending.delete(job));
    pending.add(job);
    return new Response(forCaller, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  globalThis.fetch = Object.assign(wrapped, inner) as typeof fetch;
  return { settled: async () => void (await Promise.all([...pending])) };
}
