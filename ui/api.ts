import type { ContextMode } from "../src/inspect.ts";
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

/** An error answer from the core: its message, status and whole JSON body (such as a 409's `reason`). */
export class ApiProblem extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** A request to the core with the token; an error response throws with the core's message (its `error`), else its status. */
export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiProblem(body.error ?? `${response.status} ${response.statusText}`, response.status, body);
  }
  return response;
}

/** GET a resource as text, with its response headers. An error response throws with the core's message. */
export async function apiText(path: string): Promise<{ text: string; headers: Headers }> {
  const response = await request(path);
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
export async function stream<T>(path: string, onEvent: (event: T) => void, signal: AbortSignal, decode: (value: unknown) => T): Promise<void> {
  const response = await request(path, { signal });
  if (!response.body) throw new Error("the core sent no event stream");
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
        if (line.trim()) onEvent(decode(JSON.parse(line)));
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

/**
 * Read a server-sent event stream (`text/event-stream`, such as the session
 * list's changes), calling `onEvent` with each event's `data` parsed as JSON,
 * until the core closes it or `signal` aborts. Uses fetch, not EventSource,
 * so the bearer header goes with it; resolves when the stream ends.
 */
export async function serverEvents(path: string, onEvent: (event: any) => void, signal: AbortSignal): Promise<void> {
  const response = await request(path, { signal, headers: { accept: "text/event-stream" } });
  if (!response.body) throw new Error("the core sent no event stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffered += value.replace(/\r\n/g, "\n");
      for (let i = buffered.indexOf("\n\n"); i >= 0; i = buffered.indexOf("\n\n")) {
        const block = buffered.slice(0, i);
        buffered = buffered.slice(i + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) onEvent(JSON.parse(data));
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

/** A resource as JSON (GET unless `init` says otherwise). An error response throws with the core's message. */
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await request(path, init);
  return response.json().catch(() => ({}));
}

// Keep the launch secret inside this module. Only the desktop host receives it.
export async function desktopTool<T>(command: "browser" | "terminal", args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, { ...args, token });
}

export function loadContext(id: string, mode: ContextMode, signal?: AbortSignal, snapshot?: string) {
  return api(`/api/sessions/${encodeURIComponent(id)}/context`, {
    signal, headers: mode === "latest" ? { Prefer: "return=minimal" } : snapshot ? { "If-Match": snapshot } : {},
  });
}
