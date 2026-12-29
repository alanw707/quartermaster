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

/** A frame this long after the one before is a late one (the repo's own frame budget). */
const JANK_MS = 100;
/** One late frame is a card mounting or a layout; this many in a row is a busy page: stop animating and show the rest. */
const JANK_FRAMES = 3;
/** However it goes, a finished reply is whole by then. */
const BACKSTOP_MS = 5000;
/** Whether streamed text is animated: smooth mode (the desktop app's), a page being looked at, and no wish for less motion. */
const page = globalThis as { document?: { documentElement: { hasAttribute(name: string): boolean }; hidden: boolean }; matchMedia?: (query: string) => { matches: boolean } };
export const smooth = (): boolean =>
  !!page.document?.documentElement.hasAttribute("data-smooth") && !page.document.hidden && !page.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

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
  private revealBy = 0;
  private lastFrame: number | undefined;
  private late = 0;
  private ending?: { streaming: Signal<boolean>; timer: ReturnType<typeof setTimeout> };

  constructor(readonly target: Signal<string>, private readonly pace: () => boolean = () => false) {}

  /** Text that waits for the next frame. */
  push(text: string): void {
    if (!text) return;
    this.pending += text;
    this.rate = Math.max(REVEAL_MIN, Math.ceil(this.pending.length / REVEAL_FRAMES));
    this.revealBy = performance.now() + REVEAL_FRAMES * (1000 / 60);
    if (this.frame === undefined) {
      this.lastFrame = undefined;
      this.late = 0;
    }
    this.frame ??= nextFrame(this.draw);
  }

  /** The stream ended: what waits is still revealed, frame by frame, and then the reply stops streaming. */
  finish(streaming: Signal<boolean>): void {
    if (!this.pending || !this.pace()) {
      this.flush();
      streaming.value = false;
      return;
    }
    // Frames end it; the timer is for a page that draws none.
    this.ending = { streaming, timer: setTimeout(() => this.flush(), BACKSTOP_MS) };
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
    this.late = this.lastFrame !== undefined && now - this.lastFrame > JANK_MS ? this.late + 1 : 0;
    this.lastFrame = now;
    // Long replies are read, not watched: they are not animated.
    if (!this.pace() || this.late >= JANK_FRAMES || this.target.peek().length + this.pending.length > REVEAL_LIMIT) return this.flush();
    // Spread catch-up across the remaining frames instead of jumping after one slow paint.
    const remaining = Math.max(1, Math.ceil((this.revealBy - now) / (1000 / 60)));
    const n = revealLength(this.pending, Math.max(this.rate, Math.ceil(this.pending.length / remaining)));
    if (n >= this.pending.length) return this.flush();
    this.target.value += this.pending.slice(0, n);
    this.pending = this.pending.slice(n);
    this.frame = nextFrame(this.draw);
  };
}
