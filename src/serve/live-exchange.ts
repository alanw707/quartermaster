import { exchange, type ExchangeItem } from "../exchange.ts";
import { readEvents, type SessionEvent } from "../record.ts";

/**
 * A running session's exchange, kept in memory so a stream can open without
 * reading its record (which can be tens of megabytes) on the event loop that
 * runs every session.
 *
 * It is read from the record once, on the first `snapshot`, and from then on
 * folded from each event as the record appends it (`SessionRecord.watch`,
 * which hears the append synchronously). The read and the watch are one
 * synchronous step, so no append falls between them, and a snapshot is
 * always the exchange of the record as it stands: what `exchange(readEvents())`
 * would give, as `stream_opened` has always sent.
 *
 * `exchange` is a function of the whole record: a few items depend on events
 * before them (the skills a `session_start` lists, the Handoff a session
 * started from, the call a `use_tool` result answers, the record's session
 * id). Those few events are kept, reduced to what `exchange` reads, and put
 * before each new event when it is folded, so the new event's items are
 * exactly those `exchange` gives it in the whole record.
 */
export class LiveExchange {
  private items: ExchangeItem[] | undefined;
  /** The record's first event, as `exchange` reads it: only its session id. */
  private head: SessionEvent | undefined;
  private readonly skillStarts: SessionEvent[] = [];
  private startedFrom: SessionEvent | undefined;
  /** The user message that is the Handoff the session started from (`handoffMessage`). */
  private handoff: SessionEvent | undefined;
  /** Each tool call's first event, reduced to what a later `tool_result` reads of it. */
  private readonly calls = new Map<string, SessionEvent>();

  constructor(
    private readonly path: string,
    private readonly watch: (listener: (event: SessionEvent) => void) => () => void,
  ) {}

  /** The exchange so far. A copy: later appends do not change it. */
  snapshot(): ExchangeItem[] {
    if (!this.items) this.seed();
    return this.items!.slice();
  }

  private seed(): void {
    const events = readEvents(this.path);
    this.items = exchange(events);
    for (const event of events) this.learn(event);
    this.watch((event) => this.fold(event));
  }

  private fold(event: SessionEvent): void {
    const context: SessionEvent[] = [];
    // Items the context gives, which come first and are not the new event's.
    let skip = 0;
    if (this.head) context.push(this.head);
    context.push(...this.skillStarts);
    if (this.startedFrom) context.push(this.startedFrom);
    if (this.handoff) {
      context.push(this.handoff);
      skip++;
    }
    if (event.type === "tool_result") {
      const call = this.calls.get(String((event.message as { toolCallId?: unknown } | undefined)?.toolCallId));
      if (call) {
        context.push(call);
        skip++;
      }
    }
    const items = context.length ? exchange([...context, event]).slice(skip) : exchange([event]);
    this.items!.push(...items);
    this.learn(event);
  }

  /** Keep what later events' items depend on. */
  private learn(event: SessionEvent): void {
    this.head ??= { seq: -1, time: "", type: "record_head", sessionId: event.sessionId };
    if (event.type === "session_start" || event.type === "skills_refreshed") {
      this.skillStarts[0] = { seq: event.seq, time: event.time, type: "session_start", cwd: event.cwd ?? this.skillStarts[0]?.cwd, skills: event.skills };
    } else if (event.type === "started_from") {
      this.startedFrom ??= event;
    } else if (event.type === "user_message") {
      // A worker's brief is not a Handoff (`handoffMessage`).
      if (this.startedFrom && this.startedFrom.kind !== "brief" && !this.handoff && event.by === undefined && event.writtenBy === undefined) this.handoff = event;
    } else if (event.type === "tool_call") {
      const id = String(event.toolCallId);
      if (!this.calls.has(id)) {
        this.calls.set(id, { seq: event.seq, time: event.time, type: "tool_call", toolCallId: event.toolCallId, name: event.name, ...(event.inner !== undefined ? { inner: event.inner } : {}) });
      }
    }
  }
}
