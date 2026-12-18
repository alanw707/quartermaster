import { api, stream } from "../api.ts";

/** Chromium has a small HTTP/1 connection pool per origin. One stream per
 * open session would starve Send, Stop and even the next session's GET. */
type Frame = { channel: string } | { subscription: string; event: unknown };
type Receiver = { receive: (event: unknown) => void; fail: (error: unknown) => void };
let shared: ReturnType<typeof connect> | undefined;

function connect() {
  const stop = new AbortController();
  const ready = Promise.withResolvers<string>();
  const tabs = new Map<string, Receiver>();
  const channel = { stop, ready: ready.promise, tabs, end };
  let deadline: ReturnType<typeof setTimeout>;
  function end(error: unknown) {
    clearTimeout(deadline);
    if (shared === channel) shared = undefined;
    ready.reject(error);
    for (const receiver of tabs.values()) receiver.fail(error);
    stop.abort();
  }
  function watch() {
    clearTimeout(deadline);
    deadline = setTimeout(() => end(new Error("Live session stream timed out")), 35_000);
  }
  watch();
  void stream<Frame>("/api/live/events", frame => {
    watch();
    if ("channel" in frame) ready.resolve(frame.channel);
    else tabs.get(frame.subscription)?.receive(frame.event);
  }, stop.signal, raw => {
    if (raw && typeof raw === "object") {
      if ("channel" in raw && typeof raw.channel === "string" && raw.channel) return { channel: raw.channel };
      if ("subscription" in raw && typeof raw.subscription === "string" && "event" in raw)
        return { subscription: raw.subscription, event: raw.event };
    }
    throw new SyntaxError("Invalid live channel frame");
  }).then(() => end(new Error("Live session stream disconnected")), end);
  return channel;
}

/** The subscription request returns immediately; its snapshot and subsequent
 * events arrive in order on the channel. Closing a tab never ends its session. */
export function followTab(path: string, signal: AbortSignal, apply: (value: unknown) => void): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  const channel = shared ??= connect();
  const key = crypto.randomUUID();
  const done = Promise.withResolvers<void>();
  const close = () => done.resolve();
  signal.addEventListener("abort", close, { once: true });
  channel.tabs.set(key, {
    receive(value) {
      try {
        apply(value);
        if ((value as { type: string }).type === "session_ended") close();
      } catch (error) { done.reject(error); }
    },
    fail: done.reject,
  });
  const registered = channel.ready.then(async id => {
    if (!channel.tabs.has(key)) return;
    await api(path, { signal: channel.stop.signal, headers: { "X-QM-Channel": id, "X-QM-Subscription": key } });
    return id;
  });
  void registered.catch(done.reject);
  return done.promise.finally(() => {
    signal.removeEventListener("abort", close);
    channel.tabs.delete(key);
    if (!channel.tabs.size) {
      if (shared === channel) shared = undefined;
      channel.stop.abort();
    } else {
      // Wait for registration before removing it, including a close during fetch.
      // Even a lost registration response may have installed a listener. If
      // removal fails, recycle the stream so the core drops all its listeners.
      void registered.catch(() => channel.ready).then(id => {
        if (id && !channel.stop.signal.aborted) {
          return api(`/api/live/${id}/${key}`, { method: "DELETE", signal: AbortSignal.timeout(10_000) });
        }
      }).catch(channel.end);
    }
  });
}
