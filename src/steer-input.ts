import type { RunnerEvent } from "./events.ts";
import type { LineReader } from "./input.ts";
import { QueueClosed, type MessageQueue } from "./queue.ts";

/**
 * Steering in `qm run` (ticket 05): a line typed while a turn runs is queued
 * as a steer. There is no follow-up key on the command line.
 *
 * Only at a terminal. Piped input stays one line per turn or answer, as
 * scripts and tests write it ahead. A test asks for steering with the
 * environment variable QM_TEST_STEERING, as QM_TEST_INTERRUPT_FILE stands in
 * for Ctrl+C (interrupt.ts).
 */
export const TEST_STEERING = "QM_TEST_STEERING";

/** Whether `qm run` reads lines typed during a turn as steers: at a terminal, or when a test asks. */
export function steersFromInput(): boolean {
  return process.stdin.isTTY === true || process.env[TEST_STEERING] !== undefined;
}

/**
 * Reads lines as steers while a turn runs. It shares the one `LineReader`
 * with the permission prompts, so it stops reading while a prompt waits and
 * the answer is never taken as a steer. A line it cannot queue (the turn
 * stopped taking messages, or a command such as `/exit`) is put back, for
 * the prompt loop after the turn.
 */
export class SteeringInput {
  private reader: AbortController | undefined;
  private turnRunning = false;

  constructor(
    private readonly input: LineReader,
    private readonly queue: () => MessageQueue,
    private readonly say: (text: string) => void,
  ) {}

  /** Every runner event: a permission prompt pauses reading until it is decided. */
  hear(event: RunnerEvent): void {
    if (!this.turnRunning) return;
    if (event.type === "permission_asked") this.pause();
    if (event.type === "permission_decided") this.listen();
  }

  /** Run a turn, reading steers while it runs. */
  async during<T>(turn: () => Promise<T>): Promise<T> {
    this.turnRunning = true;
    this.listen();
    try {
      return await turn();
    } finally {
      this.turnRunning = false;
      this.pause();
    }
  }

  private pause(): void {
    this.reader?.abort();
    this.reader = undefined;
  }

  private listen(): void {
    if (this.reader) return;
    const reader = new AbortController();
    this.reader = reader;
    void this.read(reader.signal)
      .catch((error) => this.say(`qm: a typed line could not be queued: ${(error as Error).message ?? error}\n`))
      // Stopped by itself (a line put back, or input ended): a later prompt's decision may start it again.
      .finally(() => {
        if (this.reader === reader) this.reader = undefined;
      });
  }

  /** Queue each line read as a steer, until `signal` aborts, input ends, or a line has to wait for the prompt loop. */
  private async read(signal: AbortSignal): Promise<void> {
    for (let line = await this.input.next(signal); line !== undefined; line = await this.input.next(signal)) {
      const text = line.trim();
      if (!text) continue;
      if (text.startsWith("/")) return this.input.putBack(line);
      try {
        this.queue().add(text, "steer");
      } catch (error) {
        this.input.putBack(line);
        if (error instanceof QueueClosed) return;
        throw error;
      }
      this.say("qm: queued; the model reads it after its current step.\n");
    }
  }
}
