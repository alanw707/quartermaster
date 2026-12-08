/**
 * A local fake provider server. Tests run the real `qm` against it, so the
 * provider's HTTP boundary is the only seam (see the spec's Testing Decisions).
 * It speaks the Anthropic Messages wire format; later tickets add Copilot's.
 */
export type Script = {
  /** Text pieces, each sent as its own streaming delta. */
  chunks: string[];
  /** Hold the last chunk until `release()` is called. */
  holdLast?: boolean;
  /** Token counts to report. `null` sends a response that carries no usage figures. */
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number } | null;
  /** End the reply with a tool call (stop reason `tool_use`). With no chunks, the reply is the tool call alone. */
  toolUse?: { id?: string; name: string; input: unknown };
};

export type ReceivedRequest = {
  path: string;
  headers: Record<string, string>;
  bytes: Uint8Array;
  json: any;
};

export type FakeProvider = {
  url: string;
  requests: ReceivedRequest[];
  script(...scripts: Script[]): void;
  /** True once the last chunk of the most recent response has been sent. */
  lastChunkSent(): boolean;
  release(): void;
  stop(): Promise<void>;
};

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function startFakeProvider(): FakeProvider {
  const queue: Script[] = [];
  const requests: ReceivedRequest[] = [];
  let sentLast = false;
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const json = JSON.parse(new TextDecoder().decode(bytes));
      requests.push({ path: url.pathname, headers: Object.fromEntries(request.headers), bytes, json });

      if (url.pathname !== "/v1/messages") return new Response("not found", { status: 404 });
      const script = queue.shift();
      if (!script) return Response.json({ type: "error", error: { type: "invalid_request_error", message: "fake provider: no scripted response left" } }, { status: 400 });

      sentLast = false;
      const usage = script.usage === null ? undefined : script.usage ?? { input: 10, output: 5 };
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(sse(event, data)));
          send("message_start", {
            type: "message_start",
            message: {
              id: `msg_fake_${requests.length}`, type: "message", role: "assistant", model: json.model, content: [],
              stop_reason: null, stop_sequence: null,
              usage: usage ? { input_tokens: usage.input, output_tokens: 0, cache_creation_input_tokens: usage.cacheWrite ?? 0, cache_read_input_tokens: usage.cacheRead ?? 0 } : {},
            },
          });
          const tool = script.toolUse;
          const hasText = !tool || script.chunks.length > 0;
          if (hasText) send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
          for (const [i, chunk] of script.chunks.entries()) {
            if (script.holdLast && i === script.chunks.length - 1) await held;
            send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } });
          }
          sentLast = true;
          if (hasText) send("content_block_stop", { type: "content_block_stop", index: 0 });
          if (tool) {
            const index = hasText ? 1 : 0;
            send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: tool.id ?? `toolu_fake_${requests.length}`, name: tool.name, input: {} } });
            send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } });
            send("content_block_stop", { type: "content_block_stop", index });
          }
          send("message_delta", { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: usage ? { output_tokens: usage.output } : {} });
          send("message_stop", { type: "message_stop" });
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });

  return {
    url: `http://localhost:${server.port}`,
    requests,
    script: (...scripts) => void queue.push(...scripts),
    lastChunkSent: () => sentLast,
    release: () => {
      release();
      held = new Promise<void>((resolve) => (release = resolve));
    },
    stop: () => server.stop(true),
  };
}
