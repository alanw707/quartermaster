import type { Api, AssistantMessage, Message, Model } from "@mariozechner/pi-ai";
import { planIn, wordsOf } from "./plan-draft.ts";
import type { Connection } from "./gateway.ts";
import { textOf } from "./message-text.ts";

/**
 * The next message a developer is likely to send, offered in the empty message box after a reply (ADR-0033).
 * One small request of its own to the session's model, with the last message and the reply and nothing else.
 */
export const SUGGESTION = "suggestion";

/** Characters of the last message and of the reply that are sent: their ends say what comes next. */
const TAIL = 3000;
const LONGEST = 160;

const PROMPT = `You predict what a developer types next to their coding agent. Given their last message and the agent's reply, write the one message they most likely send next, in their voice and language: a short instruction or answer of at most 12 words, such as "yes, merge it" or "run the tests again". If the agent asked a question, answer it the way they most likely would. Never suggest deleting, publishing, paying for or sending anything the reply did not propose. Reply with the message alone, or with NONE when nothing is clearly next.`;

const tail = (text: string) => (text.length > TAIL ? `…${text.slice(-TAIL)}` : text);

/** What the request holds, or undefined when the session's last message is not a finished reply to one. */
export function suggestionPrompt(messages: readonly unknown[]): string | undefined {
  const list = messages as readonly Message[];
  const reply = list.at(-1);
  if (reply?.role !== "assistant" || reply.stopReason !== "stop") return undefined;
  const said = textOf(reply.content).trim();
  const asked = list.findLast((message) => message.role === "user");
  // A reply that ends in a plan (ADR-0037) says what is next itself: Start.
  if (!said || !asked || planIn(said)) return undefined;
  return `Developer's last message:\n${tail(wordsOf(textOf(asked.content)).trim())}\n\nAgent's reply:\n${tail(said)}`;
}

/** The characters sent, for counting locally when the provider reports no usage. */
export const suggestionCharacters = (prompt: string) => PROMPT.length + prompt.length;

export async function askSuggestion(connection: Connection, prompt: string, signal: AbortSignal): Promise<AssistantMessage> {
  const model = connection.model as Model<Api>;
  const messages: Message[] = [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }];
  // As little thought as the model allows: a guess that comes late is no use.
  const least = ["off", "minimal", "low"].find((level) => connection.thinkingLevels.includes(level));
  const stream = await connection.stream(model, { systemPrompt: PROMPT, messages, tools: [] }, {
    signal, maxRetries: 0,
    ...(model.reasoning && least && least !== "off" ? { reasoning: least as "minimal" | "low" } : {}),
  });
  return stream.result();
}

/** The suggestion in a reply: one line, without quotes round it; undefined for none, or for what is no short message. */
export function suggestionIn(message: AssistantMessage): string | undefined {
  if (message.stopReason !== "stop") return undefined;
  const text = textOf(message.content).trim().replace(/^["'“‘]+|["'”’]+$/g, "").trim();
  if (!text || /^none\.?$/i.test(text) || text.includes("\n") || text.length > LONGEST || text.startsWith("/")) return undefined;
  return text;
}
