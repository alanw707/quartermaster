import type { EndReason } from "./events.ts";
import type { Proposal, ProposalDraft } from "./proposals.ts";

/** A prompt file a message was made from (ADR-0012): recorded with the message as `prompt`. */
export type PromptRef = { name: string; source: string; hash: string };

/**
 * What a `session_ending` handler may return (ticket 10 adds `prompt` and `reply`):
 *   turn    the prompt of one more turn;
 *   prompt  the prompt file `turn` was made from, recorded with it;
 *   reply   called with that turn's reply once it is recorded. When the session ends by
 *           Handoff (`reason: "handoff"`), `turn` is added to the Handoff's drafting
 *           instruction instead of running a turn of its own, and `reply` is given the
 *           drafting reply and returns what is left of it for the Handoff (its own part taken out).
 */
export type EndingTurn = { turn: string; prompt?: PromptRef; reply?: (text: string) => string | void };

/**
 * Extension events and messages (milestone five, ticket 03; ADR-0013).
 *
 * An extension registers handlers with `qm.on(event, handler)` while its
 * factory runs, and sends messages with `qm.sendMessage(text, options)` once
 * the session has started. Each event may do only what its result type
 * allows; nothing here reaches the message list, the system prompt or the
 * request body. Whatever a handler changes goes into the record first:
 *
 *   session_start, session_end  notification only;
 *   input        `{ action: "transform", text }` (chained: each handler sees
 *                the text the one before made) or `{ action: "handled" }`
 *                (nothing is sent); the `user_message` keeps `typed` and `changedBy`;
 *   turn_start   notification;
 *   turn_end     `{ message }`: a message for the next turn, as
 *                `sendMessage(message, { deliverAs: "nextTurn" })`;
 *   tool_call    `{ block: true, reason }`: recorded as a `permission` with
 *                `how: "extension"`; the arguments are frozen copies;
 *   tool_result  `{ content?, isError? }`: applied before the result is
 *                recorded, chained, with `changedBy`;
 *   session_ending  `{ turn: prompt }`: one more turn, with that prompt,
 *                before `session_end`.
 *
 * Handlers run in the order registered (extensions in load order). One that
 * throws, rejects or returns what its event cannot take is recorded as a
 * `warning` naming the extension, and the session goes on as if it had
 * returned nothing.
 */

/** Every event an extension may handle. */
export const EXTENSION_EVENTS = ["session_start", "session_end", "input", "turn_start", "turn_end", "tool_call", "tool_result", "session_ending"] as const;
export type ExtensionEventName = (typeof EXTENSION_EVENTS)[number];

/** Text or an image, as a tool result's content holds them. */
export type ResultContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * A tool call as `tool_call` and `tool_result` handlers see it. For a call
 * made through `use_tool` (ADR-0014), `name` and `arguments` are the inner
 * tool's, so a handler that blocks `shell` blocks it however it is called;
 * `via` is then `"use_tool"`.
 */
export type SeenToolCall = { toolCallId: string; name: string; arguments: unknown; via?: "use_tool" };

/** What each event's handler is given, and may return. */
export type ExtensionEventMap = {
  session_start: { payload: { continued: boolean }; result: void };
  session_end: { payload: { reason: EndReason }; result: void };
  input: { payload: { text: string }; result: { action: "transform"; text: string } | { action: "handled" } | { action: "continue" } | void };
  turn_start: { payload: { turn: number }; result: void };
  turn_end: { payload: { turn: number; ok: boolean; interrupted: boolean }; result: { message: string } | void };
  tool_call: { payload: SeenToolCall; result: { block: true; reason?: string } | void };
  tool_result: { payload: SeenToolCall & { content: ResultContent[]; isError: boolean }; result: { content?: ResultContent[]; isError?: boolean } | void };
  session_ending: { payload: { reason: EndReason }; result: EndingTurn | void };
};

export type ExtensionHandler<E extends ExtensionEventName> = (
  event: ExtensionEventMap[E]["payload"],
) => ExtensionEventMap[E]["result"] | Promise<ExtensionEventMap[E]["result"]>;

/**
 * How a message an extension sends is delivered. `steer`: after the running
 * turn's current tool calls, before its next request. `followUp`: once the
 * running turn would stop. `nextTurn`: before the developer's next message.
 * With no turn running, `steer` and `followUp` are delivered as `nextTurn`
 * (or start a turn, with `triggerTurn`).
 */
export type DeliverAs = "steer" | "followUp" | "nextTurn";
export const DELIVER_AS: readonly DeliverAs[] = ["steer", "followUp", "nextTurn"];

/** `prompt`: the prompt file the text was made from, recorded with the message (ticket 10). */
export type SendOptions = { deliverAs?: DeliverAs; triggerTurn?: boolean; prompt?: PromptRef };

const isPromptRef = (value: unknown): value is PromptRef =>
  typeof value === "object" &&
  value !== null &&
  ["name", "source", "hash"].every((key) => typeof (value as Record<string, unknown>)[key] === "string");

/** What an extension's factory is given for events and messages: part of `ExtensionApi`. */
export type ExtensionEventsApi = {
  on<E extends ExtensionEventName>(event: E, handler: ExtensionHandler<E>): void;
  /**
   * Send the model a message, recorded as a `user_message` with `by` set to
   * the extension's name and sent with the user role. Usable once the
   * session has started.
   */
  sendMessage(text: string, options?: SendOptions): void;
  /**
   * Record Improvement Proposals (ticket 10) in the session's record, as
   * `improvement_proposal` events by this extension; with `retro.autoApply`,
   * each is accepted as it is recorded. Returns them as recorded.
   */
  propose(drafts: readonly ProposalDraft[]): Proposal[];
};

/** How the events reach the running session. */
export type EventHost = {
  /** A handler failed: record a warning naming the extension, and tell the client. */
  warn(by: string, event: ExtensionEventName, problem: string): void;
  /** An extension's `sendMessage`. */
  send(by: string, text: string, options: SendOptions): void;
  /** An extension's `propose`. */
  propose(by: string, drafts: readonly ProposalDraft[]): Proposal[];
};

type Registered = { by: string; event: ExtensionEventName; handler: (payload: unknown) => unknown };

/** One handler's result, with the extension it came from. */
export type HandlerResult<E extends ExtensionEventName> = { by: string; result: Exclude<ExtensionEventMap[E]["result"], void> };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is a tool result's content: a list of text and image parts. */
function isContent(value: unknown): value is ResultContent[] {
  return (
    Array.isArray(value) &&
    value.every(
      (part) =>
        isObject(part) &&
        ((part.type === "text" && typeof part.text === "string") ||
          (part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string")),
    )
  );
}

/** Why a handler's result does not fit its event, or undefined when it fits (nothing returned always fits). */
function misfit(event: ExtensionEventName, result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  const fits = (() => {
    if (!isObject(result)) return false;
    switch (event) {
      case "input":
        return (result.action === "transform" && typeof result.text === "string") || result.action === "handled" || result.action === "continue";
      case "turn_end":
        return typeof result.message === "string";
      case "tool_call":
        return result.block === true && (result.reason === undefined || typeof result.reason === "string");
      case "tool_result":
        return (result.content === undefined || isContent(result.content)) && (result.isError === undefined || typeof result.isError === "boolean");
      case "session_ending":
        return (
          typeof result.turn === "string" &&
          (result.prompt === undefined || isPromptRef(result.prompt)) &&
          (result.reply === undefined || typeof result.reply === "function")
        );
      default:
        // A notification takes nothing back; whatever comes back is let go.
        return true;
    }
  })();
  return fits ? undefined : `returned what a ${event} handler cannot return: ${JSON.stringify(result)?.slice(0, 200)}`;
}

/** A deep copy that cannot be changed: what `tool_call` and `tool_result` handlers see of the arguments. */
function frozen<T>(value: T): T {
  const copy = value === undefined ? value : structuredClone(value);
  const freeze = (item: unknown) => {
    if (typeof item !== "object" || item === null || Object.isFrozen(item)) return;
    Object.freeze(item);
    for (const inner of Object.values(item)) freeze(inner);
  };
  freeze(copy);
  return copy;
}

/** A session's event handlers, and the session they report to once it has started. */
export class ExtensionEvents {
  private readonly handlers: Registered[] = [];
  private host: EventHost | undefined;
  private open = true;

  /** `on` and `sendMessage` for the extension named `by`. `refuse` makes the error for a handler registered too late. */
  api(by: string, refuse: (what: string) => Error): ExtensionEventsApi {
    return {
      on: (event, handler) => {
        if (!this.open) throw refuse(`registers a ${String(event)} handler after the session started: handlers are registered while the factory runs`);
        if (!(EXTENSION_EVENTS as readonly string[]).includes(event)) {
          throw refuse(`registers a handler for "${String(event)}", which is not an event. Events: ${EXTENSION_EVENTS.join(", ")}`);
        }
        if (typeof handler !== "function") throw refuse(`registers a ${event} handler that is not a function`);
        this.handlers.push({ by, event, handler: handler as (payload: unknown) => unknown });
      },
      sendMessage: (text, options = {}) => {
        if (!this.host) throw new Error(`the extension "${by}" sent a message before the session started: messages can be sent once it has`);
        if (typeof text !== "string" || text.trim().length === 0) throw new Error(`the extension "${by}" sent a message with no text`);
        if (options.deliverAs !== undefined && !DELIVER_AS.includes(options.deliverAs)) {
          throw new Error(`the extension "${by}" sent a message to be delivered as "${String(options.deliverAs)}"; one of ${DELIVER_AS.join(", ")}`);
        }
        if (options.prompt !== undefined && !isPromptRef(options.prompt)) {
          throw new Error(`the extension "${by}" sent a message whose prompt is not { name, source, hash }`);
        }
        this.host.send(by, text, options);
      },
      propose: (drafts) => {
        if (!this.host) throw new Error(`the extension "${by}" proposed before the session started`);
        if (!Array.isArray(drafts)) throw new Error(`the extension "${by}" proposed something that is not a list of proposals`);
        return this.host.propose(by, drafts);
      },
    };
  }

  /** Registration ends: called once `session_start` is written. */
  close(): void {
    this.open = false;
  }

  /** The session has started: failures are recorded and messages sent from now on. */
  attach(host: EventHost): void {
    this.host = host;
  }

  /** Whether any extension handles `event`. */
  handles(event: ExtensionEventName): boolean {
    return this.handlers.some((each) => each.event === event);
  }

  /**
   * Call every handler of `event` in order, each with the payload `payload`
   * makes from the results so far (chained events pass on what the one before
   * made). Returns each result that fits, with its extension. A handler that
   * fails is warned about and skipped.
   */
  async run<E extends ExtensionEventName>(
    event: E,
    payload: (results: readonly HandlerResult<E>[]) => ExtensionEventMap[E]["payload"],
    stop: (result: HandlerResult<E>) => boolean = () => false,
  ): Promise<HandlerResult<E>[]> {
    const results: HandlerResult<E>[] = [];
    for (const { by, handler } of this.handlers.filter((each) => each.event === event)) {
      let result: unknown;
      try {
        result = await handler(payload(results));
      } catch (error) {
        this.warn(by, event, `threw: ${messageOf(error)}`);
        continue;
      }
      const problem = misfit(event, result);
      if (problem) {
        this.warn(by, event, problem);
        continue;
      }
      if (result === undefined || result === null || !isObject(result)) continue;
      const each = { by, result: result as HandlerResult<E>["result"] };
      results.push(each);
      if (stop(each)) break;
    }
    return results;
  }

  /** A notification: every handler is called; nothing comes back. Failures are warned about whenever they happen. */
  notify<E extends "session_start" | "session_end" | "turn_start">(event: E, payload: ExtensionEventMap[E]["payload"]): Promise<void> {
    return this.run(event, () => payload).then(() => undefined);
  }

  /**
   * The developer's typed text through every `input` handler. `text` is what
   * is sent; `changedBy` the extensions that transformed it, in order;
   * `handledBy` the one that handled it, when one did (nothing is sent).
   */
  async input(typed: string): Promise<{ text: string; changedBy: string[]; handledBy?: string }> {
    let text = typed;
    const changedBy: string[] = [];
    let handledBy: string | undefined;
    await this.run(
      "input",
      () => ({ text }),
      ({ by, result }) => {
        if (result.action === "handled") {
          handledBy = by;
          return true;
        }
        if (result.action === "transform" && result.text !== text) {
          text = result.text;
          changedBy.push(by);
        }
        return false;
      },
    );
    return { text, changedBy, ...(handledBy ? { handledBy } : {}) };
  }

  /** The first `tool_call` handler that blocks the call, and why; undefined when none does. */
  async toolCall(call: SeenToolCall): Promise<{ by: string; reason: string } | undefined> {
    const [blocked] = await this.run("tool_call", () => frozen(call), () => true);
    return blocked ? { by: blocked.by, reason: blocked.result.reason ?? "no reason given" } : undefined;
  }

  /** A tool's result through every `tool_result` handler, chained; `changedBy` names those that changed it. */
  async toolResult(call: SeenToolCall, result: { content: ResultContent[]; isError: boolean }): Promise<{ content: ResultContent[]; isError: boolean; changedBy: string[] }> {
    let { content, isError } = result;
    const changedBy: string[] = [];
    await this.run(
      "tool_result",
      () => ({ ...frozen(call), content: frozen(content), isError }),
      ({ by, result: patch }) => {
        const changed = (patch.content !== undefined && JSON.stringify(patch.content) !== JSON.stringify(content)) || (patch.isError !== undefined && patch.isError !== isError);
        if (patch.content !== undefined) content = structuredClone(patch.content);
        if (patch.isError !== undefined) isError = patch.isError;
        if (changed) changedBy.push(by);
        return false;
      },
    );
    return { content, isError, changedBy };
  }

  private warn(by: string, event: ExtensionEventName, problem: string): void {
    // Before the session starts there is no record to warn in; nothing runs a handler then.
    this.host?.warn(by, event, problem);
  }
}
