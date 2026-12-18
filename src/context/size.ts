/** A planning allowance, never a provider charge. Image cost varies by model, resolution and detail. */
export const IMAGE_TOKENS = 1024;

/** Keep fractional weights until allocation, round once for a standalone estimate. */
export const characterWeight = (chars: number) => chars / 4;
export const estimate = (chars: number) => Math.ceil(characterWeight(chars));
export const fixedCharacters = (prompt: string, tools: readonly unknown[]) =>
  prompt.length + (tools.length ? JSON.stringify(tools).length : 0);

/** Strip only structured media blocks from the sizing copy. Keep text, arguments and recorded bytes intact. */
export function sizedJson(value: unknown) {
  let images = 0;
  let opaque = false;
  // Visit protocol envelopes only. Schemas, tool arguments and JSON output are user data.
  function block(item: any): unknown {
    if (!item || typeof item !== "object") return item;
    if ((item.type === "image" && (typeof item.data === "string" || item.source)) ||
        ((item.type === "input_image" || item.type === "image_url") && item.image_url)) {
      images++;
      return null;
    }
    if (item.type === "tool_result" && Array.isArray(item.content)) return { ...item, content: item.content.map(block) };
    const keys = item.type === "thinking" ? ["thinkingSignature", "signature"]
      : item.type === "reasoning" ? ["encrypted_content"]
      : item.type === "text" ? ["textSignature"]
      : item.type === "redacted_thinking" ? ["data"] : [];
    let copy = item;
    for (const key of keys) {
      if (typeof item[key] !== "string") continue;
      opaque = true;
      if (copy === item) copy = { ...item };
      delete copy[key];
    }
    return copy;
  }
  function message(item: any): unknown {
    if (!item || typeof item !== "object") return item;
    if (item.type === "function_call_output" && Array.isArray(item.output)) return { ...item, output: item.output.map(block) };
    if (Array.isArray(item.content)) return { ...block(item) as object, content: item.content.map(block) };
    return block(item);
  }
  const body = value as { messages?: unknown; input?: unknown } | null;
  const copy = Array.isArray(value) ? value.map(message)
    : Array.isArray(body?.messages) ? { ...body, messages: body.messages.map(message) }
    : Array.isArray(body?.input) ? { ...body, input: body.input.map(message) }
    : message(value);
  const json = JSON.stringify(copy);
  return { json, images, opaque };
}

/** The runner's local metadata (timings, usage, stored copies) isn't part of model input. */
const sizedFields = (message: unknown) => {
  if (!message || typeof message !== "object" || !("role" in message) || !("content" in message)) return message;
  const { role, content, toolCallId, toolName, isError } = message as Record<string, unknown>;
  return { role, content, toolCallId, toolName, isError };
};

type MessageSize = { role: unknown; content: unknown; toolCallId: unknown; toolName: unknown; isError: unknown; chars: number; images: number };

/**
 * Each message's size, by the message object. A history is the same message
 * objects request after request, so only new messages are sized: the JSON of
 * an array is its items' JSON, comma-separated, inside brackets. An entry is
 * used only while the fields sized are the very values it was sized from.
 */
const messageSizes = new WeakMap<object, MessageSize>();

function sizeOf(message: unknown): { chars: number; images: number } {
  const sized = (value: unknown) => {
    const { json, images } = sizedJson([value]);
    // Without its brackets: the item as it is written inside the history's array.
    return { chars: json.length - 2, images };
  };
  if (!message || typeof message !== "object") return sized(message);
  const m = message as Record<string, unknown>;
  const known = messageSizes.get(message);
  if (known && known.role === m.role && known.content === m.content && known.toolCallId === m.toolCallId && known.toolName === m.toolName && known.isError === m.isError) return known;
  const size = sized(sizedFields(message));
  messageSizes.set(message, { role: m.role, content: m.content, toolCallId: m.toolCallId, toolName: m.toolName, isError: m.isError, ...size });
  return size;
}

export function historyCharacters(messages: readonly unknown[]): number {
  let chars = 2 + Math.max(0, messages.length - 1);
  let images = 0;
  for (const message of messages) {
    const size = sizeOf(message);
    chars += size.chars;
    images += size.images;
  }
  return chars + images * IMAGE_TOKENS * 4;
}

export function contextCharacters(value: unknown): number {
  const { json, images } = sizedJson(value);
  return json.length + images * IMAGE_TOKENS * 4;
}
