import type { Signal } from "@preact/signals";
import { REVEAL_FRAMES, REVEAL_LIMIT, REVEAL_MIN, revealLength } from "./streaming-markdown.ts";

/**
 * Streamed text published to its signal at most once a frame. A delta that
 * arrives between frames waits in the buffer, so a burst of small pieces
 * redraws its reader once, not once per piece. `pace` (the page's smooth
 * streaming) reveals the buffer at a readable rate (`REVEAL_MIN` characters a
 * frame, more when the backlog needs it to be shown within `REVEAL_FRAMES`);
 * without it all that waited is published at the next frame.
 */

/** A frame this long after the one before means the page is busy (the repo's own frame budget): stop animating and show the rest. */
const JANK_MS = 100;
/** The first frames of a reveal mount the reply, which is slow once and no sign of a busy page. */
const MOUNT_FRAMES = 2;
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
  /** Characters revealed a frame, set as text arrives so a backlog is shown within `REVEAL_FRAMES` frames. */
  private rate = REVEAL_MIN;
  private lastFrame: number | undefined;
  private drawn = 0;
  private ending?: { streaming: Signal<boolean>; timer: ReturnType<typeof setTimeout> };

  constructor(readonly target: Signal<string>, private readonly pace: () => boolean = () => false) {}

  /** Text that waits for the next frame. */
  push(text: string): void {
    if (!text) return;
    this.pending += text;
    this.rate = Math.max(REVEAL_MIN, Math.ceil(this.pending.length / REVEAL_FRAMES));
    if (this.frame === undefined) {
      this.lastFrame = undefined;
      this.drawn = 0;
    }
    this.frame ??= nextFrame(this.draw);
  }

  /** The stream ended: what waits is still revealed, but within about a second and never past the next turn. */
  finish(streaming: Signal<boolean>): void {
    if (!this.pending || !this.pace()) {
      this.flush();
      streaming.value = false;
      return;
    }
    // A timer as well as frames: a page nobody looks at draws none.
    this.ending = { streaming, timer: setTimeout(() => this.flush(), Math.min(1500, (Math.ceil(this.pending.length / this.rate) + 4) * 17)) };
  }

  /** Publish all remaining text immediately. */
  flush(): void {
    if (this.frame !== undefined) cancelFrame(this.frame);
    this.frame = undefined;
    if (this.pending) this.target.value += this.pending;
    this.pending = "";
    if (this.ending) {
      clearTimeout(this.ending.timer);
      this.ending.streaming.value = false;
      this.ending = undefined;
    }
  }

  private draw = (): void => {
    this.frame = undefined;
    if (!this.pending) return;
    const now = performance.now();
    const late = this.drawn++ >= MOUNT_FRAMES && this.lastFrame !== undefined && now - this.lastFrame > JANK_MS;
    this.lastFrame = now;
    // Long replies are read, not watched: they are not animated.
    if (!this.pace() || late || this.target.peek().length + this.pending.length > REVEAL_LIMIT) return this.flush();
    const n = revealLength(this.pending, this.rate);
    if (n >= this.pending.length) return this.flush();
    this.target.value += this.pending.slice(0, n);
    this.pending = this.pending.slice(n);
    this.frame = nextFrame(this.draw);
  };
}
