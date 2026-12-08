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

  /** The next line without its line ending, or undefined when input has ended. */
  async next(): Promise<string | undefined> {
    const reader = (this.reader ??= Bun.stdin.stream().getReader());
    while (true) {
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
      const { value, done } = await reader.read();
      if (done) {
        this.ended = true;
        this.buffer += this.decoder.decode();
      } else {
        this.buffer += this.decoder.decode(value, { stream: true });
      }
    }
  }
}
