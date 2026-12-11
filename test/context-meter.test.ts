import { expect, test } from "bun:test";
import { levelOf, meterOf } from "../ui/state/context-meter.ts";

const report = (turns: { total?: number }[], limit: number | null = 200_000) => ({ limit: { tokens: limit }, turns });

test("the meter reads the last turn with figures, against the report's limit", () => {
  expect(meterOf(report([{ total: 10_000 }, { total: 50_000 }, {}]))).toMatchObject({ used: 50_000, limit: 200_000, share: 0.25 });
});

test("before any request there is nothing to show", () => {
  expect(meterOf(report([]))).toBeUndefined();
  expect(meterOf(report([{}]))).toBeUndefined();
});

test("a window switched since the last request is the one measured against; without a limit there is no share", () => {
  expect(meterOf(report([{ total: 50_000 }]), 1_000_000)).toMatchObject({ limit: 1_000_000, share: 0.05 });
  expect(meterOf(report([{ total: 50_000 }], null))).toMatchObject({ limit: null, share: null });
});

test("a request past the limit fills the meter, no further", () => {
  expect(meterOf(report([{ total: 250_000 }]))!.share).toBe(1);
});

test("the meter warns from 60% and is full from 80%; without a limit it never warns", () => {
  expect([0, 0.59, 0.6, 0.79, 0.8, 1].map(levelOf)).toEqual(["ok", "ok", "high", "high", "full", "full"]);
  expect(levelOf(null)).toBe("ok");
  expect(meterOf(report([{ total: 130_000 }]))!.level).toBe("high");
});
