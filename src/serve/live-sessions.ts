import type { RunnerEvent } from "../events.ts";
import type { Connection } from "../gateway.ts";
import type { PermissionLevel } from "../permissions.ts";
import { Session } from "../runner.ts";

/**
 * The sessions `qm serve` is running. Each live session wraps one runner
 * `Session` (with its own `Connection`, so its record holds only its own
 * requests) and broadcasts the runner's events to every open stream.
 *
 * A stream hears events from the moment it subscribes; nothing is replayed
 * (the conversation so far is in the record). After the session ends, a
 * `session_ended` event is sent and every stream is closed.
 */

/** What a live session's stream carries: the runner's events, and the end of the session. */
export type StreamEvent = RunnerEvent | { type: "session_ended"; reason: string };

export type StreamListener = (event: StreamEvent) => void;

/**
 * Reads the developer's answer to a permission prompt for one session; see
 * `SessionOptions.readAnswer`. Without one, a call that would ask is denied
 * as having no one to answer (`by: "end_of_input"`).
 */
export type AnswerReader = (signal?: AbortSignal) => Promise<string | undefined>;

export type StartOptions = {
  connection: Connection;
  cwd: string;
  permissionLevel: PermissionLevel;
  /** Supplied by whoever answers prompts for this session (ticket 05); called with the live session once it exists. */
  readAnswer?: (live: LiveSession) => AnswerReader;
};

/** A refusal that the API answers with 409: the session is not in a state to do this. */
export class LiveSessionBusy extends Error {}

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
  private ended: string | undefined;

  constructor(options: StartOptions, private readonly onEnded: (live: LiveSession) => void) {
    this.cwd = options.cwd;
    this.permissionLevel = options.permissionLevel;
    this.provider = options.connection.provider;
    this.model = options.connection.model.id;
    const readAnswer = options.readAnswer?.(this);
    this.session = new Session({
      connection: options.connection,
      cwd: options.cwd,
      permissionLevel: options.permissionLevel,
      onEvent: (event) => this.broadcast(event),
      ...(readAnswer ? { readAnswer } : {}),
    });
    this.id = this.session.record.sessionId;
    this.record = this.session.record.path;
  }

  /** True while a turn runs. */
  get busy(): boolean {
    return this.running !== undefined;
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
    if (this.ended) throw new LiveSessionBusy(`session ${this.id} has ended`);
    if (this.running) throw new LiveSessionBusy(`a turn is running in session ${this.id}; wait for it to end`);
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
  async end(reason: string): Promise<void> {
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
  async endAll(reason: string): Promise<void> {
    await Promise.all(this.list().map((live) => live.end(reason)));
  }
}
