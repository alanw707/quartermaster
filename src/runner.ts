import { runAgentLoop, type AgentContext, type AgentEvent, type AgentMessage } from "@mariozechner/pi-agent-core";
import type { Message } from "@mariozechner/pi-ai";
import { formatTurnUsage, UsageMeter } from "./cost.ts";
import { capResult, createTools, DEFAULT_TOOL_OUTPUT_CAP, toolDefinitions } from "./tools/index.ts";
import { apiKeyFor, resolveModel, watchRequests, type ProviderName } from "./gateway.ts";
import { newSessionId, SessionRecord } from "./record.ts";
import { RequestLog } from "./requests.ts";
import { decide, DEFAULT_PERMISSION_LEVEL, deniedReason, type PermissionLevel } from "./permissions.ts";
import { shellProgram } from "./tools/index.ts";
import { TurnWarnings } from "./warnings.ts";
import { AttemptLog } from "./retry.ts";

export const SYSTEM_PROMPT =
  "You are Quartermaster, a coding agent working in the user's project folder. Be concise.";

export type SessionOptions = {
  provider: ProviderName;
  modelId: string;
  cwd: string;
  /** Where streamed reply text goes. */
  write: (text: string) => void;
  /** Characters of one tool result let through to the model. */
  toolOutputCap?: number;
  /** Fixed for the session. Defaults to asking before every write, edit and command. */
  permissionLevel?: PermissionLevel;
  /** Reads the developer's answer to a permission prompt; undefined when input has ended. Without it, asked calls are denied. */
  readAnswer?: () => Promise<string | undefined>;
};

/** The session runner: drives one session's turns and records every event before acting on it. */
export class Session {
  readonly record: SessionRecord;
  private readonly messages: AgentMessage[] = [];
  private readonly model;
  private readonly tools;
  private readonly toolOutputCap: number;
  private readonly meter: UsageMeter;
  private readonly warnings: TurnWarnings;
  private readonly attempts: AttemptLog;

  constructor(private readonly options: SessionOptions) {
    this.model = resolveModel(options.provider, options.modelId);
    this.tools = createTools({ cwd: options.cwd });
    this.toolOutputCap = options.toolOutputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
    // Before the record is created, so a broken price table leaves no empty session behind.
    this.meter = new UsageMeter({ provider: options.provider, model: options.modelId, systemPrompt: SYSTEM_PROMPT, tools: toolDefinitions(this.tools) });
    this.warnings = new TurnWarnings();
    this.record = new SessionRecord(newSessionId());
    this.record.append("session_start", {
      sessionId: this.record.sessionId,
      cwd: options.cwd,
      provider: options.provider,
      model: options.modelId,
      systemPrompt: SYSTEM_PROMPT,
      tools: toolDefinitions(this.tools),
      toolOutputCap: this.toolOutputCap,
      permissionLevel: this.permissionLevel,
      shell: shellProgram(),
    });
    // Every request is written to the record, with its hash, before it is sent.
    const requests = new RequestLog(this.record);
    // Failed attempts and retries are recorded too, each retry as a request of its own.
    this.attempts = new AttemptLog(this.record, () => requests.lastIndex);
    watchRequests(options.provider, this.model, (request) => {
      requests.write(request);
      this.warnings.observeRequest(request);
    }, this.attempts);
  }

  private get permissionLevel(): PermissionLevel {
    return this.options.permissionLevel ?? DEFAULT_PERMISSION_LEVEL;
  }

  /** The loop's `beforeToolCall`: ask if the level says so, record the decision, block a denied call. */
  private async checkPermission(toolCallId: string, name: string, args: unknown) {
    const { write, readAnswer } = this.options;
    const decision = await decide({ level: this.permissionLevel, write, readAnswer }, name, args);
    if (!decision) return undefined;
    // Recorded before the tool runs, or before the denial is sent to the model.
    this.record.append("permission", { toolCallId, name, ...decision });
    return decision.decision === "denied" ? { block: true, reason: deniedReason(name) } : undefined;
  }

  /** Run one turn. Returns false when the provider reported an error. */
  async turn(text: string): Promise<boolean> {
    // Sent as a text part, not a bare string, so its bytes stay the same once
    // the provider's cache marker moves on from it to a newer message.
    const prompt: AgentMessage = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
    const context: AgentContext = { systemPrompt: SYSTEM_PROMPT, messages: this.messages, tools: this.tools };
    let ok = true;
    this.meter.startTurn(this.messages);
    this.warnings.startTurn();

    const emit = (event: AgentEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        this.options.write(event.assistantMessageEvent.delta);
      }
      if (event.type === "tool_execution_start") {
        // Recorded before the tool runs: the loop awaits this before executing.
        this.record.append("tool_call", { toolCallId: event.toolCallId, name: event.toolName, arguments: event.args });
        this.options.write(`\n[${event.toolName}] ${JSON.stringify(event.args)}\n`);
      }
      if (event.type !== "message_end") return;
      const message = event.message as Message;
      this.meter.observe(message);
      if (message.role === "user") {
        this.record.append("user_message", { message });
      } else if (message.role === "assistant") {
        this.record.append("assistant_message", { message });
        if (message.stopReason === "error" || message.stopReason === "aborted") ok = false;
      } else if (message.role === "toolResult") {
        // Recorded before the loop sends it back to the model in the next request.
        this.record.append("tool_result", { message });
      }
    };

    const newMessages = await runAgentLoop([prompt], context, {
      model: this.model,
      convertToLlm: (messages) => messages as Message[],
      getApiKey: () => apiKeyFor(this.options.provider),
      // Hidden retries would send requests the record never sees (ADR-0003).
      maxRetries: 0,
      // One tool at a time, so each call's record events sit together and in order.
      toolExecution: "sequential",
      beforeToolCall: async ({ toolCall, args }) => this.checkPermission(toolCall.id, toolCall.name, args),
      afterToolCall: async ({ result }) => capResult(result, this.toolOutputCap),
    }, emit);

    this.messages.push(...newMessages);
    this.options.write("\n");
    const usage = this.meter.endTurn();
    this.record.append("turn_usage", usage);
    // On stderr, so stdout carries the reply and nothing else.
    process.stderr.write(formatTurnUsage(usage, this.meter.total()));
    for (const warning of this.warnings.endTurn(usage)) {
      this.record.append("warning", warning);
      process.stderr.write(warning.text + "\n");
    }
    if (!ok) {
      const last = newMessages.at(-1) as Message | undefined;
      console.error(`qm: ${this.attempts.explain(last?.role === "assistant" ? last : undefined)}`);
    }
    return ok;
  }

  end(reason: string): void {
    this.record.append("session_end", { reason });
  }
}
