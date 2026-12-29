import { expect, test } from "bun:test";
import { signal } from "@preact/signals";
import { StreamBuffer } from "../ui/state/stream-buffer.ts";

/** Without a page the buffer's frames are 16 ms timers, which is all the pacing needs. */
async function reveal(burst: string, options: { pace?: boolean; stall?: number } = {}) {
  const target = signal("");
  const streaming = signal(true);
  const buffer = new StreamBuffer(target, () => options.pace ?? true);
  const sizes: number[] = [];
  target.subscribe((text) => {
    if (!text.length || sizes.at(-1) === text.length) return;
    sizes.push(text.length);
    // The page is busy drawing the second step, so the next frame is late.
    if (options.stall && sizes.length === 2) Bun.sleepSync(options.stall);
  });
  const started = performance.now();
  buffer.push(burst);
  buffer.finish(streaming);
  while (streaming.value && performance.now() - started < 3000) await Bun.sleep(5);
  return { sizes, text: target.value, ms: performance.now() - started, streaming: streaming.value };
}

test("a burst that arrives at once is revealed over many frames, within about a second", async () => {
  const burst = "word ".repeat(160);
  const { sizes, text, ms, streaming } = await reveal(burst);
  expect(text).toBe(burst);
  expect(streaming).toBe(false);
  expect(sizes.length).toBeGreaterThan(15);
  expect(ms).toBeGreaterThan(250);
  expect(ms).toBeLessThan(1500);
});

test("a longer burst speeds up so it is still shown within about a second", async () => {
  const burst = "word ".repeat(600);
  const { sizes, text, ms } = await reveal(burst);
  expect(text).toBe(burst);
  expect(sizes.length).toBeGreaterThan(15);
  expect(ms).toBeLessThan(1500);
});

test("a reply too long to watch, a reader who prefers less motion and a page that stalls are shown at once", async () => {
  const long = await reveal("x".repeat(5000));
  expect(long.sizes).toEqual([5000]);
  const calm = await reveal("word ".repeat(160), { pace: false });
  expect(calm.sizes).toEqual([800]);
  // A frame arriving long after the one before it shows the rest rather than adding to the page's work.
  const busy = await reveal("word ".repeat(160), { stall: 120 });
  expect(busy.text).toBe("word ".repeat(160));
  expect(busy.sizes.length).toBeLessThan(6);
});

test("flush shows everything at once, and a stream that ends with nothing waiting stops at once", () => {
  const target = signal("");
  const streaming = signal(true);
  const buffer = new StreamBuffer(target, () => true);
  buffer.push("word ".repeat(160));
  buffer.flush();
  expect(target.value).toBe("word ".repeat(160));
  buffer.finish(streaming);
  expect(streaming.value).toBe(false);
});
