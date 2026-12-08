import { runAgentLoop, type AgentContext, type AgentEvent, type AgentMessage } from "@mariozechner/pi-agent-core";
import type { Message } from "@mariozechner/pi-ai";
import { apiKeyFor, resolveModel, watchRequests, type ProviderName } from "./gateway.ts";
import { newSessionId, SessionRecord } from "./record.ts";
import { RequestLog } from "./requests.ts";

export const SYSTEM_PROMPT =
  "You are Quartermaster, a coding agent working in the user's project folder. Be concise.";

export type SessionOptions = {
  provider: ProviderName;
  modelId: string;
  cwd: string;
  /** Where streamed reply text goes. */
  write: (text: string) => void;
};

/** The session runner: drives one session's turns and records every event before acting on it. */
export class Session {
  readonly record: SessionRecord;
  private readonly messages: AgentMessage[] = [];
  private readonly model;

  constructor(private readonly options: SessionOptions) {
    this.model = resolveModel(options.provider, options.modelId);
    this.record = new SessionRecord(newSessionId());
    this.record.append("session_start", {
      sessionId: this.record.sessionId,
      cwd: options.cwd,
      provider: options.provider,
      model: options.modelId,
      systemPrompt: SYSTEM_PROMPT,
      tools: [],
    });
    // Every request is written to the record, with its hash, before it is sent.
    const requests = new RequestLog(this.record);
    watchRequests(options.provider, this.model, (request) => requests.write(request));
  }

  /** Run one turn. Returns false when the provider reported an error. */
  async turn(text: string): Promise<boolean> {
    const prompt: AgentMessage = { role: "user", content: text, timestamp: Date.now() };
    const context: AgentContext = { systemPrompt: SYSTEM_PROMPT, messages: this.messages, tools: [] };
    let ok = true;

    const emit = (event: AgentEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        this.options.write(event.assistantMessageEvent.delta);
      }
      if (event.type !== "message_end") return;
      const message = event.message as Message;
      if (message.role === "user") {
        this.record.append("user_message", { message });
      } else if (message.role === "assistant") {
        this.record.append("assistant_message", { message });
        if (message.stopReason === "error" || message.stopReason === "aborted") ok = false;
      }
    };

    const newMessages = await runAgentLoop([prompt], context, {
      model: this.model,
      convertToLlm: (messages) => messages as Message[],
      getApiKey: () => apiKeyFor(this.options.provider),
      // Hidden retries would send requests the record never sees (ADR-0003).
      maxRetries: 0,
    }, emit);

    this.messages.push(...newMessages);
    this.options.write("\n");
    if (!ok) {
      const last = newMessages.at(-1) as Message | undefined;
      const reason = last?.role === "assistant" ? last.errorMessage : undefined;
      console.error(`qm: the provider request failed: ${reason ?? "unknown error"}`);
    }
    return ok;
  }

  end(reason: string): void {
    this.record.append("session_end", { reason });
  }
}
