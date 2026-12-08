/** The core's API, with the token held in memory only. */

let token = "";

/** Read the token from the address's fragment and remove it from the address bar. True when there was one. */
export function takeToken(): boolean {
  const found = new URLSearchParams(location.hash.slice(1)).get("token");
  if (found) {
    token = found;
    history.replaceState(null, "", location.pathname + location.search);
  }
  return token.length > 0;
}

/** GET a resource as text, with its response headers. An error response throws with the core's message. */
export async function apiText(path: string): Promise<{ text: string; headers: Headers }> {
  const response = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  }
  return { text: await response.text(), headers: response.headers };
}

/** POST a JSON body; the answer as JSON. An error response throws with the core's message. */
export function post(path: string, body: unknown): Promise<any> {
  return api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/**
 * Read a newline-delimited JSON stream (a running session's events), calling
 * `onEvent` with each, until the core closes it or `signal` aborts. Uses
 * fetch, not EventSource, so the bearer header goes with it.
 */
export async function stream(path: string, onEvent: (event: any) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch(path, { headers: { authorization: `Bearer ${token}` }, signal });
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffered += value;
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        const line = buffered.slice(0, i);
        buffered = buffered.slice(i + 1);
        if (line.trim()) onEvent(JSON.parse(line));
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

/** GET a resource as JSON. An error response throws with the core's message. */
export async function api(path: string, init: RequestInit = {}): Promise<any> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  return body;
}
