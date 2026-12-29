import { expect, test } from "bun:test";
import { signal } from "@preact/signals";
import { StreamBuffer } from "../ui/state/stream-buffer.ts";

/** Without a page the buffer's frames are 16 ms timers, which is all the pacing needs. `stall`: steps the page is busy drawing, so the next frame is late. */
async function reveal(burst: string, options: { pace?: boolean; stall?: { ms: number; at: number[] } } = {}) {
  const target = signal("");
  const streaming = signal(true);
  const buffer = new StreamBuffer(target, () => options.pace ?? true);
  const sizes: number[] = [];
  target.subscribe((text) => {
    if (!text.length || sizes.at(-1) === text.length) return;
    sizes.push(text.length);
    if (options.stall?.at.includes(sizes.length)) Bun.sleepSync(options.stall.ms);
  });
  const started = performance.now();
  buffer.push(burst);
  buffer.finish(streaming);
  while (streaming.value && performance.now() - started < 4000) await Bun.sleep(5);
  return { sizes, text: target.value, ms: performance.now() - started, streaming: streaming.value };
}

test("a burst that arrives at once is revealed over many frames, within about a second and a half", async () => {
  const burst = "word ".repeat(160);
  const { sizes, text, ms, streaming } = await reveal(burst);
  expect(text).toBe(burst);
  expect(streaming).toBe(false);
  expect(sizes.length).toBeGreaterThan(15);
  expect(ms).toBeGreaterThan(250);
  expect(ms).toBeLessThan(2200);
});

test("a longer burst speeds up so it is still shown within about a second and a half", async () => {
  const burst = "word ".repeat(600);
  const { sizes, text, ms } = await reveal(burst);
  expect(text).toBe(burst);
  expect(sizes.length).toBeGreaterThan(15);
  expect(ms).toBeLessThan(2200);
});

test("a reply too long to watch, a reader who prefers less motion and a page that stays busy are shown at once", async () => {
  const long = await reveal("x".repeat(5000));
  expect(long.sizes).toEqual([5000]);
  const calm = await reveal("word ".repeat(160), { pace: false });
  expect(calm.sizes).toEqual([800]);
  // Frames arriving late one after another show the rest rather than adding to the page's work.
  const busy = await reveal("word ".repeat(160), { stall: { ms: 120, at: [2, 3, 4] } });
  expect(busy.text).toBe("word ".repeat(160));
  expect(busy.sizes.length).toBeLessThan(8);
});

test("one late frame, such as a card mounting beside the reply, does not end the reveal", async () => {
  const burst = "word ".repeat(160);
  const { sizes, text, ms, streaming } = await reveal(burst, { stall: { ms: 400, at: [3] } });
  expect(text).toBe(burst);
  expect(streaming).toBe(false);
  expect(sizes.length).toBeGreaterThan(30);
  expect(ms).toBeLessThan(2000);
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
