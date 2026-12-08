/**
 * The one reader of the session's standard input. Turns and permission
 * answers both come from it, one line at a time and in order, so a line is
 * never taken by the wrong one: whoever asks next gets the next line.
 */
export class LineReader {
  private reader: { read(): Promise<{ value?: Uint8Array; done: boolean }> } | undefined;
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private ended = false;
  /** The read in flight. It fills the buffer whoever is waiting, so a reader that gives up loses no line. */
  private filling: Promise<void> | undefined;

  /**
   * The next line without its line ending, or undefined when input has ended.
   * Also undefined when `signal` is aborted first; the line that was not yet
   * taken stays for the next caller.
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
      if (!signal) {
        await this.fill();
        continue;
      }
      let onAbort = () => {};
      const aborted = new Promise<void>((resolve) => {
        onAbort = resolve;
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        await Promise.race([this.fill(), aborted]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  private fill(): Promise<void> {
    const reader = (this.reader ??= Bun.stdin.stream().getReader());
    return (this.filling ??= reader
      .read()
      .then(({ value, done }) => {
        if (done) {
          this.ended = true;
          this.buffer += this.decoder.decode();
        } else {
          this.buffer += this.decoder.decode(value, { stream: true });
        }
      })
      .finally(() => {
        this.filling = undefined;
      }));
  }
}
