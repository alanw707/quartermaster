import { ApiError, json, type Router } from "./router.ts";

/** What a channel carries: a live session's events (`LiveWireEvent` in live-api.ts), told apart by type. */
type ChannelEvent = { type: string };

/** A desktop window shares one authenticated stream across its open tabs.
 * Each tab opening has its own key so a late close cannot unsubscribe a reopened tab. */
type Channel = {
  send: (subscription: string, event: ChannelEvent) => void;
  listeners: Map<string, () => void>;
};

export function liveChannels(router: Router) {
  const channels = new Map<string, Channel>();
  const encoder = new TextEncoder();
  router.get("/api/live/events", ({ request }) => {
    const id = crypto.randomUUID();
    const listeners = new Map<string, () => void>();
    let heartbeat: ReturnType<typeof setInterval>;
    const close = () => {
      clearInterval(heartbeat);
      channels.delete(id);
      for (const stop of listeners.values()) stop();
      listeners.clear();
      request.signal.removeEventListener("abort", close);
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (value: unknown) => controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
        channels.set(id, { listeners, send(subscription, event) {
          write({ subscription, event });
          if (event.type === "session_ended") listeners.delete(subscription);
        } });
        request.signal.addEventListener("abort", close, { once: true });
        // Repeat the handshake while idle so a half-open connection is detectable.
        heartbeat = setInterval(() => write({ channel: id }), 10_000);
        write({ channel: id });
      },
      cancel: close,
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
  });

  router.delete("/api/live/:channel/:subscription", ({ params }) => {
    const listeners = channels.get(params.channel!)?.listeners;
    listeners?.get(params.subscription!)?.();
    listeners?.delete(params.subscription!);
    return json({ closed: true });
  });

  return (channel: string, subscription: string, subscribe: (send: (event: ChannelEvent) => void) => () => void) => {
    const target = channels.get(channel);
    if (!target) throw new ApiError(409, "Live channel disconnected");
    if (!/^[a-z0-9-]{1,64}$/i.test(subscription)) throw new ApiError(400, "Invalid subscription");
    if (target.listeners.has(subscription)) throw new ApiError(409, "Subscription already open");
    target.listeners.set(subscription, subscribe(event => target.send(subscription, event)));
    return json({ subscribed: true });
  };
}
