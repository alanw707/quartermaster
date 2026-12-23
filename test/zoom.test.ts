import { expect, test } from "bun:test";
import { stepZoom, ZOOMS } from "../src/zoom.ts";

test("each press goes one size up or down, and stops at either end", () => {
  let now = 1;
  const up = ZOOMS.map(() => (now = stepZoom(now, 1)));
  expect(up).toEqual([1.1, 1.25, 1.5, 1.75, 2, 2, 2, 2]);
  expect(stepZoom(1, -1)).toBe(0.9);
  expect(stepZoom(0.8, -1)).toBe(0.8);
});
