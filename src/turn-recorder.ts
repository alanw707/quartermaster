/**
 * A turn's agent events as the session's record events and runner events (ADR-0003): each recorded before the
 * loop acts on it, in the order the loop emits them. The state that lives between events (the reply streamed so
 * far, the calls running, the queued messages taken and not yet sent) lives here; what the turn leads to (did it
 * fail, did it change files, was its reply steered) is read from the recorder once the loop returns.
 */
import { resolve } from "node:path";
import type { AgentEvent, AgentMessage } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, Message } from "@mariozechner/pi-ai";
import type { RunnerEvent } from "./events.ts";
import type { SessionRecord } from "./record.ts";
import type { ChatImage } from "./chat-image.ts";
import type { QueuedMessage, QueueKind } from "./queue.ts";
import { matchSkillRead, readSkillName, SKILL_FILE, type Skill } from "./skills.ts";
import { USE_TOOL } from "./lookup.ts";
import { asOp } from "./tools/file-op.ts";
import { previousContent, type PreviousContent } from "./tools/previous.ts";
import type { CompactCalls } from "./tools/compact.ts";
import { callOf, type SeenCall, type SeenFiles } from "./checkpoints/seen.ts";
import type { ShellScan } from "./checkpoints/shell-scan.ts";
import type { FileChange } from "./checkpoints/change.ts";
import type { CodeTools } from "./code/tools.ts";
import { backgroundJobOf } from "./job-display.ts";
import { textOf } from "./message-text.ts";

/** What a turn was doing when it was interrupted, as written to the `interrupt` event. */
export type TurnPhase = { during: "reply" | "tool" | "permission"; toolCallId?: string };

/** What the recorder uses of its session. */
export type TurnRecorderContext = {
  record: SessionRecord;
  emit(event: RunnerEvent): void;
  cwd: string;
  toolOutputCap: number;
  /** The logical turn running now. */
  turn(): number;
  /** The skills found, whose full reads are named in their `tool_call`. */
  skills(): readonly Skill[];
  compact: CompactCalls | undefined;
  seen: SeenFiles;
  shellScan: ShellScan | undefined;
  code: CodeTools | undefined;
  setPhase(phase: TurnPhase): void;
  /** The loop's next request starts a new step of attempts (retry.ts). */
  startStep(): void;
  /** A message the loop ended: metered, and its tokens charged to the request gates. */
  observe(message: Message): void;
  /** The developer's queued message was sent: automatic Handoffs are counted afresh. */
  developerMessage(): void;
  /** The current reply's own controller (a steer aborts it), taken: none once its reply is recorded. */
  takeReply(): AbortController | undefined;
  /** Whether the developer stopped the turn (`interrupt(true)`). */
  userStopped(): boolean;
  /** An assistant message was recorded: its budget reservation is settled. */
  replyRecorded(message: AssistantMessage): void;
};

/** How a queued message the loop took was delivered, and the extension that sent it. */
type Delivery = { kind: QueueKind; by?: string; images?: ChatImage[] };

export class TurnRecorder {
  /** The reply streamed so far and not yet recorded; see `Session.replyInProgress`. */
  streaming = "";
  /** Whether the turn's replies all ended well: false once one ended in an error or was aborted. */
  ok = true;
  /** Whether the turn recorded a `file_changed`: then the checks run after it (ticket 03). */
  changedFiles = false;
  /** Whether the last reply was cut off by a steer (`steerNow`), not by Stop: the loop goes on. */
  redirected = false;
  /** Each running call's tool and arguments, by call id, for the guard to read its result. */
  private readonly runningCalls = new Map<string, SeenCall>();
  /** The tool each running `use_tool` call calls, by call id, for its `tool_result` event. */
  private readonly innerNames = new Map<string, string>();
  /** The extensions that changed each tool result (`tool_result` handlers), by call id, for its `tool_result` event. */
  private readonly changedResults = new Map<string, string[]>();
  /** The queued messages the loop has taken and not yet recorded, how each was delivered, and the extension that sent it. */
  private readonly delivering = new Map<AgentMessage, Delivery>();
  /** What the file of the `write` call being run held before it, for its prompt (see tools/previous.ts). */
  private previous: { toolCallId: string; content: PreviousContent } | undefined;
  /** What each of the turn's user messages carries in its `user_message`, in order. Any later one carries nothing. */
  private userMessageFields: (Record<string, unknown> | undefined)[] = [];
  /** How long the reply being streamed thought: kept beside its `assistant_message`, never sent (ADR-0017). */
  private thinkingSince: number | undefined;
  private thinkingMs: number | undefined;
  private signal: AbortSignal | undefined;

  constructor(private readonly ctx: TurnRecorderContext) {}

  /** A turn starts: its prompts' fields, in order, and the turn's own signal. */
  begin(userMessageFields: (Record<string, unknown> | undefined)[], signal: AbortSignal): void {
    this.userMessageFields = userMessageFields;
    this.signal = signal;
    this.thinkingSince = undefined;
    this.thinkingMs = undefined;
    this.ok = true;
    this.changedFiles = false;
    this.redirected = false;
  }

  /** The turn is over: a message taken by a turn that stopped before it was sent is not delivered, and a reply cut off is not in progress any more. */
  end(): void {
    this.delivering.clear();
    this.streaming = "";
  }

  /** Queued messages the loop takes, as the user messages it sends; each is recorded when the loop emits it. */
  deliver(taken: QueuedMessage[]): AgentMessage[] {
    return taken.map(({ text, kind, by, image, images }) => {
      const list = images ?? (image ? [image] : []);
      const message: AgentMessage = { role: "user", content: [...(text || !list.length ? [{ type: "text" as const, text }] : []), ...list], timestamp: Date.now() };
      this.delivering.set(message, { kind, ...(list.length ? { images: list } : {}), ...(by !== undefined ? { by } : {}) });
      return message;
    });
  }

  /** The file a `write` call is about to replace, as it was, while that call is asked about. */
  previousFor(toolCallId: string): PreviousContent | undefined {
    return this.previous?.toolCallId === toolCallId ? this.previous.content : undefined;
  }

  /** The tool a running `use_tool` call calls. */
  innerName(toolCallId: string): string | undefined {
    return this.innerNames.get(toolCallId);
  }

  /** Extensions changed a call's result: named in its `tool_result`. */
  resultChanged(toolCallId: string, changedBy: string[]): void {
    this.changedResults.set(toolCallId, changedBy);
  }

  /** The loop's event: recorded and told, in the order the loop emits them. */
  readonly handle = (event: AgentEvent): void => {
    const { ctx } = this;
    if (event.type === "message_update") {
      const piece = event.assistantMessageEvent;
      if (piece.type === "text_delta") {
        this.streaming += piece.delta;
        ctx.emit({ type: "text_delta", text: piece.delta });
      } else if (piece.type === "thinking_start") {
        this.thinkingSince = Date.now();
        ctx.emit({ type: "thinking_start" });
      } else if (piece.type === "thinking_delta") {
        ctx.emit({ type: "thinking_delta", text: piece.delta });
      } else if (piece.type === "thinking_end" && this.thinkingSince !== undefined) {
        const ms = Date.now() - this.thinkingSince;
        this.thinkingSince = undefined;
        this.thinkingMs = (this.thinkingMs ?? 0) + ms;
        ctx.emit({ type: "thinking_end", ms });
      }
    }
    if (event.type === "tool_execution_start") {
      // Recorded before the tool runs: the loop awaits this before executing.
      // A write's file as it was, for the app's diff: never part of a message, so never sent (ADR-0003).
      // A `use_tool` call records the tool it names beside its own, whether or not that tool turns out to exist.
      const named = event.toolName === USE_TOOL ? (event.args as { name?: unknown; arguments?: unknown } | undefined) : undefined;
      const via = typeof named?.name === "string" ? { inner: named.name } : {};
      if (via.inner) this.innerNames.set(event.toolCallId, via.inner);
      this.runningCalls.set(event.toolCallId, callOf(event.toolName, via.inner, event.args));
      // A `file` call (milestone 7B) as the tool its op names: a write's file as it was, as for `write`.
      const acting = via.inner ? asOp(via.inner, named!.arguments) : asOp(event.toolName, event.args);
      const content = previousContent(ctx.cwd, acting.name, acting.args, ctx.toolOutputCap);
      this.previous = content === undefined ? undefined : { toolCallId: event.toolCallId, content };
      const previous = content === undefined ? {} : { previous: content };
      // Only a full read of a discovered skill, never a shell command or a file merely called SKILL.md.
      const read = acting.name === "read" ? acting.args as { path?: unknown; offset?: unknown; limit?: unknown } | undefined : undefined;
      const whole = typeof read?.path === "string" && read.offset === undefined && read.limit === undefined ? read.path : undefined;
      // By name (`skill:<name>`, issue #101) or by its file's path.
      const byName = whole === undefined ? undefined : readSkillName(whole);
      const path = whole !== undefined && !byName ? resolve(ctx.cwd, whole) : undefined;
      const skillName = byName
        ? byName.file === SKILL_FILE ? ctx.skills().find((skill) => skill.name === byName.name && !skill.commandOnly)?.name : undefined
        : path && matchSkillRead(ctx.skills(), path)?.name;
      let displayArgs = event.args;
      if (ctx.compact) {
        try { displayArgs = ctx.compact.expand(event.toolName, event.args); }
        catch { /* prepareArguments rejects invalid selectors as ordinary tool errors. */ }
      }
      const call = { toolCallId: event.toolCallId, name: event.toolName, ...via, arguments: displayArgs, ...previous, ...(skillName ? { skillName } : {}) };
      ctx.record.append("tool_call", call);
      ctx.emit({ type: "tool_call", ...call });
      ctx.setPhase({ during: "tool", toolCallId: event.toolCallId });
    }
    if (event.type === "tool_execution_update") {
      // A running tool's output so far (the shell's): shown while it runs, never recorded. The result is (ADR-0003).
      const text = (event.partialResult as { content?: { type: string; text?: string }[] } | undefined)?.content?.find((part) => part.type === "text")?.text;
      if (typeof text === "string") ctx.emit({ type: "tool_output", toolCallId: event.toolCallId, text });
    }
    if (event.type === "tool_execution_end") {
      ctx.setPhase({ during: "reply" });
      // The loop's next request comes after this.
      ctx.startStep();
    }
    if (event.type !== "message_end") return;
    const message = event.message as Message;
    ctx.observe(message);
    const delivery = this.delivering.get(event.message);
    if (message.role === "user" && delivery) {
      // A queued message the loop has taken: recorded now, as it goes to the model, never when queued (ticket 05),
      // with the extension that sent it, if one did (ticket 03).
      this.delivering.delete(event.message);
      const by = delivery.by !== undefined ? { by: delivery.by } : {};
      ctx.record.append("user_message", { message, delivery: delivery.kind, ...by });
      // The developer typed it, so automatic Handoffs are counted afresh, as for a typed message; not an extension's.
      if (delivery.by === undefined) ctx.developerMessage();
      ctx.emit({
        type: "message_delivered",
        text: textOf(message.content),
        delivery: delivery.kind,
        ...(delivery.images?.length === 1 ? { image: delivery.images[0] } : {}),
        ...(delivery.images?.length ? { images: delivery.images } : {}),
        ...by,
      });
    } else if (message.role === "user") {
      // The turn's prompts in order (extensions' messages, the recall note, the developer's message); later user messages carry nothing.
      const fields = this.userMessageFields.shift();
      ctx.record.append("user_message", { message, ...fields });
      // An extension's message is told as it is sent, as a queued one is (ticket 03).
      if (typeof fields?.by === "string" && fields.delivery === "nextTurn") {
        ctx.emit({ type: "message_delivered", text: textOf(message.content), delivery: "nextTurn", by: fields.by });
      }
    } else if (message.role === "assistant") {
      const reply = ctx.takeReply();
      this.redirected = !!reply?.signal.aborted && !this.signal?.aborted &&
        (message.stopReason === "aborted" || message.stopReason === "error");
      if (this.redirected && this.thinkingSince !== undefined) {
        ctx.emit({ type: "thinking_end", ms: Date.now() - this.thinkingSince });
        this.thinkingSince = undefined;
      }
      const interruption = this.redirected ? "steered" : ctx.userStopped() && message.stopReason === "aborted" ? "cancelled" : undefined;
      const thinkingMs = this.thinkingMs;
      ctx.record.append("assistant_message", { message, ...(interruption ? { interruption } : {}), ...(thinkingMs !== undefined ? { thinkingMs } : {}) });
      ctx.replyRecorded(message);
      this.thinkingMs = undefined;
      this.streaming = "";
      if (message.stopReason === "error" || message.stopReason === "aborted") this.ok = false;
    } else if (message.role === "toolResult") {
      // Recorded before the loop sends it back to the model in the next request; with the extensions that changed it.
      const changedBy = this.changedResults.get(message.toolCallId);
      this.changedResults.delete(message.toolCallId);
      // The files the call changed, recorded right before its result (milestone eight): `write`'s or `edit`'s
      // `change`, a shell command's `changes` (ticket 02), or those of a shell command that failed.
      const { change, changes } = (message.details ?? {}) as { change?: FileChange; changes?: FileChange[] };
      const failed = ctx.shellScan?.takeFailed(message.toolCallId) ?? [];
      const changedNow = [...(change ? [change] : []), ...(Array.isArray(changes) ? changes : []), ...failed];
      for (const one of changedNow) {
        ctx.record.append("file_changed", { toolCallId: message.toolCallId, logicalTurn: ctx.turn(), ...one });
        this.changedFiles = true;
      }
      // The language server is told of the session's own changes, or its next answer may miss them (ADR-0025).
      ctx.code?.filesChanged(changedNow);
      // A shell change is not `seen`: the model has not read the new content, so the guard refuses an edit until it does.
      // What the call saw of its file (`read`, `write`, `edit`), for the stale-file guard, as `SeenFiles.fromRecord` reads it.
      ctx.seen.noteResult(ctx.cwd, this.runningCalls.get(message.toolCallId), message.details);
      this.runningCalls.delete(message.toolCallId);
      ctx.record.append("tool_result", { message, ...(changedBy ? { changedBy } : {}) });
      const inner = this.innerNames.get(message.toolCallId);
      this.innerNames.delete(message.toolCallId);
      const backgroundJob = backgroundJobOf(inner ?? message.toolName, message.details, Boolean(changedBy));
      ctx.emit({
        type: "tool_result",
        toolCallId: message.toolCallId,
        name: message.toolName,
        ...(inner ? { inner } : {}),
        text: textOf(message.content),
        isError: message.isError,
        ...(backgroundJob ? { backgroundJob } : {}),
      });
    }
  };
}
