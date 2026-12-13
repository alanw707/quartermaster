import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLE_ORDERS } from "../src/orders";
import { salesReport } from "../src/report";
import * as stats from "../src/stats";

// Accepts the median: the function, its tests, its line in the sales report and its place in the README.

const root = join(import.meta.dir, "..");
const median = (stats as unknown as { median?: (values: number[]) => number }).median;

test("stats.ts exports median: the middle value, the mean of the two middle ones, 0 for none", () => {
  expect(median).toBeFunction();
  expect(median!([5, 1, 3])).toBe(3);
  expect(median!([4, 1, 3, 2])).toBe(2.5);
  expect(median!([])).toBe(0);
  const values = [9, 2, 7];
  median!(values);
  expect(values).toEqual([9, 2, 7]);
});

test("the sales report gives the median order after the mean", () => {
  const lines = salesReport(SAMPLE_ORDERS).split("\n");
  const at = lines.findIndex((line) => line.startsWith("Mean order: "));
  expect(at).toBeGreaterThanOrEqual(0);
  expect(lines[at + 1]).toBe("Median order: $12.60");
});

test("the README and the tests name it", () => {
  expect(readFileSync(join(root, "README.md"), "utf8")).toMatch(/`src\/stats\.ts`:.*`median`/);
  expect(readFileSync(join(root, "tests", "stats.test.ts"), "utf8")).toContain("median");
});
