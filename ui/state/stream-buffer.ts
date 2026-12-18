/**
 * Streamed text published to its signal at most once a frame. A delta that
 * arrives between frames waits in the buffer, so a burst of small pieces
 * redraws its reader once, not once per piece. `pace` (the page's smooth
 * streaming) reveals a frame's worth at a time (`revealLength`); without it
 * all that waited is published at the next frame.
 */
import type { Signal } from "@preact/signals";
import { revealLength } from "./streaming-markdown.ts";

/** The page's frames, absent outside a page (a test). */
const frames = globalThis as { requestAnimationFrame?: (draw: () => void) => number; cancelAnimationFrame?: (frame: number) => void };

/** The next frame, or a timer where there are no frames. */
export const nextFrame = (draw: () => void): number =>
  frames.requestAnimationFrame ? frames.requestAnimationFrame(draw) : (setTimeout(draw, 16) as unknown as number);
export const cancelFrame = (frame: number): void =>
  frames.cancelAnimationFrame ? frames.cancelAnimationFrame(frame) : clearTimeout(frame);

export class StreamBuffer {
  private pending = "";
  private frame: number | undefined;

  constructor(readonly target: Signal<string>, private readonly pace: () => boolean = () => false) {}

  /** Text that waits for the next frame. */
  push(text: string): void {
    if (!text) return;
    this.pending += text;
    this.frame ??= nextFrame(this.draw);
  }

  /** Everything that waits, published now (the stream ended, or something else follows it). */
  flush(): void {
    if (this.frame !== undefined) cancelFrame(this.frame);
    this.frame = undefined;
    if (this.pending) this.target.value += this.pending;
    this.pending = "";
  }

  private draw = (): void => {
    this.frame = undefined;
    if (!this.pending) return;
    if (!this.pace()) return this.flush();
    const n = revealLength(this.pending);
    this.target.value += this.pending.slice(0, n);
    this.pending = this.pending.slice(n);
    if (this.pending) this.frame = nextFrame(this.draw);
  };
}
