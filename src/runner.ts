import { runAgentLoop, type AgentContext, type AgentEvent, type AgentMessage } from "@mariozechner/pi-agent-core";
import type { Message } from "@mariozechner/pi-ai";
import { UsageMeter } from "./cost.ts";
import { capResult, createTools, DEFAULT_TOOL_OUTPUT_CAP, toolDefinitions } from "./tools/index.ts";
import type { Connection } from "./gateway.ts";
import { newSessionId, SessionRecord } from "./record.ts";
import { RequestLog } from "./requests.ts";
import { decide, DEFAULT_PERMISSION_LEVEL, deniedReason, type PermissionLevel } from "./permissions.ts";
import { chooseShell, GIT_BASH_NOT_FOUND, type ShellChoice } from "./tools/index.ts";
import { TurnWarnings } from "./warnings.ts";
import { AttemptLog } from "./retry.ts";
import type { InterruptOutcome } from "./interrupt.ts";
import type { EndReason, RunnerEvent, RunnerEventListener } from "./events.ts";
import { textOf } from "./message-text.ts";
import type { WrittenByQuartermaster } from "./handoff.ts";
import { handoffTrigger, type HandoffSettings, type HandoffTrigger } from "./handoff-settings.ts";
import { ConfigError, loadSettings, type LoadedSettings } from "./settings.ts";

/** The tool result for a call that Ctrl+C stopped before it ran. */
const INTERRUPTED_REASON = "The user interrupted the turn (Ctrl+C) before this call ran. It did not run and nothing was changed.";

export const SYSTEM_PROMPT =
  "You are Quartermaster, a coding agent working in the user's project folder. Be concise.";

export type SessionOptions = {
  /** The provider and model, from the gateway's `connect`. The runner never asks which provider it is. */
  connection: Connection;
  cwd: string;
  /** Hears everything the runner has to say; the runner prints nothing itself. See events.ts. */
  onEvent: RunnerEventListener;
  /** Characters of one tool result let through to the model. */
  toolOutputCap?: number;
  /** Fixed for the session. Defaults to asking before every write, edit and command. */
  permissionLevel?: PermissionLevel;
  /** Reads the developer's answer to a permission prompt; undefined when input has ended. Without it, asked calls are denied. */
  readAnswer?: (signal?: AbortSignal) => Promise<string | undefined>;
  /**
   * The Handoff this session starts from, recorded as `started_from` right
   * after `session_start` (ADR-0002). `autoContinueCount`, when the session
   * was started by auto-continue: the automatic Handoffs in a row so far,
   * this one included.
   */
  startedFrom?: StartedFrom;
  /**
   * The settings for this session's folder, when the client has loaded them
   * already (`qm run` does, for the default provider and model). Otherwise
   * they are loaded here, from `cwd`. Either way they are read once, at start.
   */
  settings?: LoadedSettings;
};

/** A session's `started_from`: the Handoff it starts from, and the auto-continue count it carries (ticket 06). */
export type StartedFrom = { sessionId: string; text: string; autoContinueCount?: number };

/**
 * What auto-continue does with an automatic Handoff: `start` the new session
 * at once, as the `count`th of `limit` in a row; `wait` for the developer,
 * because `handoff.autoContinue` is off; or wait because the `limit` is reached.
 */
export type AutoContinue = { do: "start"; count: number; limit: number } | { do: "wait" } | { do: "limit"; limit: number };

/** What a turn was doing when it was interrupted, as written to the `interrupt` event. */
type TurnPhase = { during: "reply" | "tool" | "permission"; toolCallId?: string };

/** The session runner: drives one session's turns and records every event before acting on it. */
export class Session {
  readonly record: SessionRecord;
  private readonly messages: AgentMessage[] = [];
  private readonly model;
  private readonly tools;
  private readonly toolOutputCap: number;
  private readonly meter: UsageMeter;
  private readonly warnings: TurnWarnings;
  /** The `handoff` settings, read once at session start. */
  private readonly handoffSettings: HandoffSettings;
  /** The settings this session started with: values, their sources, and notices about the files. */
  readonly settings: LoadedSettings;
  /**
   * Every project file (`.quartermaster/...`) this session used, relative to
   * its folder, as its `session_start` lists them. Every folder is trusted:
   * they always apply, and are listed instead of asked about.
   */
  readonly projectFiles: string[];
  /** The shell the shell tool runs commands in, from the `shell` setting; `shell.label` is what the system prompt's `{{shell}}` names. */
  readonly shell: ShellChoice;
  /** Set when the last turn ended at or past `handoff.contextShare`; see `handoffDue`. */
  private due: HandoffTrigger | undefined;
  /** Automatic Handoffs in a row that ended in auto-continue, up to this session; 0 once the developer types a message. */
  private autoContinueCount: number;
  private readonly attempts: AttemptLog;
  private readonly responses: { settled(): Promise<void>; within<T>(work: () => T): T };
  private turns = 0;
  /** The running turn's abort controller; undefined between turns. */
  private current: AbortController | undefined;
  private phase: TurnPhase = { during: "reply" };
  private endReason: EndReason | undefined;
  /** Whether Ctrl+C stopped the last turn that ran. */
  private interruptedLast = false;
  /** The reply streamed so far and not yet recorded; see `replyInProgress`. */
  private streaming = "";
  /**
   * The text of the reply being streamed that is not in the record yet: empty
   * once its `assistant_message` is recorded. A client that opens mid-reply
   * reads the record and this in one step, and so sees every piece of the reply once.
   */
  get replyInProgress(): string {
    return this.streaming;
  }
  get lastTurnInterrupted(): boolean {
    return this.interruptedLast;
  }

  constructor(private readonly options: SessionOptions) {
    const { connection } = options;
    // First: a config file that cannot be used stops the session before anything is made.
    this.settings = options.settings ?? loadSettings(options.cwd);
    this.projectFiles = [...this.settings.projectFiles];
    this.model = connection.model;
    const { settings } = this.settings;
    // Then the shell: a `bash` setting without Git Bash stops the session here too, naming
    // the file that set it. Not when the shell tool is off, as nothing would run in it.
    let shell = chooseShell(settings.shell);
    if (!shell && !settings.tools.shell) shell = { name: settings.shell, program: "bash", recorded: "bash", label: "Git Bash" };
    if (!shell) {
      const source = this.settings.sources.shell;
      throw new ConfigError((source === "project" && this.settings.files.project) || this.settings.files.user, `has a "shell" that ${GIT_BASH_NOT_FOUND}`);
    }
    this.shell = shell;
    this.toolOutputCap = options.toolOutputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
    // The tool set: the tools the settings leave on, fixed for the session (ADR-0006).
    this.tools = createTools(
      { cwd: options.cwd, outputCap: this.toolOutputCap, gitignore: settings.search.gitignore },
      { on: settings.tools, shell },
    );
    // Before the record is created, so a broken price table leaves no empty session behind.
    this.meter = new UsageMeter({
      provider: connection.provider,
      model: connection.model.id,
      systemPrompt: SYSTEM_PROMPT,
      tools: toolDefinitions(this.tools),
      contextLimit: connection.contextLimit?.tokens,
    });
    this.warnings = new TurnWarnings(this.settings.settings.warnings);
    this.handoffSettings = this.settings.settings.handoff;
    this.autoContinueCount = options.startedFrom?.autoContinueCount ?? 0;
    this.record = new SessionRecord(newSessionId());
    this.record.append("session_start", {
      sessionId: this.record.sessionId,
      cwd: options.cwd,
      provider: connection.provider,
      model: connection.model.id,
      // The wire format Pi speaks for this model, e.g. "anthropic-messages" or "openai-completions".
      wire: connection.model.api,
      ...(connection.contextLimit ? { contextLimit: connection.contextLimit } : {}),
      systemPrompt: SYSTEM_PROMPT,
      tools: toolDefinitions(this.tools),
      toolOutputCap: this.toolOutputCap,
      permissionLevel: this.permissionLevel,
      shell: this.shell.recorded,
      projectFiles: this.projectFiles,
    });
    if (options.startedFrom) {
      const { sessionId, text, autoContinueCount } = options.startedFrom;
      this.record.append("started_from", { sessionId, text, ...(autoContinueCount !== undefined ? { autoContinueCount } : {}) });
    }
    // Every request is written to the record, with its hash, before it is sent.
    const requests = new RequestLog(this.record);
    // Failed attempts and retries are recorded too, each retry as a request of its own.
    this.attempts = new AttemptLog(this.record, () => requests.lastIndex, (text) => this.emit({ type: "retry", text }));
    this.responses = connection.watch(
      (request) => {
        requests.write(request);
        this.warnings.observeRequest(request);
      },
      this.attempts,
      (scan) => this.meter.noteResponse(scan),
    );
  }

  private emit(event: RunnerEvent): void {
    this.options.onEvent(event);
  }

  private get permissionLevel(): PermissionLevel {
    return this.options.permissionLevel ?? DEFAULT_PERMISSION_LEVEL;
  }

  /** The loop's `beforeToolCall`: ask if the level says so, record the decision, block a denied call. */
  private async checkPermission(toolCallId: string, name: string, args: unknown, signal?: AbortSignal) {
    // A call reached after Ctrl+C does not run, and nobody is asked about it.
    if (signal?.aborted) return { block: true, reason: INTERRUPTED_REASON };
    const ask = (description: string) => this.emit({ type: "permission_asked", toolCallId, name, arguments: args, description });
    this.phase = { during: "permission", toolCallId };
    const decision = await decide({ level: this.permissionLevel, ask, readAnswer: this.options.readAnswer, signal }, name, args);
    this.phase = { during: "tool", toolCallId };
    if (!decision) return undefined;
    // Recorded before the tool runs, or before the denial is sent to the model.
    this.record.append("permission", { toolCallId, name, ...decision });
    this.emit({ type: "permission_decided", toolCallId, name, ...decision });
    if (decision.by === "interrupt") return { block: true, reason: INTERRUPTED_REASON };
    return decision.decision === "denied" ? { block: true, reason: deniedReason(name) } : undefined;
  }

  /**
   * Ctrl+C. Stops the running turn: the stream is aborted, a running command
   * is killed with its child processes, a waiting permission prompt is
   * denied. The `interrupt` event is recorded before anything is stopped.
   */
  interrupt(): InterruptOutcome {
    const controller = this.current;
    if (!controller) return "idle";
    if (controller.signal.aborted) return "already";
    this.record.append("interrupt", { turn: this.turns, ...this.phase });
    controller.abort();
    return "interrupted";
  }

  /**
   * Run one turn. Returns false when the provider reported an error. `marker`
   * marks a message Quartermaster wrote in place of the developer; it goes
   * into the record's `user_message` for `text` only, never to the provider.
   */
  async turn(text: string, marker?: WrittenByQuartermaster): Promise<boolean> {
    // Sent as a text part, not a bare string, so its bytes stay the same once
    // the provider's cache marker moves on from it to a newer message.
    const prompt: AgentMessage = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
    const context: AgentContext = { systemPrompt: SYSTEM_PROMPT, messages: this.messages, tools: this.tools };
    let ok = true;
    let promptRecorded = false;
    this.meter.startTurn(this.messages);
    this.warnings.startTurn();
    this.attempts.startStep();
    // A message the developer typed counts automatic Handoffs afresh. Not a drafting
    // message, nor a started session's first message, which is the Handoff itself.
    const handoffSent = this.turns === 0 && this.options.startedFrom !== undefined;
    const typedByDeveloper = !marker && !handoffSent;
    if (typedByDeveloper) this.autoContinueCount = 0;
    this.turns++;
    const controller = new AbortController();
    this.current = controller;
    this.phase = { during: "reply" };

    const emit = (event: AgentEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        this.streaming += event.assistantMessageEvent.delta;
        this.emit({ type: "text_delta", text: event.assistantMessageEvent.delta });
      }
      if (event.type === "tool_execution_start") {
        // Recorded before the tool runs: the loop awaits this before executing.
        this.record.append("tool_call", { toolCallId: event.toolCallId, name: event.toolName, arguments: event.args });
        this.emit({ type: "tool_call", toolCallId: event.toolCallId, name: event.toolName, arguments: event.args });
        this.phase = { during: "tool", toolCallId: event.toolCallId };
      }
      if (event.type === "tool_execution_end") {
        this.phase = { during: "reply" };
        // The loop's next request comes after this.
        this.attempts.startStep();
      }
      if (event.type !== "message_end") return;
      const message = event.message as Message;
      this.meter.observe(message);
      if (message.role === "user") {
        // The turn's prompt is its first user message; only it carries the marker.
        this.record.append("user_message", { message, ...(promptRecorded ? {} : marker) });
        promptRecorded = true;
      } else if (message.role === "assistant") {
        this.record.append("assistant_message", { message });
        this.streaming = "";
        if (message.stopReason === "error" || message.stopReason === "aborted") ok = false;
      } else if (message.role === "toolResult") {
        // Recorded before the loop sends it back to the model in the next request.
        this.record.append("tool_result", { message });
        this.emit({ type: "tool_result", toolCallId: message.toolCallId, name: message.toolName, text: textOf(message.content), isError: message.isError });
      }
    };

    // Inside `within`, every request the turn sends is recorded in this session's record, and no other's.
    const newMessages = await this.responses.within(() => runAgentLoop([prompt], context, {
      model: this.model,
      convertToLlm: (messages) => messages as Message[],
      // Hidden retries would send requests the record never sees (ADR-0003).
      maxRetries: 0,
      // For a provider that keys its prompt cache on it; the gateway decides whether to send it.
      sessionId: this.record.sessionId,
      // One tool at a time, so each call's record events sit together and in order.
      toolExecution: "sequential",
      beforeToolCall: async ({ toolCall, args }, signal) => this.checkPermission(toolCall.id, toolCall.name, args, signal),
      afterToolCall: async ({ result }) => capResult(result, this.toolOutputCap),
      // After Ctrl+C the turn ends once its tool calls have results: no further request is sent.
      shouldStopAfterTurn: () => controller.signal.aborted,
    }, emit, controller.signal, this.options.connection.stream));
    this.current = undefined;
    // A reply cut off before it was recorded is not in progress any more.
    this.streaming = "";
    const interrupted = controller.signal.aborted;
    this.interruptedLast = interrupted;

    this.messages.push(...newMessages);
    // Every response of the turn has been read for what it said about usage.
    await this.responses.settled();
    const usage = this.meter.endTurn();
    this.record.append("turn_usage", usage);
    this.emit({ type: "turn_usage", usage, total: this.meter.total() });
    // Judged only here, once the turn has ended: never between its tool calls.
    // Not after a drafting turn, nor after Ctrl+C, which hands the prompt back.
    this.due = marker || interrupted ? undefined : handoffTrigger(this.handoffSettings, usage);
    for (const warning of this.warnings.endTurn(usage, marker ? "drafting" : this.due ? "next" : undefined)) {
      this.record.append("warning", warning);
      this.emit({ type: "warning", warning });
    }
    if (interrupted) {
      this.emit({ type: "interrupted", turn: this.turns });
    } else if (!ok) {
      const last = newMessages.at(-1) as Message | undefined;
      this.emit({ type: "failure", text: `qm: ${this.attempts.explain(last?.role === "assistant" ? last : undefined)}` });
    }
    this.emit({ type: "turn_ended", turn: this.turns, ok, interrupted });
    return ok;
  }

  /**
   * Whether the automatic Handoff is on in the settings but can never fire,
   * because the model's context limit is unknown. A client says so once at
   * session start: only an asked-for Handoff will come.
   */
  get handoffTriggerUnavailable(): boolean {
    return this.handoffSettings.contextShare !== null && this.meter.contextLimit === null;
  }

  /**
   * The automatic trigger: set when the last turn ended at or past
   * `handoff.contextShare` of a known context limit. A client checks it after
   * each turn and, when set, requests a Handoff before reading the next message.
   * Cleared by the next turn, including the drafting turn itself.
   */
  get handoffDue(): HandoffTrigger | undefined {
    return this.ended ? undefined : this.due;
  }

  /**
   * What auto-continue does with an automatic Handoff of this session (not one
   * the developer asked for): `start`, with the count to carry in the new
   * session's `started_from`; `wait` when `handoff.autoContinue` is off; or
   * `limit` when `handoff.autoContinueLimit` automatic Handoffs in a row have
   * already auto-continued, so this one waits for the developer.
   */
  get autoContinueDecision(): AutoContinue {
    const { autoContinue, autoContinueLimit: limit } = this.handoffSettings;
    if (!autoContinue) return { do: "wait" };
    if (this.autoContinueCount >= limit) return { do: "limit", limit };
    return { do: "start", count: this.autoContinueCount + 1, limit };
  }

  /** The text of the model's last reply in the session, or undefined before any reply. */
  lastReply(): string | undefined {
    const last = this.messages.findLast((message) => (message as Message).role === "assistant") as Message | undefined;
    return last ? textOf(last.content) : undefined;
  }

  /** Whether `session_end` has been written. */
  get ended(): boolean {
    return this.endReason !== undefined;
  }

  /** Write `session_end`. A session ends once: a second call (Ctrl+C after a Handoff ended it) writes nothing. */
  end(reason: EndReason): void {
    if (this.endReason) return;
    this.endReason = reason;
    this.record.append("session_end", { reason });
  }
}
