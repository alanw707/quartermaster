/**
 * The one reader of the session's standard input. Turns and permission
 * answers both come from it, one line at a time and in order, so a line is
 * never taken by the wrong one: whoever asks next gets the next line.
 *
 * Standard input is read only while someone waits for a line, and paused as
 * soon as a piece arrives. So nothing is read ahead while no one waits: a
 * terminal editor run as `$EDITOR` gets the keys typed while it runs.
 */
export class LineReader {
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private ended = false;
  /** The read in flight, and how to call it off before anything has arrived. */
  private filling: { done: Promise<void>; cancel: () => void } | undefined;

  /**
   * The next line without its line ending, or undefined when input has ended.
   * Also undefined when `signal` is aborted first; the line that was not yet
   * taken stays for the next caller, and the read waiting for it is called off.
   */
  async next(signal?: AbortSignal): Promise<string | undefined> {
    while (true) {
      if (signal?.aborted) return undefined;
      const end = this.buffer.indexOf("\n");
      if (end >= 0) {
        const line = this.buffer.slice(0, end).replace(/\r$/, "");
        this.buffer = this.buffer.slice(end + 1);
        return line;
      }
      if (this.ended) {
        if (this.buffer.length === 0) return undefined;
        const line = this.buffer;
        this.buffer = "";
        return line;
      }
      const filling = this.fill();
      if (!signal) {
        await filling.done;
        continue;
      }
      let onAbort = () => {};
      const aborted = new Promise<void>((resolve) => {
        onAbort = resolve;
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        await Promise.race([filling.done, aborted]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      // Nobody waits any more: stop reading, so input typed from now on stays unread.
      if (signal.aborted) filling.cancel();
    }
  }

  /** Put a line taken back in front, for the next caller: a steer typed as its turn ended becomes the next message (ticket 05). */
  putBack(line: string): void {
    this.buffer = `${line}\n${this.buffer}`;
  }

  /** Read one piece of standard input: resumed for it, paused again once it arrives. */
  private fill(): { done: Promise<void>; cancel: () => void } {
    if (this.filling) return this.filling;
    const stdin = process.stdin;
    let settle = () => {};
    const done = new Promise<void>((resolve) => (settle = resolve));
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      stdin.pause();
      this.filling = undefined;
      settle();
    };
    const onData = (chunk: Buffer | string) => {
      this.buffer += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
      stop();
    };
    const onEnd = () => {
      this.ended = true;
      this.buffer += this.decoder.decode();
      stop();
    };
    if (stdin.readableEnded) {
      onEnd();
      return { done, cancel: () => {} };
    }
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.resume();
    this.filling = { done, cancel: stop };
    return this.filling;
  }
}
