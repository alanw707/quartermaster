import type { EndReason, RunnerEvent } from "../events.ts";
import type { Connection } from "../gateway.ts";
import type { PermissionLevel } from "../permissions.ts";
import { Session } from "../runner.ts";

/**
 * The sessions `qm serve` is running. Each live session wraps one runner
 * `Session` (with its own `Connection`, so its record holds only its own
 * requests) and broadcasts the runner's events to every open stream.
 *
 * A stream hears events from the moment it subscribes; nothing is replayed
 * (the exchange so far is in the record). After the session ends, a
 * `session_ended` event is sent and every stream is closed.
 */

/** What a live session's stream carries: the runner's events, and the end of the session. */
export type StreamEvent = RunnerEvent | { type: "session_ended"; reason: EndReason };

export type StreamListener = (event: StreamEvent) => void;

export type StartOptions = {
  connection: Connection;
  cwd: string;
  permissionLevel: PermissionLevel;
};

/** A message sent to a session that has ended. The API answers 409. */
export class SessionEnded extends Error {}

/** A message sent while a turn runs. The API answers 409. */
export class TurnRunning extends Error {}

/** An answer to a permission prompt already decided. The API answers 409. */
export class PromptAlreadyDecided extends Error {}

/** A refusal that the API answers with 404: no such permission prompt was ever asked. */
export class UnknownPrompt extends Error {}

/** A permission prompt waiting for the developer's answer. */
export type PendingPrompt = { toolCallId: string; name: string; description: string };

export class LiveSession {
  readonly id: string;
  readonly record: string;
  readonly provider: string;
  readonly model: string;
  readonly cwd: string;
  readonly permissionLevel: PermissionLevel;
  private readonly session: Session;
  private readonly listeners = new Set<StreamListener>();
  /** The running turn; undefined between turns. */
  private running: Promise<void> | undefined;
  private ended: EndReason | undefined;
  /** The prompt waiting for an answer, and how to give it once the runner reads it. */
  private prompt: (PendingPrompt & { give?: (answer: string | undefined) => void }) | undefined;
  /** Every prompt asked in this session, by tool call id, so an answer to one already decided is told so. */
  private readonly asked = new Set<string>();

  constructor(options: StartOptions, private readonly onEnded: (live: LiveSession) => void) {
    this.cwd = options.cwd;
    this.permissionLevel = options.permissionLevel;
    this.provider = options.connection.provider;
    this.model = options.connection.model.id;
    this.session = new Session({
      connection: options.connection,
      cwd: options.cwd,
      permissionLevel: options.permissionLevel,
      onEvent: (event) => {
        if (event.type === "permission_asked") {
          this.asked.add(event.toolCallId);
          this.prompt = { toolCallId: event.toolCallId, name: event.name, description: event.description };
        }
        if (event.type === "permission_decided" && this.prompt?.toolCallId === event.toolCallId) this.prompt = undefined;
        this.broadcast(event);
      },
      readAnswer: (signal) => this.readAnswer(signal),
    });
    this.id = this.session.record.sessionId;
    this.record = this.session.record.path;
  }

  /** True while a turn runs. */
  get busy(): boolean {
    return this.running !== undefined;
  }

  /** The permission prompt waiting for an answer, if any. */
  get pendingPrompt(): PendingPrompt | undefined {
    if (!this.prompt) return undefined;
    const { toolCallId, name, description } = this.prompt;
    return { toolCallId, name, description };
  }

  /** The runner's `readAnswer`: waits for `answer`, or for an interrupt (undefined). */
  private readAnswer(signal?: AbortSignal): Promise<string | undefined> {
    const prompt = this.prompt;
    if (!prompt || signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const onAbort = () => give(undefined);
      const give = (answer: string | undefined) => {
        signal?.removeEventListener("abort", onAbort);
        prompt.give = undefined;
        resolve(answer);
      };
      prompt.give = give;
      signal?.addEventListener("abort", onAbort);
    });
  }

  /**
   * Answer the waiting prompt for `toolCallId`, as typing y or n answers it
   * on the command line. Refused with `PromptAlreadyDecided` for a prompt already
   * decided, and with `UnknownPrompt` for one never asked.
   */
  answer(toolCallId: string, allow: boolean): void {
    const prompt = this.prompt;
    if (prompt?.toolCallId === toolCallId && prompt.give) {
      prompt.give(allow ? "y" : "n");
      return;
    }
    if (this.asked.has(toolCallId)) throw new PromptAlreadyDecided(`the permission prompt for ${toolCallId} has already been decided`);
    throw new UnknownPrompt(`no permission prompt ${toolCallId} in session ${this.id}`);
  }

  /** Hear every event from now on. Returns the function that stops listening. */
  subscribe(listener: StreamListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  /** Start a turn with the developer's message; refused while one runs. Resolves when the turn has started, not ended. */
  send(text: string): { turn: Promise<void> } {
    if (this.ended) throw new SessionEnded(`session ${this.id} has ended`);
    if (this.running) throw new TurnRunning(`a turn is running in session ${this.id}; wait for it to end`);
    const turn = this.session
      .turn(text)
      .then(
        () => {},
        (error) => {
          // The runner reports provider failures as events; this is anything else.
          console.error(`qm serve: a turn of session ${this.id} failed: ${(error as Error).stack ?? error}`);
          this.broadcast({ type: "failure", text: `qm: ${(error as Error).message ?? error}` });
        },
      )
      .finally(() => {
        this.running = undefined;
      });
    this.running = turn;
    return { turn };
  }

  /** Stop the running turn, as Ctrl+C does; see `Session.interrupt`. */
  interrupt() {
    return this.session.interrupt();
  }

  /**
   * End the session with `reason`: a running turn is interrupted (and
   * recorded as such) and waited for, then `session_end` is recorded, every
   * stream hears `session_ended` and is closed.
   */
  async end(reason: EndReason): Promise<void> {
    if (this.ended) return;
    this.ended = reason;
    if (this.running) {
      this.session.interrupt();
      await this.running;
    }
    this.session.end(reason);
    this.broadcast({ type: "session_ended", reason });
    this.listeners.clear();
    this.onEnded(this);
  }
}

/** Every session this core is running, by id. */
export class LiveSessions {
  private readonly sessions = new Map<string, LiveSession>();

  start(options: StartOptions): LiveSession {
    const live = new LiveSession(options, (ended) => this.sessions.delete(ended.id));
    this.sessions.set(live.id, live);
    return live;
  }

  /** The running session with this id, or undefined. */
  get(id: string): LiveSession | undefined {
    return this.sessions.get(id);
  }

  list(): LiveSession[] {
    return [...this.sessions.values()];
  }

  /** End every running session with `reason`, as when the app closes. */
  async endAll(reason: EndReason): Promise<void> {
    await Promise.all(this.list().map((live) => live.end(reason)));
  }
}
