import { expect, test } from "bun:test";
import { max, mean, min, sum } from "../src/stats";

test("sum, mean, min and max of some values", () => {
  const values = [3, 1, 4, 1, 5];
  console.log(`[stats] values ${values.join(", ")}`);
  expect(sum(values)).toBe(14);
  expect(mean(values)).toBe(2.8);
  expect(min(values)).toBe(1);
  expect(max(values)).toBe(5);
});

test("each is 0 for no values", () => {
  console.log("[stats] no values");
  expect([sum([]), mean([]), min([]), max([])]).toEqual([0, 0, 0, 0]);
});
