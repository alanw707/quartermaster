import { closeSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";

/**
 * Reading what was appended to a session record since it was last read.
 * Records are append-only (ADR-0003), so a reader that keeps where it got to
 * reads only the new bytes. Only whole lines are read: a line still being
 * written is read once it is finished.
 *
 * A record that is not the one marked (shorter than the mark, or with another
 * first line) is read again from its start, and the reader told to `reset`
 * what it had kept of it.
 */

/** Where a reader got to in a record: the bytes through its last whole line, and a digest of its first line. */
export type TailMark = { offset: number; head: string };

/** The longest first line compared; a record's first line is its `session_start`. */
const HEAD_BYTES = 4096;
const CHUNK = 1024 * 1024;

const digest = (bytes: Uint8Array) => Bun.hash(bytes).toString(36);

/** The first line, or as much of it as `HEAD_BYTES` holds. */
function headOf(bytes: Buffer): Buffer {
  const newline = bytes.indexOf(10);
  return newline >= 0 ? bytes.subarray(0, newline + 1) : bytes;
}

/** Where to start reading, and the record's head digest. */
function startOf(read: (buffer: Buffer, position: number) => number, size: number, mark: TailMark | undefined) {
  const first = Buffer.allocUnsafe(Math.min(HEAD_BYTES, size));
  const got = read(first, 0);
  const head = digest(headOf(first.subarray(0, got)));
  const kept = mark !== undefined && mark.offset <= size && mark.head === head;
  return { head, start: kept ? mark.offset : 0, reset: !kept };
}

/**
 * The whole lines appended to the record at `path` since `mark`, up to `size`
 * bytes (its size when it was looked at), as text; all of them, with `reset`,
 * when the record is not the one marked.
 */
export function appendedSince(path: string, mark: TailMark | undefined, size: number): { text: string; mark: TailMark; reset: boolean } {
  const fd = openSync(path, "r");
  try {
    const at = (buffer: Buffer, position: number) => {
      let total = 0;
      while (total < buffer.length) {
        const n = readSync(fd, buffer, total, buffer.length - total, position + total);
        if (!n) break;
        total += n;
      }
      return total;
    };
    const { head, start, reset } = startOf(at, size, mark);
    const bytes = Buffer.allocUnsafe(Math.max(0, size - start));
    const got = at(bytes, start);
    const end = bytes.subarray(0, got).lastIndexOf(10) + 1;
    return { text: bytes.subarray(0, end).toString("utf8"), mark: { offset: start + end, head }, reset };
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether the whole lines appended to the record since `mark` contain
 * `needle`, read a chunk at a time without blocking the event loop for the
 * whole of a large record. As `appendedSince`, from the start with `reset`.
 */
export async function appendedHas(path: string, mark: TailMark | undefined, size: number, needle: string): Promise<{ found: boolean; mark: TailMark; reset: boolean }> {
  const file = await open(path, "r");
  try {
    const first = Buffer.allocUnsafe(Math.min(HEAD_BYTES, size));
    const { bytesRead } = await file.read(first, 0, first.length, 0);
    const { head, start, reset } = startOf((buffer) => (first.copy(buffer, 0, 0, bytesRead), bytesRead), size, mark);
    // The needle has no newline in it, so it is always within one line.
    const pattern = Buffer.from(needle);
    const carry = pattern.length - 1;
    let found = false;
    let lastNewline = -1;
    // What is not yet searched to the end: a line still unfinished, and the bytes a needle split across chunks starts in.
    let previous = Buffer.alloc(0);
    for (let position = start; position < size; ) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - position));
      const { bytesRead: n } = await file.read(chunk, 0, chunk.length, position);
      if (!n) break;
      const piece = chunk.subarray(0, n);
      const newline = piece.lastIndexOf(10);
      if (newline >= 0) lastNewline = position + newline;
      if (!found) {
        const window = previous.length ? Buffer.concat([previous, piece]) : piece;
        // Only whole lines count: what follows the last newline is searched once its line is finished.
        const whole = lastNewline + 1 - (position - previous.length);
        const hit = window.indexOf(pattern);
        found = hit >= 0 && hit + pattern.length <= whole;
        previous = window.subarray(Math.max(0, Math.min(window.length - carry, whole)));
      }
      position += n;
    }
    return { found, mark: { offset: lastNewline < 0 ? start : lastNewline + 1, head }, reset };
  } finally {
    await file.close();
  }
}
