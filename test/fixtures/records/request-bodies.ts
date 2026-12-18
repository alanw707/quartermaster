import type { SentRequest } from "../../../src/requests.ts";

/**
 * Synthetic provider requests for the request log tests (ADR-0030): what a
 * session's requests look like on the wire, without running one. Each request
 * repeats the conversation so far, one turn longer, with the provider's cache
 * marker on the newest message, as the Anthropic and Responses wires send it.
 * Deterministic, so a record written from them can be compared byte for byte.
 */

const encode = (text: string) => new TextEncoder().encode(text);
const sent = (url: string, text: string | undefined): SentRequest => ({
  method: "POST",
  url,
  headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
  bytes: text === undefined ? undefined : encode(text),
});

/** A tool output of about `size` characters, different for each `i`. */
function output(i: number, size: number): string {
  const line = `src/module${i}.ts:${i}: export function step${i}(input: number): number { return input + ${i}; } // é ✓\n`;
  return line.repeat(Math.max(1, Math.ceil(size / line.length))).slice(0, size);
}

const SYSTEM = [{ type: "text", text: "You are a senior software engineer. ".repeat(80) }];
const TOOLS = ["read", "write", "edit", "shell", "grep", "find", "ls"].map((name) => ({
  name,
  description: `The ${name} tool. `.repeat(30),
  input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
}));

/**
 * An Anthropic Messages conversation of `turns` tool calls after one question:
 * request n sends the question and n - 1 call/result pairs, the newest message
 * marked for the cache. `outputSize` sets each tool result's length.
 */
export function anthropicSession(turns: number, outputSize = 400, url = "https://api.example.test/v1/messages"): SentRequest[] {
  const history: Record<string, unknown>[] = [{ role: "user", content: [{ type: "text", text: "Fix the failing build, please." }] }];
  const requests: SentRequest[] = [];
  for (let n = 0; n < turns; n++) {
    const messages = history.map((message, i) =>
      i === history.length - 1
        ? { ...message, content: (message.content as Record<string, unknown>[]).map((part, j, all) => (j === all.length - 1 ? { ...part, cache_control: { type: "ephemeral" } } : part)) }
        : message,
    );
    requests.push(sent(url, JSON.stringify({ model: "claude-test", messages, system: SYSTEM, tools: TOOLS, max_tokens: 32000, stream: true })));
    const id = `toolu_${String(n).padStart(4, "0")}`;
    history.push({ role: "assistant", content: [{ type: "text", text: `Step ${n}: reading module ${n}.` }, { type: "tool_use", id, name: "read", input: { path: `src/module${n}.ts` } }] });
    history.push({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output(n, outputSize) }] });
  }
  return requests;
}

/** A Responses conversation: `input` grows by one call and its output each request, with `instructions` and `tools`. */
export function responsesSession(turns: number, url = "https://api.example.test/v1/responses"): SentRequest[] {
  const input: Record<string, unknown>[] = [{ role: "user", content: [{ type: "input_text", text: "Summarise the repository." }] }];
  const requests: SentRequest[] = [];
  for (let n = 0; n < turns; n++) {
    requests.push(sent(url, JSON.stringify({ model: "gpt-test", instructions: "Be brief.", input, tools: [{ type: "function", name: "read" }], stream: true })));
    input.push({ type: "function_call", call_id: `call_${n}`, name: "read", arguments: JSON.stringify({ path: `doc${n}.md` }) });
    input.push({ type: "function_call_output", call_id: `call_${n}`, output: output(n, 200) });
  }
  return requests;
}

/**
 * A mixed run for the byte-for-byte comparison: a growing conversation, one
 * request whose body could not be read, one not written as JSON.stringify
 * writes it (kept raw), an earlier message changed, and a Responses run.
 */
export function mixedSession(): SentRequest[] {
  const anthropic = anthropicSession(12, 300);
  const changed = (request: SentRequest) => {
    const body = JSON.parse(new TextDecoder().decode(request.bytes));
    body.messages[1] = { role: "assistant", content: "An earlier reply, changed." };
    return { ...request, bytes: encode(JSON.stringify(body)) };
  };
  const spaced = (request: SentRequest) => ({ ...request, bytes: encode(new TextDecoder().decode(request.bytes).replace('"stream":true', '"stream": true')) });
  return [
    ...anthropic.slice(0, 5),
    sent("https://api.example.test/v1/messages", undefined),
    ...anthropic.slice(5, 7),
    spaced(anthropic[7]!),
    ...anthropic.slice(8, 10),
    changed(anthropic[10]!),
    changed(anthropic[11]!),
    ...responsesSession(6),
  ];
}
