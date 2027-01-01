/**
 * A local fake provider server. Tests run the real `qm` against it, so the
 * provider's HTTP boundary is the only seam (see the spec's Testing Decisions).
 *
 * One script drives either wire format, so a scenario is written once and run
 * against both:
 *   - the Anthropic Messages format (`POST /v1/messages`), used by the
 *     Anthropic API and, through Pi, by Copilot's Claude models;
 *   - the OpenAI chat completions format (`POST /chat/completions`), Copilot's
 *     chat format, used through Pi by Copilot's GPT, Gemini and Grok models;
 *   - the OpenAI responses format as the Codex backend streams it over SSE
 *     (`POST /codex/responses`), used through Pi by the `codex` provider.
 */
export type Script = {
  /** Text pieces, each sent as its own streaming delta. */
  chunks: string[];
  /** Hold the last chunk until `release()` is called. */
  holdLast?: boolean;
  /** Wait this long before each text piece after the first: a reply that streams at a steady rate (the performance test). */
  chunkDelayMs?: number;
  /** Benchmark hook after each text piece enters the response stream. */
  onChunkSent?: () => void;
  /**
   * Token counts to report. `null` sends a response that carries no usage figures. `"measured"`: input tokens
   * as a quarter of the request's bytes and 20 output tokens, so that a request made smaller costs less (the
   * token-efficiency suite's runs).
   */
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number } | "measured" | null;
  /**
   * Chat completions and responses only: report usage without
   * `prompt_tokens_details` / `input_tokens_details`, so the response says
   * nothing about cached tokens.
   */
  noCachedCounts?: boolean;
  /** Anthropic messages only: begin the reply with a thinking block of these pieces ("" for one with no summary), signed. */
  thinking?: string[];
  /** The provider searched the web before its reply (the responses and Anthropic formats): its queries, and the pages it cites. */
  webSearch?: { queries: string[]; pages: { url: string; title: string }[] };
  /** End the reply with a tool call (stop reason `tool_use`). With no chunks, the reply is the tool call alone. */
  toolUse?: { id?: string; name: string; input: unknown };
  /** Answer with this HTTP error status and an error body in the wire format instead of a reply. See `failure`. */
  status?: number;
  /** The error body's type and message, with `status`. */
  errorType?: string;
  errorMessage?: string;
  /** A `retry-after` header to send with `status`. */
  retryAfter?: string;
  /** Close the connection without sending any response. */
  drop?: boolean;
  /** Close the connection after the chunks have been sent, before the reply ends. */
  dropMidStream?: boolean;
  /**
   * Fail as the request's wire does when the request is larger than the
   * model's context window. See `contextOverflow` for each shape.
   */
  overflow?: boolean;
  /**
   * Answer only a request whose body contains this text: for requests that arrive at the same time from
   * several sessions (a chief's workers), so each gets its own reply whatever the order. A request takes the
   * first queued script whose `match` it contains, else the first with no `match`.
   */
  match?: string;
};

/** A script that fails instead of replying. */
export const failure = (fields: Omit<Script, "chunks">): Script => ({ chunks: [], ...fields });

/**
 * A script that fails at the context limit, in the shape the request's wire
 * gives (matched to what each real service is known to send; ticket 10
 * records the real ones):
 *   - Anthropic messages (`/v1/messages`): 400 `invalid_request_error`,
 *     "prompt is too long: N tokens > M maximum".
 *   - Copilot (`/chat/completions`, `/responses`): 400 with
 *     `code: "model_max_prompt_tokens_exceeded"`, "prompt token count of N
 *     exceeds the limit of M".
 *   - Codex (`/codex/responses`): a 200 stream whose `error` event carries
 *     `code: "context_length_exceeded"`, "Your input exceeds the context
 *     window of this model." (the real shape, seen in ticket 10).
 */
export const contextOverflow = (): Script => ({ chunks: [], overflow: true });

export type ReceivedRequest = {
  path: string;
  headers: Record<string, string>;
  bytes: Uint8Array;
  json: any;
};

/** The scripted replies, apart from any server, so another fake (Copilot's) can serve them too. */
export type ScriptedProvider = {
  requests: ReceivedRequest[];
  script(...scripts: Script[]): void;
  /** True once the last chunk of the most recent response has been sent. */
  lastChunkSent(): boolean;
  release(): void;
  /** Answer one request, or undefined when its path is not a chat path. */
  handle(request: Request): Promise<Response | undefined>;
};

export type FakeProvider = Omit<ScriptedProvider, "handle"> & {
  url: string;
  stop(): Promise<void>;
};

export const ANTHROPIC_PATH = "/v1/messages";
export const CHAT_COMPLETIONS_PATH = "/chat/completions";
/** Where Pi's Codex provider posts, below the Codex base address. */
export const CODEX_RESPONSES_PATH = "/codex/responses";
/** Where Pi's OpenAI responses provider posts (Copilot's `/responses` models): the same format. */
export const RESPONSES_PATH = "/responses";

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const dataLine = (data: unknown) => `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;

export function scriptedProvider(): ScriptedProvider {
  const queue: Script[] = [];
  const requests: ReceivedRequest[] = [];
  let sentLast = false;
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (![ANTHROPIC_PATH, CHAT_COMPLETIONS_PATH, CODEX_RESPONSES_PATH, RESPONSES_PATH].includes(url.pathname)) return undefined;
    const chat = url.pathname === CHAT_COMPLETIONS_PATH;
    const responses = url.pathname === CODEX_RESPONSES_PATH || url.pathname === RESPONSES_PATH;
    const bytes = new Uint8Array(await request.arrayBuffer());
    const json = JSON.parse(new TextDecoder().decode(bytes));
    requests.push({ path: url.pathname, headers: Object.fromEntries(request.headers), bytes, json });

    const errorBody = (type: string, message: string) =>
      chat || responses ? { error: { message, type, code: null } } : { type: "error", error: { type, message } };
    const text = new TextDecoder().decode(bytes);
    let at = queue.findIndex((queued) => queued.match !== undefined && text.includes(queued.match));
    if (at < 0) at = queue.findIndex((queued) => queued.match === undefined);
    const script = at < 0 ? undefined : queue.splice(at, 1)[0];
    if (!script) return Response.json(errorBody("invalid_request_error", "fake provider: no scripted response left"), { status: 400 });

    if (script.status) {
      const headers: Record<string, string> = script.retryAfter ? { "retry-after": script.retryAfter } : {};
      return Response.json(errorBody(script.errorType ?? "api_error", script.errorMessage ?? "fake provider error"), { status: script.status, headers });
    }
    if (script.overflow) {
      if (url.pathname === ANTHROPIC_PATH) {
        return Response.json(errorBody("invalid_request_error", "prompt is too long: 213462 tokens > 200000 maximum"), { status: 400 });
      }
      if (url.pathname === CODEX_RESPONSES_PATH) {
        const id = `resp_fake_${requests.length}`;
        // As the real backend sent it on 2026-12-09 (ticket 10): a 200 stream whose third event is an `error`.
        const error = { message: "Your input exceeds the context window of this model. Please adjust your input and try again.", type: "invalid_request_error", param: "input", code: "context_length_exceeded" };
        const stream =
          dataLine({ type: "response.created", sequence_number: 1, response: { id, status: "in_progress" } }) +
          dataLine({ type: "response.in_progress", sequence_number: 2, response: { id, status: "in_progress" } }) +
          dataLine({ type: "error", sequence_number: 3, error });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json(
        { error: { message: "prompt token count of 140213 exceeds the limit of 128000", code: "model_max_prompt_tokens_exceeded" } },
        { status: 400 },
      );
    }
    if (script.drop) return new Response(new ReadableStream({ start: (controller) => controller.error(new Error("fake provider: dropped")) }));

    sentLast = false;
    const usage = script.usage === null ? undefined : script.usage === "measured" ? { input: Math.ceil(bytes.length / 4), output: 20 } : script.usage ?? { input: 10, output: 5 };
    const encoder = new TextEncoder();
    const n = requests.length;
    /** Send each scripted text piece, holding the last one if asked. */
    const chunks = async (onChunk: (text: string) => void) => {
      for (const [i, chunk] of script.chunks.entries()) {
        if (script.holdLast && i === script.chunks.length - 1) await held;
        if (script.chunkDelayMs && i > 0) await Bun.sleep(script.chunkDelayMs);
        onChunk(chunk);
        script.onChunkSent?.();
      }
      sentLast = true;
    };

    const body = new ReadableStream({
      async start(controller) {
        const send = (text: string) => controller.enqueue(encoder.encode(text));
        const tool = script.toolUse;
        const dropNow = async () => {
          // The pause lets the chunks reach the client before the connection goes.
          await Bun.sleep(50);
          controller.error(new Error("fake provider: dropped mid-stream"));
        };

        if (responses) {
          // The responses format as Pi's Codex provider reads it: typed events, `data:` lines only.
          const event = (data: Record<string, unknown>) => send(dataLine(data));
          const responseId = `resp_fake_${n}`;
          event({ type: "response.created", response: { id: responseId, status: "in_progress" } });
          let output = 0;
          for (const [i, query] of (script.webSearch?.queries ?? []).entries()) {
            const item = { type: "web_search_call", id: `ws_fake_${n}_${i}` };
            event({ type: "response.output_item.added", output_index: output, item: { ...item, status: "in_progress" } });
            event({ type: "response.web_search_call.searching", output_index: output, item_id: item.id });
            event({ type: "response.output_item.done", output_index: output, item: { ...item, status: "completed", action: { type: "search", query } } });
            output++;
          }
          const annotations = (script.webSearch?.pages ?? []).map((page) => ({ type: "url_citation", start_index: 0, end_index: 1, ...page }));
          const hasText = !tool || script.chunks.length > 0;
          if (hasText) {
            const itemId = `msg_fake_${n}`;
            event({ type: "response.output_item.added", output_index: output, item: { type: "message", id: itemId, role: "assistant", status: "in_progress", content: [] } });
            event({ type: "response.content_part.added", item_id: itemId, output_index: output, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
            await chunks((text) => event({ type: "response.output_text.delta", item_id: itemId, output_index: output, content_index: 0, delta: text }));
            if (script.dropMidStream) return dropNow();
            const text = script.chunks.join("");
            event({ type: "response.output_item.done", output_index: output, item: { type: "message", id: itemId, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations }] } });
            output++;
          } else {
            await chunks(() => {});
          }
          if (tool) {
            const itemId = `fc_fake_${n}`;
            const args = JSON.stringify(tool.input);
            const item = { type: "function_call", id: itemId, call_id: tool.id ?? `call_fake_${n}`, name: tool.name };
            event({ type: "response.output_item.added", output_index: output, item: { ...item, arguments: "", status: "in_progress" } });
            event({ type: "response.function_call_arguments.delta", item_id: itemId, output_index: output, delta: args });
            event({ type: "response.function_call_arguments.done", item_id: itemId, output_index: output, arguments: args });
            event({ type: "response.output_item.done", output_index: output, item: { ...item, arguments: args, status: "completed" } });
          }
          const inputTokens = usage ? usage.input + (usage.cacheRead ?? 0) : 0;
          event({
            type: "response.completed",
            response: {
              id: responseId,
              status: "completed",
              ...(usage
                ? {
                    usage: {
                      input_tokens: inputTokens,
                      output_tokens: usage.output,
                      total_tokens: inputTokens + usage.output,
                      ...(script.noCachedCounts ? {} : { input_tokens_details: { cached_tokens: usage.cacheRead ?? 0 } }),
                    },
                  }
                : {}),
            },
          });
          controller.close();
          return;
        }

        if (chat) {
          const id = `chatcmpl-fake-${n}`;
          const chunk = (delta: unknown, finish: string | null = null) =>
            send(dataLine({ id, object: "chat.completion.chunk", created: 1765000000, model: json.model, choices: [{ index: 0, delta, finish_reason: finish }] }));
          chunk({ role: "assistant", content: "" });
          await chunks((text) => chunk({ content: text }));
          if (script.dropMidStream) return dropNow();
          if (tool) {
            chunk({ tool_calls: [{ index: 0, id: tool.id ?? `call_fake_${n}`, type: "function", function: { name: tool.name, arguments: "" } }] });
            chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(tool.input) } }] });
          }
          chunk({}, tool ? "tool_calls" : "stop");
          if (usage) {
            const promptTokens = usage.input + (usage.cacheRead ?? 0);
            send(dataLine({
              id, object: "chat.completion.chunk", created: 1765000000, model: json.model, choices: [],
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: usage.output,
                total_tokens: promptTokens + usage.output,
                ...(script.noCachedCounts ? {} : { prompt_tokens_details: { cached_tokens: usage.cacheRead ?? 0 } }),
              },
            }));
          }
          send(dataLine("[DONE]"));
          controller.close();
          return;
        }

        send(sse("message_start", {
          type: "message_start",
          message: {
            id: `msg_fake_${n}`, type: "message", role: "assistant", model: json.model, content: [],
            stop_reason: null, stop_sequence: null,
            usage: usage ? { input_tokens: usage.input, output_tokens: 0, cache_creation_input_tokens: usage.cacheWrite ?? 0, cache_read_input_tokens: usage.cacheRead ?? 0 } : {},
          },
        }));
        const searched = (script.webSearch?.queries.length ?? 0) * 2;
        for (const [i, query] of (script.webSearch?.queries ?? []).entries()) {
          const id = `srvtoolu_fake_${n}_${i}`;
          send(sse("content_block_start", { type: "content_block_start", index: i * 2, content_block: { type: "server_tool_use", id, name: "web_search", input: {} } }));
          send(sse("content_block_delta", { type: "content_block_delta", index: i * 2, delta: { type: "input_json_delta", partial_json: JSON.stringify({ query }) } }));
          send(sse("content_block_stop", { type: "content_block_stop", index: i * 2 }));
          const found = script.webSearch!.pages.map((page) => ({ type: "web_search_result", ...page, encrypted_content: "fake", page_age: null }));
          send(sse("content_block_start", { type: "content_block_start", index: i * 2 + 1, content_block: { type: "web_search_tool_result", tool_use_id: id, content: found } }));
          send(sse("content_block_stop", { type: "content_block_stop", index: i * 2 + 1 }));
        }
        const thought = searched + (script.thinking ? 1 : 0);
        if (script.thinking) {
          send(sse("content_block_start", { type: "content_block_start", index: searched, content_block: { type: "thinking", thinking: "" } }));
          for (const piece of script.thinking) {
            if (piece) send(sse("content_block_delta", { type: "content_block_delta", index: searched, delta: { type: "thinking_delta", thinking: piece } }));
            await Bun.sleep(5);
          }
          send(sse("content_block_delta", { type: "content_block_delta", index: searched, delta: { type: "signature_delta", signature: "fake-signature" } }));
          send(sse("content_block_stop", { type: "content_block_stop", index: searched }));
        }
        const hasText = !tool || script.chunks.length > 0;
        if (hasText) send(sse("content_block_start", { type: "content_block_start", index: thought, content_block: { type: "text", text: "" } }));
        await chunks((text) => send(sse("content_block_delta", { type: "content_block_delta", index: thought, delta: { type: "text_delta", text } })));
        if (script.dropMidStream) return dropNow();
        if (hasText) send(sse("content_block_stop", { type: "content_block_stop", index: thought }));
        if (tool) {
          const index = thought + (hasText ? 1 : 0);
          send(sse("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: tool.id ?? `toolu_fake_${n}`, name: tool.name, input: {} } }));
          send(sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } }));
          send(sse("content_block_stop", { type: "content_block_stop", index }));
        }
        send(sse("message_delta", { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: usage ? { output_tokens: usage.output } : {} }));
        send(sse("message_stop", { type: "message_stop" }));
        controller.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }

  return {
    requests,
    script: (...scripts) => void queue.push(...scripts),
    lastChunkSent: () => sentLast,
    release: () => {
      release();
      held = new Promise<void>((resolve) => (release = resolve));
    },
    handle,
  };
}

/** A server that answers both wire formats from one script queue. */
export function startFakeProvider(idleTimeout = 10): FakeProvider {
  const provider = scriptedProvider();
  const server = Bun.serve({
    idleTimeout,
    port: 0,
    async fetch(request) {
      return (await provider.handle(request)) ?? new Response("not found", { status: 404 });
    },
  });
  const { handle: _, ...rest } = provider;
  return { ...rest, url: `http://localhost:${server.port}`, stop: () => server.stop(true) };
}
